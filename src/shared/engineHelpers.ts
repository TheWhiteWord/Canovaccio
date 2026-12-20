import type {
  BeatNode,
  BeatRevision,
  BridgeOverlapConflictType,
  CanovaccioPacket,
  ContinuityWarning,
  EditMode,
  ProjectedMessage,
  StageStateSnapshot,
  TakeTreeState,
} from "./types.js";

/**
 * Pure deterministic DAG helpers matching 04.Python_Orchestration_loop.md
 */

export function composeSceneHeading(packet: CanovaccioPacket): string {
  const { int_ext, location_name, place, time_of_day } = packet.stage;
  const loc = location_name.toUpperCase().trim();
  const pl = place.trim() ? ` - ${place.toUpperCase().trim()}` : "";
  return `${int_ext} ${loc}${pl} - ${time_of_day || "UNSPECIFIED"}`;
}

export function createInitialTakeTree(packet: CanovaccioPacket): TakeTreeState {
  const positions: Record<string, string> = {};
  for (const actor of packet.actors) {
    positions[actor.id] = actor.initial_position;
  }
  const initialWorld: StageStateSnapshot = {
    positions,
    props: structuredClone(packet.stage.initial_props),
    atmosphere: packet.stage.atmosphere,
  };

  const root: BeatNode = {
    beat_id: "beat_000",
    parent_id: null,
    branch_name: "take_1",
    speaker_id: "WORLD",
    speaker_name: "WORLD",
    impulse_type: "START",
    private_subtext: null,
    tactic: null,
    resolved_action: null,
    dialogue: null,
    interrupted_dialogue_override: null,
    ambient_event: packet.opening_description,
    world_state: initialWorld,
    consumed_whisper: null,
    created_at: new Date().toISOString(),
  };

  return {
    nodes: { [root.beat_id]: root },
    head_id: root.beat_id,
    take_counter: 1,
    seq: 0,
    current_branch_name: "take_1",
    whispers: {},
    rewinds_used: 0,
    completed_beats: [],
    status: "idle",
  };
}

export function nextBeatId(seq: number): { seq: number; beat_id: string } {
  const next = seq + 1;
  return { seq: next, beat_id: `beat_${String(next).padStart(3, "0")}` };
}

export function getBranch(tree: TakeTreeState, leafId?: string): BeatNode[] {
  const chain: BeatNode[] = [];
  let curr: string | null = leafId ?? tree.head_id;
  const visited = new Set<string>();
  while (curr && !visited.has(curr)) {
    visited.add(curr);
    const node: BeatNode | undefined = tree.nodes[curr];
    if (!node) break;
    chain.push(node);
    curr = node.parent_id;
  }
  chain.reverse();
  return chain;
}

export function getAllBranches(tree: TakeTreeState): Array<{
  branch_name: string;
  leaf_id: string;
  length: number;
  max_tension: number;
  avg_tension: number;
  has_cut: boolean;
  beats: BeatNode[];
}> {
  const parentIds = new Set<string>();
  for (const node of Object.values(tree.nodes)) {
    if (node.parent_id) parentIds.add(node.parent_id);
  }
  const leaves = Object.values(tree.nodes).filter(
    (n) => !parentIds.has(n.beat_id) || n.beat_id === tree.head_id
  );
  // Deduplicate by leaf_id
  const uniqueLeaves = Array.from(new Map(leaves.map((l) => [l.beat_id, l])).values());

  return uniqueLeaves
    .map((leaf) => {
      const beats = getBranch(tree, leaf.beat_id);
      const tensions = beats
        .map((b) => b.pulse?.tension.score)
        .filter((v): v is number => typeof v === "number");
      const max_tension = tensions.length ? Math.max(...tensions) : 0;
      const avg_tension = tensions.length
        ? tensions.reduce((a, b) => a + b, 0) / tensions.length
        : 0;
      return {
        branch_name: leaf.branch_name,
        leaf_id: leaf.beat_id,
        length: beats.length,
        max_tension,
        avg_tension,
        has_cut: beats.some((b) => b.director_decision?.command === "CUT"),
        beats,
      };
    })
    .sort((a, b) => a.branch_name.localeCompare(b.branch_name));
}

export function getEffectiveDialogue(branch: BeatNode[], index: number): string | null {
  const node = branch[index];
  if (!node?.dialogue) return null;
  const next = branch[index + 1];
  if (next?.impulse_type === "INTERRUPT" && next.interrupted_dialogue_override) {
    return next.interrupted_dialogue_override;
  }
  return node.dialogue;
}

