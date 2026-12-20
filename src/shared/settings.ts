import type {
  ActorProfileOverride,
  ArbiterProvider,
  CoreRoleKey,
  EngineSettings,
  InferenceProvider,
  LoraOverride,
  ModelParams,
  RoleModelConfig,
  ThinkingLevel,
} from "./types.js";

export const DEFAULT_GEMINI_GEN_MODEL = "gemini-helium";
export const DEFAULT_GEMINI_DECISION_MODEL = "gemini-decision-2";

export const CORE_ROLE_KEYS: CoreRoleKey[] = [
  "arbiter",
  "actor",
  "world",
  "director",
  "playwright",
];

export const DEFAULT_MODEL_PARAMS: ModelParams = {
  contextSize: 16384,
  thinkingLevel: "minimal",
  temperature: 0.78,
  topP: 0.92,
  repeatPenalty: 1.08,
  maxTokens: 512,
};

export function createDefaultRoleConfigs(): Record<CoreRoleKey, RoleModelConfig> {
  return {
    arbiter: {
      model: DEFAULT_GEMINI_DECISION_MODEL,
      params: { ...DEFAULT_MODEL_PARAMS, thinkingLevel: "minimal", maxTokens: 320, temperature: 0.2 },
      lora: null,
    },
    actor: {
      model: DEFAULT_GEMINI_GEN_MODEL,
      params: { ...DEFAULT_MODEL_PARAMS, thinkingLevel: "minimal", maxTokens: 512, temperature: 0.78 },
      lora: null,
    },
    world: {
      model: DEFAULT_GEMINI_GEN_MODEL,
      params: { ...DEFAULT_MODEL_PARAMS, thinkingLevel: "minimal", maxTokens: 420, temperature: 0.55 },
      lora: null,
    },
    director: {
      model: DEFAULT_GEMINI_GEN_MODEL,
      params: { ...DEFAULT_MODEL_PARAMS, thinkingLevel: "low", maxTokens: 640, temperature: 0.45 },
      lora: null,
    },
    playwright: {
      model: DEFAULT_GEMINI_GEN_MODEL,
      params: { ...DEFAULT_MODEL_PARAMS, thinkingLevel: "low", maxTokens: 1600, temperature: 0.65 },
      lora: null,
    },
  };
}

export const DEFAULT_ENGINE_SETTINGS: EngineSettings = {
  provider: "gemini",
  arbiterProvider: "auto",
  runtimeTarget: "node",
  endpoints: {
    llamaBaseUrl: "",
    kevBaseUrl: "",
    openAiCompatBaseUrl: "",
    pythonBackendUrl: "",
  },
  roleConfigs: createDefaultRoleConfigs(),
  actorProfiles: {},
  roleModels: {
    arbiter: DEFAULT_GEMINI_DECISION_MODEL,
    actorDefault: DEFAULT_GEMINI_GEN_MODEL,
    world: DEFAULT_GEMINI_GEN_MODEL,
    director: DEFAULT_GEMINI_GEN_MODEL,
    playwright: DEFAULT_GEMINI_GEN_MODEL,
  },
  actorModelOverrides: {},
  actorLoraOverrides: {},
  params: { ...DEFAULT_MODEL_PARAMS },
  limits: {
    maxAutoSteps: 12,
    maxRewinds: 3,
    forceDirectorEvery: 0,
  },
  thresholds: {
    directorSkipConfidence: 0.7,
    foldedTooEarlyMax: 0.3,
    physicsAutoApproveMin: 0.85,
  },
  guardrails: {
    echoGuardEnabled: true,
    echoThreshold: 68,
    interruptCutRatio: 0.62,
  },
  playwright: {
    defaultIncludeAnchors: true,
    defaultBodyOnly: false,
  },
  llama: {
    useKvSlots: true,
    cachePrompt: true,
    useGbnfGrammars: true,
    slotSavePath: "./slots",
  },
};

const VALID_PROVIDERS: ReadonlySet<string> = new Set([
  "gemini",
  "llama",
  "openai_compat",
]);
const VALID_ARBITERS: ReadonlySet<string> = new Set([
  "auto",
  "gemini",
  "kev",
  "openai_compat",
]);
const VALID_RUNTIMES: ReadonlySet<string> = new Set(["node", "python_env"]);
const VALID_THINKING: ReadonlySet<string> = new Set([
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
]);

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  return Math.round(clampNum(value, min, max, fallback));
}

