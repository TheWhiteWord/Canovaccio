import { getDecisionsAi, getInteractionsAi, resolveEndpointUrl } from "./aiClients.js";
import {
  buildActorMessages,
  buildRefinementMessages,
  composeSceneHeading,
  computeInterruptCut,
  createBeatRevisionSnapshot,
  detectBridgeLexicalOverlap,
  detectTailStateMismatches,
  formatBeatNumber,
  getActiveRhythmNote,
  getBeatDisplayNumberMap,
  getBranch,
  getEffectiveDialogue,
  humanizeBeatRefs,
  nextBeatId,
  serializeBranchForDirector,
  serializeBranchForPlaywright,
  sliceBranchSegments,
  spliceLockedTail,
  stripFountainAnchors,
  stripFountainHeading,
} from "../src/shared/engineHelpers.js";
import {
  clampEngineSettings,
  detectEcho,
  resolveActorConfig,
  resolveEffectiveArbiter,
  resolveRoleConfig,
} from "../src/shared/settings.js";
import type {
  BeatNode,
  BridgeBeatResponse,
  BridgeNote,
  BridgeOverlapConflictType,
  BridgeReadiness,
  BridgeReadinessResponse,
  CanovaccioPacket,
  CheckContinuityResponse,
  ContinuityWarning,
  DirectorDecision,
  EditMode,
  EngineSettings,
  EvaluateSceneResponse,
  ImpulseType,
  LoraOverride,
  ModelParams,
  PhysicsCheckResult,
  PlaywrightOutput,
  ProjectedMessage,
  RefineBeatResponse,
  SceneEvaluation,
  SceneSuggestion,
  SectionRetakeState,
  StageStateSnapshot,
  StepBeatResponse,
  SystemOnePulse,
  TacticType,
  TakeTreeState,
} from "../src/shared/types.js";

const TACTICS: TacticType[] = [
  "DEFLECT",
  "CHARM",
  "PROBE",
  "ACCUSE",
  "INTIMIDATE",
  "WITHDRAW",
  "CONFESS",
];

const ACTOR_GBNF_SPEAK = `root ::= "{" ws
  "\\"private_subtext\\":" ws short-text "," ws
  "\\"tactic\\":" ws tactic-enum "," ws
  "\\"physical_action\\":" ws action-text "," ws
  "\\"dialogue\\":" ws (dialogue-text | "null")
ws "}"

tactic-enum ::= "\\"DEFLECT\\"" | "\\"CHARM\\"" | "\\"PROBE\\"" | "\\"ACCUSE\\"" | "\\"INTIMIDATE\\"" | "\\"WITHDRAW\\"" | "\\"CONFESS\\""
short-text ::= "\\"" safe-char{10,220} "\\""
action-text ::= "\\"" safe-char{5,160} "\\""
dialogue-text ::= "\\"" safe-char{1,240} "\\""
safe-char ::= [^"\\\\\\x00-\\x1F] | "\\\\\\"" | "\\\\\\\\"
ws ::= [ \\t\\n]*
`;

const ACTOR_GBNF_SILENT = ACTOR_GBNF_SPEAK.replace(
  '(dialogue-text | "null")',
  '"null"'
);

const PLAYWRIGHT_GBNF = `root ::= "<editorial_plan>\\n" plan-body "</editorial_plan>\\n\\n<fountain>\\n" script-body "</fountain>"
plan-body ::= ([^<] | "<" [^/])*
script-body ::= ([^<] | "<" [^/])*
`;

function safeParseJson<T>(raw: string | undefined, context: string): T {
  const cleaned = (raw ?? "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  if (!cleaned) {
    throw new Error(`Empty JSON response from ${context}`);
  }
  return JSON.parse(cleaned) as T;
}

function clampProb(n: unknown, fallback = 0.5): number {
  const v = typeof n === "number" ? n : Number(n);
  if (!Number.isFinite(v)) return fallback;
  return Math.min(1, Math.max(0, v));
}

function normalizeProbMap(
  raw: Record<string, unknown> | undefined,
  keys: string[],
  winner: string
): Record<string, number> {
  const map: Record<string, number> = {};
  let sum = 0;
  for (const k of keys) {
    const val = raw && k in raw ? clampProb(raw[k], 0) : 0;
    map[k] = val;
    sum += val;
  }
  if (sum <= 0) {
    for (const k of keys) {
      map[k] = k === winner ? 0.8 : 0.2 / Math.max(1, keys.length - 1);
    }
    return map;
  }
  for (const k of keys) {
    map[k] = Number((map[k] / sum).toFixed(4));
  }
  return map;
}

function requireBaseUrl(envVar: string, overrideUrl?: string): string {
  const resolved = resolveEndpointUrl(envVar, overrideUrl);
  if (resolved.error) {
    throw Object.assign(new Error(resolved.error), { statusCode: 400 });
  }
  if (!resolved.url) {
    throw Object.assign(
      new Error(`No URL registered for ${envVar}. Enter it in Settings or set ${envVar} on the server.`),
      { statusCode: 400 }
    );
  }
  return resolved.url;
}

function buildChatCompletionsUrl(baseUrl: string): string {
  return baseUrl.endsWith("/v1")
    ? `${baseUrl}/chat/completions`
    : `${baseUrl.replace(/\/v1$/i, "")}/v1/chat/completions`;
}