export function computeInterruptCut(dialogue: string, cutRatio = 0.62): string {
  const words = dialogue.trim().split(/\s+/);
  if (words.length <= 4) {
    return dialogue.replace(/[,.;!?—]+$/, "") + "—";
  }
  const ratio = Number.isFinite(cutRatio) ? Math.min(0.9, Math.max(0.25, cutRatio)) : 0.62;
  const cutIdx = Math.max(3, Math.floor(words.length * ratio));
  return words.slice(0, cutIdx).join(" ").replace(/[,.;!?—]+$/, "") + "—";
}

/**
 * Walks backward along the active take branch to find the most recent
 * non-empty Director rhythm_note so rewinds and forks automatically restore it.
 */
export function getActiveRhythmNote(branch: BeatNode[]): string | null {
  for (let i = branch.length - 1; i >= 0; i--) {
    const note = branch[i]?.director_decision?.rhythm_note?.trim();
    if (note) return note;
  }
  return null;
}

/**
 * Slices a branch into locked prefix, selected range, and locked tail.
 */
export function sliceBranchSegments(
  branch: BeatNode[],
  startBeatId: string,
  endBeatId: string
): { prefix: BeatNode[]; section: BeatNode[]; tail: BeatNode[] } {
  const startIdx = branch.findIndex((b) => b.beat_id === startBeatId);
  const endIdx = branch.findIndex((b) => b.beat_id === endBeatId);
  if (startIdx < 1 || endIdx < startIdx) {
    throw new Error(`Invalid section range: ${startBeatId} -> ${endBeatId}`);
  }
  return {
    prefix: branch.slice(0, startIdx),
    section: branch.slice(startIdx, endIdx + 1),
    tail: branch.slice(endIdx + 1),
  };
}

/**
 * Captures a prior beat state snapshot before an in-place or forked refinement.
 */
export function createBeatRevisionSnapshot(
  beat: BeatNode,
  instruction: string
): BeatRevision {
  return {
    dialogue: beat.dialogue,
    resolved_action: beat.resolved_action,
    ambient_event: beat.ambient_event,
    private_subtext: beat.private_subtext,
    tactic: beat.tactic,
    instruction,
    revised_at: new Date().toISOString(),
  };
}

/**
 * Maps each BeatNode.beat_id along a branch to its 1-based dramatic beat number
 * (START / opening is 0). Retaken/extended/shortened branches automatically number
 * sequentially from the preceding beat and shift locked tail beats accordingly.
 */
export function getBeatDisplayNumberMap(branch: BeatNode[]): Record<string, number> {
  const map: Record<string, number> = {};
  let num = 0;
  for (const node of branch) {
    if (node.impulse_type === "START") {
      map[node.beat_id] = 0;
    } else {
      num += 1;
      map[node.beat_id] = num;
    }
  }
  return map;
}

/**
 * Builds a lookup covering all nodes in a TakeTreeState by assigning each node
 * its ordinal position along its own ancestor chain.
 */
export function getAllNodeDisplayNumberMap(tree: TakeTreeState): Record<string, number> {
  const map: Record<string, number> = {};
  const compute = (id: string, visiting: Set<string>): number => {
    if (id in map) return map[id];
    if (visiting.has(id)) return 0;
    const node = tree.nodes[id];
    if (!node || node.impulse_type === "START" || !node.parent_id) {
      map[id] = 0;
      return 0;
    }
    visiting.add(id);
    const parentNum = compute(node.parent_id, visiting);
    visiting.delete(id);
    const num = parentNum + 1;
    map[id] = num;
    return num;
  };
  for (const id of Object.keys(tree.nodes)) {
    compute(id, new Set());
  }
  return map;
}

export function formatBeatNumber(beatId: string | null | undefined, numMap: Record<string, number>): string {
  if (!beatId) return "";
  const num = numMap[beatId];
  if (num === undefined) return beatId;
  if (num === 0) return "Opening";
  return `Beat ${num}`;
}

export function formatShortBeatNumber(beatId: string | null | undefined, numMap: Record<string, number>): string {
  if (!beatId) return "";
  const num = numMap[beatId];
  if (num === undefined) return beatId;
  if (num === 0) return "Open";
  return `#${num}`;
}

