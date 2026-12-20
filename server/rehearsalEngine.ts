import { getDecisionsAi, getInteractionsAi } from "./aiClients.js";
import {
  buildActorMessages,
  composeSceneHeading,
  computeInterruptCut,
  getBranch,
  getEffectiveDialogue,
  nextBeatId,
  serializeBranchForDirector,
  serializeBranchForPlaywright,
  stripFountainAnchors,
  stripFountainHeading,
} from "../src/shared/engineHelpers.js";
import type {
  BeatNode,
  CanovaccioPacket,
  DirectorDecision,
  ImpulseType,
  PhysicsCheckResult,
  PlaywrightOutput,
  StageStateSnapshot,
  StepBeatResponse,
  SystemOnePulse,
  TacticType,
  TakeTreeState,
} from "../src/shared/types.js";

const GEN_MODEL = "gemini-helium";
const DECISION_MODEL = "gemini-decision-2";

const TACTICS: TacticType[] = [
  "DEFLECT",
  "CHARM",
  "PROBE",
  "ACCUSE",
  "INTIMIDATE",
  "WITHDRAW",
  "CONFESS",
];

function safeParseJson<T>(raw: string | undefined, context: string): T {
  const cleaned = (raw ?? "").trim().replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
  if (!cleaned) {
    throw new Error(`Empty JSON response from ${context}`);
  }
  return JSON.parse(cleaned) as T;
}

/**
 * 1. SYSTEM 1 PULSE (gemini-decision-2 via ai.decisions.create — 0 output tokens!)
 * Mirrors 05.Decision_model.md `/v1/systemone` multi-question single forward pass.
 */
export async function runSystemOnePulse(
  packet: CanovaccioPacket,
  branch: BeatNode[]
): Promise<SystemOnePulse> {
  const decisionsAi = getDecisionsAi();
  const recent = branch.slice(-6).map((n, i, arr) => ({
    beat_id: n.beat_id,
    speaker: n.speaker_name,
    impulse: n.impulse_type,
    tactic: n.tactic,
    subtext: n.private_subtext,
    action: n.resolved_action,
    dialogue: getEffectiveDialogue(arr, i),
    ambient_event: n.ambient_event,
  }));

  const statePayload = {
    scene_spine: packet.spine,
    start_polarity: packet.start_polarity,
    end_polarity: packet.end_polarity,
    soft_beats: packet.soft_beats,
    continuity_warnings: packet.continuity_warnings,
    beat_count: branch.length - 1,
    last_speaker: branch[branch.length - 1]?.speaker_id ?? "WORLD",
    cast: packet.actors.map((a) => ({
      id: a.id,
      name: a.name,
      friction: a.friction,
      scene_objective: a.scene_objective,
    })),
    stage_state: branch[branch.length - 1]?.world_state,
    recent_beats: recent,
  };

  const actorCriteria: Record<string, string> = {};
  for (const a of packet.actors) {
    actorCriteria[a.id] = `${a.name} speaks or physically reacts immediately next.`;
  }
  actorCriteria["WORLD"] = "Silence hangs or the room/off-stage environment shifts.";

  const result = await decisionsAi.decisions.create({
    model: DECISION_MODEL,
    input: [{ type: "text", text: JSON.stringify(statePayload) }],
    questions: {
      next_actor: {
        type: "choice",
        instructions:
          "Given the emotional pressure and who spoke last in `recent_beats`, who has the strongest dramatic impulse to act RIGHT NOW? Avoid opening silently on WORLD at beat 0.",
        criteria: actorCriteria,
      },
      impulse_type: {
        type: "choice",
        instructions:
          "What kind of dramatic beat should immediately follow the last beat?",
        criteria: {
          SPEAK: "Verbal response with concise physical blocking.",
          SILENT_ACTION: "Non-verbal physical reaction or tense heavy silence (no dialogue).",
          INTERRUPT: "Cuts off the previous speaker mid-thought due to high emotional trigger.",
          WORLD_BEAT: "Off-stage noise, lighting, or prop shift interrupts the stalemate.",
        },
      },
      tension: {
        type: "score",
        instructions:
          "Rate the current dramatic tension and subtextual friction in `recent_beats`.",
        criteria: [
          "flat_polite: warm-up small talk, cooperative, or echoing",
          "simmering: guarded subtext, testing boundaries, mild friction",
          "tense_confrontation: sharp deflection, conflicting tactics, high stakes",
          "explosive: raw nerve hit, interruption, silence breaking, or major turn",
        ],
      },
      folded_too_early: {
        type: "noul",
        instructions:
          "Did an actor break friction by apologizing, compromising, forgiving, revealing their hidden secret prematurely, or violating `continuity_warnings`?",
        criteria: {
          true_description: "Actor folded, apologized, confessed too fast, or broke continuity.",
          false_description: "Actors maintained friction, subtext, and character truth.",
        },
      },
      director_gate: {
        type: "choice",
        instructions:
          "Does this rehearsal need a Director intervention right now?",
        criteria: {
          LET_PLAY: "Strong friction and subtext; let the actors continue unguided.",
          INTERVENE: "Energy is flat, dialogue is on-the-nose/echoing, or an actor folded too early.",
          CUT_READY: "The target ending polarity has clearly landed on a strong final button (only after at least 5 beats).",
        },
      },
    },
  });

  const a = result.answers;
  if (!a) {
    throw new Error("Decisions API returned no answers (possibly blocked by safety filter).");
  }

  const nextActorAns = a.next_actor;
  const impulseAns = a.impulse_type;
  const tensionAns = a.tension;
  const foldedAns = a.folded_too_early;
  const gateAns = a.director_gate;

  if (
    nextActorAns?.type !== "choice" ||
    impulseAns?.type !== "choice" ||
    tensionAns?.type !== "score" ||
    foldedAns?.type !== "noul" ||
    gateAns?.type !== "choice"
  ) {
    throw new Error("Unexpected response shape from gemini-decision-2");
  }

  return {
    next_actor: {
      choice: nextActorAns.choice,
      probabilities: nextActorAns.probabilities,
      confidence: nextActorAns.confidence,
    },
    impulse_type: {
      choice: impulseAns.choice as Exclude<ImpulseType, "START">,
      probabilities: impulseAns.probabilities,
      confidence: impulseAns.confidence,
    },
    tension: {
      score: tensionAns.score,
      probabilities: tensionAns.probabilities,
      legend: tensionAns.legend,
      confidence: tensionAns.confidence,
    },
    folded_too_early: {
      noul: foldedAns.noul,
      confidence: foldedAns.confidence,
    },
    director_gate: {
      choice: gateAns.choice as "LET_PLAY" | "INTERVENE" | "CUT_READY",
      probabilities: gateAns.probabilities,
      confidence: gateAns.confidence,
    },
    trigger_reason: `${nextActorAns.choice} via ${impulseAns.choice} (${Math.round(
      nextActorAns.confidence * 100
    )}% conf)`,
  };
}

