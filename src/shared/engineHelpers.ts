import type {
  BeatNode,
  CanovaccioPacket,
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

export function computeInterruptCut(dialogue: string): string {
  const words = dialogue.trim().split(/\s+/);
  if (words.length <= 4) {
    return dialogue.replace(/[,.;!?—]+$/, "") + "—";
  }
  const cutIdx = Math.max(3, Math.floor(words.length * 0.62));
  return words.slice(0, cutIdx).join(" ").replace(/[,.;!?—]+$/, "") + "—";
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
2. NO ECHOING: Never repeat the other character's key words back at them ("You're lying" / "I'm not lying"). Pivot, attack, deflect, or stay silent.
3. PHYSICAL GROUNDING: Interact only with props/zones listed in the Stage State. Do not invent doors, weapons, or flashbacks.
4. ECONOMICAL SPEECH: Film/stage dialogue is short. Max 1-2 sentences. Leave room for the other actor to react.
5. Output ONLY valid JSON with keys in this exact order: private_subtext, tactic, physical_action, dialogue.`;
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
  tailParts.push(
    `[YOUR IMPULSE TYPE]: ${impulseType}${
      impulseType === "SILENT_ACTION"
        ? " (Output dialogue as null — pure physical silence!)"
        : ""
    }${
      impulseType === "INTERRUPT"
        ? " (Cut off the previous speaker mid-thought with sharp urgency!)"
        : ""
    }\nRespond in character as ${actorName}.`
  );

  messages.push({ role: "user", content: tailParts.join("\n") });
  return messages;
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