/** Replaces raw internal IDs like `beat_014` inside user-facing prose with `#6` / `Opening`. */
export function humanizeBeatRefs(text: string, numMap: Record<string, number>): string {
  return text.replace(/\bbeat_\d+\b/g, (id) => {
    const num = numMap[id];
    if (num === undefined) return id;
    return num === 0 ? "Opening" : `Beat ${num}`;
  });
}

/**
 * Attaches locked tail beats downstream of `anchorBeatId` either by cloning
 * them onto a new branch (`fork`) or re-linking parent_id (`in_place`).
 * Never mutates the locked tail's dialogue, subtext, tactic, or actions.
 * Preserves `original_beat_number` so shifted tail beats show `(was #X)`.
 */
export function spliceLockedTail(
  tree: TakeTreeState,
  tailBeats: BeatNode[],
  anchorBeatId: string,
  branchName: string,
  mode: EditMode
): { tailIds: string[]; finalHeadId: string } {
  if (tailBeats.length === 0) {
    return { tailIds: [], finalHeadId: anchorBeatId };
  }
  const priorNumMap = getAllNodeDisplayNumberMap(tree);

  if (mode === "in_place") {
    const tailIds: string[] = [];
    tailBeats.forEach((orig, i) => {
      const node = tree.nodes[orig.beat_id];
      if (!node) return;
      const origNum = node.original_beat_number ?? priorNumMap[node.beat_id];
      tree.nodes[node.beat_id] = {
        ...node,
        parent_id: i === 0 ? anchorBeatId : node.parent_id,
        is_locked_tail_copy: true,
        original_beat_number: origNum && origNum > 0 ? origNum : undefined,
      };
      tailIds.push(node.beat_id);
    });
    return { tailIds, finalHeadId: tailIds[tailIds.length - 1] ?? anchorBeatId };
  }

  let prevId = anchorBeatId;
  const tailIds: string[] = [];
  for (const orig of tailBeats) {
    const { seq, beat_id } = nextBeatId(tree.seq);
    tree.seq = seq;
    const origNum = orig.original_beat_number ?? priorNumMap[orig.beat_id];
    const cloned: BeatNode = {
      ...structuredClone(orig),
      beat_id,
      parent_id: prevId,
      branch_name: branchName,
      continuity_warnings: [],
      is_locked_tail_copy: true,
      original_beat_number: origNum && origNum > 0 ? origNum : undefined,
    };
    tree.nodes[beat_id] = cloned;
    tailIds.push(beat_id);
    prevId = beat_id;
  }
  return { tailIds, finalHeadId: prevId };
}

/**
 * Immutable static Actor System Prompt (per 02.Schemas_Prompts.md).
 * Injects ONLY this actor's OWN relationship perspectives (never the other side's secret/feeling!).
 */
export function buildActorSystemPrompt(packet: CanovaccioPacket, actorId: string): string {
  const actor = packet.actors.find((a) => a.id === actorId);
  if (!actor) throw new Error(`Unknown actor: ${actorId}`);

  const ownRelationships = packet.relationships
    .filter((r) => r.characters.includes(actorId))
    .map((r) => {
      const otherId = r.characters.find((c) => c !== actorId) ?? "";
      const otherActor = packet.actors.find((a) => a.id === otherId);
      const ownView = r.perspectives[actorId];
      if (!ownView) return null;
      return `- Toward ${otherActor?.name ?? otherId} (${ownView.label}): ${ownView.feeling} [type: ${ownView.type}, bond strength: ${ownView.strength.toFixed(1)}, keep secret from them: ${ownView.secret ? "YES" : "NO"}]`;
    })
    .filter(Boolean)
    .join("\n");

  const knowledgeList = actor.knowledge.length
    ? actor.knowledge.map((k) => `  - ${k}`).join("\n")
    : "  - (No extra private facts listed.)";

  return `You are an improvisation actor inhabiting the role of ${actor.name}. Stay completely inside your character's perspective.

[CHARACTER TRUTH]
- Identity & Voice: ${actor.voice_profile}
- Super-Objective: ${actor.super_objective}
- Scene Objective: ${actor.scene_objective}
- Entry State: ${actor.entry_state}
- Hidden Secret (NEVER state this directly unless broken): ${actor.hidden_secret}
- Friction Level: ${actor.friction}/10 (Do NOT apologize, forgive, or compromise easily.)
- Tactic Ladder: ${actor.tactic_ladder.join(" -> ")}
- Private Knowledge:
${knowledgeList}
${ownRelationships ? `\n[YOUR PRIVATE VIEW OF OTHERS]\n${ownRelationships}` : ""}

[STAGE BOUNDARIES]
- Zones available: ${packet.stage.zones.join(", ")}
- World rules: ${packet.stage.world_rules.join(" | ")}

[IMPROV RULES]
1. SUBTEXT FIRST: Never say exactly what you are thinking. Let your physical action carry what your words hide.
2. ACTIONS CAN ANSWER: Sometimes a gesture, stillness, look away, or continuing a task says more than words. Actions can be small, subtle, passive, reactive, or reflective — not every beat needs bold blocking.
3. NO ECHOING: Never repeat the other character's key words back at them ("You're lying" / "I'm not lying"). Pivot, attack, deflect, or stay silent.
4. PHYSICAL GROUNDING: Interact only with props/zones listed in the Stage State. Do not invent doors, weapons, or flashbacks.
5. ECONOMICAL SPEECH OR SILENCE: Film/stage dialogue is short (max 1-2 sentences) — or null when silence, hesitation, or a quiet reaction is stronger.
6. Output ONLY valid JSON with keys in this exact order: private_subtext, tactic, physical_action, dialogue.`;
}