function sanitizeModelId(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim().slice(0, 180);
  return trimmed || fallback;
}

export function slugifyActorKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

function sanitizeLora(raw: unknown): LoraOverride | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as { idx?: unknown; scale?: unknown };
  if (obj.idx === undefined && obj.scale === undefined) return null;
  const idx = clampInt(obj.idx, 0, 64, 0);
  const scale = Number(clampNum(obj.scale, 0, 2, 1.0).toFixed(2));
  return { idx, scale };
}

function clampModelParams(raw: unknown, fallback: ModelParams): ModelParams {
  const p = (raw && typeof raw === "object" && !Array.isArray(raw)
    ? raw
    : {}) as Record<string, unknown>;
  const rawThinking = String(p.thinkingLevel ?? fallback.thinkingLevel);
  const thinkingLevel: ThinkingLevel = VALID_THINKING.has(rawThinking)
    ? (rawThinking as ThinkingLevel)
    : fallback.thinkingLevel;
  return {
    contextSize: clampInt(p.contextSize, 1024, 131072, fallback.contextSize),
    thinkingLevel,
    temperature: Number(clampNum(p.temperature, 0, 2, fallback.temperature).toFixed(2)),
    topP: Number(clampNum(p.topP, 0.05, 1, fallback.topP).toFixed(2)),
    repeatPenalty: Number(clampNum(p.repeatPenalty, 0.9, 1.5, fallback.repeatPenalty).toFixed(2)),
    maxTokens: clampInt(p.maxTokens, 64, 8192, fallback.maxTokens),
  };
}

function clampPartialModelParams(raw: unknown): Partial<ModelParams> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const p = raw as Record<string, unknown>;
  const out: Partial<ModelParams> = {};
  if (p.contextSize !== undefined) out.contextSize = clampInt(p.contextSize, 1024, 131072, 16384);
  if (p.thinkingLevel !== undefined && VALID_THINKING.has(String(p.thinkingLevel))) {
    out.thinkingLevel = String(p.thinkingLevel) as ThinkingLevel;
  }
  if (p.temperature !== undefined) {
    out.temperature = Number(clampNum(p.temperature, 0, 2, 0.78).toFixed(2));
  }
  if (p.topP !== undefined) {
    out.topP = Number(clampNum(p.topP, 0.05, 1, 0.92).toFixed(2));
  }
  if (p.repeatPenalty !== undefined) {
    out.repeatPenalty = Number(clampNum(p.repeatPenalty, 0.9, 1.5, 1.08).toFixed(2));
  }
  if (p.maxTokens !== undefined) out.maxTokens = clampInt(p.maxTokens, 64, 8192, 512);
  return out;
}

function sanitizeRecordStrings(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = slugifyActorKey(k);
    if (!key || typeof v !== "string") continue;
    const val = v.trim().slice(0, 180);
    if (val) out[key] = val;
  }
  return out;
}

function sanitizeLoraOverrides(raw: unknown): Record<string, LoraOverride> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, LoraOverride> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = slugifyActorKey(k);
    const lora = sanitizeLora(v);
    if (key && lora) out[key] = lora;
  }
  return out;
}

const BLOCKED_HOSTS = new Set([
  "metadata.google.internal",
  "metadata.goog",
  "0.0.0.0",
  "::",
  "[::]",
  "fd00:ec2::254",
]);

/**
 * Validates a user-registered or env-configured HTTP(S) service base URL.
 * Rejects non-HTTP(S) schemes, embedded credentials, and cloud metadata/link-local hosts.
 */
export function validateEndpointUrl(raw: unknown): {
  valid: boolean;
  url: string;
  error?: string;
} {
  if (typeof raw !== "string") return { valid: true, url: "" };
  const trimmed = raw.trim().slice(0, 300);
  if (!trimmed) return { valid: true, url: "" };
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { valid: false, url: "", error: "URL must start with http:// or https://." };
    }
    if (parsed.username || parsed.password) {
      return { valid: false, url: "", error: "URLs cannot include embedded credentials." };
    }
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      BLOCKED_HOSTS.has(host) ||
      host.startsWith("169.254.") ||
      host.endsWith(".metadata.internal")
    ) {
      return { valid: false, url: "", error: "This host address is not allowed." };
    }
    return { valid: true, url: parsed.toString().replace(/\/+$/, "") };
  } catch {
    return { valid: false, url: "", error: "Enter a valid URL (e.g. http://127.0.0.1:8080)." };
  }
}