async function callLlamaChat(args: {
  model: string;
  params: ModelParams;
  messages: ProjectedMessage[];
  settings: EngineSettings;
  slotId: number;
  jsonSchema?: Record<string, unknown>;
  grammar?: string;
  lora?: LoraOverride | null;
  maxTokens?: number;
}): Promise<string> {
  const baseUrl = requireBaseUrl("LLAMA_BASE_URL", args.settings.endpoints.llamaBaseUrl);
  const payload: Record<string, unknown> = {
    model: args.model,
    messages: args.messages,
    temperature: args.params.temperature,
    top_p: args.params.topP,
    repeat_penalty: args.params.repeatPenalty,
    max_tokens: args.maxTokens ?? args.params.maxTokens,
    stream: false,
    cache_prompt: args.settings.llama.cachePrompt,
  };
  if (args.settings.llama.useKvSlots) {
    payload.id_slot = args.slotId;
  }
  if (args.settings.llama.useGbnfGrammars && args.grammar) {
    payload.grammar = args.grammar;
  } else if (args.jsonSchema) {
    payload.response_format = {
      type: "json_schema",
      json_schema: { strict: true, schema: args.jsonSchema },
    };
  }
  if (args.lora) {
    payload.lora = [{ id: args.lora.idx, scale: args.lora.scale }];
  }

  const res = await fetch(buildChatCompletionsUrl(baseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw Object.assign(
      new Error(`llama.cpp returned HTTP ${res.status}${errText ? `: ${errText.slice(0, 240)}` : ""}`),
      { statusCode: 502 }
    );
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("Empty response from llama.cpp server.");
  }
  return content;
}

async function callOpenAiCompatChat(args: {
  model: string;
  params: ModelParams;
  messages: ProjectedMessage[];
  settings: EngineSettings;
  jsonMode?: boolean;
  maxTokens?: number;
}): Promise<string> {
  const baseUrl = requireBaseUrl(
    "OPENAI_COMPAT_BASE_URL",
    args.settings.endpoints.openAiCompatBaseUrl
  );
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const apiKey = process.env.OPENAI_COMPAT_API_KEY?.trim();
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const payload: Record<string, unknown> = {
    model: args.model,
    messages: args.messages,
    temperature: args.params.temperature,
    top_p: args.params.topP,
    max_tokens: args.maxTokens ?? args.params.maxTokens,
    stream: false,
  };
  if (args.jsonMode) {
    payload.response_format = { type: "json_object" };
  }

  const res = await fetch(buildChatCompletionsUrl(baseUrl), {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw Object.assign(
      new Error(
        `OpenAI-compatible endpoint returned HTTP ${res.status}${errText ? `: ${errText.slice(0, 240)}` : ""}`
      ),
      { statusCode: 502 }
    );
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("Empty response from OpenAI-compatible server.");
  }
  return content;
}

async function generateStructuredJson<T>(args: {
  context: string;
  model: string;
  params: ModelParams;
  systemInstruction: string;
  messages: ProjectedMessage[]; // full messages incl. system
  userInput?: string;
  jsonSchema: Record<string, unknown>;
  grammar?: string;
  slotId: number;
  lora?: LoraOverride | null;
  settings: EngineSettings;
  geminiThinkingFallback?: ModelParams["thinkingLevel"];
}): Promise<T> {
  if (args.settings.provider === "llama") {
    const raw = await callLlamaChat({
      model: args.model,
      params: args.params,
      messages: args.messages,
      settings: args.settings,
      slotId: args.slotId,
      jsonSchema: args.jsonSchema,
      grammar: args.grammar,
      lora: args.lora,
    });
    return safeParseJson<T>(raw, args.context);
  }

  if (args.settings.provider === "openai_compat") {
    const schemaHint = `\n\nReturn ONLY valid JSON matching this schema:\n${JSON.stringify(
      args.jsonSchema
    )}`;
    const messagesWithSchema = args.messages.map((m, idx) =>
      idx === 0 && m.role === "system" ? { ...m, content: `${m.content}${schemaHint}` } : m
    );
    const raw = await callOpenAiCompatChat({
      model: args.model,
      params: args.params,
      messages: messagesWithSchema,
      settings: args.settings,
      jsonMode: true,
    });
    return safeParseJson<T>(raw, args.context);
  }

  // Gemini Interactions API (never pass temperature, top_p, or top_k!)
  const ai = getInteractionsAi();
  const convo =
    args.userInput ??
    args.messages
      .filter((m) => m.role !== "system")
      .map((m) => `[${m.role.toUpperCase()}]\n${m.content}`)
      .join("\n\n");

  const interaction = await ai.interactions.create({
    model: args.model,
    system_instruction: args.systemInstruction,
    input: convo,
    store: false,
    generation_config: {
      thinking_level: args.params.thinkingLevel ?? args.geminiThinkingFallback ?? "minimal",
    },
    response_format: {
      type: "text",
      mime_type: "application/json",
      schema: args.jsonSchema,
    },
  });
  return safeParseJson<T>(interaction.output_text, args.context);
}

async function generateText(args: {
  model: string;
  params: ModelParams;
  systemInstruction: string;
  userInput: string;
  grammar?: string;
  slotId: number;
  lora?: LoraOverride | null;
  settings: EngineSettings;
  maxTokens?: number;
}): Promise<string> {
  if (args.settings.provider === "llama") {
    return callLlamaChat({
      model: args.model,
      params: args.params,
      messages: [
        { role: "system", content: args.systemInstruction },
        { role: "user", content: args.userInput },
      ],
      settings: args.settings,
      slotId: args.slotId,
      grammar: args.grammar,
      lora: args.lora,
      maxTokens: args.maxTokens ?? Math.max(1200, args.params.maxTokens),
    });
  }

  if (args.settings.provider === "openai_compat") {
    return callOpenAiCompatChat({
      model: args.model,
      params: args.params,
      messages: [
        { role: "system", content: args.systemInstruction },
        { role: "user", content: args.userInput },
      ],
      settings: args.settings,
      jsonMode: false,
      maxTokens: args.maxTokens ?? Math.max(1200, args.params.maxTokens),
    });
  }

  const ai = getInteractionsAi();
  const interaction = await ai.interactions.create({
    model: args.model,
    system_instruction: args.systemInstruction,
    input: args.userInput,
    store: false,
    generation_config: {
      thinking_level: args.params.thinkingLevel === "minimal" ? "low" : args.params.thinkingLevel,
    },
  });
  return interaction.output_text ?? "";
}

function buildPulsePayloadAndQuestions(
  packet: CanovaccioPacket,
  branch: BeatNode[],
  completedBeats: number[] = [],
  retakeContext?: string | null
) {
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

  const activeRhythmNote = getActiveRhythmNote(branch);
  const statePayload = {
    scene_spine: packet.spine,
    start_polarity: packet.start_polarity,
    end_polarity: packet.end_polarity,
    soft_beats: packet.soft_beats,
    completed_beats: completedBeats,
    rhythm_arc: packet.rhythm_arc?.trim() || null,
    active_rhythm_note: activeRhythmNote,
    section_retake_goal: retakeContext ?? null,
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
    actorCriteria[a.id] = `${a.name} acts next (may speak, stay silent, or take a consecutive beat).`;
  }
  actorCriteria["WORLD"] = "Silence hangs or the room/off-stage environment shifts.";

  const questions = {
    next_actor: {
      type: "choice",
      instructions:
        "Given the emotional pressure, `active_rhythm_note`, `rhythm_arc`, and `soft_beats` progress, who has the strongest dramatic impulse RIGHT NOW? Do NOT force ping-pong alternation — the SAME actor as `last_speaker` may continue if they would hold the floor, react in silence, hesitate, or follow through before passing the beat. Avoid opening silently on WORLD at beat 0.",
      criteria: actorCriteria,
    },
    impulse_type: {
      type: "choice",
      instructions:
        "What kind of dramatic beat best fits `active_rhythm_note`, `rhythm_arc`, and the scene's current soft beat? Allow asymmetrical rhythm rather than defaulting to constant speech.",
      criteria: {
        SPEAK: "Spoken beat with physical behavior (the actor may still choose silence if action answers better).",
        SILENT_ACTION:
          "Non-verbal beat (no dialogue): subtle, passive, reactive, reflective, hesitant, observational, or tense stillness.",
        INTERRUPT: "Cuts off the previous speaker mid-thought when urgency or emotion spikes.",
        WORLD_BEAT: "Off-stage noise, lighting, pause in the room, or prop shift alters the atmosphere.",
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
      instructions: "Does this rehearsal need a Director intervention right now?",
      criteria: {
        LET_PLAY: "Strong friction and subtext; let the actors continue unguided.",
        INTERVENE: "Energy is flat, dialogue is on-the-nose/echoing, or an actor folded too early.",
        CUT_READY:
          "The target ending polarity has clearly landed on a strong final button (only after at least 5 beats).",
      },
    },
  };

  return { statePayload, questions, actorKeys: Object.keys(actorCriteria) };
}

/**
 * 1. SYSTEM 1 PULSE (Gemini Decisions API / Kev-4B / OpenAI-compat JSON arbiter)
 */
export async function runSystemOnePulse(
  packet: CanovaccioPacket,
  branch: BeatNode[],
  rawSettings?: unknown,
  completedBeats: number[] = [],
  retakeContext?: string | null
): Promise<SystemOnePulse> {
  const settings = clampEngineSettings(rawSettings);
  const arbiter = resolveEffectiveArbiter(settings);
  const { statePayload, questions, actorKeys } = buildPulsePayloadAndQuestions(
    packet,
    branch,
    completedBeats,
    retakeContext
  );

  if (arbiter === "kev") {
    const kevUrl = requireBaseUrl("KEV_BASE_URL", settings.endpoints.kevBaseUrl);
    const res = await fetch(`${kevUrl}/v1/systemone`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state: statePayload, questions }),
    });
    if (!res.ok) {
      throw Object.assign(
        new Error(`Kev-4B returned HTTP ${res.status} from KEV_BASE_URL.`),
        { statusCode: 502 }
      );
    }
    const body = (await res.json()) as { answers?: Record<string, any> };
    const a = body.answers;
    if (!a) throw new Error("Kev-4B returned no answers.");
    return {
      next_actor: {
        choice: a.next_actor.choice,
        probabilities: a.next_actor.probabilities,
        confidence: Number(a.next_actor.confidence),
      },
      impulse_type: {
        choice: a.impulse_type.choice as Exclude<ImpulseType, "START">,
        probabilities: a.impulse_type.probabilities,
        confidence: Number(a.impulse_type.confidence),
      },
      tension: {
        score: Number(a.tension.score),
        probabilities: a.tension.probabilities,
        legend: a.tension.legend ?? {
          "0": "flat_polite",
          "1": "simmering",
          "2": "tense_confrontation",
          "3": "explosive",
        },
        confidence: Number(a.tension.confidence),
      },
      folded_too_early: {
        noul: Number(a.folded_too_early.noul),
        confidence: Number(a.folded_too_early.confidence),
      },
      director_gate: {
        choice: a.director_gate.choice as "LET_PLAY" | "INTERVENE" | "CUT_READY",
        probabilities: a.director_gate.probabilities,
        confidence: Number(a.director_gate.confidence),
      },
      trigger_reason: `${a.next_actor.choice} via ${a.impulse_type.choice} (${Math.round(
        Number(a.next_actor.confidence) * 100
      )}% conf · Kev-4B)`,
    };
  }

  if (arbiter === "openai_compat") {
    const arbiterCfg = resolveRoleConfig(settings, "arbiter");
    const actorCfg = resolveRoleConfig(settings, "actor");
    const arbiterModel = arbiterCfg.model || actorCfg.model;
    const raw = await callOpenAiCompatChat({
      model: arbiterModel,
      params: arbiterCfg.params,
      settings,
      jsonMode: true,
      maxTokens: Math.min(arbiterCfg.params.maxTokens, 512),
      messages: [
        {
          role: "system",
          content: `You are a fast dramatic rehearsal arbiter. Return ONLY valid JSON with this exact shape:
{
  "next_actor": { "choice": one of ${JSON.stringify(actorKeys)}, "probabilities": { "<id>": 0..1 }, "confidence": 0..1 },
  "impulse_type": { "choice": "SPEAK"|"SILENT_ACTION"|"INTERRUPT"|"WORLD_BEAT", "probabilities": { ... }, "confidence": 0..1 },
  "tension": { "score": 0..3, "probabilities": { "0": 0..1, "1": 0..1, "2": 0..1, "3": 0..1 }, "confidence": 0..1 },
  "folded_too_early": { "noul": 0..1, "confidence": 0..1 },
  "director_gate": { "choice": "LET_PLAY"|"INTERVENE"|"CUT_READY", "probabilities": { "LET_PLAY": 0..1, "INTERVENE": 0..1, "CUT_READY": 0..1 }, "confidence": 0..1 }
}`,
        },
        {
          role: "user",
          content: JSON.stringify({ state: statePayload, questions }),
        },
      ],
    });
    const parsed = safeParseJson<Record<string, any>>(raw, "OpenAI-compat Arbiter");
    const nextChoice = actorKeys.includes(parsed.next_actor?.choice)
      ? parsed.next_actor.choice
      : packet.actors[0].id;
    const impChoices = ["SPEAK", "SILENT_ACTION", "INTERRUPT", "WORLD_BEAT"];
    const impChoice = (
      impChoices.includes(parsed.impulse_type?.choice) ? parsed.impulse_type.choice : "SPEAK"
    ) as Exclude<ImpulseType, "START">;
    const gateChoices = ["LET_PLAY", "INTERVENE", "CUT_READY"];
    const gateChoice = (
      gateChoices.includes(parsed.director_gate?.choice) ? parsed.director_gate.choice : "LET_PLAY"
    ) as "LET_PLAY" | "INTERVENE" | "CUT_READY";
    const tensionScore = Math.min(3, Math.max(0, Number(parsed.tension?.score ?? 1)));
    const nextConf = clampProb(parsed.next_actor?.confidence, 0.7);
    const impConf = clampProb(parsed.impulse_type?.confidence, 0.7);
    const gateConf = clampProb(parsed.director_gate?.confidence, 0.65);

    return {
      next_actor: {
        choice: nextChoice,
        probabilities: normalizeProbMap(parsed.next_actor?.probabilities, actorKeys, nextChoice),
        confidence: nextConf,
      },
      impulse_type: {
        choice: impChoice,
        probabilities: normalizeProbMap(parsed.impulse_type?.probabilities, impChoices, impChoice),
        confidence: impConf,
      },
      tension: {
        score: Number.isFinite(tensionScore) ? tensionScore : 1,
        probabilities: normalizeProbMap(
          parsed.tension?.probabilities,
          ["0", "1", "2", "3"],
          String(Math.round(Number.isFinite(tensionScore) ? tensionScore : 1))
        ),
        legend: {
          "0": "flat_polite",
          "1": "simmering",
          "2": "tense_confrontation",
          "3": "explosive",
        },
        confidence: clampProb(parsed.tension?.confidence, 0.7),
      },
      folded_too_early: {
        noul: clampProb(parsed.folded_too_early?.noul, 0.15),
        confidence: clampProb(parsed.folded_too_early?.confidence, 0.65),
      },
      director_gate: {
        choice: gateChoice,
        probabilities: normalizeProbMap(parsed.director_gate?.probabilities, gateChoices, gateChoice),
        confidence: gateConf,
      },
      trigger_reason: `${nextChoice} via ${impChoice} (${Math.round(
        nextConf * 100
      )}% conf · JSON arbiter)`,
    };
  }

  // Default: Gemini v1beta Decisions API (`gemini-decision-2`, 0 output tokens!)
  const decisionsAi = getDecisionsAi();
  const arbiterCfg = resolveRoleConfig(settings, "arbiter");
  const result = await decisionsAi.decisions.create({
    model: arbiterCfg.model || "gemini-decision-2",
    input: [{ type: "text", text: JSON.stringify(statePayload) }],
    questions: {
      next_actor: {
        type: "choice",
        instructions: questions.next_actor.instructions,
        criteria: questions.next_actor.criteria,
      },
      impulse_type: {
        type: "choice",
        instructions: questions.impulse_type.instructions,
        criteria: questions.impulse_type.criteria,
      },
      tension: {
        type: "score",
        instructions: questions.tension.instructions,
        criteria: questions.tension.criteria,
      },
      folded_too_early: {
        type: "noul",
        instructions: questions.folded_too_early.instructions,
        criteria: questions.folded_too_early.criteria,
      },
      director_gate: {
        type: "choice",
        instructions: questions.director_gate.instructions,
        criteria: questions.director_gate.criteria,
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
    throw new Error("Unexpected response shape from Gemini Decisions API");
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
 * Fast World Physics Gatekeeper via active System 1 arbiter (`noul`).
 */
async function checkPhysicsWithSystemOne(
  packet: CanovaccioPacket,
  stageState: StageStateSnapshot,
  actorName: string,
  proposedAction: string,
  settings: EngineSettings
): Promise<number> {
  const arbiter = resolveEffectiveArbiter(settings);
  const payload = {
    zones: packet.stage.zones,
    world_rules: packet.stage.world_rules,
    current_state: stageState,
    actor: actorName,
    proposed_action: proposedAction,
  };

  if (arbiter === "kev") {
    const kevUrl = requireBaseUrl("KEV_BASE_URL", settings.endpoints.kevBaseUrl);
    const res = await fetch(`${kevUrl}/v1/systemone`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        state: payload,
        questions: {
          is_valid: {
            type: "noul",
            instructions:
              "Is `proposed_action` physically possible given `current_state`, `zones`, and `world_rules` without teleporting or inventing unreachable props?",
          },
        },
      }),
    });
    if (!res.ok) return 0.5;
    const body = (await res.json()) as { answers?: { is_valid?: { noul?: number } } };
    return clampProb(body.answers?.is_valid?.noul, 0.5);
  }

  if (arbiter === "openai_compat") {
    const arbiterCfg = resolveRoleConfig(settings, "arbiter");
    const worldCfg = resolveRoleConfig(settings, "world");
    const arbiterModel = arbiterCfg.model || worldCfg.model;
    const raw = await callOpenAiCompatChat({
      model: arbiterModel,
      params: arbiterCfg.params,
      settings,
      jsonMode: true,
      maxTokens: 80,
      messages: [
        {
          role: "system",
          content:
            'Evaluate if proposed_action is physically possible given zones, world_rules, and current_state. Return ONLY JSON: {"is_valid": 0.0..1.0}',
        },
        { role: "user", content: JSON.stringify(payload) },
      ],
    });
    const parsed = safeParseJson<{ is_valid?: number }>(raw, "OpenAI-compat Physics");
    return clampProb(parsed.is_valid, 0.5);
  }

  const arbiterCfg = resolveRoleConfig(settings, "arbiter");
  const decisionsAi = getDecisionsAi();
  const res = await decisionsAi.decisions.create({
    model: arbiterCfg.model || "gemini-decision-2",
    input: [{ type: "text", text: JSON.stringify(payload) }],
    questions: {
      is_valid: {
        type: "noul",
        instructions:
          "Is `proposed_action` physically possible given `current_state`, `zones`, and `world_rules` without teleporting or inventing unreachable props?",
        criteria: {
          true_description: "Action respects stage layout, prop locations, and physical rules.",
          false_description:
            "Action invents missing objects, teleports, or grabs an unreachable prop.",
        },
      },
    },
  });
  const ans = res.answers?.is_valid;
  if (ans?.type !== "noul") return 0.5;
  return ans.noul;
}

/**
 * 2. ACTOR GENERATION (per-actor model + optional LoRA + causal key ordering!)
 */
async function runActorTurn(
  packet: CanovaccioPacket,
  actorId: string,
  actorName: string,
  actorSlot: number,
  branch: BeatNode[],
  impulseType: Exclude<ImpulseType, "START">,
  whisper: string | null,
  settings: EngineSettings
): Promise<{
  private_subtext: string;
  tactic: TacticType;
  physical_action: string;
  dialogue: string | null;
}> {
  const actorCfg = resolveActorConfig(settings, actorId, actorName);
  const msgs = buildActorMessages(packet, actorId, branch, impulseType, whisper);
  const schema = {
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
        description:
          "Concrete observable behavior (may be subtle, passive, reactive, reflective, or bold blocking), max 15 words, present tense.",
      },
      dialogue: {
        type: ["string", "null"],
        description:
          impulseType === "SILENT_ACTION"
            ? "Must be null for SILENT_ACTION."
            : "Optional spoken line (max 1-2 short sentences, no echoes), or null when silence/action answers stronger.",
      },
    },
  };

  const parsed = await generateStructuredJson<{
    private_subtext: string;
    tactic: TacticType;
    physical_action: string;
    dialogue: string | null;
  }>({
    context: "Actor",
    model: actorCfg.model,
    params: actorCfg.params,
    systemInstruction: msgs[0].content,
    messages: msgs,
    jsonSchema: schema,
    grammar: impulseType === "SILENT_ACTION" ? ACTOR_GBNF_SILENT : ACTOR_GBNF_SPEAK,
    slotId: actorSlot,
    lora: actorCfg.lora,
    settings,
    geminiThinkingFallback: "minimal",
  });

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
  settings: EngineSettings,
  directorCue?: string | null
): Promise<{
  action_approved: boolean;
  resolved_action: string;
  state_patches: Array<{ entity: string; attribute: string; new_value: string }>;
  ambient_event: string | null;
}> {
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

  const schema = {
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
  };

  const worldCfg = resolveRoleConfig(settings, "world");
  return generateStructuredJson({
    context: "World Engine",
    model: worldCfg.model,
    params: worldCfg.params,
    systemInstruction,
    messages: [
      { role: "system", content: systemInstruction },
      { role: "user", content: input },
    ],
    userInput: input,
    jsonSchema: schema,
    slotId: 3,
    lora: worldCfg.lora,
    settings,
    geminiThinkingFallback: "minimal",
  });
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
 * 4. DIRECTOR AGENT (System 2)
 */
async function runDirectorAgent(
  packet: CanovaccioPacket,
  branch: BeatNode[],
  rewindsRemaining: number,
  pulse: SystemOnePulse,
  settings: EngineSettings,
  echoWarning: string | null,
  retakeContext?: string | null
): Promise<DirectorDecision> {
  const prevRhythmNote = getActiveRhythmNote(branch);
  const rhythmArcLine = packet.rhythm_arc?.trim()
    ? `\n- Author Rhythm Arc: ${packet.rhythm_arc.trim()}`
    : "";
  const prevRhythmLine = prevRhythmNote
    ? `\n- Previous Rhythm Direction: ${prevRhythmNote}`
    : "";
  const retakeLine = retakeContext
    ? `\n\n[ACTIVE SECTION RETAKE]\n${retakeContext}\nDo NOT call CUT or REWIND_TO while this section retake is active; use LET_PLAY, SIDE_COACH, or WORLD_CUE to steer toward the bridge point.\nIf MUST PRESERVE anchors or an original replaced section are listed above and the latest beat drifted away from a required prop, position, or focus, issue SIDE_COACH with a spoiler-free playable directive that brings that element back on stage — NEVER quote or spoil the upcoming locked tail beat's future dialogue.`
    : "";

  const systemInstruction = `You are the Stage/Film Director running a live improvisation rehearsal.
You do NOT write dialogue for the actors. You protect dramatic tension, subtext, shifting scene rhythm, and the Spine of the Canovaccio.

[THE CANOVACCIO]
- Scene Spine: ${packet.spine}
- Starting Polarity: ${packet.start_polarity} -> Target Ending Polarity: ${packet.end_polarity}
- Soft Dramatic Beats:
${packet.soft_beats.map((b, i) => `  ${i + 1}. ${b}`).join("\n")}${rhythmArcLine}
- Continuity Warnings (HARD guards — REWIND_TO if broken):
${packet.continuity_warnings.map((w) => `  - ${w}`).join("\n")}
- Valid Actor IDs: ${packet.actors.map((a) => `${a.id} (${a.name})`).join(", ")}
- Rewinds remaining in budget: ${rewindsRemaining}

[COMMAND RULES]
- LET_PLAY: Friction and subtext are strong; keep rolling.
- SIDE_COACH: Energy dipping, echoing, or being too polite. Give ONE sharp actionable whisper to target_actor.
- WORLD_CUE: Verbal ping-pong stalemate. Request an environmental interruption.
- REWIND_TO: Only if rewinds remaining > 0 AND an actor broke continuity, spilled a secret way too early, or folded flat. Specify an existing beat_id from the log.
- CUT: Only after at least 5 beats when the Target Ending Polarity has landed cleanly on a button.

[RHYTHM DIRECTION]
- Update \`rhythm_note\` with ONE short, concrete tempo note (max 20 words) tailored to where we are in the Soft Dramatic Beats and polarity shift.
- Rhythm should shift inside a scene: e.g., spacious, quiet, passive/reflective reactions and asymmetrical beats early on; tighter exchanges, follow-up beats, or interruptions as stakes escalate (or sudden stillness after a blow).
- This note steers System 1's turn and impulse choices — never address actors directly inside \`rhythm_note\`.`;

  const echoBlock = echoWarning ? `\n\n[ECHO GUARD WARNING]: ${echoWarning}` : "";
  const input = `[RECENT REHEARSAL LOG (WITH PRIVATE SUBTEXT EXPOSED)]
${serializeBranchForDirector(branch)}

[SYSTEM 1 PULSE TELEMETRY]
- Tension score (0-3): ${pulse.tension.score.toFixed(2)}
- Folded-too-early probability: ${pulse.folded_too_early.noul.toFixed(2)}
- Gate signal: ${pulse.director_gate.choice} (conf ${pulse.director_gate.confidence.toFixed(2)})${prevRhythmLine}${echoBlock}${retakeLine}

Evaluate and issue your Director command and current rhythm_note.`;

  const schema = {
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
      "rhythm_note",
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
      rhythm_note: { type: ["string", "null"] },
    },
  };

  const directorCfg = resolveRoleConfig(settings, "director");
  const parsed = await generateStructuredJson<
    Omit<DirectorDecision, "escalated_from_system_one">
  >({
    context: "Director",
    model: directorCfg.model,
    params: directorCfg.params,
    systemInstruction,
    messages: [
      { role: "system", content: systemInstruction },
      { role: "user", content: input },
    ],
    userInput: input,
    jsonSchema: schema,
    slotId: 2,
    lora: directorCfg.lora,
    settings,
    geminiThinkingFallback: "low",
  });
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
  },
  rawSettings?: unknown
): Promise<StepBeatResponse> {
  const settings = clampEngineSettings(rawSettings);
  const tree = structuredClone(inputTree);
  const maxRewinds = options?.maxRewinds ?? settings.limits.maxRewinds;
  const branch = getBranch(tree);
  const prevNode = branch[branch.length - 1];
  const retakeSession = tree.section_retake?.active ? tree.section_retake : null;
  const firstTailBeat =
    retakeSession && retakeSession.locked_tail_beat_ids.length > 0
      ? tree.nodes[retakeSession.locked_tail_beat_ids[0]]
      : null;
  const originalSectionBeats = retakeSession
    ? getOriginalSectionBeats(tree, retakeSession)
    : [];
  const preserveList = (retakeSession?.preserve_elements ?? [])
    .map((s) => s.trim())
    .filter(Boolean);
  const retakeContext = retakeSession
    ? [
        `Goal (CHANGE): ${retakeSession.objective || "Replace weak middle section organically before bridging back."}`,
        `Must preserve (KEEP THESE PRESENT/TRUE — do not drop or substitute them): ${
          preserveList.length > 0
            ? preserveList.join(" | ")
            : "(Infer from original replaced section and any prop/motif referenced by the locked tail beat.)"
        }`,
        originalSectionBeats.length > 0
          ? `Original replaced section (continuity reference ONLY):\n${originalSectionBeats
              .map(
                (b) =>
                  `  - ${b.speaker_name}: ${b.resolved_action ? `(${b.resolved_action}) ` : ""}${
                    b.dialogue ? `"${b.dialogue}"` : b.ambient_event ?? "[silent]"
                  }`
              )
              .join("\n")}`
          : null,
        `Generated so far: ${retakeSession.generated_beat_ids.length} beat(s).`,
        firstTailBeat
          ? `Upcoming locked tail beat (OFF-LIMITS — do NOT quote or spoil to actors) [${firstTailBeat.beat_id}] ${firstTailBeat.speaker_name}: ${
              firstTailBeat.resolved_action ? `(${firstTailBeat.resolved_action}) ` : ""
            }${firstTailBeat.dialogue ? `"${firstTailBeat.dialogue}"` : firstTailBeat.ambient_event ?? "[silent]"}`
          : "No locked tail beats — section runs to the end of the scene.",
      ]
        .filter(Boolean)
        .join("\n")
    : null;

  // 1. System 1 Pulse
  const pulse = await runSystemOnePulse(
    packet,
    branch,
    settings,
    tree.completed_beats,
    retakeContext
  );

  let chosenActorId = options?.forceActorId ?? pulse.next_actor.choice;
  let chosenImpulse = options?.forceImpulseType ?? pulse.impulse_type.choice;

  if (branch.length === 1 && (chosenActorId === "WORLD" || chosenImpulse === "WORLD_BEAT")) {
    chosenActorId = packet.actors[0].id;
    chosenImpulse = "SPEAK";
  }
  if (chosenActorId !== "WORLD" && !packet.actors.some((a) => a.id === chosenActorId)) {
    chosenActorId = packet.actors[0].id;
  }
  if (chosenImpulse === "INTERRUPT" && (!prevNode?.dialogue || prevNode.speaker_id === "WORLD")) {
    chosenImpulse = "SPEAK";
  }

  let committedBeat: BeatNode;
  let systemOneSavedWorld = false;
  let echoWarning: string | null = null;

  // 2A. WORLD BEAT
  if (chosenActorId === "WORLD" || chosenImpulse === "WORLD_BEAT") {
    const worldRes = await runWorldEngine(
      packet,
      prevNode.world_state,
      null,
      null,
      true,
      settings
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
    const actorSlot = packet.actors.findIndex((a) => a.id === chosenActorId);
    const actor = packet.actors[actorSlot];
    const whisper = tree.whispers[actor.id] ?? null;
    if (whisper) delete tree.whispers[actor.id];

    const proposal = await runActorTurn(
      packet,
      actor.id,
      actor.name,
      actorSlot,
      branch,
      chosenImpulse,
      whisper,
      settings
    );

    // Deterministic echo guard matching Python's rapidfuzz check
    if (settings.guardrails.echoGuardEnabled) {
      const prevDialogue = getEffectiveDialogue(branch, branch.length - 1);
      const { isEcho, score } = detectEcho(
        prevDialogue,
        proposal.dialogue,
        settings.guardrails.echoThreshold
      );
      if (isEcho) {
        echoWarning = `Echo similarity ${score}% detected against previous line (threshold ${settings.guardrails.echoThreshold}%).`;
      }
    }

    // 3. System 1 Fast Physics Gatekeeper
    const validProb = await checkPhysicsWithSystemOne(
      packet,
      prevNode.world_state,
      actor.name,
      proposal.physical_action,
      settings
    );

    let physicsCheck: PhysicsCheckResult;
    let nextWorldState = prevNode.world_state;

    if (validProb >= settings.thresholds.physicsAutoApproveMin) {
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
        false,
        settings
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
        ? computeInterruptCut(prevNode.dialogue, settings.guardrails.interruptCutRatio)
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
      echo_warning: echoWarning,
      pulse,
      physics_check: physicsCheck,
      created_at: new Date().toISOString(),
    };
  }

  // Commit beat to DAG
  if (tree.section_retake?.active) {
    committedBeat.is_retake_beat = true;
    tree.section_retake.generated_beat_ids.push(committedBeat.beat_id);
  }
  tree.nodes[committedBeat.beat_id] = committedBeat;
  tree.head_id = committedBeat.beat_id;

  // 5. Director Gate (confidence thresholds + forceDirectorEvery + echoWarning)
  const updatedBranch = getBranch(tree);
  const beatCount = updatedBranch.length - 1;
  const scheduledDirectorCheck =
    settings.limits.forceDirectorEvery > 0 &&
    beatCount > 0 &&
    beatCount % settings.limits.forceDirectorEvery === 0;

  const retakeHasAnchors = Boolean(
    retakeSession && (preserveList.length > 0 || firstTailBeat !== null)
  );
  const canFastSkipDirector =
    !options?.forceDirectorCheck &&
    !scheduledDirectorCheck &&
    !echoWarning &&
    !retakeHasAnchors &&
    pulse.director_gate.choice === "LET_PLAY" &&
    pulse.director_gate.confidence > settings.thresholds.directorSkipConfidence &&
    pulse.folded_too_early.noul < settings.thresholds.foldedTooEarlyMax;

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
    const rewindsLeft = retakeSession ? 0 : Math.max(0, maxRewinds - tree.rewinds_used);
    directorDecision = await runDirectorAgent(
      packet,
      updatedBranch,
      rewindsLeft,
      pulse,
      settings,
      echoWarning,
      retakeContext
    );
    tree.completed_beats = Array.from(
      new Set([...tree.completed_beats, ...directorDecision.completed_beats])
    ).sort((a, b) => a - b);

    if (!retakeSession && directorDecision.command === "CUT" && updatedBranch.length >= 5) {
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
        settings,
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
        is_retake_beat: Boolean(tree.section_retake?.active),
        created_at: new Date().toISOString(),
      };
      tree.nodes[cueId] = cueNode;
      tree.head_id = cueId;
      if (tree.section_retake?.active) {
        tree.section_retake.generated_beat_ids.push(cueId);
      }
    } else if (
      !retakeSession &&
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
    echo_warning: echoWarning,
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
  includeAnchors: boolean,
  rawSettings?: unknown
): Promise<PlaywrightOutput> {
  const settings = clampEngineSettings(rawSettings);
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

  const playwrightCfg = resolveRoleConfig(settings, "playwright");
  const text = await generateText({
    model: playwrightCfg.model,
    params: playwrightCfg.params,
    systemInstruction,
    userInput: input,
    grammar: PLAYWRIGHT_GBNF,
    slotId: 3,
    lora: playwrightCfg.lora,
    settings,
  });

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

/**
 * 6. LOCKED-TAIL CONTINUITY AUDIT
 * Flags prop, position, knowledge, or tone mismatches on locked tail beats
 * without modifying any tail beat's dialogue, action, subtext, or tactic.
 */
async function auditTailContinuity(
  packet: CanovaccioPacket,
  tree: TakeTreeState,
  upstreamBeat: BeatNode,
  tailIds: string[],
  settings: EngineSettings,
  priorUpstreamState?: StageStateSnapshot | null,
  clearExistingTailWarnings = true
): Promise<number> {
  if (tailIds.length === 0) return 0;
  const tailBeats = tailIds.map((id) => tree.nodes[id]).filter(Boolean);
  if (tailBeats.length === 0) return 0;

  if (clearExistingTailWarnings) {
    for (const tb of tailBeats) {
      tree.nodes[tb.beat_id] = { ...tb, continuity_warnings: [] };
    }
  }

  const fullBranch = getBranch(tree);
  const numMap = getBeatDisplayNumberMap(fullBranch);
  const upIdx = fullBranch.findIndex((b) => b.beat_id === upstreamBeat.beat_id);
  const precedingBeats = upIdx >= 0 ? fullBranch.slice(0, upIdx + 1) : [upstreamBeat];

  let total = 0;
  const addWarning = (beatId: string, w: ContinuityWarning) => {
    const node = tree.nodes[beatId];
    if (!node) return;
    const existing = node.continuity_warnings ?? [];
    if (existing.some((e) => e.detail === w.detail)) return;
    tree.nodes[beatId] = { ...node, continuity_warnings: [...existing, w] };
    total += 1;
  };

  // Deterministic stage-state drift check across EVERY locked tail beat
  const stateFindings = detectTailStateMismatches(
    upstreamBeat,
    priorUpstreamState,
    tailBeats,
    numMap
  );
  for (const f of stateFindings) {
    addWarning(f.beat_id, f.warning);
  }

  // Semantic continuity check across full preceding context + ENTIRE locked tail (no 6-beat cap)
  const systemInstruction = `You are a Script Supervisor auditing continuity between a revised/retaken section and ALL locked downstream tail beats.
Do NOT rewrite any lines. Compare EVERY beat in \`entire_locked_tail\` against ALL facts, actions, prop states, positions, promises, secrets, and emotional shifts established across \`full_preceding_branch\` (paying extra attention to beats marked refined, retaken, or bridge).
Flag ONLY genuine mismatches in:
- \`prop\`: prop location/state contradiction
- \`position\`: actor blocking/zone contradiction
- \`knowledge\`: character references something that didn't happen, or ignores a fact just revealed
- \`tone\`: jarring emotional whiplash with no earned transition
When writing \`detail\`, refer to beats by their sequential label (e.g. "Beat 12" or "Beat 6"), never raw internal IDs. Return the exact \`beat_id\` of the affected locked tail beat. Return an empty warnings array if the entire tail plays smoothly.`;

  const input = JSON.stringify({
    scene_spine: packet.spine,
    full_preceding_branch: precedingBeats.map((b) => ({
      beat_number: formatBeatNumber(b.beat_id, numMap),
      role: b.bridge_note
        ? "bridge"
        : (b.revision_history?.length ?? 0) > 0 || b.refined_from_beat_id
          ? "refined"
          : b.is_retake_beat
            ? "retaken"
            : "normal",
      speaker: b.speaker_name,
      subtext: b.private_subtext,
      action: b.resolved_action,
      dialogue: b.dialogue,
      ambient_event: b.ambient_event,
      positions: b.world_state.positions,
      props: b.world_state.props,
    })),
    entire_locked_tail: tailBeats.map((b) => ({
      beat_id: b.beat_id,
      beat_number: formatBeatNumber(b.beat_id, numMap),
      speaker: b.speaker_name,
      subtext: b.private_subtext,
      action: b.resolved_action,
      dialogue: b.dialogue,
      ambient_event: b.ambient_event,
    })),
  });

  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["warnings"],
    properties: {
      warnings: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["beat_id", "category", "severity", "detail"],
          properties: {
            beat_id: { type: "string" },
            category: { type: "string", enum: ["prop", "position", "knowledge", "tone"] },
            severity: { type: "string", enum: ["warning", "high"] },
            detail: { type: "string" },
          },
        },
      },
    },
  };

  try {
    const directorCfg = resolveRoleConfig(settings, "director");
    const parsed = await generateStructuredJson<{
      warnings: Array<{
        beat_id: string;
        category: ContinuityWarning["category"];
        severity: ContinuityWarning["severity"];
        detail: string;
      }>;
    }>({
      context: "Continuity Audit",
      model: directorCfg.model,
      params: directorCfg.params,
      systemInstruction,
      messages: [
        { role: "system", content: systemInstruction },
        { role: "user", content: input },
      ],
      userInput: input,
      jsonSchema: schema,
      slotId: 2,
      lora: directorCfg.lora,
      settings,
      geminiThinkingFallback: "low",
    });

    const validSet = new Set(tailIds);
    for (const w of parsed.warnings ?? []) {
      const targetId = validSet.has(w.beat_id) ? w.beat_id : tailBeats[0].beat_id;
      addWarning(targetId, {
        category: w.category,
        severity: w.severity,
        detail: humanizeBeatRefs(w.detail, numMap),
        source_beat_id: upstreamBeat.beat_id,
      });
    }
  } catch {
    // Keep deterministic warnings if LLM audit is unavailable
  }

  return total;
}