/**
 * Strict Anti-Mind-Reading Projection Layer (per 04.Python_Orchestration_loop.md).
 * Strips other actors' private_subtext, tactic, and whispers so mind-reading is structurally impossible.
 */
export function buildActorMessages(
  packet: CanovaccioPacket,
  actorId: string,
  branch: BeatNode[],
  impulseType: string,
  pendingWhisper: string | null
): ProjectedMessage[] {
  const actor = packet.actors.find((a) => a.id === actorId);
  const actorName = actor?.name ?? actorId;
  const messages: ProjectedMessage[] = [
    { role: "system", content: buildActorSystemPrompt(packet, actorId) },
  ];

  let pendingPublicEvents: string[] = [];

  for (let i = 0; i < branch.length; i++) {
    const node = branch[i];
    if (node.speaker_id === actorId) {
      if (pendingPublicEvents.length > 0) {
        let promptText = pendingPublicEvents.join("\n");
        if (node.consumed_whisper) {
          promptText += `\n\n[DIRECTOR WHISPER TO YOU ONLY]: ${node.consumed_whisper}`;
        }
        messages.push({ role: "user", content: promptText });
        pendingPublicEvents = [];
      } else if (messages[messages.length - 1]?.role === "assistant") {
        // Keep strict user/assistant alternation across consecutive same-actor beats
        let cont = "[The moment holds — you still have the floor.]";
        if (node.consumed_whisper) {
          cont += `\n\n[DIRECTOR WHISPER TO YOU ONLY]: ${node.consumed_whisper}`;
        }
        messages.push({ role: "user", content: cont });
      }
      const effectiveDialogue = getEffectiveDialogue(branch, i);
      messages.push({
        role: "assistant",
        content: JSON.stringify({
          private_subtext: node.private_subtext,
          tactic: node.tactic,
          physical_action: node.resolved_action,
          dialogue: effectiveDialogue,
        }),
      });
    } else {
      // Strip private_subtext, tactic, and whispers for every other actor!
      if (node.speaker_id === "WORLD") {
        pendingPublicEvents.push(
          `[${node.beat_id}] WORLD: ${node.ambient_event ?? node.resolved_action ?? ""}`
        );
      } else {
        const effectiveDialogue = getEffectiveDialogue(branch, i);
        const line = `[${node.beat_id}] ${node.speaker_name}: (Action: ${node.resolved_action ?? "stays still"}) ${
          effectiveDialogue ? `"${effectiveDialogue}"` : "[Remains silent]"
        }`;
        pendingPublicEvents.push(line);
      }
    }
  }

  const latestState = branch[branch.length - 1]?.world_state;
  const tailParts: string[] = [];
  if (pendingPublicEvents.length > 0) {
    tailParts.push(pendingPublicEvents.join("\n"));
  }
  if (latestState) {
    tailParts.push(`\n[CURRENT STAGE STATE]: ${JSON.stringify(latestState)}`);
  }
  if (pendingWhisper) {
    tailParts.push(`[DIRECTOR WHISPER TO YOU ONLY]: ${pendingWhisper}`);
  }
  const impulseGuidance =
    impulseType === "SILENT_ACTION"
      ? " (Output dialogue as null — pure non-verbal beat: subtle, passive, reactive, reflective, hesitant, or tense stillness.)"
      : impulseType === "INTERRUPT"
        ? " (Cut off the previous speaker mid-thought with sharp urgency!)"
        : " (Spoken line optional — you may still output dialogue as null if a quiet reaction, pause, or physical action answers more strongly than words.)";
  tailParts.push(
    `[YOUR IMPULSE TYPE]: ${impulseType}${impulseGuidance}\nRespond in character as ${actorName}.`
  );

  messages.push({ role: "user", content: tailParts.join("\n") });
  return messages;
}