function sanitizeEndpointUrl(raw: unknown): string {
  const res = validateEndpointUrl(raw);
  return res.valid ? res.url : "";
}

/**
 * Validates and clamps any untrusted/persisted EngineSettings payload,
 * migrating legacy flat roleModels/params/actorModelOverrides into roleConfigs/actorProfiles.
 */
export function clampEngineSettings(raw: unknown): EngineSettings {
  const input = (raw && typeof raw === "object" && !Array.isArray(raw)
    ? raw
    : {}) as Record<string, unknown>;
  const d = DEFAULT_ENGINE_SETTINGS;

  const provider: InferenceProvider = VALID_PROVIDERS.has(String(input.provider))
    ? (input.provider as InferenceProvider)
    : d.provider;
  const arbiterProvider: ArbiterProvider = VALID_ARBITERS.has(String(input.arbiterProvider))
    ? (input.arbiterProvider as ArbiterProvider)
    : d.arbiterProvider;
  const runtimeTarget = VALID_RUNTIMES.has(String(input.runtimeTarget))
    ? (input.runtimeTarget as EngineSettings["runtimeTarget"])
    : d.runtimeTarget;

  const ep = (input.endpoints && typeof input.endpoints === "object"
    ? input.endpoints
    : {}) as Record<string, unknown>;
  const rm = (input.roleModels && typeof input.roleModels === "object"
    ? input.roleModels
    : {}) as Record<string, unknown>;
  const legacyParams = clampModelParams(input.params, DEFAULT_MODEL_PARAMS);

  const defaultRoles = createDefaultRoleConfigs();
  const rawRoleConfigs = (input.roleConfigs && typeof input.roleConfigs === "object"
    ? input.roleConfigs
    : {}) as Record<string, unknown>;

  const legacyModelMap: Record<CoreRoleKey, unknown> = {
    arbiter: rm.arbiter,
    actor: rm.actorDefault,
    world: rm.world,
    director: rm.director,
    playwright: rm.playwright,
  };

  const roleConfigs = {} as Record<CoreRoleKey, RoleModelConfig>;
  for (const roleKey of CORE_ROLE_KEYS) {
    const baseRole = defaultRoles[roleKey];
    const incoming = (rawRoleConfigs[roleKey] && typeof rawRoleConfigs[roleKey] === "object"
      ? rawRoleConfigs[roleKey]
      : {}) as Record<string, unknown>;
    const hasIncomingParams =
      incoming.params && typeof incoming.params === "object" && !Array.isArray(incoming.params);
    const paramFallback = hasIncomingParams ? baseRole.params : input.params ? legacyParams : baseRole.params;
    roleConfigs[roleKey] = {
      model: sanitizeModelId(incoming.model ?? legacyModelMap[roleKey], baseRole.model),
      params: clampModelParams(incoming.params, paramFallback),
      lora: sanitizeLora(incoming.lora),
    };
  }

  // Merge new actorProfiles with any legacy actorModelOverrides / actorLoraOverrides
  const legacyActorModels = sanitizeRecordStrings(input.actorModelOverrides);
  const legacyActorLoras = sanitizeLoraOverrides(input.actorLoraOverrides);
  const actorProfiles: Record<string, ActorProfileOverride> = {};

  if (input.actorProfiles && typeof input.actorProfiles === "object" && !Array.isArray(input.actorProfiles)) {
    for (const [rawKey, rawVal] of Object.entries(input.actorProfiles as Record<string, unknown>)) {
      const key = slugifyActorKey(rawKey);
      if (!key || !rawVal || typeof rawVal !== "object" || Array.isArray(rawVal)) continue;
      const obj = rawVal as Record<string, unknown>;
      const profile: ActorProfileOverride = {};
      if (typeof obj.label === "string" && obj.label.trim()) {
        profile.label = obj.label.trim().slice(0, 80);
      }
      if (typeof obj.model === "string" && obj.model.trim()) {
        profile.model = obj.model.trim().slice(0, 180);
      }
      const pParams = clampPartialModelParams(obj.params);
      if (Object.keys(pParams).length > 0) profile.params = pParams;
      const lora = sanitizeLora(obj.lora);
      if (lora) profile.lora = lora;
      if (profile.label || profile.model || profile.params || profile.lora) {
        actorProfiles[key] = profile;
      }
    }
  } else {
    const keys = new Set([...Object.keys(legacyActorModels), ...Object.keys(legacyActorLoras)]);
    for (const key of keys) {
      const profile: ActorProfileOverride = {};
      if (legacyActorModels[key]) profile.model = legacyActorModels[key];
      if (legacyActorLoras[key]) profile.lora = legacyActorLoras[key];
      if (profile.model || profile.lora) actorProfiles[key] = profile;
    }
  }

  // Derive synced legacy mirrors
  const syncedActorModelOverrides: Record<string, string> = {};
  const syncedActorLoraOverrides: Record<string, LoraOverride> = {};
  for (const [k, prof] of Object.entries(actorProfiles)) {
    if (prof.model) syncedActorModelOverrides[k] = prof.model;
    if (prof.lora) syncedActorLoraOverrides[k] = prof.lora;
  }

  const limits = (input.limits && typeof input.limits === "object"
    ? input.limits
    : {}) as Record<string, unknown>;
  const thresholds = (input.thresholds && typeof input.thresholds === "object"
    ? input.thresholds
    : {}) as Record<string, unknown>;
  const guardrails = (input.guardrails && typeof input.guardrails === "object"
    ? input.guardrails
    : {}) as Record<string, unknown>;
  const playwright = (input.playwright && typeof input.playwright === "object"
    ? input.playwright
    : {}) as Record<string, unknown>;
  const llama = (input.llama && typeof input.llama === "object"
    ? input.llama
    : {}) as Record<string, unknown>;

  const slotSavePath =
    typeof llama.slotSavePath === "string"
      ? llama.slotSavePath.trim().slice(0, 160) || d.llama.slotSavePath
      : d.llama.slotSavePath;

  return {
    provider,
    arbiterProvider,
    runtimeTarget,
    endpoints: {
      llamaBaseUrl: sanitizeEndpointUrl(ep.llamaBaseUrl),
      kevBaseUrl: sanitizeEndpointUrl(ep.kevBaseUrl),
      openAiCompatBaseUrl: sanitizeEndpointUrl(ep.openAiCompatBaseUrl),
      pythonBackendUrl: sanitizeEndpointUrl(ep.pythonBackendUrl),
    },
    roleConfigs,
    actorProfiles,
    roleModels: {
      arbiter: roleConfigs.arbiter.model,
      actorDefault: roleConfigs.actor.model,
      world: roleConfigs.world.model,
      director: roleConfigs.director.model,
      playwright: roleConfigs.playwright.model,
    },
    actorModelOverrides: syncedActorModelOverrides,
    actorLoraOverrides: syncedActorLoraOverrides,
    params: { ...roleConfigs.actor.params },
    limits: {
      maxAutoSteps: clampInt(limits.maxAutoSteps, 1, 40, d.limits.maxAutoSteps),
      maxRewinds: clampInt(limits.maxRewinds, 0, 10, d.limits.maxRewinds),
      forceDirectorEvery: clampInt(
        limits.forceDirectorEvery,
        0,
        12,
        d.limits.forceDirectorEvery
      ),
    },
    thresholds: {
      directorSkipConfidence: Number(
        clampNum(
          thresholds.directorSkipConfidence,
          0.3,
          0.98,
          d.thresholds.directorSkipConfidence
        ).toFixed(2)
      ),
      foldedTooEarlyMax: Number(
        clampNum(thresholds.foldedTooEarlyMax, 0.05, 0.9, d.thresholds.foldedTooEarlyMax).toFixed(
          2
        )
      ),
      physicsAutoApproveMin: Number(
        clampNum(
          thresholds.physicsAutoApproveMin,
          0.5,
          0.99,
          d.thresholds.physicsAutoApproveMin
        ).toFixed(2)
      ),
    },
    guardrails: {
      echoGuardEnabled:
        typeof guardrails.echoGuardEnabled === "boolean"
          ? guardrails.echoGuardEnabled
          : d.guardrails.echoGuardEnabled,
      echoThreshold: clampInt(guardrails.echoThreshold, 35, 95, d.guardrails.echoThreshold),
      interruptCutRatio: Number(
        clampNum(
          guardrails.interruptCutRatio,
          0.25,
          0.9,
          d.guardrails.interruptCutRatio
        ).toFixed(2)
      ),
    },
    playwright: {
      defaultIncludeAnchors:
        typeof playwright.defaultIncludeAnchors === "boolean"
          ? playwright.defaultIncludeAnchors
          : d.playwright.defaultIncludeAnchors,
      defaultBodyOnly:
        typeof playwright.defaultBodyOnly === "boolean"
          ? playwright.defaultBodyOnly
          : d.playwright.defaultBodyOnly,
    },
    llama: {
      useKvSlots:
        typeof llama.useKvSlots === "boolean" ? llama.useKvSlots : d.llama.useKvSlots,
      cachePrompt:
        typeof llama.cachePrompt === "boolean" ? llama.cachePrompt : d.llama.cachePrompt,
      useGbnfGrammars:
        typeof llama.useGbnfGrammars === "boolean"
          ? llama.useGbnfGrammars
          : d.llama.useGbnfGrammars,
      slotSavePath,
    },
  };
}