/**
 * Fast World Physics Gatekeeper via gemini-decision-2 (`noul`).
 * Approves physically plausible actions without waking the generative World LLM!
 */
async function checkPhysicsWithSystemOne(
  packet: CanovaccioPacket,
  stageState: StageStateSnapshot,
  actorName: string,
  proposedAction: string
): Promise<number> {
  const decisionsAi = getDecisionsAi();
  const res = await decisionsAi.decisions.create({
    model: DECISION_MODEL,
    input: [
      {
        type: "text",
        text: JSON.stringify({
          zones: packet.stage.zones,
          world_rules: packet.stage.world_rules,
          current_state: stageState,
          actor: actorName,
          proposed_action: proposedAction,
        }),
      },
    ],
    questions: {
      is_valid: {
        type: "noul",
        instructions:
          "Is `proposed_action` physically possible given `current_state`, `zones`, and `world_rules` without teleporting or inventing unreachable props?",
        criteria: {
          true_description: "Action respects stage layout, prop locations, and physical rules.",
          false_description: "Action invents missing objects, teleports, or grabs an unreachable prop.",
        },
      },
    },
  });
  const ans = res.answers?.is_valid;
  if (ans?.type !== "noul") return 0.5;
  return ans.noul;
}

/**
 * 2. ACTOR GENERATION (gemini-helium Interactions API with causal key ordering!)
 */