/**
 * On-demand full-take continuity check across EVERY non-START beat in the active branch.
 * Clears stale warnings on the active branch first, then records fresh findings.
 */
export async function executeCheckContinuity(
  packet: CanovaccioPacket,
  inputTree: TakeTreeState,
  rawSettings?: unknown
): Promise<CheckContinuityResponse> {
  const settings = clampEngineSettings(rawSettings);
  const tree = structuredClone(inputTree);
  const branch = getBranch(tree);
  const nonStart = branch.filter((b) => b.impulse_type !== "START");
  if (nonStart.length < 2) {
    return { tree, warnings_count: 0 };
  }

  // Clear existing warnings on the active branch before re-running
  for (const node of branch) {
    if ((node.continuity_warnings?.length ?? 0) > 0) {
      tree.nodes[node.beat_id] = { ...node, continuity_warnings: [] };
    }
  }

  const numMap = getBeatDisplayNumberMap(branch);
  let total = 0;
  const addWarning = (beatId: string, w: ContinuityWarning) => {
    const node = tree.nodes[beatId];
    if (!node) return;
    const existing = node.continuity_warnings ?? [];
    if (existing.some((e) => e.detail === w.detail)) return;
    tree.nodes[beatId] = { ...node, continuity_warnings: [...existing, w] };
    total += 1;
  };

  // Check deterministic state drift at every splice/refinement boundary along the take
  for (let i = 0; i < nonStart.length - 1; i++) {
    const node = nonStart[i];
    const next = nonStart[i + 1];
    if (
      node.bridge_note ||
      node.is_retake_beat ||
      (node.revision_history?.length ?? 0) > 0 ||
      node.refined_from_beat_id ||
      next.is_locked_tail_copy
    ) {
      const priorProps = node.parent_id ? tree.nodes[node.parent_id]?.world_state : null;
      const stateFindings = detectTailStateMismatches(
        node,
        priorProps,
        [next],
        numMap
      );
      for (const f of stateFindings) {
        addWarning(f.beat_id, f.warning);
      }
    }
  }

  const systemInstruction = `You are a Script Supervisor performing a full-take continuity audit across the entire active rehearsal branch.
Do NOT rewrite any lines. Check for genuine contradictions across the full sequence of beats:
- \`prop\`: prop disappears, teleports, or changes state impossibly
- \`position\`: actor jumps zones or acts from the wrong location
- \`knowledge\`: character references something that never happened, repeats a revelation already delivered, or ignores a fact just revealed
- \`tone\`: jarring emotional whiplash with no earned transition
Cite beats using their sequential label (e.g. "Beat 12" or "Beat 6"), never raw internal IDs. Return the exact \`beat_id\` where the mismatch appears. Return an empty warnings array if the entire take is consistent.`;

  const input = JSON.stringify({
    scene_spine: packet.spine,
    full_take: branch.map((b) => ({
      beat_id: b.beat_id,
      beat_number: formatBeatNumber(b.beat_id, numMap),
      role:
        b.impulse_type === "START"
          ? "opening"
          : b.bridge_note
            ? "bridge"
            : (b.revision_history?.length ?? 0) > 0 || b.refined_from_beat_id
              ? "refined"
              : b.is_retake_beat
                ? "retaken"
                : b.is_locked_tail_copy
                  ? "locked_tail"
                  : "normal",
      speaker: b.speaker_name,
      subtext: b.private_subtext,
      action: b.resolved_action,
      dialogue: b.dialogue,
      ambient_event: b.ambient_event,
      positions: b.world_state.positions,
      props: b.world_state.props,
    })),
  });

  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["warnings"],
    properties: {
      warnings: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["beat_id", "category", "severity", "detail"],
          properties: {
            beat_id: { type: "string" },
            category: { type: "string", enum: ["prop", "position", "knowledge", "tone"] },
            severity: { type: "string", enum: ["warning", "high"] },
            detail: { type: "string" },
          },
        },
      },
    },
  };

  try {
    const directorCfg = resolveRoleConfig(settings, "director");
    const parsed = await generateStructuredJson<{
      warnings: Array<{
        beat_id: string;
        category: ContinuityWarning["category"];
        severity: ContinuityWarning["severity"];
        detail: string;
      }>;
    }>({
      context: "Full-Take Continuity Audit",
      model: directorCfg.model,
      params: directorCfg.params,
      systemInstruction,
      messages: [
        { role: "system", content: systemInstruction },
        { role: "user", content: input },
      ],
      userInput: input,
      jsonSchema: schema,
      slotId: 2,
      lora: directorCfg.lora,
      settings,
      geminiThinkingFallback: "low",
    });

    const validSet = new Set(nonStart.map((b) => b.beat_id));
    for (const w of parsed.warnings ?? []) {
      if (!validSet.has(w.beat_id)) continue;
      addWarning(w.beat_id, {
        category: w.category,
        severity: w.severity,
        detail: humanizeBeatRefs(w.detail, numMap),
        source_beat_id: w.beat_id,
      });
    }
  } catch {
    // Keep deterministic warnings if LLM audit is unavailable
  }

  return { tree, warnings_count: total };
}