export function resolveRoleConfig(
  settings: EngineSettings,
  role: CoreRoleKey
): RoleModelConfig {
  return settings.roleConfigs[role];
}

export function findActorProfile(
  settings: EngineSettings,
  actorId: string,
  actorName?: string
): ActorProfileOverride | undefined {
  const slugId = slugifyActorKey(actorId);
  if (slugId && settings.actorProfiles[slugId]) {
    return settings.actorProfiles[slugId];
  }
  if (actorName) {
    const slugName = slugifyActorKey(actorName);
    if (slugName && settings.actorProfiles[slugName]) {
      return settings.actorProfiles[slugName];
    }
  }
  return undefined;
}

export function resolveActorConfig(
  settings: EngineSettings,
  actorId: string,
  actorName?: string
): RoleModelConfig {
  const base = settings.roleConfigs.actor;
  const profile = findActorProfile(settings, actorId, actorName);
  if (!profile) return base;
  return {
    model: profile.model?.trim() || base.model,
    params: { ...base.params, ...(profile.params ?? {}) },
    lora: profile.lora ?? base.lora ?? null,
  };
}

export function resolveActorModel(
  settings: EngineSettings,
  actorId: string,
  actorName?: string
): string {
  return resolveActorConfig(settings, actorId, actorName).model;
}