async function runActorTurn(
  packet: CanovaccioPacket,
  actorId: string,
  branch: BeatNode[],
  impulseType: Exclude<ImpulseType, "START">,
  whisper: string | null
): Promise<{
  private_subtext: string;
  tactic: TacticType;
  physical_action: string;
  dialogue: string | null;
}> {
  const ai = getInteractionsAi();
  const msgs = buildActorMessages(packet, actorId, branch, impulseType, whisper);
  const systemPrompt = msgs[0].content;
  const convo = msgs
    .slice(1)
    .map((m) => `[${m.role.toUpperCase()}]\n${m.content}`)
    .join("\n\n");

  const interaction = await ai.interactions.create({
    model: GEN_MODEL,
    system_instruction: systemPrompt,
    input: convo,
    store: false,
    generation_config: { thinking_level: "minimal" },
    response_format: {
      type: "text",
      mime_type: "application/json",
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["private_subtext", "tactic", "physical_action", "dialogue"],
        properties: {
          private_subtext: {
            type: "string",
            description: "Private internal thought BEFORE speaking (1 short sentence).",
          },
          tactic: {
            type: "string",
            enum: TACTICS,
          },
          physical_action: {
            type: "string",
            description: "Concrete physical blocking only, max 15 words, present tense.",
          },
          dialogue: {
            type: ["string", "null"],
            description:
              impulseType === "SILENT_ACTION"
                ? "Must be null for SILENT_ACTION."
                : "Spoken dialogue, max 1-2 short sentences, no echoes.",
          },
        },
      },
    },
  });

  const parsed = safeParseJson<{
    private_subtext: string;
    tactic: TacticType;
    physical_action: string;
    dialogue: string | null;
  }>(interaction.output_text, "Actor");

  return {
    private_subtext: parsed.private_subtext ?? "",
    tactic: TACTICS.includes(parsed.tactic) ? parsed.tactic : "DEFLECT",
    physical_action: parsed.physical_action ?? "holds still.",
    dialogue: impulseType === "SILENT_ACTION" ? null : parsed.dialogue,
  };
}

/**
 * 3. WORLD / SCENOGRAPHER ENGINE (System 2)
 */
async function runWorldEngine(
  packet: CanovaccioPacket,
  stageState: StageStateSnapshot,
  proposedActor: string | null,
  proposedAction: string | null,
  forceCue: boolean,
  directorCue?: string | null
): Promise<{
  action_approved: boolean;
  resolved_action: string;
  state_patches: Array<{ entity: string; attribute: string; new_value: string }>;
  ambient_event: string | null;
}> {
  const ai = getInteractionsAi();
  const systemInstruction = `You are the Scenographer & World Physics Engine. Track physical reality and sensory atmosphere.

[STAGE BLUEPRINT]
Location: ${composeSceneHeading(packet)}
Zones: ${packet.stage.zones.join(", ")}
World Rules: ${packet.stage.world_rules.join(" | ")}
Off-Stage Pressures: ${packet.stage.offstage_pressures.join(" | ")}

[RESPONSIBILITIES]
1. If given a proposed action, verify it is physically possible. If impossible, rewrite it into a realistic failed attempt or movement toward it.
2. Emit compact state_patches ONLY when an actor moves zone or a prop changes location/state.
   Use entity="positions" with attribute=<actor_id>, OR entity=<prop_name> with attribute="location" or "state".
3. If forceCue is true, emit one crisp sensory ambient_event grounded in the room or off-stage pressures (max 20 words).`;

  const input = JSON.stringify({
    current_state: stageState,
    proposed_actor: proposedActor,
    proposed_action: proposedAction,
    force_cue: forceCue,
    director_cue: directorCue ?? null,
  });

  const interaction = await ai.interactions.create({
    model: GEN_MODEL,
    system_instruction: systemInstruction,
    input,
    store: false,
    generation_config: { thinking_level: "minimal" },
    response_format: {
      type: "text",
      mime_type: "application/json",
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["action_approved", "resolved_action", "state_patches", "ambient_event"],
        properties: {
          action_approved: { type: "boolean" },
          resolved_action: { type: "string" },
          state_patches: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["entity", "attribute", "new_value"],
              properties: {
                entity: { type: "string" },
                attribute: { type: "string" },
                new_value: { type: "string" },
              },
            },
          },
          ambient_event: { type: ["string", "null"] },
        },
      },
    },
  });

  return safeParseJson(interaction.output_text, "World Engine");
}