/**
 * 7. OWNER-TARGETED BEAT REFINEMENT
 * Revises a specific delivered beat by speaking directly to its owner (actor or WORLD)
 * without re-rolling turn order. Supports both `fork` (default) and `in_place`.
 */
function getOriginalSectionBeats(
  tree: TakeTreeState,
  session: SectionRetakeState
): BeatNode[] {
  try {
    const origBranch = getBranch(tree, session.original_branch_head_id);
    const { section } = sliceBranchSegments(
      origBranch,
      session.original_start_beat_id,
      session.original_end_beat_id
    );
    return section;
  } catch {
    return [];
  }
}

function summarizeBeatForDirector(b: BeatNode) {
  return {
    beat_id: b.beat_id,
    speaker: b.speaker_name,
    impulse_type: b.impulse_type,
    action: b.resolved_action,
    dialogue: b.dialogue,
    ambient_event: b.ambient_event,
  };
}

/**
 * Derives crisp, spoiler-free physical/prop/state preserve anchors that must stay
 * true across a beat refinement or section retake so locked tail beats keep making sense.
 */
async function resolvePreserveElements(
  packet: CanovaccioPacket,
  originalBeats: BeatNode[],
  tailBeats: BeatNode[],
  changeInstruction: string,
  settings: EngineSettings
): Promise<string[]> {
  if (originalBeats.length === 0 || tailBeats.length === 0) return [];
  const systemInstruction = `You are a Script Supervisor protecting continuity before a beat/section edit.
Identify ONLY concrete physical props, locations, character states, or established motifs from the original beat(s) that the downstream locked tail beat(s) depend on (for example: "Elena's wet leather glove resting on the table").
CRITICAL:
- Write spoiler-free, playable anchors (max 4 short items, under 12 words each).
- NEVER quote or reveal future dialogue lines from the locked tail beats.
- Return an empty array if the downstream locked tail beats have no concrete dependency on the edited beat(s).`;

  const input = JSON.stringify({
    scene_spine: packet.spine,
    planned_change_instruction: changeInstruction,
    original_beats_being_edited: originalBeats.map(summarizeBeatForDirector),
    downstream_locked_tail_beats: tailBeats.slice(0, 4).map(summarizeBeatForDirector),
  });

  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["preserve_elements"],
    properties: {
      preserve_elements: { type: "array", items: { type: "string" } },
    },
  };

  try {
    const directorCfg = resolveRoleConfig(settings, "director");
    const parsed = await generateStructuredJson<{ preserve_elements: string[] }>({
      context: "Preserve Anchors Check",
      model: directorCfg.model,
      params: directorCfg.params,
      systemInstruction,
      messages: [
        { role: "system", content: systemInstruction },
        { role: "user", content: input },
      ],
      userInput: input,
      jsonSchema: schema,
      slotId: 2,
      lora: directorCfg.lora,
      settings,
      geminiThinkingFallback: "low",
    });
    return (parsed.preserve_elements ?? [])
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 5);
  } catch {
    return [];
  }
}