export function resolveEffectiveArbiter(
  settings: EngineSettings
): "gemini" | "kev" | "openai_compat" {
  if (settings.arbiterProvider !== "auto") return settings.arbiterProvider;
  if (settings.provider === "llama") return "kev";
  if (settings.provider === "openai_compat") return "openai_compat";
  return "gemini";
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .split(/\s+/)
    .filter((t) => t.length > 0);
}

/**
 * Lightweight token-set ratio (0-100) mirroring rapidfuzz `token_set_ratio`
 * for consistent echo/parroting detection across Node.js and Python backends.
 */
function tokenSetRatio(a: string, b: string): number {
  const tokensA = new Set(tokenize(a));
  const tokensB = new Set(tokenize(b));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;

  let intersection = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) intersection++;
  }
  const union = tokensA.size + tokensB.size - intersection;
  const jaccard = union > 0 ? intersection / union : 0;
  const overlapMin =
    Math.min(tokensA.size, tokensB.size) > 0
      ? intersection / Math.min(tokensA.size, tokensB.size)
      : 0;

  return Math.round((0.45 * jaccard + 0.55 * overlapMin) * 1000) / 10;
}

export function detectEcho(
  previousDialogue: string | null | undefined,
  candidateDialogue: string | null | undefined,
  threshold = 68
): { isEcho: boolean; score: number } {
  if (!previousDialogue || !candidateDialogue) {
    return { isEcho: false, score: 0 };
  }
  const prev = previousDialogue.trim().toLowerCase();
  const cand = candidateDialogue.trim().toLowerCase();
  if (prev.length < 8 || cand.length < 8) {
    return { isEcho: false, score: 0 };
  }
  const score = tokenSetRatio(prev, cand);
  return { isEcho: score >= threshold, score };
}