function applyStatePatches(
  state: StageStateSnapshot,
  patches: Array<{ entity: string; attribute: string; new_value: string }>
): StageStateSnapshot {
  const next = structuredClone(state);
  for (const p of patches) {
    if (p.entity === "positions" && p.attribute in next.positions) {
      next.positions[p.attribute] = p.new_value;
    } else if (p.entity === "atmosphere") {
      next.atmosphere = p.new_value;
    } else if (p.entity in next.props) {
      if (p.attribute === "location" || p.attribute === "state") {
        next.props[p.entity][p.attribute] = p.new_value;
      }
    }
  }
  return next;
}

/**
 * 4. DIRECTOR AGENT (System 2 — only woken when System 1 signals INTERVENE/CUT_READY or low confidence!)
 */
async function runDirectorAgent(
  packet: CanovaccioPacket,
  branch: BeatNode[],
  rewindsRemaining: number,
  pulse: SystemOnePulse
): Promise<DirectorDecision> {
  const ai = getInteractionsAi();
  const systemInstruction = `You are the Stage/Film Director running a live improvisation rehearsal.
You do NOT write dialogue for the actors. You protect dramatic tension, subtext, and the Spine of the Canovaccio.

[THE CANOVACCIO]
- Scene Spine: ${packet.spine}
- Starting Polarity: ${packet.start_polarity} -> Target Ending Polarity: ${packet.end_polarity}
- Soft Dramatic Beats:
${packet.soft_beats.map((b, i) => `  ${i + 1}. ${b}`).join("\n")}
- Continuity Warnings (HARD guards — REWIND_TO if broken):
${packet.continuity_warnings.map((w) => `  - ${w}`).join("\n")}
- Valid Actor IDs: ${packet.actors.map((a) => `${a.id} (${a.name})`).join(", ")}
- Rewinds remaining in budget: ${rewindsRemaining}

[COMMAND RULES]
- LET_PLAY: Friction and subtext are strong; keep rolling.
- SIDE_COACH: Energy dipping, echoing, or being too polite. Give ONE sharp actionable whisper to target_actor.
- WORLD_CUE: Verbal ping-pong stalemate. Request an environmental interruption.
- REWIND_TO: Only if rewinds remaining > 0 AND an actor broke continuity, spilled a secret way too early, or folded flat. Specify an existing beat_id from the log.
- CUT: Only after at least 5 beats when the Target Ending Polarity has landed cleanly on a button.`;

  const input = `[RECENT REHEARSAL LOG (WITH PRIVATE SUBTEXT EXPOSED)]
${serializeBranchForDirector(branch)}

[SYSTEM 1 PULSE TELEMETRY]
- Tension score (0-3): ${pulse.tension.score.toFixed(2)}
- Folded-too-early probability: ${pulse.folded_too_early.noul.toFixed(2)}
- Gate signal: ${pulse.director_gate.choice} (conf ${pulse.director_gate.confidence.toFixed(2)})

Evaluate and issue your Director command.`;

  const interaction = await ai.interactions.create({
    model: GEN_MODEL,
    system_instruction: systemInstruction,
    input,
    store: false,
    generation_config: { thinking_level: "low" },
    response_format: {
      type: "text",
      mime_type: "application/json",
      schema: {
        type: "object",
        additionalProperties: false,
        required: [
          "tension_score",
          "completed_beats",
          "diagnosis",
          "command",
          "target_actor",
          "instruction",
          "rewind_to_beat_id",
        ],
        properties: {
          tension_score: { type: "integer", minimum: 1, maximum: 10 },
          completed_beats: { type: "array", items: { type: "integer" } },
          diagnosis: { type: "string" },
          command: {
            type: "string",
            enum: ["LET_PLAY", "SIDE_COACH", "WORLD_CUE", "REWIND_TO", "CUT"],
          },
          target_actor: { type: ["string", "null"] },
          instruction: { type: ["string", "null"] },
          rewind_to_beat_id: { type: ["string", "null"] },
        },
      },
    },
  });

  const parsed = safeParseJson<Omit<DirectorDecision, "escalated_from_system_one">>(
    interaction.output_text,
    "Director"
  );
  return {
    ...parsed,
    escalated_from_system_one: true,
  };
}

/**
 * Execute ONE full micro-beat step of the Rehearsal Engine!
 */