export async function executeRefineBeat(
  packet: CanovaccioPacket,
  inputTree: TakeTreeState,
  args: {
    targetBeatId: string;
    instruction: string;
    mode?: EditMode;
    preserveElements?: string[];
  },
  rawSettings?: unknown
): Promise<RefineBeatResponse> {
  const settings = clampEngineSettings(rawSettings);
  const tree = structuredClone(inputTree);
  const mode: EditMode = args.mode === "in_place" ? "in_place" : "fork";
  const branch = getBranch(tree);
  const idx = branch.findIndex((b) => b.beat_id === args.targetBeatId);
  if (idx < 1) {
    throw Object.assign(
      new Error(`Beat "${args.targetBeatId}" cannot be refined on the active branch.`),
      { statusCode: 400 }
    );
  }
  const instruction = args.instruction.trim();
  if (!instruction) {
    throw Object.assign(new Error("Please enter a refinement instruction."), {
      statusCode: 400,
    });
  }

  const targetBeat = branch[idx];
  const prefix = branch.slice(0, idx);
  const tail = branch.slice(idx + 1);
  const prevNode = prefix[prefix.length - 1];
  const snapshot = createBeatRevisionSnapshot(targetBeat, instruction);
  const priorHistory = [...(targetBeat.revision_history ?? []), snapshot];

  const suppliedAnchors = (args.preserveElements ?? [])
    .map((s) => s.trim())
    .filter(Boolean);
  const preserveElements =
    suppliedAnchors.length > 0
      ? suppliedAnchors
      : tail.length > 0
        ? await resolvePreserveElements(packet, [targetBeat], tail, instruction, settings)
        : [];
  const maintainText =
    preserveElements.length > 0
      ? ` MUST MAINTAIN: ${preserveElements.join("; ")}.`
      : "";

  let nextSubtext = targetBeat.private_subtext;
  let nextTactic = targetBeat.tactic;
  let nextAction = targetBeat.resolved_action;
  let nextDialogue = targetBeat.dialogue;
  let nextAmbient = targetBeat.ambient_event;
  let nextWorldState = prevNode.world_state;
  let nextPhysics = targetBeat.physics_check;

  if (targetBeat.speaker_id === "WORLD") {
    const worldRes = await runWorldEngine(
      packet,
      prevNode.world_state,
      null,
      null,
      true,
      settings,
      `Revise this world beat ("${targetBeat.ambient_event ?? targetBeat.resolved_action ?? ""}").${maintainText} CHANGE: ${instruction}`
    );
    nextAction = worldRes.resolved_action;
    nextAmbient = worldRes.ambient_event ?? worldRes.resolved_action;
    nextWorldState = applyStatePatches(prevNode.world_state, worldRes.state_patches);
    nextPhysics = {
      valid_probability: 1,
      action_approved: true,
      resolved_action: worldRes.resolved_action,
      state_patches: worldRes.state_patches,
      ambient_event: worldRes.ambient_event,
      escalated_to_world_llm: true,
    };
  } else {
    const actorSlot = packet.actors.findIndex((a) => a.id === targetBeat.speaker_id);
    const actor = actorSlot >= 0 ? packet.actors[actorSlot] : packet.actors[0];
    const actorCfg = resolveActorConfig(settings, actor.id, actor.name);
    const msgs = buildRefinementMessages(
      packet,
      actor.id,
      prefix,
      targetBeat,
      instruction,
      preserveElements
    );

    const schema = {
      type: "object",
      additionalProperties: false,
      required: ["private_subtext", "tactic", "physical_action", "dialogue"],
      properties: {
        private_subtext: { type: "string" },
        tactic: { type: "string", enum: TACTICS },
        physical_action: { type: "string" },
        dialogue: { type: ["string", "null"] },
      },
    };

    const parsed = await generateStructuredJson<{
      private_subtext: string;
      tactic: TacticType;
      physical_action: string;
      dialogue: string | null;
    }>({
      context: "Actor Refinement",
      model: actorCfg.model,
      params: actorCfg.params,
      systemInstruction: msgs[0].content,
      messages: msgs,
      jsonSchema: schema,
      grammar: targetBeat.impulse_type === "SILENT_ACTION" ? ACTOR_GBNF_SILENT : ACTOR_GBNF_SPEAK,
      slotId: Math.max(0, actorSlot),
      lora: actorCfg.lora,
      settings,
      geminiThinkingFallback: "minimal",
    });

    nextSubtext = parsed.private_subtext ?? targetBeat.private_subtext;
    nextTactic = TACTICS.includes(parsed.tactic) ? parsed.tactic : targetBeat.tactic;
    const proposedAction = parsed.physical_action ?? targetBeat.resolved_action ?? "holds still.";
    nextDialogue = targetBeat.impulse_type === "SILENT_ACTION" ? null : parsed.dialogue;

    const validProb = await checkPhysicsWithSystemOne(
      packet,
      prevNode.world_state,
      actor.name,
      proposedAction,
      settings
    );
    if (validProb >= settings.thresholds.physicsAutoApproveMin) {
      nextAction = proposedAction;
      nextWorldState = prevNode.world_state;
      nextPhysics = {
        valid_probability: validProb,
        action_approved: true,
        resolved_action: proposedAction,
        state_patches: [],
        ambient_event: null,
        escalated_to_world_llm: false,
      };
    } else {
      const worldRes = await runWorldEngine(
        packet,
        prevNode.world_state,
        actor.name,
        proposedAction,
        false,
        settings
      );
      nextAction = worldRes.resolved_action;
      nextAmbient = worldRes.ambient_event;
      nextWorldState = applyStatePatches(prevNode.world_state, worldRes.state_patches);
      nextPhysics = {
        valid_probability: validProb,
        action_approved: worldRes.action_approved,
        resolved_action: worldRes.resolved_action,
        state_patches: worldRes.state_patches,
        ambient_event: worldRes.ambient_event,
        escalated_to_world_llm: true,
      };
    }
  }

  let refinedBeat: BeatNode;
  let warningsCount = 0;
  const priorUpstreamState = structuredClone(targetBeat.world_state);

  if (mode === "in_place") {
    refinedBeat = {
      ...targetBeat,
      private_subtext: nextSubtext,
      tactic: nextTactic,
      resolved_action: nextAction,
      dialogue: nextDialogue,
      ambient_event: nextAmbient,
      world_state: nextWorldState,
      consumed_whisper: instruction,
      physics_check: nextPhysics,
      revision_history: priorHistory,
      continuity_warnings: [],
    };
    tree.nodes[targetBeat.beat_id] = refinedBeat;
    if (tail.length > 0) {
      warningsCount = await auditTailContinuity(
        packet,
        tree,
        refinedBeat,
        tail.map((b) => b.beat_id),
        settings,
        priorUpstreamState,
        true
      );
    }
  } else {
    tree.take_counter += 1;
    const newBranchName = `take_${tree.take_counter}`;
    tree.current_branch_name = newBranchName;
    const { seq, beat_id } = nextBeatId(tree.seq);
    tree.seq = seq;
    refinedBeat = {
      ...structuredClone(targetBeat),
      beat_id,
      parent_id: targetBeat.parent_id,
      branch_name: newBranchName,
      private_subtext: nextSubtext,
      tactic: nextTactic,
      resolved_action: nextAction,
      dialogue: nextDialogue,
      ambient_event: nextAmbient,
      world_state: nextWorldState,
      consumed_whisper: instruction,
      physics_check: nextPhysics,
      revision_history: priorHistory,
      refined_from_beat_id: targetBeat.beat_id,
      continuity_warnings: [],
      created_at: new Date().toISOString(),
    };
    tree.nodes[beat_id] = refinedBeat;
    const spliced = spliceLockedTail(tree, tail, beat_id, newBranchName, "fork");
    tree.head_id = spliced.finalHeadId;
    if (spliced.tailIds.length > 0) {
      warningsCount = await auditTailContinuity(
        packet,
        tree,
        refinedBeat,
        spliced.tailIds,
        settings,
        priorUpstreamState,
        true
      );
    }
  }

  return { tree, refined_beat: refinedBeat, warnings_count: warningsCount };
}