/**
 * Owner-targeted refinement messages preserving strict blindness (no other
 * actors' private subtext or locked tail spoilers leak into the actor's view).
 */
export function buildRefinementMessages(
  packet: CanovaccioPacket,
  actorId: string,
  prefixBranch: BeatNode[],
  targetBeat: BeatNode,
  instruction: string,
  preserveElements?: string[]
): ProjectedMessage[] {
  const actor = packet.actors.find((a) => a.id === actorId);
  const actorName = actor?.name ?? actorId;
  const base = buildActorMessages(
    packet,
    actorId,
    prefixBranch,
    targetBeat.impulse_type === "START" ? "SPEAK" : targetBeat.impulse_type,
    null
  );
  const currentDraft = JSON.stringify({
    private_subtext: targetBeat.private_subtext,
    tactic: targetBeat.tactic,
    physical_action: targetBeat.resolved_action,
    dialogue: targetBeat.dialogue,
  });
  const priorNotes = (targetBeat.revision_history ?? [])
    .slice(-3)
    .map((r, i) => `  ${i + 1}. "${r.instruction}"`)
    .join("\n");
  const cleanAnchors = (preserveElements ?? [])
    .map((item) => item.trim())
    .filter(Boolean);
  const maintainBlock =
    cleanAnchors.length > 0
      ? `\n[MUST MAINTAIN — KEEP THESE PROPS, STATES, AND FOCUS PRESENT]\n${cleanAnchors
          .map((item) => `  - ${item}`)
          .join("\n")}\nDo NOT drop, swap, or contradict any item above while revising this beat.`
      : "";

  const refinementNote = [
    `[REFINEMENT REQUEST — KEEP THIS SAME TURN AS ${actorName}]`,
    `You already delivered this beat:`,
    currentDraft,
    priorNotes ? `\n[EARLIER NOTES ON THIS BEAT]\n${priorNotes}` : "",
    maintainBlock,
    `\n[CHANGE — DIRECTOR REFINEMENT NOTE TO YOU ONLY]: ${instruction}`,
    `Revise ONLY this same beat (do NOT skip ahead or react to future turns). Keep your character truth, impulse type (${targetBeat.impulse_type}), and stage continuity.`,
    targetBeat.impulse_type === "SILENT_ACTION"
      ? "Output dialogue as null."
      : "Output dialogue as a short spoken line or null if silence answers stronger.",
  ]
    .filter(Boolean)
    .join("\n");

  const last = base[base.length - 1];
  if (last && last.role === "user") {
    base[base.length - 1] = {
      role: "user",
      content: `${last.content}\n\n${refinementNote}`,
    };
  } else {
    base.push({ role: "user", content: refinementNote });
  }
  return base;
}

export function serializeBranchForDirector(branch: BeatNode[]): string {
  return branch
    .map((node, idx) => {
      if (node.speaker_id === "WORLD") {
        return `[${node.beat_id}] WORLD (${node.impulse_type}): ${node.ambient_event ?? node.resolved_action ?? ""}`;
      }
      const eff = getEffectiveDialogue(branch, idx);
      return `[${node.beat_id}] ${node.speaker_name} (${node.impulse_type}):\n  Subtext: "${node.private_subtext ?? ""}"\n  Tactic: ${node.tactic ?? "UNKNOWN"}\n  Action: ${node.resolved_action ?? ""}\n  Dialogue: ${eff ? `"${eff}"` : "null (SILENT_ACTION)"}${
        node.consumed_whisper ? `\n  [Prior Whisper]: ${node.consumed_whisper}` : ""
      }`;
    })
    .join("\n\n");
}