export async function executeRehearsalStep(
  packet: CanovaccioPacket,
  inputTree: TakeTreeState,
  options?: {
    maxRewinds?: number;
    forceActorId?: string;
    forceImpulseType?: Exclude<ImpulseType, "START">;
    forceDirectorCheck?: boolean;
  }
): Promise<StepBeatResponse> {
  const tree = structuredClone(inputTree);
  const maxRewinds = options?.maxRewinds ?? 3;
  const branch = getBranch(tree);
  const prevNode = branch[branch.length - 1];

  // 1. System 1 Pulse (gemini-decision-2)
  const pulse = await runSystemOnePulse(packet, branch);

  let chosenActorId = options?.forceActorId ?? pulse.next_actor.choice;
  let chosenImpulse = options?.forceImpulseType ?? pulse.impulse_type.choice;

  // Prevent opening on WORLD beat right after START
  if (branch.length === 1 && (chosenActorId === "WORLD" || chosenImpulse === "WORLD_BEAT")) {
    chosenActorId = packet.actors[0].id;
    chosenImpulse = "SPEAK";
  }
  // Ensure chosen actor exists
  if (
    chosenActorId !== "WORLD" &&
    !packet.actors.some((a) => a.id === chosenActorId)
  ) {
    chosenActorId = packet.actors[0].id;
  }
  // Avoid interrupting a silent or WORLD beat
  if (chosenImpulse === "INTERRUPT" && (!prevNode?.dialogue || prevNode.speaker_id === "WORLD")) {
    chosenImpulse = "SPEAK";
  }

  let committedBeat: BeatNode;
  let systemOneSavedWorld = false;

  // 2A. WORLD BEAT
  if (chosenActorId === "WORLD" || chosenImpulse === "WORLD_BEAT") {
    const worldRes = await runWorldEngine(
      packet,
      prevNode.world_state,
      null,
      null,
      true
    );
    const { seq, beat_id } = nextBeatId(tree.seq);
    tree.seq = seq;
    committedBeat = {
      beat_id,
      parent_id: tree.head_id,
      branch_name: tree.current_branch_name,
      speaker_id: "WORLD",
      speaker_name: "WORLD",
      impulse_type: "WORLD_BEAT",
      private_subtext: null,
      tactic: null,
      resolved_action: worldRes.resolved_action,
      dialogue: null,
      interrupted_dialogue_override: null,
      ambient_event: worldRes.ambient_event ?? worldRes.resolved_action,
      world_state: applyStatePatches(prevNode.world_state, worldRes.state_patches),
      consumed_whisper: null,
      pulse,
      physics_check: {
        valid_probability: 1,
        action_approved: true,
        resolved_action: worldRes.resolved_action,
        state_patches: worldRes.state_patches,
        ambient_event: worldRes.ambient_event,
        escalated_to_world_llm: true,
      },
      created_at: new Date().toISOString(),
    };
  } else {
    // 2B. ACTOR BEAT
    const actor = packet.actors.find((a) => a.id === chosenActorId)!;
    const whisper = tree.whispers[actor.id] ?? null;
    if (whisper) delete tree.whispers[actor.id];

    const proposal = await runActorTurn(packet, actor.id, branch, chosenImpulse, whisper);

    // 3. System 1 Fast Physics Gatekeeper (gemini-decision-2)
    const validProb = await checkPhysicsWithSystemOne(
      packet,
      prevNode.world_state,
      actor.name,
      proposal.physical_action
    );

    let physicsCheck: PhysicsCheckResult;
    let nextWorldState = prevNode.world_state;

    if (validProb >= 0.85) {
      // Fast-path approved! Zero generative World LLM call!
      systemOneSavedWorld = true;
      physicsCheck = {
        valid_probability: validProb,
        action_approved: true,
        resolved_action: proposal.physical_action,
        state_patches: [],
        ambient_event: null,
        escalated_to_world_llm: false,
      };
    } else {
      const worldRes = await runWorldEngine(
        packet,
        prevNode.world_state,
        actor.name,
        proposal.physical_action,
        false
      );
      nextWorldState = applyStatePatches(prevNode.world_state, worldRes.state_patches);
      physicsCheck = {
        valid_probability: validProb,
        action_approved: worldRes.action_approved,
        resolved_action: worldRes.resolved_action,
        state_patches: worldRes.state_patches,
        ambient_event: worldRes.ambient_event,
        escalated_to_world_llm: true,
      };
    }

    // 4. Clean immutable INTERRUPT truncation override
    const interruptOverride =
      chosenImpulse === "INTERRUPT" && prevNode.dialogue
        ? computeInterruptCut(prevNode.dialogue)
        : null;

    const { seq, beat_id } = nextBeatId(tree.seq);
    tree.seq = seq;

    committedBeat = {
      beat_id,
      parent_id: tree.head_id,
      branch_name: tree.current_branch_name,
      speaker_id: actor.id,
      speaker_name: actor.name,
      impulse_type: chosenImpulse,
      private_subtext: proposal.private_subtext,
      tactic: proposal.tactic,
      resolved_action: physicsCheck.resolved_action,
      dialogue: proposal.dialogue,
      interrupted_dialogue_override: interruptOverride,
      ambient_event: physicsCheck.ambient_event,
      world_state: nextWorldState,
      consumed_whisper: whisper,
      pulse,
      physics_check: physicsCheck,
      created_at: new Date().toISOString(),
    };
  }

  // Commit beat to DAG
  tree.nodes[committedBeat.beat_id] = committedBeat;
  tree.head_id = committedBeat.beat_id;

  // 5. Director Gate (System 1 Confidence-Based Escalation!)
  const updatedBranch = getBranch(tree);
  const canFastSkipDirector =
    !options?.forceDirectorCheck &&
    pulse.director_gate.choice === "LET_PLAY" &&
    pulse.director_gate.confidence > 0.7 &&
    pulse.folded_too_early.noul < 0.3;

  let directorDecision: DirectorDecision | undefined;
  let systemOneSavedDirector = false;
  let didRewind = false;
  let didCut = false;

  if (canFastSkipDirector) {
    systemOneSavedDirector = true;
    directorDecision = {
      tension_score: Math.max(1, Math.min(10, Math.round(((pulse.tension.score + 0.3) / 3) * 10))),
      completed_beats: tree.completed_beats,
      diagnosis: "System 1 kept rolling (high confidence LET_PLAY, friction intact).",
      command: "LET_PLAY",
      target_actor: null,
      instruction: null,
      rewind_to_beat_id: null,
      escalated_from_system_one: false,
    };
  } else {
    const rewindsLeft = Math.max(0, maxRewinds - tree.rewinds_used);
    directorDecision = await runDirectorAgent(packet, updatedBranch, rewindsLeft, pulse);
    tree.completed_beats = Array.from(
      new Set([...tree.completed_beats, ...directorDecision.completed_beats])
    ).sort((a, b) => a - b);

    if (directorDecision.command === "CUT" && updatedBranch.length >= 5) {
      tree.status = "cut";
      didCut = true;
    } else if (
      directorDecision.command === "SIDE_COACH" &&
      directorDecision.target_actor &&
      directorDecision.instruction
    ) {
      tree.whispers[directorDecision.target_actor] = directorDecision.instruction;
    } else if (directorDecision.command === "WORLD_CUE") {
      const cueRes = await runWorldEngine(
        packet,
        committedBeat.world_state,
        null,
        null,
        true,
        directorDecision.instruction
      );
      const { seq: cueSeq, beat_id: cueId } = nextBeatId(tree.seq);
      tree.seq = cueSeq;
      const cueNode: BeatNode = {
        beat_id: cueId,
        parent_id: tree.head_id,
        branch_name: tree.current_branch_name,
        speaker_id: "WORLD",
        speaker_name: "WORLD",
        impulse_type: "WORLD_BEAT",
        private_subtext: null,
        tactic: null,
        resolved_action: cueRes.resolved_action,
        dialogue: null,
        interrupted_dialogue_override: null,
        ambient_event: cueRes.ambient_event ?? cueRes.resolved_action,
        world_state: applyStatePatches(committedBeat.world_state, cueRes.state_patches),
        consumed_whisper: null,
        created_at: new Date().toISOString(),
      };
      tree.nodes[cueId] = cueNode;
      tree.head_id = cueId;
    } else if (
      directorDecision.command === "REWIND_TO" &&
      rewindsLeft > 0 &&
      directorDecision.rewind_to_beat_id &&
      tree.nodes[directorDecision.rewind_to_beat_id]
    ) {
      tree.take_counter += 1;
      tree.current_branch_name = `take_${tree.take_counter}`;
      tree.head_id = directorDecision.rewind_to_beat_id;
      tree.rewinds_used += 1;
      if (directorDecision.target_actor && directorDecision.instruction) {
        tree.whispers[directorDecision.target_actor] =
          `[RETAKE NOTE]: ${directorDecision.instruction}`;
      }
      didRewind = true;
    }
  }

  committedBeat.director_decision = directorDecision;
  tree.nodes[committedBeat.beat_id] = committedBeat;

  return {
    tree,
    committed_beat: committedBeat,
    pulse,
    director_decision: directorDecision,
    did_rewind: didRewind,
    did_cut: didCut,
    system_one_saved_director: systemOneSavedDirector,
    system_one_saved_world: systemOneSavedWorld,
  };
}