/**
 * 8. WHOLE-RUN SCENE EVALUATION & OBJECTIVE TRACKING (On-demand)
 */
export async function executeEvaluateScene(
  packet: CanovaccioPacket,
  inputTree: TakeTreeState,
  priorObjective: string | null | undefined,
  rawSettings?: unknown
): Promise<EvaluateSceneResponse> {
  const settings = clampEngineSettings(rawSettings);
  const tree = structuredClone(inputTree);
  const branch = getBranch(tree);
  if (branch.length <= 1) {
    throw Object.assign(new Error("Generate at least one beat before evaluating the scene."), {
      statusCode: 400,
    });
  }

  const numMap = getBeatDisplayNumberMap(branch);
  const existingSuggestions: SceneSuggestion[] = tree.scene_evaluation?.suggestions
    ? structuredClone(tree.scene_evaluation.suggestions)
    : [];
  // Only "proposed" and "rejected" suggestions are blocked from being re-proposed.
  // Deleted suggestions are absent from this list and may naturally come back.
  const excludedSuggestions = existingSuggestions.filter(
    (s) => s.status === "proposed" || s.status === "rejected"
  );
  const describeSuggestionTarget = (s: SceneSuggestion) =>
    s.action === "refine_beat"
      ? `refine_beat on ${formatBeatNumber(s.target_beat_id, numMap)} (${s.target_beat_id})`
      : `retake_section ${formatBeatNumber(s.section_start_beat_id, numMap)}..${formatBeatNumber(s.section_end_beat_id, numMap)} (${s.section_start_beat_id}..${s.section_end_beat_id})`;

  const exclusionBlock =
    excludedSuggestions.length > 0
      ? excludedSuggestions
          .map(
            (s, idx) =>
              `  ${idx + 1}. [${s.status.toUpperCase()}] ${describeSuggestionTarget(s)} — "${s.instruction}"`
          )
          .join("\n")
      : "(none)";

  const systemInstruction = `You are a senior Script Editor and Stage Director evaluating an entire rehearsal run.
Assess the run against the scene spine, starting/ending polarity, soft beats, rhythm arc, and any continuity warnings.

Emit:
- objective: ONE crisp, concrete dramatic/editorial objective for this scene pass. If a prior objective was given, keep it unless clearly obsolete.
- objective_status: "reached" if the run genuinely achieves the objective, "needs_revision" if a specific beat or section weakens it, or "active" if more scene beats are needed first.
- diagnosis: Short honest critique (1-3 sentences) highlighting what works and the biggest gap.
- recommended_action:
  - "refine_beat" when ONE specific beat can be sharpened in place (set target_beat_id + suggested_instruction addressed to that beat's owner).
  - "retake_section" when a consecutive stretch of beats (1 or more) feels flat, rushed, repetitive, or broken (set section_start_beat_id + section_end_beat_id + suggested_instruction describing the goal).
  - "none" when the objective is reached or no distinct new revision suggestion remains.
- suggestion_reason: A concise 1-sentence reason explaining why this specific beat/section suggestion helps (or null when recommended_action is "none").
- preserve_elements: Array of 0-4 short, spoiler-free concrete elements (props, physical actions, positions, or motifs) from the target beat/section that MUST be maintained during the edit so downstream locked beats keep making sense (e.g. "Elena's wet leather glove resting on the table"). NEVER quote future dialogue lines in preserve_elements. Return [] when recommended_action is "none".

IMPORTANT: Do NOT re-propose any suggestion listed under [ALREADY PROPOSED OR REJECTED SUGGESTIONS] (same target and same idea). Look for a DIFFERENT, valuable beat or angle to improve — or return recommended_action "none" if no fresh suggestion genuinely improves the scene.
Use ONLY real beat_id values from the log (never "beat_000").`;

  const input = `[CANOVACCIO]
Spine: ${packet.spine}
Polarity: ${packet.start_polarity} -> ${packet.end_polarity}
Rhythm arc: ${packet.rhythm_arc?.trim() || "(none)"}
Soft beats:
${packet.soft_beats.map((b, i) => `  ${i + 1}. ${b}`).join("\n")}
Prior objective: ${priorObjective?.trim() || "(none yet — formulate one)"}

[ALREADY PROPOSED OR REJECTED SUGGESTIONS — DO NOT RE-PROPOSE]
${exclusionBlock}

[FULL REHEARSAL LOG]
${serializeBranchForDirector(branch)}

[EXISTING CONTINUITY WARNINGS]
${
  branch
    .filter((b) => b.continuity_warnings?.length)
    .map(
      (b) =>
        `${b.beat_id}: ${(b.continuity_warnings ?? []).map((w) => w.detail).join(" | ")}`
    )
    .join("\n") || "(none)"
}`;

  const schema = {
    type: "object",
    additionalProperties: false,
    required: [
      "objective",
      "objective_status",
      "diagnosis",
      "recommended_action",
      "target_beat_id",
      "section_start_beat_id",
      "section_end_beat_id",
      "suggested_instruction",
      "suggestion_reason",
    ],
    properties: {
      objective: { type: "string" },
      objective_status: { type: "string", enum: ["active", "needs_revision", "reached"] },
      diagnosis: { type: "string" },
      recommended_action: { type: "string", enum: ["refine_beat", "retake_section", "none"] },
      target_beat_id: { type: ["string", "null"] },
      section_start_beat_id: { type: ["string", "null"] },
      section_end_beat_id: { type: ["string", "null"] },
      suggested_instruction: { type: ["string", "null"] },
      suggestion_reason: { type: ["string", "null"] },
      preserve_elements: { type: "array", items: { type: "string" } },
    },
  };

  const directorCfg = resolveRoleConfig(settings, "director");
  const parsed = await generateStructuredJson<
    Omit<SceneEvaluation, "evaluated_head_id" | "created_at" | "suggestions"> & {
      suggestion_reason: string | null;
      preserve_elements: string[];
    }
  >({
    context: "Scene Evaluation",
    model: directorCfg.model,
    params: directorCfg.params,
    systemInstruction,
    messages: [
      { role: "system", content: systemInstruction },
      { role: "user", content: input },
    ],
    userInput: input,
    jsonSchema: schema,
    slotId: 2,
    lora: directorCfg.lora,
    settings,
    geminiThinkingFallback: "low",
  });

  const nonRootIds = branch.filter((b) => b.impulse_type !== "START").map((b) => b.beat_id);
  const validIds = new Set(nonRootIds);
  let targetBeatId =
    parsed.target_beat_id && validIds.has(parsed.target_beat_id)
      ? parsed.target_beat_id
      : null;
  let sectionStart =
    parsed.section_start_beat_id && validIds.has(parsed.section_start_beat_id)
      ? parsed.section_start_beat_id
      : null;
  let sectionEnd =
    parsed.section_end_beat_id && validIds.has(parsed.section_end_beat_id)
      ? parsed.section_end_beat_id
      : null;

  if (sectionStart && sectionEnd) {
    if (nonRootIds.indexOf(sectionEnd) < nonRootIds.indexOf(sectionStart)) {
      const tmp = sectionStart;
      sectionStart = sectionEnd;
      sectionEnd = tmp;
    }
  } else {
    sectionStart = null;
    sectionEnd = null;
  }

  let recAction = parsed.recommended_action;
  if (recAction === "refine_beat" && !targetBeatId) {
    targetBeatId = nonRootIds[nonRootIds.length - 1] ?? null;
  }
  if (recAction === "retake_section" && (!sectionStart || !sectionEnd)) {
    recAction = "none";
  }

  const trimmedInst = parsed.suggested_instruction?.trim() || null;
  const trimmedReason =
    parsed.suggestion_reason?.trim() || parsed.diagnosis.trim();
  const nextSuggestions = [...existingSuggestions];

  if (recAction !== "none" && trimmedInst) {
    const norm = (t: string) =>
      t
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    const candKey =
      recAction === "refine_beat"
        ? `refine:${targetBeatId}`
        : `retake:${sectionStart}:${sectionEnd}`;
    const candNorm = norm(trimmedInst);

    const isDuplicate = excludedSuggestions.some((s) => {
      const sKey =
        s.action === "refine_beat"
          ? `refine:${s.target_beat_id}`
          : `retake:${s.section_start_beat_id}:${s.section_end_beat_id}`;
      if (sKey !== candKey) return false;
      const sNorm = norm(s.instruction);
      if (sNorm === candNorm) return true;
      const a = new Set(sNorm.split(" ").filter((w) => w.length >= 4));
      const b = new Set(candNorm.split(" ").filter((w) => w.length >= 4));
      if (a.size === 0 || b.size === 0) return false;
      let shared = 0;
      for (const w of a) if (b.has(w)) shared += 1;
      return shared / Math.min(a.size, b.size) >= 0.6;
    });

    if (!isDuplicate) {
      const cleanPreserve = (parsed.preserve_elements ?? [])
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, 5);
      nextSuggestions.unshift({
        id: `sug_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        action: recAction,
        target_beat_id: recAction === "refine_beat" ? targetBeatId : null,
        section_start_beat_id: recAction === "retake_section" ? sectionStart : null,
        section_end_beat_id: recAction === "retake_section" ? sectionEnd : null,
        instruction: trimmedInst,
        ...(cleanPreserve.length > 0 ? { preserve_elements: cleanPreserve } : {}),
        reason: trimmedReason,
        status: "proposed",
        created_at: new Date().toISOString(),
      });
    } else {
      recAction = "none";
    }
  }

  const evaluation: SceneEvaluation = {
    objective: parsed.objective.trim(),
    objective_status: parsed.objective_status,
    diagnosis: parsed.diagnosis.trim(),
    recommended_action: recAction,
    target_beat_id: recAction === "refine_beat" ? targetBeatId : null,
    section_start_beat_id: recAction === "retake_section" ? sectionStart : null,
    section_end_beat_id: recAction === "retake_section" ? sectionEnd : null,
    suggested_instruction: recAction !== "none" ? trimmedInst : null,
    suggestions: nextSuggestions,
    evaluated_head_id: tree.head_id,
    created_at: new Date().toISOString(),
  };

  tree.scene_evaluation = evaluation;
  return { tree, evaluation };
}

/**
 * 9. BRIDGE READINESS CHECK (During active variable-length Section Retake)
 */
export async function executeBridgeReadiness(
  packet: CanovaccioPacket,
  inputTree: TakeTreeState,
  rawSettings?: unknown
): Promise<BridgeReadinessResponse> {
  const settings = clampEngineSettings(rawSettings);
  const tree = structuredClone(inputTree);
  const session = tree.section_retake;
  if (!session?.active) {
    throw Object.assign(new Error("No active section retake to evaluate."), {
      statusCode: 400,
    });
  }

  const branch = getBranch(tree);
  const firstTail =
    session.locked_tail_beat_ids.length > 0
      ? tree.nodes[session.locked_tail_beat_ids[0]]
      : null;
  const originalSection = getOriginalSectionBeats(tree, session);
  const preserveElements = (session.preserve_elements ?? [])
    .map((item) => item.trim())
    .filter(Boolean);
  const retakeBeats = branch.filter((b) => session.generated_beat_ids.includes(b.beat_id));
  const recentBeats = retakeBeats.length > 0 ? retakeBeats : branch.slice(-6);

  const systemInstruction = `You are the Director checking whether a variable-length retaken middle section is ready to organically bridge back into the locked tail beat.
Do NOT enforce a fixed beat count — readiness is driven by dramatic intent, emotional temperature, character positioning, AND physical/prop anchor continuity.

CRITICAL ANCHOR CHECK:
- Inspect \`first_locked_tail_beat\` and \`must_preserve_elements\`. Every concrete prop, object, physical cue, or motif referenced by \`first_locked_tail_beat\` (for example: dialogue saying "That leather..." requires a leather glove/object already visible on stage!) MUST actually be established in \`retaken_section_so_far\` (or still active from \`prefix_before_retake\`).
- If ANY required anchor is missing, dropped, or replaced by a different object/action (e.g. coat keys instead of a wet leather glove), you MUST:
  1. List each missing item concisely in \`missing_anchors\` (spoiler-free — do NOT quote future dialogue).
  2. Set \`ready: false\` and \`confidence_label\` to \`"Low"\` or \`"Medium"\` (NEVER \`"High"\`!).
  3. Point \`suggested_next_focus\` directly at establishing the missing anchor on stage.
- Only return \`ready: true\` with empty \`missing_anchors: []\` when a single Bridge Beat can hand off cleanly into \`first_locked_tail_beat\`.`;

  const prefixBeat = branch.find((b) => b.beat_id === session.prefix_beat_id) ?? null;
  const input = JSON.stringify({
    scene_spine: packet.spine,
    section_goal_change: session.objective,
    must_preserve_elements: preserveElements,
    original_replaced_section: originalSection.map(summarizeBeatForDirector),
    prefix_before_retake: prefixBeat ? summarizeBeatForDirector(prefixBeat) : null,
    beats_generated_in_retake: session.generated_beat_ids.length,
    retaken_section_so_far: recentBeats.map(summarizeBeatForDirector),
    first_locked_tail_beat: firstTail
      ? {
          beat_id: firstTail.beat_id,
          speaker: firstTail.speaker_name,
          subtext: firstTail.private_subtext,
          action: firstTail.resolved_action,
          dialogue: firstTail.dialogue,
          ambient_event: firstTail.ambient_event,
        }
      : null,
  });

  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["ready", "confidence_label", "reason", "suggested_next_focus", "missing_anchors"],
    properties: {
      ready: { type: "boolean" },
      confidence_label: { type: "string", enum: ["Low", "Medium", "High"] },
      reason: { type: "string" },
      suggested_next_focus: { type: ["string", "null"] },
      missing_anchors: { type: "array", items: { type: "string" } },
    },
  };

  const directorCfg = resolveRoleConfig(settings, "director");
  const parsed = await generateStructuredJson<
    Omit<BridgeReadiness, "evaluated_at"> & { missing_anchors: string[] }
  >({
    context: "Bridge Readiness",
    model: directorCfg.model,
    params: directorCfg.params,
    systemInstruction,
    messages: [
      { role: "system", content: systemInstruction },
      { role: "user", content: input },
    ],
    userInput: input,
    jsonSchema: schema,
    slotId: 2,
    lora: directorCfg.lora,
    settings,
    geminiThinkingFallback: "low",
  });

  const missingAnchors = (parsed.missing_anchors ?? [])
    .map((item) => item.trim())
    .filter(Boolean);
  const gatedReady = missingAnchors.length > 0 ? false : Boolean(parsed.ready);
  const gatedConfidence: BridgeReadiness["confidence_label"] =
    missingAnchors.length > 0 && parsed.confidence_label === "High"
      ? "Medium"
      : parsed.confidence_label;

  const readiness: BridgeReadiness = {
    ready: gatedReady,
    confidence_label: gatedConfidence,
    reason: parsed.reason.trim(),
    suggested_next_focus: parsed.suggested_next_focus?.trim() || null,
    ...(missingAnchors.length > 0 ? { missing_anchors: missingAnchors } : {}),
    evaluated_at: new Date().toISOString(),
  };

  tree.section_retake = { ...session, bridge_readiness: readiness };
  return { tree, readiness };
}

interface BridgePlanOutput {
  target_actor: string;
  impulse_type: Exclude<ImpulseType, "START">;
  instruction: string;
  rationale: string;
}

interface BridgeOverlapCheckResult {
  has_conflict: boolean;
  conflict_type: BridgeOverlapConflictType | null;
  detail: string | null;
  fix_guidance: string | null;
}

async function planBridgeDirective(
  packet: CanovaccioPacket,
  branch: BeatNode[],
  firstTail: BeatNode | null,
  secondTail: BeatNode | null,
  objective: string,
  settings: EngineSettings,
  preserveElements?: string[],
  originalSection?: BeatNode[],
  retryFeedback?: {
    previous_plan: BridgePlanOutput;
    previous_beat: BeatNode;
    conflict_type: BridgeOverlapConflictType;
    conflict_detail: string;
    fix_guidance: string | null;
  }
): Promise<BridgePlanOutput> {
  const actorIds = packet.actors.map((a) => a.id);
  const validTargets = [...actorIds, "WORLD"];
  const prevNode = branch[branch.length - 1];
  const cleanPreserve = (preserveElements ?? []).map((s) => s.trim()).filter(Boolean);

  const systemInstruction = `You are the Director steering a BRIDGE BEAT (Beat N) that transitions a retaken section INTO an existing locked tail beat (Beat N+1).

CRITICAL SETUP-VS-PAYOFF & ANCHOR CONTRACT:
- Beat N+1 (the first locked tail beat) is OFF-LIMITS and happens AFTER this bridge beat. You are NOT replacing Beat N+1.
- Beat N must CREATE THE OPENING, CUE, QUESTION, PROVOCATION, OR PHYSICAL PRECONDITION that naturally triggers Beat N+1 next.
- CHECK ANCHORS FIRST: If \`must_preserve_elements\` OR any physical prop/object/motif referenced by \`locked_next_beat_OFF_LIMITS\` (e.g. a wet leather glove if Beat N+1 says "that leather...") is NOT yet present in \`recent_active_beats\`, then Beat N's \`instruction\` MUST establish that concrete physical object/state on stage (without spoiling Beat N+1's future dialogue)!
- NEVER instruct the actor to say, paraphrase, echo, or hint at Beat N+1's line, revelation, decision, or conclusion.
- NEVER instruct the actor to perform Beat N+1's physical action or prop change early.
- You may choose ANY valid target_actor (or "WORLD"). If you choose the SAME speaker who owns Beat N+1, Beat N MUST be a distinct prior beat (a pause, unspoken reaction, setup movement, or opening beat — never a duplicate of Beat N+1).
- Do NOT spoil or quote Beat N+1's future dialogue in your private instruction to the actor.
${retryFeedback ? "\nTHIS IS A REFINEMENT RETRY: Your previous bridge directive caused a conflict with Beat N+1. Craft a materially different lead-in directive that fixes the exact conflict reported below (you may change target_actor or impulse_type if that creates a cleaner handoff)." : ""}

Choose \`target_actor\`, \`impulse_type\`, a crisp playable \`instruction\` (setup only — leave the beat open for Beat N+1), and a brief \`rationale\` explaining how Beat N sets up Beat N+1 without overlapping it.`;

  const input = JSON.stringify({
    scene_spine: packet.spine,
    section_goal_change: objective,
    must_preserve_elements: cleanPreserve,
    original_replaced_section: (originalSection ?? []).map(summarizeBeatForDirector),
    valid_targets: validTargets,
    recent_active_beats: branch.slice(-6).map((b) => ({
      speaker: b.speaker_name,
      subtext: b.private_subtext,
      action: b.resolved_action,
      dialogue: b.dialogue,
    })),
    locked_next_beat_OFF_LIMITS: firstTail
      ? {
          role: "Beat N+1 (MUST happen AFTER the bridge beat — do NOT enact, paraphrase, or pre-empt)",
          speaker_id: firstTail.speaker_id,
          speaker_name: firstTail.speaker_name,
          impulse_type: firstTail.impulse_type,
          action: firstTail.resolved_action,
          dialogue: firstTail.dialogue,
          ambient_event: firstTail.ambient_event,
        }
      : null,
    following_beat_context: secondTail
      ? {
          speaker_name: secondTail.speaker_name,
          action: secondTail.resolved_action,
          dialogue: secondTail.dialogue,
        }
      : null,
    ...(retryFeedback
      ? {
          previous_attempt_conflict: {
            previous_plan: retryFeedback.previous_plan,
            previous_generated_beat: {
              speaker: retryFeedback.previous_beat.speaker_name,
              impulse_type: retryFeedback.previous_beat.impulse_type,
              action: retryFeedback.previous_beat.resolved_action,
              dialogue: retryFeedback.previous_beat.dialogue,
              ambient_event: retryFeedback.previous_beat.ambient_event,
            },
            conflict_type: retryFeedback.conflict_type,
            conflict_detail: retryFeedback.conflict_detail,
            fix_guidance: retryFeedback.fix_guidance,
          },
        }
      : {}),
  });

  const bridgeSchema = {
    type: "object",
    additionalProperties: false,
    required: ["target_actor", "impulse_type", "instruction", "rationale"],
    properties: {
      target_actor: { type: "string", enum: validTargets },
      impulse_type: {
        type: "string",
        enum: ["SPEAK", "SILENT_ACTION", "INTERRUPT", "WORLD_BEAT"],
      },
      instruction: { type: "string" },
      rationale: { type: "string" },
    },
  };

  const directorCfg = resolveRoleConfig(settings, "director");
  const plan = await generateStructuredJson<BridgePlanOutput>({
    context: retryFeedback ? "Director Bridge Plan (Retry)" : "Director Bridge Plan",
    model: directorCfg.model,
    params: directorCfg.params,
    systemInstruction,
    messages: [
      { role: "system", content: systemInstruction },
      { role: "user", content: input },
    ],
    userInput: input,
    jsonSchema: bridgeSchema,
    slotId: 2,
    lora: directorCfg.lora,
    settings,
    geminiThinkingFallback: "low",
  });

  const targetActor = validTargets.includes(plan.target_actor)
    ? plan.target_actor
    : actorIds[0];
  let impulse: Exclude<ImpulseType, "START"> =
    targetActor === "WORLD" ? "WORLD_BEAT" : plan.impulse_type;
  if (impulse === "WORLD_BEAT" && targetActor !== "WORLD") {
    impulse = "SPEAK";
  }
  if (impulse === "INTERRUPT" && (!prevNode?.dialogue || prevNode.speaker_id === "WORLD")) {
    impulse = "SPEAK";
  }

  return {
    target_actor: targetActor,
    impulse_type: impulse,
    instruction: plan.instruction.trim(),
    rationale: plan.rationale.trim(),
  };
}

async function runBridgeTurnCandidate(
  packet: CanovaccioPacket,
  branch: BeatNode[],
  prevNode: BeatNode,
  plan: BridgePlanOutput,
  bridgeNote: BridgeNote,
  settings: EngineSettings
): Promise<BeatNode> {
  const draftId = "bridge_draft";
  if (plan.target_actor === "WORLD") {
    const worldRes = await runWorldEngine(
      packet,
      prevNode.world_state,
      null,
      null,
      true,
      settings,
      `${bridgeNote.instruction} (Create only a subtle environmental cue/opening that leads into what follows — do not resolve the scene beat.)`
    );
    return {
      beat_id: draftId,
      parent_id: prevNode.beat_id,
      branch_name: prevNode.branch_name,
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
      consumed_whisper: bridgeNote.instruction,
      bridge_note: bridgeNote,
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
  }

  const actorSlot = packet.actors.findIndex((a) => a.id === plan.target_actor);
  const actor = packet.actors[actorSlot];
  const proposal = await runActorTurn(
    packet,
    actor.id,
    actor.name,
    actorSlot,
    branch,
    plan.impulse_type,
    `[TRANSITION LEAD-IN]: ${bridgeNote.instruction} — Play ONLY the opening/cue that hands the moment forward. Do NOT jump ahead to resolve the beat or deliver a final answer.`,
    settings
  );
  const validProb = await checkPhysicsWithSystemOne(
    packet,
    prevNode.world_state,
    actor.name,
    proposal.physical_action,
    settings
  );
  let physicsCheck: PhysicsCheckResult;
  let nextWorldState = prevNode.world_state;
  if (validProb >= settings.thresholds.physicsAutoApproveMin) {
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
      false,
      settings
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
  const interruptOverride =
    plan.impulse_type === "INTERRUPT" && prevNode.dialogue
      ? computeInterruptCut(prevNode.dialogue, settings.guardrails.interruptCutRatio)
      : null;

  return {
    beat_id: draftId,
    parent_id: prevNode.beat_id,
    branch_name: prevNode.branch_name,
    speaker_id: actor.id,
    speaker_name: actor.name,
    impulse_type: plan.impulse_type,
    private_subtext: proposal.private_subtext,
    tactic: proposal.tactic,
    resolved_action: physicsCheck.resolved_action,
    dialogue: proposal.dialogue,
    interrupted_dialogue_override: interruptOverride,
    ambient_event: physicsCheck.ambient_event,
    world_state: nextWorldState,
    consumed_whisper: bridgeNote.instruction,
    bridge_note: bridgeNote,
    physics_check: physicsCheck,
    created_at: new Date().toISOString(),
  };
}

async function checkBridgeHandoffOverlap(
  packet: CanovaccioPacket,
  candidateBeat: BeatNode,
  firstTail: BeatNode,
  settings: EngineSettings,
  recentRetakeBeats?: BeatNode[],
  preserveElements?: string[]
): Promise<BridgeOverlapCheckResult> {
  const lexical = detectBridgeLexicalOverlap(candidateBeat, firstTail);
  if (lexical) {
    return {
      has_conflict: true,
      conflict_type: lexical.conflict_type,
      detail: lexical.detail,
      fix_guidance:
        "Choose a distinct setup cue, question, reaction, or silence that leads INTO the locked tail beat without repeating its line or action.",
    };
  }

  const systemInstruction = `You are a Script Supervisor checking whether a newly generated BRIDGE BEAT (Beat N) cleanly LEADS INTO the first locked tail beat (Beat N+1) — or accidentally replaces, duplicates, pre-empts it, OR leaves a required physical/prop anchor missing.
Flag \`has_conflict: true\` ONLY if Beat N (taken together with \`recent_retake_beats\`):
- \`dialogue_echo\`: paraphrases, echoes, or steals the substance of Beat N+1's line or revelation
- \`action_duplicate\`: performs the same physical move or prop change Beat N+1 performs
- \`preempts_beat\`: resolves, answers, or completes the dramatic turn that Beat N+1 is supposed to trigger
- \`same_speaker_redundant\`: same speaker delivers two overlapping beats back-to-back instead of a distinct prior setup beat (pause/silent reaction/opening)
- \`missing_anchor\`: a concrete prop, object, state, or motif from \`must_preserve_elements\` OR directly referenced by Beat N+1 (e.g. "That leather..." requiring a leather glove visible on stage) is missing or was replaced by a different object
If Beat N creates a clean opening with every required anchor established so Beat N+1 plays naturally next, return \`has_conflict: false\` with nulls.`;

  const input = JSON.stringify({
    scene_spine: packet.spine,
    must_preserve_elements: (preserveElements ?? []).map((s) => s.trim()).filter(Boolean),
    recent_retake_beats: (recentRetakeBeats ?? []).slice(-6).map(summarizeBeatForDirector),
    candidate_bridge_beat_N: {
      speaker_id: candidateBeat.speaker_id,
      speaker_name: candidateBeat.speaker_name,
      impulse_type: candidateBeat.impulse_type,
      action: candidateBeat.resolved_action,
      dialogue: candidateBeat.dialogue,
      ambient_event: candidateBeat.ambient_event,
    },
    locked_next_beat_N_plus_1: {
      speaker_id: firstTail.speaker_id,
      speaker_name: firstTail.speaker_name,
      impulse_type: firstTail.impulse_type,
      action: firstTail.resolved_action,
      dialogue: firstTail.dialogue,
      ambient_event: firstTail.ambient_event,
    },
  });

  const schema = {
    type: "object",
    additionalProperties: false,
    required: ["has_conflict", "conflict_type", "detail", "fix_guidance"],
    properties: {
      has_conflict: { type: "boolean" },
      conflict_type: {
        type: ["string", "null"],
        enum: [
          "dialogue_echo",
          "action_duplicate",
          "preempts_beat",
          "same_speaker_redundant",
          "missing_anchor",
          null,
        ],
      },
      detail: { type: ["string", "null"] },
      fix_guidance: { type: ["string", "null"] },
    },
  };

  try {
    const directorCfg = resolveRoleConfig(settings, "director");
    return await generateStructuredJson<BridgeOverlapCheckResult>({
      context: "Bridge Handoff Check",
      model: directorCfg.model,
      params: directorCfg.params,
      systemInstruction,
      messages: [
        { role: "system", content: systemInstruction },
        { role: "user", content: input },
      ],
      userInput: input,
      jsonSchema: schema,
      slotId: 2,
      lora: directorCfg.lora,
      settings,
      geminiThinkingFallback: "low",
    });
  } catch {
    return {
      has_conflict: false,
      conflict_type: null,
      detail: null,
      fix_guidance: null,
    };
  }
}

/**
 * 10. AUTO-DIRECTED BRIDGE BEAT
 * Director auto-crafts a setup-only lead-in directive into the first locked tail beat,
 * executes that turn, auto-checks for overlap/pre-emption, refines & retries once if a
 * conflict is detected, then splices locked tail beats back on and runs the continuity audit.
 */
export async function executeBridgeBeat(
  packet: CanovaccioPacket,
  inputTree: TakeTreeState,
  rawSettings?: unknown
): Promise<BridgeBeatResponse> {
  const settings = clampEngineSettings(rawSettings);
  const tree = structuredClone(inputTree);
  const session = tree.section_retake;
  if (!session?.active) {
    throw Object.assign(new Error("No active section retake to bridge."), {
      statusCode: 400,
    });
  }

  const branch = getBranch(tree);
  const prevNode = branch[branch.length - 1];
  const tailBeats = session.locked_tail_beat_ids
    .map((id) => tree.nodes[id])
    .filter(Boolean);
  const firstTail = tailBeats[0] ?? null;
  const secondTail = tailBeats[1] ?? null;
  const originalSection = getOriginalSectionBeats(tree, session);
  const preserveElements = (session.preserve_elements ?? [])
    .map((item) => item.trim())
    .filter(Boolean);

  // Attempt 1: Plan & execute setup-only lead-in beat
  const firstPlan = await planBridgeDirective(
    packet,
    branch,
    firstTail,
    secondTail,
    session.objective,
    settings,
    preserveElements,
    originalSection
  );
  let bridgeNote: BridgeNote = {
    target_tail_beat_id: firstTail?.beat_id ?? "",
    target_actor: firstPlan.target_actor,
    impulse_type: firstPlan.impulse_type,
    instruction: firstPlan.instruction,
    rationale: firstPlan.rationale,
    created_at: new Date().toISOString(),
  };
  let candidateBeat = await runBridgeTurnCandidate(
    packet,
    branch,
    prevNode,
    firstPlan,
    bridgeNote,
    settings
  );

  // Attempt 2 (once): Auto-check overlap & missing anchors against first locked tail beat & refine if needed
  if (firstTail) {
    const overlap = await checkBridgeHandoffOverlap(
      packet,
      candidateBeat,
      firstTail,
      settings,
      branch,
      preserveElements
    );
    if (overlap.has_conflict && overlap.conflict_type) {
      const conflictDetail =
        overlap.detail?.trim() || "Bridge beat overlapped with the first locked tail beat.";
      const retryPlan = await planBridgeDirective(
        packet,
        branch,
        firstTail,
        secondTail,
        session.objective,
        settings,
        preserveElements,
        originalSection,
        {
          previous_plan: firstPlan,
          previous_beat: candidateBeat,
          conflict_type: overlap.conflict_type,
          conflict_detail: conflictDetail,
          fix_guidance: overlap.fix_guidance,
        }
      );
      bridgeNote = {
        target_tail_beat_id: firstTail.beat_id,
        target_actor: retryPlan.target_actor,
        impulse_type: retryPlan.impulse_type,
        instruction: retryPlan.instruction,
        rationale: retryPlan.rationale,
        refined_after_overlap: true,
        overlap_conflict_type: overlap.conflict_type,
        overlap_conflict_detail: conflictDetail,
        created_at: new Date().toISOString(),
      };
      candidateBeat = await runBridgeTurnCandidate(
        packet,
        branch,
        prevNode,
        retryPlan,
        bridgeNote,
        settings
      );
    }
  }

  // Commit final bridge beat with a clean sequential internal ID (no discarded seq gaps)
  const { seq, beat_id } = nextBeatId(tree.seq);
  tree.seq = seq;
  const bridgeBeat: BeatNode = {
    ...candidateBeat,
    beat_id,
    parent_id: tree.head_id,
    branch_name: tree.current_branch_name,
    bridge_note: bridgeNote,
  };
  tree.nodes[bridgeBeat.beat_id] = bridgeBeat;

  // Capture pre-splice upstream state BEFORE spliceLockedTail overwrites parent_id
  const priorUpstreamState =
    firstTail?.parent_id && tree.nodes[firstTail.parent_id]
      ? structuredClone(tree.nodes[firstTail.parent_id].world_state)
      : null;

  // Phase 3: Splice locked tail beats back onto the bridge beat
  const spliced = spliceLockedTail(
    tree,
    tailBeats,
    bridgeBeat.beat_id,
    tree.current_branch_name,
    session.mode
  );
  tree.head_id = spliced.finalHeadId;
  tree.section_retake = null;

  let warningsCount = 0;
  if (spliced.tailIds.length > 0) {
    warningsCount = await auditTailContinuity(
      packet,
      tree,
      bridgeBeat,
      spliced.tailIds,
      settings,
      priorUpstreamState,
      true
    );
  }

  return { tree, bridge_beat: bridgeBeat, warnings_count: warningsCount };
}