export function serializeBranchForPlaywright(branch: BeatNode[]): string {
  return branch
    .map((node, idx) => {
      if (node.speaker_id === "WORLD") {
        return `[${node.beat_id}] WORLD_${node.impulse_type}: ${node.ambient_event ?? node.resolved_action ?? ""}`;
      }
      const eff = getEffectiveDialogue(branch, idx);
      return `[${node.beat_id}] ${node.speaker_name.toUpperCase()}${
        node.impulse_type === "INTERRUPT" ? " (INTERRUPTING)" : ""
      }\n  Subtext: "${node.private_subtext ?? ""}"\n  Tactic: ${node.tactic ?? ""}\n  Action: ${node.resolved_action ?? ""}\n  Dialogue: ${eff ? `"${eff}"` : "null (SILENT_ACTION)"}`;
    })
    .join("\n\n");
}

/**
 * Generates White Words-compatible `story_draft` ops per 06.WhiteWords_Integration.md §4.3
 */
export function buildWhiteWordsDraftOps(
  packet: CanovaccioPacket,
  tree: TakeTreeState,
  fountainBody: string
): {
  schema_version: "white_words.story_draft.v1";
  scene_id: string;
  take_branch: string;
  ops: Array<Record<string, unknown>>;
} {
  const branch = getBranch(tree);
  const nonStart = branch.filter((b) => b.impulse_type !== "START");
  const executedBeats = nonStart.map((b, i) => {
    const next = nonStart[i + 1];
    return {
      action: {
        by: b.speaker_id.toLowerCase(),
        surface: [b.resolved_action, getEffectiveDialogue(nonStart, i)]
          .filter(Boolean)
          .join(" ")
          .trim() || b.ambient_event || "",
        subtext: b.private_subtext ?? "",
      },
      reaction: next
        ? {
            by: next.speaker_id.toLowerCase(),
            surface: next.dialogue ?? next.resolved_action ?? next.ambient_event ?? "",
            subtext: next.private_subtext ?? "",
          }
        : null,
      gap: b.director_decision?.diagnosis ?? b.pulse?.trigger_reason ?? "",
    };
  });

  // Compute end-of-scene state diff vs initial state
  const lastWorld = branch[branch.length - 1]?.world_state;
  const changes: Array<{ entity: string; change: string }> = [];
  if (lastWorld) {
    for (const [actorId, pos] of Object.entries(lastWorld.positions)) {
      const initialActor = packet.actors.find((a) => a.id === actorId);
      if (initialActor && initialActor.initial_position !== pos) {
        changes.push({
          entity: actorId,
          change: `moved from ${initialActor.initial_position} to ${pos}`,
        });
      }
    }
    for (const [propName, propVal] of Object.entries(lastWorld.props)) {
      const initProp = packet.stage.initial_props[propName];
      if (!initProp || initProp.location !== propVal.location || initProp.state !== propVal.state) {
        changes.push({
          entity: `${packet.stage.location_slug}:${propName}`,
          change: `${propName} is now ${propVal.state} at ${propVal.location}`,
        });
      }
    }
  }

  const lastDirector = [...branch]
    .reverse()
    .find((b) => b.director_decision?.diagnosis)?.director_decision;

  const ops: Array<Record<string, unknown>> = [
    {
      op: "edit",
      entity_type: "scene",
      entity_id: packet.scene_slug,
      section: "Content",
      data: {
        body: fountainBody.trim(),
        note: "Heading-free Fountain body with [[beat_id]] traceability anchors (strip before final PDF export).",
      },
    },
    {
      op: "edit",
      entity_type: "scene_beats",
      entity_id: `${packet.scene_slug}-beats`,
      data: {
        scene: packet.scene_slug,
        driver: nonStart.find((b) => b.speaker_id !== "WORLD")?.speaker_id ?? packet.actors[0]?.id ?? "",
        scene_objective: packet.spine,
        turning_point:
          lastDirector?.diagnosis ??
          `Rehearsed branch ${tree.current_branch_name} (${nonStart.length} beats)`,
        changes,
        beats: executedBeats,
      },
    },
    {
      op: "edit",
      entity_type: "scene",
      entity_id: packet.scene_slug,
      data: {
        status: tree.status === "cut" ? "written" : "drafted",
        ...(packet.value_turn
          ? {
              value_turns: [
                {
                  plot: packet.value_turn.plot ?? "main",
                  value: packet.value_turn.value,
                  from: packet.value_turn.from,
                  to: packet.value_turn.to,
                },
              ],
            }
          : {}),
      },
    },
  ];

  // Propose relationship perspective review ops when relationships exist
  if (packet.relationships.length > 0 && lastDirector) {
    ops.push({
      op: "review_hint",
      entity_type: "relationship",
      entity_id: packet.relationships[0].id,
      data: {
        note: "Confirm whether strength/feeling/secret drifted during rehearsal before committing.",
        current_perspectives: packet.relationships[0].perspectives,
      },
    });
  }

  return {
    schema_version: "white_words.story_draft.v1",
    scene_id: packet.scene_slug,
    take_branch: tree.current_branch_name,
    ops,
  };
}