/**
 * 5. PLAYWRIGHT / SCRIBE PASS (Causal <editorial_plan> + <fountain> tags!)
 */
export async function compilePlaywrightScript(
  packet: CanovaccioPacket,
  tree: TakeTreeState,
  includeAnchors: boolean
): Promise<PlaywrightOutput> {
  const ai = getInteractionsAi();
  const branch = getBranch(tree);
  const heading = composeSceneHeading(packet);

  const systemInstruction = `You are an acclaimed Screenwriter and Dramaturg compiling a raw improvisation rehearsal log into a finished ${packet.format_mode} scene (Fountain format).

[YOUR MANDATE]
You are an EDITOR and VISUAL TRANSLATOR, not a plot inventor.
- STRICT FIDELITY: Preserve the exact causal chain, character decisions, revelations, and ending polarity of the rehearsal log. Do NOT invent new plot events, new props, or soften the ending.
- SUBTEXT INTO BEHAVIOR: You see each character's [Subtext] and [Tactic]. NEVER turn subtext into spoken dialogue. Translate it into what a camera/audience can see or hear: sudden stillness, looking away, handling a prop, a (beat) pause, or cutting a sentence short.
- PRUNE BLOAT: Delete filler physical actions ("looks at him", "nods", "sighs"). Keep physical action ONLY when it carries tension, shifts blocking, or contradicts words.
- ENTER LATE, LEAVE EARLY: Condense lukewarm warm-up lines. Cut sharply on the final dramatic button.
- NO CAMERA DIRECTIONS: Do not write "CLOSE UP ON", "PAN TO", or "WE SEE".

[FOUNTAIN SYNTAX RULES]
- Scene heading in ALL CAPS on the first line: ${heading}
- Character cue in ALL CAPS on its own line, blank line before it.
- Parentheticals sparingly, lowercase in parentheses: (beat), (quietly).
- Interrupted speech ends with an em-dash —.
- Action lines in present tense, max 2-3 lines per paragraph.
- ${
    includeAnchors
      ? "Place a Fountain Note [[beat_xxx]] at the end of key lines/blocks for DAG traceability."
      : "Do NOT include [[beat_xxx]] anchors."
  }

[OUTPUT STRUCTURE]
Output ONLY:
<editorial_plan>
(3-5 crisp bullet points: what opening/filler beats to trim, which subtext becomes silent visual cues, where pacing accelerates)
</editorial_plan>

<fountain>
(the finished Fountain screenplay)
</fountain>`;

  const input = `[SCENE METADATA]
Slugline: ${heading}
Scene Spine: ${packet.spine}
Target Emotional Shift: ${packet.start_polarity} -> ${packet.end_polarity}
Format Mode: ${packet.format_mode}
Include Beat Anchors: ${includeAnchors}

[WINNING REHEARSAL LOG]
${serializeBranchForPlaywright(branch)}`;

  const interaction = await ai.interactions.create({
    model: GEN_MODEL,
    system_instruction: systemInstruction,
    input,
    store: false,
    generation_config: { thinking_level: "low" },
  });

  const text = interaction.output_text ?? "";
  const planMatch = text.match(/<editorial_plan>([\s\S]*?)<\/editorial_plan>/i);
  const fountainMatch = text.match(/<fountain>([\s\S]*?)<\/fountain>/i);

  const editorial_plan = (planMatch?.[1] ?? "").trim();
  const rawFountain = (fountainMatch?.[1] ?? text).trim();
  const fountain_body = stripFountainHeading(rawFountain);
  const fountain_body_clean = stripFountainAnchors(fountain_body);
  const fountain_full = `${heading}\n\n${fountain_body}`;

  return {
    editorial_plan,
    fountain_full,
    fountain_body,
    fountain_body_clean,
    heading,
    branch_head_id: tree.head_id,
    branch_name: tree.current_branch_name,
    generated_at: new Date().toISOString(),
  };
}