export function stripFountainAnchors(text: string): string {
  return text.replace(/[ \t]*\[\[beat_\d+\]\]/g, "").replace(/[ \t]+\n/g, "\n");
}

export function stripFountainHeading(text: string): string {
  const lines = text.trimStart().split(/\r?\n/);
  if (lines.length === 0) return text;
  const first = lines[0].trim();
  if (/^(INT\.|EXT\.|INT\.\/EXT\.|INT\/EXT|EST\.|I\/E|\.)/.test(first)) {
    lines.shift();
    while (lines.length > 0 && lines[0].trim() === "") {
      lines.shift();
    }
  }
  return lines.join("\n").trim();
}

const BRIDGE_STOPWORDS = new Set([
  "the", "and", "for", "that", "this", "with", "from", "have", "has", "had",
  "was", "were", "are", "but", "not", "you", "your", "her", "his", "she", "him",
  "they", "them", "their", "our", "out", "into", "over", "back", "down", "just",
  "about", "what", "when", "where", "who", "why", "how", "will", "would", "can",
  "could", "should", "then", "than", "also", "very", "too", "off", "one", "all",
  "more", "some", "there", "here", "been", "being", "like", "dont", "cant",
]);

function normalizeText(text: string | null | undefined): string {
  return (text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function contentTokens(text: string | null | undefined): Set<string> {
  const tokens = normalizeText(text)
    .split(" ")
    .filter((w) => w.length >= 3 && !BRIDGE_STOPWORDS.has(w));
  return new Set(tokens);
}

function tokenOverlapRatio(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const w of a) {
    if (b.has(w)) shared += 1;
  }
  return shared / Math.min(a.size, b.size);
}

/**
 * Deterministic pre-check flagging obvious lexical/action duplication between
 * a candidate bridge beat and the first locked tail beat it must hand off to.
 */
export function detectBridgeLexicalOverlap(
  candidate: Pick<BeatNode, "speaker_id" | "dialogue" | "resolved_action" | "ambient_event">,
  firstTail: Pick<BeatNode, "speaker_id" | "dialogue" | "resolved_action" | "ambient_event">
): { conflict_type: BridgeOverlapConflictType; detail: string } | null {
  const candDiagNorm = normalizeText(candidate.dialogue);
  const tailDiagNorm = normalizeText(firstTail.dialogue);
  const candDiagToks = contentTokens(candidate.dialogue);
  const tailDiagToks = contentTokens(firstTail.dialogue);

  if (candDiagNorm && tailDiagNorm) {
    const minLen = Math.min(candDiagNorm.length, tailDiagNorm.length);
    const isSub =
      minLen >= 16 && (candDiagNorm.includes(tailDiagNorm) || tailDiagNorm.includes(candDiagNorm));
    const ratio = tokenOverlapRatio(candDiagToks, tailDiagToks);
    const sameSpeaker =
      candidate.speaker_id !== "WORLD" && candidate.speaker_id === firstTail.speaker_id;

    if (isSub || (candDiagToks.size >= 3 && tailDiagToks.size >= 3 && ratio >= 0.55)) {
      return {
        conflict_type: sameSpeaker ? "same_speaker_redundant" : "dialogue_echo",
        detail: "Bridge dialogue closely repeats or mirrors the first locked tail line instead of setting it up.",
      };
    }
    if (sameSpeaker && candDiagToks.size >= 2 && tailDiagToks.size >= 2 && ratio >= 0.4) {
      return {
        conflict_type: "same_speaker_redundant",
        detail: "Same speaker delivers overlapping dialogue in both the bridge beat and the first locked tail beat.",
      };
    }
  }

  const candActRaw = candidate.resolved_action ?? candidate.ambient_event;
  const tailActRaw = firstTail.resolved_action ?? firstTail.ambient_event;
  const candActNorm = normalizeText(candActRaw);
  const tailActNorm = normalizeText(tailActRaw);
  const candActToks = contentTokens(candActRaw);
  const tailActToks = contentTokens(tailActRaw);

  if (candActNorm && tailActNorm) {
    const minLen = Math.min(candActNorm.length, tailActNorm.length);
    const isSub =
      minLen >= 18 && (candActNorm.includes(tailActNorm) || tailActNorm.includes(candActNorm));
    const ratio = tokenOverlapRatio(candActToks, tailActToks);
    if (isSub || (candActToks.size >= 3 && tailActToks.size >= 3 && ratio >= 0.62)) {
      return {
        conflict_type: "action_duplicate",
        detail: "Bridge physical action duplicates the action already performed in the first locked tail beat.",
      };
    }
  }

  return null;
}

/**
 * Deterministically walks every downstream locked tail beat comparing assumed
 * actor positions and prop states against the updated upstream world state.
 * Stops warning for an actor or prop once a later tail beat explicitly updates it.
 */
export function detectTailStateMismatches(
  upstreamBeat: BeatNode,
  priorUpstreamState: StageStateSnapshot | null | undefined,
  tailBeats: BeatNode[],
  numMap?: Record<string, number>
): Array<{ beat_id: string; warning: ContinuityWarning }> {
  if (tailBeats.length === 0) return [];
  const labelFor = (beatId: string) =>
    numMap ? formatBeatNumber(beatId, numMap) : beatId;
  const upstreamLabel = labelFor(upstreamBeat.beat_id);
  const upState = upstreamBeat.world_state;

  const driftedPositions = new Map<string, { expected: string; assumed: string }>();
  if (priorUpstreamState) {
    for (const [actorId, newPos] of Object.entries(upState.positions)) {
      const oldPos = priorUpstreamState.positions[actorId];
      if (oldPos && oldPos !== newPos) {
        driftedPositions.set(actorId, { expected: newPos, assumed: oldPos });
      }
    }
  }

  const driftedProps = new Map<
    string,
    { expectedLoc: string; expectedState: string; assumedLoc: string; assumedState: string }
  >();
  for (const [propName, newVal] of Object.entries(upState.props)) {
    const oldVal = priorUpstreamState?.props[propName] ?? tailBeats[0].world_state.props[propName];
    if (oldVal && (oldVal.location !== newVal.location || oldVal.state !== newVal.state)) {
      driftedProps.set(propName, {
        expectedLoc: newVal.location,
        expectedState: newVal.state,
        assumedLoc: oldVal.location,
        assumedState: oldVal.state,
      });
    }
  }

  const findings: Array<{ beat_id: string; warning: ContinuityWarning }> = [];

  for (const tb of tailBeats) {
    for (const [actorId, drift] of Array.from(driftedPositions.entries())) {
      const tbPos = tb.world_state.positions[actorId];
      if (!tbPos || tbPos === drift.expected) {
        driftedPositions.delete(actorId);
        continue;
      }
      if (tbPos === drift.assumed) {
        findings.push({
          beat_id: tb.beat_id,
          warning: {
            category: "position",
            severity: "warning",
            detail: `${actorId} is now at "${drift.expected}" after ${upstreamLabel}, while ${labelFor(tb.beat_id)} assumes "${drift.assumed}".`,
            source_beat_id: upstreamBeat.beat_id,
          },
        });
      } else {
        // Tail beat explicitly moved this actor to a new zone — stop propagating drift
        driftedPositions.delete(actorId);
      }
    }

    for (const [propName, drift] of Array.from(driftedProps.entries())) {
      const tbProp = tb.world_state.props[propName];
      if (!tbProp) continue;
      if (tbProp.location === drift.expectedLoc && tbProp.state === drift.expectedState) {
        driftedProps.delete(propName);
        continue;
      }
      if (tbProp.location === drift.assumedLoc && tbProp.state === drift.assumedState) {
        findings.push({
          beat_id: tb.beat_id,
          warning: {
            category: "prop",
            severity: "warning",
            detail: `Prop "${propName}" is now (${drift.expectedLoc}, ${drift.expectedState}) after ${upstreamLabel}, vs (${drift.assumedLoc}, ${drift.assumedState}) in ${labelFor(tb.beat_id)}.`,
            source_beat_id: upstreamBeat.beat_id,
          },
        });
      } else {
        driftedProps.delete(propName);
      }
    }
  }

  return findings;
}
