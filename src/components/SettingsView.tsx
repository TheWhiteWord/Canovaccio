import { useEffect, useState } from "react";
import { Check, Copy, Loader2, Plus, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import {
  DEFAULT_GEMINI_DECISION_MODEL,
  DEFAULT_GEMINI_GEN_MODEL,
  createDefaultRoleConfigs,
  resolveEffectiveArbiter,
  slugifyActorKey,
  validateEndpointUrl,
} from "../shared/settings.js";
import type {
  ActorPacket,
  ActorProfileOverride,
  ArbiterProvider,
  CoreRoleKey,
  DiscoveredModel,
  DiscoveryResponse,
  EngineSettings,
  HealthStatus,
  InferenceProvider,
  ModelParams,
  ServiceEndpoints,
  ThinkingLevel,
} from "../shared/types.js";

interface SettingsViewProps {
  settings: EngineSettings;
  actors: ActorPacket[];
  onChange: (next: EngineSettings) => void;
  onReset: () => void;
}

interface ModelFieldProps {
  label: string;
  value: string;
  placeholder?: string;
  discovered: DiscoveredModel[];
  allowEmpty?: boolean;
  emptyLabel?: string;
  hint?: string;
  onChange: (value: string) => void;
}

function ModelField({
  label,
  value,
  placeholder,
  discovered,
  allowEmpty,
  emptyLabel = "Use shared actor default",
  hint,
  onChange,
}: ModelFieldProps) {
  const inDiscovered = discovered.some((m) => m.id === value);
  const inputCls =
    "w-full bg-[#090A0B] border border-white/12 text-[#E6E8EA] font-mono text-[11px] px-2.5 py-1.5 rounded-[2px] focus:outline-none focus:border-[#E03131] focus:shadow-[0_0_6px_rgba(224,49,49,0.25)] transition-colors";

  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-mono text-[10px] text-[#8A929A] uppercase tracking-[0.06em]">
          {label}
        </span>
        {hint && (
          <span className="font-mono text-[9.5px] text-[#8A929A]/80">{hint}</span>
        )}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
        <select
          value={allowEmpty && !value ? "" : inDiscovered ? value : "__custom__"}
          onChange={(e) => {
            const v = e.target.value;
            if (v === "__custom__") return;
            onChange(v);
          }}
          aria-label={`${label} discovered models`}
          className={inputCls}
        >
          {allowEmpty && <option value="">{emptyLabel}</option>}
          {discovered.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label && m.label !== m.id ? `${m.label} (${m.id})` : m.id}
            </option>
          ))}
          {!allowEmpty && !inDiscovered && value && (
            <option value="__custom__">Custom: {value}</option>
          )}
          {allowEmpty && !inDiscovered && value && (
            <option value="__custom__">Custom: {value}</option>
          )}
          {discovered.length === 0 && !allowEmpty && !value && (
            <option value="__custom__">No models discovered</option>
          )}
        </select>

        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder ?? (allowEmpty ? "Inherit default or enter ID" : "Manual model ID")}
          aria-label={`${label} manual model ID`}
          className={inputCls}
        />
      </div>
    </div>
  );
}

export function SettingsView({
  settings,
  actors,
  onChange,
  onReset,
}: SettingsViewProps) {
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [genModels, setGenModels] = useState<DiscoveredModel[]>([]);
  const [arbiterModels, setArbiterModels] = useState<DiscoveredModel[]>([]);
  const [isDiscovering, setIsDiscovering] = useState(false);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const [discoverMeta, setDiscoverMeta] = useState<string | null>(null);
  const [snippetMode, setSnippetMode] = useState<InferenceProvider>(settings.provider);
  const [copiedKey, setCopiedKey] = useState<"env" | "api" | "mcp" | null>(null);
  const [endpointDraft, setEndpointDraft] = useState<ServiceEndpoints>(settings.endpoints);
  const [endpointErrors, setEndpointErrors] = useState<Partial<Record<keyof ServiceEndpoints, string>>>({});
  const [endpointsSaved, setEndpointsSaved] = useState(false);
  const [selectedTarget, setSelectedTarget] = useState<{ kind: "role"; key: CoreRoleKey } | { kind: "actor"; key: string }>({
    kind: "role",
    key: "actor",
  });
  const [newActorName, setNewActorName] = useState("");
  const [newActorError, setNewActorError] = useState<string | null>(null);

  const effectiveArbiter = resolveEffectiveArbiter(settings);

  useEffect(() => {
    setEndpointDraft(settings.endpoints);
  }, [settings.endpoints]);

  useEffect(() => {
    setSnippetMode(settings.provider);
  }, [settings.provider]);

  useEffect(() => {
    let active = true;
    fetch("/api/health")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: HealthStatus | null) => {
        if (active && data) setHealth(data);
      })
      .catch(() => {
        // Ignore silent initial probe error
      });
    return () => {
      active = false;
    };
  }, []);

  const getEndpointForProvider = (
    p: InferenceProvider | "kev",
    ep: ServiceEndpoints
  ): string | undefined => {
    if (p === "llama") return ep.llamaBaseUrl || undefined;
    if (p === "kev") return ep.kevBaseUrl || undefined;
    if (p === "openai_compat") return ep.openAiCompatBaseUrl || undefined;
    return undefined;
  };

  const runDiscovery = async (
    targetProvider: InferenceProvider,
    targetArbiter: ArbiterProvider,
    endpointsOverride?: ServiceEndpoints
  ) => {
    const activeEndpoints = endpointsOverride ?? settings.endpoints;
    setIsDiscovering(true);
    setDiscoverError(null);
    setDiscoverMeta(null);

    const effArb =
      targetArbiter !== "auto"
        ? targetArbiter
        : targetProvider === "llama"
          ? "kev"
          : targetProvider === "openai_compat"
            ? "openai_compat"
            : "gemini";

    try {
      const requests: Promise<DiscoveryResponse>[] = [
        fetch("/api/models/discover", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            provider: targetProvider,
            baseUrl: getEndpointForProvider(targetProvider, activeEndpoints),
          }),
        }).then((r) => r.json() as Promise<DiscoveryResponse>),
      ];

      if (effArb !== targetProvider) {
        requests.push(
          fetch("/api/models/discover", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              provider: effArb,
              baseUrl: getEndpointForProvider(effArb, activeEndpoints),
            }),
          }).then((r) => r.json() as Promise<DiscoveryResponse>)
        );
      }

      const [genRes, arbRes] = await Promise.all(requests);
      const nextGen =
        targetProvider === "gemini"
          ? genRes.models.filter((m) => m.kind !== "decision")
          : genRes.models;
      setGenModels(nextGen);

      if (effArb === targetProvider) {
        setArbiterModels(
          targetProvider === "gemini"
            ? genRes.models.filter((m) => m.kind === "decision")
            : genRes.models
        );
      } else if (arbRes) {
        setArbiterModels(
          effArb === "gemini"
            ? arbRes.models.filter((m) => m.kind === "decision")
            : arbRes.models
        );
      }

      const errors = [genRes.error, arbRes?.error].filter(Boolean);
      if (errors.length > 0) {
        setDiscoverError(errors.join(" · "));
      }
      const total = nextGen.length + (arbRes ? arbRes.models.length : 0);
      setDiscoverMeta(
        genRes.source === "catalog"
          ? `Loaded Gemini catalog (${genRes.models.length} models)`
          : `Discovered ${total} model${total === 1 ? "" : "s"}`
      );
    } catch (err) {
      setDiscoverError(
        err instanceof Error ? err.message : "Failed to query model discovery endpoint."
      );
    } finally {
      setIsDiscovering(false);
    }
  };

  useEffect(() => {
    void runDiscovery(settings.provider, settings.arbiterProvider, settings.endpoints);
  }, [settings.provider, settings.arbiterProvider]);

  const handleSaveEndpoints = () => {
    const nextErrors: Partial<Record<keyof ServiceEndpoints, string>> = {};
    const nextEndpoints: ServiceEndpoints = {
      llamaBaseUrl: "",
      kevBaseUrl: "",
      openAiCompatBaseUrl: "",
      pythonBackendUrl: "",
    };
    (Object.keys(nextEndpoints) as Array<keyof ServiceEndpoints>).forEach((k) => {
      const check = validateEndpointUrl(endpointDraft[k]);
      if (!check.valid) {
        nextErrors[k] = check.error ?? "Invalid URL";
      } else {
        nextEndpoints[k] = check.url;
      }
    });
    setEndpointErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    const updated: EngineSettings = { ...settings, endpoints: nextEndpoints };
    onChange(updated);
    setEndpointsSaved(true);
    setTimeout(() => setEndpointsSaved(false), 1600);
    void runDiscovery(updated.provider, updated.arbiterProvider, nextEndpoints);
  };

  const handleProviderChange = (provider: InferenceProvider) => {
    const nextRoleConfigs = {
      arbiter: { ...settings.roleConfigs.arbiter, params: { ...settings.roleConfigs.arbiter.params } },
      actor: { ...settings.roleConfigs.actor, params: { ...settings.roleConfigs.actor.params } },
      world: { ...settings.roleConfigs.world, params: { ...settings.roleConfigs.world.params } },
      director: { ...settings.roleConfigs.director, params: { ...settings.roleConfigs.director.params } },
      playwright: { ...settings.roleConfigs.playwright, params: { ...settings.roleConfigs.playwright.params } },
    };
    if (provider === "gemini") {
      if (!nextRoleConfigs.actor.model.startsWith("gemini-")) {
        nextRoleConfigs.actor.model = DEFAULT_GEMINI_GEN_MODEL;
        nextRoleConfigs.world.model = DEFAULT_GEMINI_GEN_MODEL;
        nextRoleConfigs.director.model = DEFAULT_GEMINI_GEN_MODEL;
        nextRoleConfigs.playwright.model = DEFAULT_GEMINI_GEN_MODEL;
      }
      if (!nextRoleConfigs.arbiter.model.startsWith("gemini-decision")) {
        nextRoleConfigs.arbiter.model = DEFAULT_GEMINI_DECISION_MODEL;
      }
    }
    onChange({
      ...settings,
      provider,
      roleConfigs: nextRoleConfigs,
    });
  };

  const updateLimit = <K extends keyof EngineSettings["limits"]>(
    key: K,
    value: EngineSettings["limits"][K]
  ) => {
    onChange({ ...settings, limits: { ...settings.limits, [key]: value } });
  };

  const updateThreshold = <K extends keyof EngineSettings["thresholds"]>(
    key: K,
    value: EngineSettings["thresholds"][K]
  ) => {
    onChange({ ...settings, thresholds: { ...settings.thresholds, [key]: value } });
  };

  const updateGuardrail = <K extends keyof EngineSettings["guardrails"]>(
    key: K,
    value: EngineSettings["guardrails"][K]
  ) => {
    onChange({ ...settings, guardrails: { ...settings.guardrails, [key]: value } });
  };

  const updatePlaywright = <K extends keyof EngineSettings["playwright"]>(
    key: K,
    value: EngineSettings["playwright"][K]
  ) => {
    onChange({ ...settings, playwright: { ...settings.playwright, [key]: value } });
  };

  const updateLlama = <K extends keyof EngineSettings["llama"]>(
    key: K,
    value: EngineSettings["llama"][K]
  ) => {
    onChange({ ...settings, llama: { ...settings.llama, [key]: value } });
  };

  const updateRoleModel = (role: CoreRoleKey, model: string) => {
    onChange({
      ...settings,
      roleConfigs: {
        ...settings.roleConfigs,
        [role]: { ...settings.roleConfigs[role], model },
      },
    });
  };

  const updateRoleParam = <K extends keyof ModelParams>(
    role: CoreRoleKey,
    key: K,
    value: ModelParams[K]
  ) => {
    onChange({
      ...settings,
      roleConfigs: {
        ...settings.roleConfigs,
        [role]: {
          ...settings.roleConfigs[role],
          params: { ...settings.roleConfigs[role].params, [key]: value },
        },
      },
    });
  };

  const updateRoleLora = (role: CoreRoleKey, idxRaw: string, scaleRaw: string) => {
    const lora =
      idxRaw === "" && scaleRaw === ""
        ? null
        : {
            idx: Math.max(0, Math.min(64, Math.round(Number(idxRaw || 0)) || 0)),
            scale: Number(Math.max(0, Math.min(2, Number(scaleRaw || 1) || 1)).toFixed(2)),
          };
    onChange({
      ...settings,
      roleConfigs: {
        ...settings.roleConfigs,
        [role]: { ...settings.roleConfigs[role], lora },
      },
    });
  };

  const resetRoleDefaults = (role: CoreRoleKey) => {
    const defaults = createDefaultRoleConfigs();
    onChange({
      ...settings,
      roleConfigs: {
        ...settings.roleConfigs,
        [role]: defaults[role],
      },
    });
  };

  const getActorProfileKey = (actor: ActorPacket): string => {
    const idKey = slugifyActorKey(actor.id);
    const nameKey = slugifyActorKey(actor.name);
    if (idKey && settings.actorProfiles[idKey]) return idKey;
    if (nameKey && settings.actorProfiles[nameKey]) return nameKey;
    return idKey || nameKey;
  };

  const hasActorOverride = (prof?: ActorProfileOverride): boolean => {
    if (!prof) return false;
    return Boolean(
      prof.model?.trim() ||
        prof.lora ||
        (prof.params && Object.keys(prof.params).length > 0)
    );
  };

  const patchActorProfile = (
    key: string,
    label: string | undefined,
    updater: (prev: ActorProfileOverride) => ActorProfileOverride
  ) => {
    const prev = settings.actorProfiles[key] ?? {};
    const nextProf = updater({ ...prev, label: prev.label ?? label });
    const nextProfiles = { ...settings.actorProfiles };
    if (
      nextProf.label ||
      nextProf.model?.trim() ||
      nextProf.lora ||
      (nextProf.params && Object.keys(nextProf.params).length > 0)
    ) {
      nextProfiles[key] = nextProf;
    } else {
      delete nextProfiles[key];
    }
    onChange({ ...settings, actorProfiles: nextProfiles });
  };

  const clearActorOverrides = (key: string, keepLabel: boolean) => {
    const nextProfiles = { ...settings.actorProfiles };
    const existing = nextProfiles[key];
    if (keepLabel && existing?.label) {
      nextProfiles[key] = { label: existing.label };
    } else {
      delete nextProfiles[key];
      if (selectedTarget.kind === "actor" && selectedTarget.key === key) {
        setSelectedTarget({ kind: "role", key: "actor" });
      }
    }
    onChange({ ...settings, actorProfiles: nextProfiles });
  };

  const removeActorProfile = (key: string) => {
    const nextProfiles = { ...settings.actorProfiles };
    delete nextProfiles[key];
    onChange({ ...settings, actorProfiles: nextProfiles });
    if (selectedTarget.kind === "actor" && selectedTarget.key === key) {
      setSelectedTarget({ kind: "role", key: "actor" });
    }
  };

  const handleRegisterActor = () => {
    const trimmed = newActorName.trim().slice(0, 80);
    const key = slugifyActorKey(trimmed);
    if (!key) {
      setNewActorError("Enter an actor name or ID (letters or numbers).");
      return;
    }
    setNewActorError(null);
    const nextProfiles = { ...settings.actorProfiles };
    const existing = nextProfiles[key];
    nextProfiles[key] = { ...existing, label: existing?.label ?? trimmed };
    onChange({ ...settings, actorProfiles: nextProfiles });
    setSelectedTarget({ kind: "actor", key });
    setNewActorName("");
  };

  const updateActorModel = (key: string, label: string | undefined, modelId: string) => {
    patchActorProfile(key, label, (prev) => {
      const next = { ...prev };
      if (modelId.trim()) next.model = modelId.trim();
      else delete next.model;
      return next;
    });
  };

  const updateActorParam = <K extends keyof ModelParams>(
    key: string,
    label: string | undefined,
    paramKey: K,
    value: ModelParams[K]
  ) => {
    patchActorProfile(key, label, (prev) => ({
      ...prev,
      params: { ...(prev.params ?? {}), [paramKey]: value },
    }));
  };

  const clearActorParam = <K extends keyof ModelParams>(
    key: string,
    label: string | undefined,
    paramKey: K
  ) => {
    patchActorProfile(key, label, (prev) => {
      const nextParams = { ...(prev.params ?? {}) };
      delete nextParams[paramKey];
      const next = { ...prev };
      if (Object.keys(nextParams).length > 0) next.params = nextParams;
      else delete next.params;
      return next;
    });
  };

  const updateActorLora = (
    key: string,
    label: string | undefined,
    idxRaw: string,
    scaleRaw: string
  ) => {
    patchActorProfile(key, label, (prev) => {
      const next = { ...prev };
      if (idxRaw === "" && scaleRaw === "") {
        delete next.lora;
      } else {
        const idx = Math.max(0, Math.min(64, Math.round(Number(idxRaw || 0)) || 0));
        const scale = Number(Math.max(0, Math.min(2, Number(scaleRaw || 1) || 1)).toFixed(2));
        next.lora = { idx, scale };
      }
      return next;
    });
  };

  const envSnippet =
    snippetMode === "gemini"
      ? `CANOVACCIO_BACKEND=gemini\nGEMINI_API_KEY=\nCANOVACCIO_GEMINI_GEN_MODEL=${settings.roleConfigs.actor.model}\nCANOVACCIO_GEMINI_DECISION_MODEL=${settings.roleConfigs.arbiter.model}`
      : snippetMode === "llama"
        ? `CANOVACCIO_BACKEND=llama\nLLAMA_BASE_URL=http://127.0.0.1:8080\nKEV_BASE_URL=http://127.0.0.1:9931`
        : `CANOVACCIO_BACKEND=openai_compat\nOPENAI_COMPAT_BASE_URL=http://127.0.0.1:1234/v1\nOPENAI_COMPAT_API_KEY=`;
  const pyApiCmd = `cd python_backend && pip install -e . && uvicorn canovaccio.api:app --host 127.0.0.1 --port 8000`;
  const pyMcpCmd = `cd python_backend && python -m canovaccio.mcp_server`;

  const copySnippet = async (key: "env" | "api" | "mcp", text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  };

  const isGemini = settings.provider === "gemini";
  const isLlama = settings.provider === "llama";
  const labelTagCls =
    "font-mono text-[10px] text-[#8A929A] uppercase tracking-[0.06em]";
  const inputCls =
    "w-full bg-[#090A0B] border border-white/12 text-[#E6E8EA] font-mono text-[11px] px-2.5 py-1.5 rounded-[2px] focus:outline-none focus:border-[#E03131] focus:shadow-[0_0_6px_rgba(224,49,49,0.25)] transition-colors";

  const keyRows: Array<{ label: string; ok: boolean | undefined }> = [
    { label: "GEMINI_API_KEY", ok: health?.hasGeminiKey },
    { label: "OPENAI_COMPAT_API_KEY", ok: health?.hasOpenAiCompatKey },
  ];

  const endpointFields: Array<{
    key: keyof ServiceEndpoints;
    label: string;
    placeholder: string;
    envFallback: boolean | undefined;
    hint?: string;
  }> = [
    {
      key: "llamaBaseUrl",
      label: "llama.cpp Server URL",
      placeholder: "http://127.0.0.1:8080",
      envFallback: health?.hasLlamaUrl,
    },
    {
      key: "kevBaseUrl",
      label: "Kev-4B Arbiter URL",
      placeholder: "http://127.0.0.1:9931",
      envFallback: health?.hasKevUrl,
    },
    {
      key: "openAiCompatBaseUrl",
      label: "OpenAI-Compatible URL",
      placeholder: "http://127.0.0.1:1234/v1",
      envFallback: health?.hasOpenAiCompatUrl,
    },
    {
      key: "pythonBackendUrl",
      label: "Python FastAPI URL (optional)",
      placeholder: "http://127.0.0.1:8000",
      envFallback: health?.hasPythonBackendUrl,
      hint: "Only needed if you run /python_backend locally and select Python FastAPI runtime above.",
    },
  ];

  return (
    <div className="space-y-4">
      {/* Title Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 bg-[#141618] border border-white/12 px-5 py-3.5 rounded-[2px]">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-[-0.02em] text-white">
            Engine Settings
          </h1>
          <p className="text-xs text-[#8A929A] mt-0.5">
            Switch inference providers, select a role or actor to tune its model and parameters, and configure rehearsal guardrails.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => void runDiscovery(settings.provider, settings.arbiterProvider)}
            disabled={isDiscovering}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-[11px] text-white bg-white/6 border border-white/15 rounded-[2px] hover:bg-white/12 disabled:opacity-50 transition-colors"
          >
            {isDiscovering ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            Refresh Models
          </button>
          <button
            onClick={onReset}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 font-mono text-[11px] text-[#8A929A] bg-[#090A0B] border border-white/12 rounded-[2px] hover:text-white hover:border-white/25 transition-colors"
          >
            <RotateCcw className="w-3 h-3" />
            Reset Defaults
          </button>
        </div>
      </div>

      {/* 3-Column Technical Matrix (Variation 2) */}
      <div className="grid grid-cols-1 xl:grid-cols-[380px_1fr_410px] gap-4 items-start">
        {/* Column 1: Inference Provider, Env Readiness & Backend Snippets */}
        <section className="bg-[#141618] border border-white/12 rounded-[2px] overflow-hidden">
          <div className="bg-[#1B1E21] border-b border-white/12 px-4 py-2.5 flex items-center justify-between">
            <h2 className="font-mono text-xs font-bold uppercase tracking-[0.08em] text-white">
              Provider &amp; runtime
            </h2>
            <span className="font-mono text-[10px] text-[#E03131] uppercase">
              {settings.provider}
            </span>
          </div>

          <div className="p-4 space-y-4">
            {/* Generation Provider */}
            <div className="space-y-1.5">
              <span className={labelTagCls}>Generation provider</span>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { key: "gemini", label: "Gemini" },
                    { key: "llama", label: "llama.cpp" },
                    { key: "openai_compat", label: "OpenAI-Compat" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.key}
                    onClick={() => handleProviderChange(opt.key)}
                    className={`px-2 py-2 font-mono text-[10.5px] rounded-[2px] border transition-colors ${
                      settings.provider === opt.key
                        ? "bg-[#E03131] text-white border-[#E03131] font-bold"
                        : "bg-[#090A0B] text-[#8A929A] border-white/12 hover:text-white hover:border-white/25"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Arbiter & Runtime */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label className="space-y-1">
                <span className={labelTagCls}>System 1 arbiter</span>
                <select
                  value={settings.arbiterProvider}
                  onChange={(e) =>
                    onChange({
                      ...settings,
                      arbiterProvider: e.target.value as ArbiterProvider,
                    })
                  }
                  className={inputCls}
                >
                  <option value="auto">Auto ({effectiveArbiter})</option>
                  <option value="gemini">Gemini Decisions</option>
                  <option value="kev">Kev-4B (/v1/systemone)</option>
                  <option value="openai_compat">OpenAI-Compat JSON</option>
                </select>
              </label>

              <label className="space-y-1">
                <span className={labelTagCls}>Execution runtime</span>
                <select
                  value={settings.runtimeTarget}
                  onChange={(e) =>
                    onChange({
                      ...settings,
                      runtimeTarget: e.target.value as EngineSettings["runtimeTarget"],
                    })
                  }
                  className={inputCls}
                >
                  <option value="node">Hosted Node.js</option>
                  <option value="python_env">Python FastAPI (env)</option>
                </select>
              </label>
            </div>

            {/* Discovery Feedback */}
            <div className="bg-[#090A0B] border border-white/10 rounded-[2px] p-3 space-y-1.5">
              <div className="flex items-center justify-between font-mono text-[10px] text-[#8A929A]">
                <span>MODEL DISCOVERY</span>
                <span className="tabular-nums text-[#7BE0AD]">
                  {genModels.length} gen · {arbiterModels.length} arb
                </span>
              </div>
              {discoverMeta && (
                <p className="font-mono text-[10.5px] text-[#A2B5CD]">{discoverMeta}</p>
              )}
              {discoverError && (
                <p className="font-mono text-[10.5px] text-[#FF8787] leading-relaxed">
                  {discoverError}
                </p>
              )}
            </div>

            {/* Editable Service Endpoints */}
            <div className="space-y-2.5 pt-2 border-t border-white/10">
              <div className="flex items-center justify-between gap-2">
                <span className={labelTagCls}>Service endpoints</span>
                <button
                  onClick={handleSaveEndpoints}
                  className="inline-flex items-center gap-1 px-2.5 py-1 font-mono text-[10px] font-bold text-white bg-[#E03131] rounded-[2px] hover:bg-[#C92A2A] transition-colors"
                >
                  {endpointsSaved ? (
                    <>
                      <Check className="w-2.5 h-2.5" /> Saved
                    </>
                  ) : (
                    "Save & Discover"
                  )}
                </button>
              </div>

              <div className="space-y-2.5">
                {endpointFields.map((field) => {
                  const err = endpointErrors[field.key];
                  const savedVal = settings.endpoints[field.key];
                  return (
                    <label key={field.key} className="block space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[10px] text-[#C1C7CD]">
                          {field.label}
                        </span>
                        <span
                          className={`font-mono text-[9.5px] ${
                            savedVal || field.envFallback ? "text-[#7BE0AD]" : "text-[#8A929A]"
                          }`}
                        >
                          {savedVal ? "Saved" : field.envFallback ? "Env set" : "Not set"}
                        </span>
                      </div>
                      <input
                        type="url"
                        value={endpointDraft[field.key]}
                        onChange={(e) => {
                          setEndpointDraft((prev) => ({
                            ...prev,
                            [field.key]: e.target.value,
                          }));
                          if (endpointErrors[field.key]) {
                            setEndpointErrors((prev) => {
                              const next = { ...prev };
                              delete next[field.key];
                              return next;
                            });
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") handleSaveEndpoints();
                        }}
                        placeholder={field.placeholder}
                        className={inputCls}
                      />
                      {field.hint && (
                        <p className="font-mono text-[9.5px] text-[#8A929A] leading-snug">
                          {field.hint}
                        </p>
                      )}
                      {err && (
                        <p className="font-mono text-[10px] text-[#FF8787]">{err}</p>
                      )}
                    </label>
                  );
                })}
              </div>
            </div>

            {/* API Keys Readiness (server env only — never editable in browser UI) */}
            <div className="space-y-1.5 pt-2 border-t border-white/10">
              <div className="flex items-baseline justify-between">
                <span className={labelTagCls}>API keys (server env)</span>
                <span className="font-mono text-[9.5px] text-[#8A929A]">
                  Set in Secrets / .env
                </span>
              </div>
              <div className="bg-[#090A0B] border border-white/10 rounded-[2px] divide-y divide-white/6">
                {keyRows.map((row) => (
                  <div
                    key={row.label}
                    className="flex items-center justify-between px-2.5 py-1.5 font-mono text-[10.5px]"
                  >
                    <span className="text-[#C1C7CD]">{row.label}</span>
                    <span className={row.ok ? "text-[#7BE0AD]" : "text-[#8A929A]"}>
                      {row.ok === undefined ? "—" : row.ok ? "Configured" : "Not set"}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Local Python Backend Launch Snippets (moved from Setup) */}
            <div className="space-y-2 pt-2 border-t border-white/10">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className={labelTagCls}>Local Python backend</span>
                <div className="flex items-center gap-1">
                  {(
                    [
                      { key: "gemini", label: "Gemini" },
                      { key: "llama", label: "llama" },
                      { key: "openai_compat", label: "OpenAI" },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.key}
                      onClick={() => setSnippetMode(m.key)}
                      className={`px-2 py-0.5 font-mono text-[9.5px] rounded-[2px] border transition-colors ${
                        snippetMode === m.key
                          ? "bg-white text-[#0C0D0E] border-white font-semibold"
                          : "bg-white/5 text-[#8A929A] border-white/15 hover:text-white"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              {(
                [
                  { key: "env", label: "Environment (.env)", text: envSnippet },
                  { key: "api", label: "FastAPI server", text: pyApiCmd },
                  { key: "mcp", label: "MCP server (stdio)", text: pyMcpCmd },
                ] as const
              ).map((snip) => (
                <div
                  key={snip.key}
                  className="bg-[#060708] border border-white/10 rounded-[2px] p-2.5 space-y-1"
                >
                  <div className="flex items-center justify-between font-mono text-[10px] text-[#8A929A]">
                    <span>{snip.label}</span>
                    <button
                      onClick={() => void copySnippet(snip.key, snip.text)}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 text-white bg-white/6 border border-white/15 rounded-[2px] hover:bg-white/12"
                    >
                      {copiedKey === snip.key ? (
                        <Check className="w-2.5 h-2.5" />
                      ) : (
                        <Copy className="w-2.5 h-2.5" />
                      )}
                      {copiedKey === snip.key ? "Copied" : "Copy"}
                    </button>
                  </div>
                  <pre className="font-mono text-[10px] leading-[1.35] text-[#A2B5CD] whitespace-pre-wrap break-all">
                    {snip.text}
                  </pre>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Column 2: Unified Role & Actor Inspector */}
        {(() => {
          const coreRoles: Array<{
            key: CoreRoleKey;
            label: string;
            short: string;
            desc: string;
          }> = [
            { key: "arbiter", label: "System 1 Arbiter", short: "Arbiter", desc: `Turn & physics gate (${effectiveArbiter})` },
            { key: "actor", label: "Actors (Default)", short: "Actors", desc: "Shared default for all cast members unless overridden" },
            { key: "world", label: "World / Scenographer", short: "World", desc: "Stage physics, props, and ambient beats" },
            { key: "director", label: "Director", short: "Director", desc: "Pacing diagnosis, whispers, rewinds, and cuts" },
            { key: "playwright", label: "Playwright / Scribe", short: "Playwright", desc: "Compiles winning take into Fountain script" },
          ];

          const sceneActorKeys = new Set<string>();
          const sceneEntries = actors.map((actor) => {
            const key = getActorProfileKey(actor);
            sceneActorKeys.add(key);
            if (slugifyActorKey(actor.id)) sceneActorKeys.add(slugifyActorKey(actor.id));
            if (slugifyActorKey(actor.name)) sceneActorKeys.add(slugifyActorKey(actor.name));
            return { actor, key, profile: settings.actorProfiles[key] };
          });

          const savedOnlyEntries = Object.entries(settings.actorProfiles)
            .filter(([key]) => !sceneActorKeys.has(key))
            .map(([key, profile]) => ({
              key,
              label: profile.label || key,
              profile,
            }));

          const isActorSelected = selectedTarget.kind === "actor";
          const activeRoleKey: CoreRoleKey =
            selectedTarget.kind === "role" ? selectedTarget.key : "actor";
          const activeActorKey = selectedTarget.kind === "actor" ? selectedTarget.key : null;
          const activeSceneEntry = activeActorKey
            ? sceneEntries.find((e) => e.key === activeActorKey)
            : undefined;
          const activeActorProfile = activeActorKey
            ? settings.actorProfiles[activeActorKey]
            : undefined;
          const activeActorLabel =
            activeSceneEntry?.actor.name ?? activeActorProfile?.label ?? activeActorKey ?? "";

          const baseActorCfg = settings.roleConfigs.actor;
          const roleCfg = settings.roleConfigs[activeRoleKey];
          const activeModel = isActorSelected ? activeActorProfile?.model ?? "" : roleCfg.model;
          const activeParams: ModelParams = isActorSelected
            ? { ...baseActorCfg.params, ...(activeActorProfile?.params ?? {}) }
            : roleCfg.params;
          const activeLora = isActorSelected ? activeActorProfile?.lora ?? null : roleCfg.lora ?? null;
          const activeDiscovered =
            !isActorSelected && activeRoleKey === "arbiter" ? arbiterModels : genModels;

          const paramOverrideMap = isActorSelected ? activeActorProfile?.params ?? {} : {};
          const isParamCustom = (k: keyof ModelParams) =>
            isActorSelected && paramOverrideMap[k] !== undefined;

          const isArbiterGemini =
            !isActorSelected && activeRoleKey === "arbiter" && effectiveArbiter === "gemini";

          const roleMeta = coreRoles.find((r) => r.key === activeRoleKey)!;
          const selectedTitle = isActorSelected ? activeActorLabel : roleMeta.label;
          const selectedDesc = isActorSelected
            ? activeSceneEntry
              ? `In scene (${activeSceneEntry.actor.id}) — inherits Actors (Default) unless customized`
              : "Pre-registered actor profile — applies automatically when this name or ID joins a scene"
            : roleMeta.desc;

          const renderParamBadge = (k: keyof ModelParams) => {
            if (!isActorSelected || !activeActorKey) return null;
            if (!isParamCustom(k)) {
              return (
                <span className="font-mono text-[9px] text-[#8A929A]/70">default</span>
              );
            }
            return (
              <button
                type="button"
                onClick={() => clearActorParam(activeActorKey, activeActorLabel, k)}
                className="font-mono text-[9px] text-[#7BE0AD] hover:text-white underline underline-offset-2"
                title="Reset to Actors (Default)"
              >
                custom · reset
              </button>
            );
          };

          const setParamValue = <K extends keyof ModelParams>(k: K, v: ModelParams[K]) => {
            if (isActorSelected && activeActorKey) {
              updateActorParam(activeActorKey, activeActorLabel, k, v);
            } else {
              updateRoleParam(activeRoleKey, k, v);
            }
          };

          return (
            <section className="bg-[#141618] border border-white/12 rounded-[2px] overflow-hidden">
              <div className="bg-[#1B1E21] border-b border-white/12 px-4 py-2.5 flex items-center justify-between">
                <h2 className="font-mono text-xs font-bold uppercase tracking-[0.08em] text-white">
                  Role &amp; model inspector
                </h2>
                <span className="font-mono text-[10px] text-[#E03131] uppercase">
                  Per-role params
                </span>
              </div>

              <div className="p-4 space-y-4">
                {/* Core Role Selector */}
                <div className="space-y-1.5">
                  <span className={labelTagCls}>Core roles</span>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5">
                    {coreRoles.map((role) => {
                      const active =
                        selectedTarget.kind === "role" && selectedTarget.key === role.key;
                      return (
                        <button
                          key={role.key}
                          type="button"
                          onClick={() => setSelectedTarget({ kind: "role", key: role.key })}
                          className={`px-2 py-2 font-mono text-[10.5px] rounded-[2px] border text-center transition-colors ${
                            active
                              ? "bg-[#E03131] text-white border-[#E03131] font-bold"
                              : "bg-[#090A0B] text-[#C1C7CD] border-white/12 hover:text-white hover:border-white/25"
                          }`}
                        >
                          {role.short}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Actor Overrides Selector (Scene Cast + Pre-registered Names) */}
                <div className="space-y-2 pt-2 border-t border-white/10">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className={labelTagCls}>
                      Actors &amp; saved profiles ({sceneEntries.length + savedOnlyEntries.length})
                    </span>
                    <span className="font-mono text-[9.5px] text-[#8A929A]">
                      Optional overrides
                    </span>
                  </div>

                  {sceneEntries.length === 0 && savedOnlyEntries.length === 0 && (
                    <p className="font-mono text-[10px] text-[#8A929A] bg-[#090A0B] border border-dashed border-white/12 rounded-[2px] px-3 py-2">
                      No actors in scene yet. All actors use{" "}
                      <span className="text-white">Actors (Default)</span>, or pre-register a
                      character name below.
                    </p>
                  )}

                  {(sceneEntries.length > 0 || savedOnlyEntries.length > 0) && (
                    <div className="flex flex-wrap gap-1.5">
                      {sceneEntries.map(({ actor, key, profile }) => {
                        const active =
                          selectedTarget.kind === "actor" && selectedTarget.key === key;
                        const custom = hasActorOverride(profile);
                        return (
                          <button
                            key={`scene-${actor.id}`}
                            type="button"
                            onClick={() => setSelectedTarget({ kind: "actor", key })}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 font-mono text-[10.5px] rounded-[2px] border transition-colors ${
                              active
                                ? "bg-[#E03131] text-white border-[#E03131] font-bold"
                                : "bg-[#090A0B] text-[#E6E8EA] border-white/12 hover:border-white/30"
                            }`}
                          >
                            <span>{actor.name}</span>
                            <span
                              className={`text-[9px] uppercase ${
                                active
                                  ? "text-white/85"
                                  : custom
                                    ? "text-[#7BE0AD]"
                                    : "text-[#8A929A]"
                              }`}
                            >
                              {custom ? "custom" : "in scene"}
                            </span>
                          </button>
                        );
                      })}

                      {savedOnlyEntries.map(({ key, label, profile }) => {
                        const active =
                          selectedTarget.kind === "actor" && selectedTarget.key === key;
                        const custom = hasActorOverride(profile);
                        return (
                          <div
                            key={`saved-${key}`}
                            className={`inline-flex items-center rounded-[2px] border transition-colors ${
                              active
                                ? "bg-[#E03131] text-white border-[#E03131]"
                                : "bg-[#090A0B] text-[#E6E8EA] border-white/12 hover:border-white/30"
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => setSelectedTarget({ kind: "actor", key })}
                              className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1.5 font-mono text-[10.5px]"
                            >
                              <span className={active ? "font-bold" : ""}>{label}</span>
                              <span
                                className={`text-[9px] uppercase ${
                                  active
                                    ? "text-white/85"
                                    : custom
                                      ? "text-[#7BE0AD]"
                                      : "text-[#A2B5CD]"
                                }`}
                              >
                                saved
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => removeActorProfile(key)}
                              aria-label={`Remove saved actor ${label}`}
                              className={`px-1.5 py-1.5 border-l ${
                                active
                                  ? "border-white/25 text-white/80 hover:text-white"
                                  : "border-white/10 text-[#8A929A] hover:text-[#FF8787]"
                              }`}
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newActorName}
                      onChange={(e) => {
                        setNewActorName(e.target.value);
                        if (newActorError) setNewActorError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleRegisterActor();
                      }}
                      placeholder="Pre-register actor name (e.g. Clara, Detective Hale)"
                      aria-label="Pre-register actor name"
                      className={inputCls}
                    />
                    <button
                      type="button"
                      onClick={handleRegisterActor}
                      className="inline-flex shrink-0 items-center gap-1 px-3 py-1.5 font-mono text-[10.5px] font-bold text-white bg-white/8 border border-white/15 rounded-[2px] hover:bg-white/15 transition-colors"
                    >
                      <Plus className="w-3 h-3" />
                      Add
                    </button>
                  </div>
                  {newActorError && (
                    <p className="font-mono text-[10px] text-[#FF8787]">{newActorError}</p>
                  )}
                </div>

                {/* Selected Role / Actor Editor */}
                <div className="bg-[#090A0B] border border-white/12 rounded-[2px] p-3.5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-2 pb-2.5 border-b border-white/10">
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="font-display text-lg font-bold text-white leading-tight">
                          {selectedTitle}
                        </h3>
                        <span className="font-mono text-[9.5px] uppercase px-1.5 py-0.5 border border-white/15 text-[#A2B5CD] rounded-[2px]">
                          {isActorSelected
                            ? activeSceneEntry
                              ? "In scene"
                              : "Saved"
                            : "Core role"}
                        </span>
                      </div>
                      <p className="font-mono text-[10px] text-[#8A929A] mt-0.5">
                        {selectedDesc}
                      </p>
                    </div>
                    {isActorSelected && activeActorKey ? (
                      hasActorOverride(activeActorProfile) && (
                        <button
                          type="button"
                          onClick={() =>
                            clearActorOverrides(activeActorKey, !activeSceneEntry)
                          }
                          className="inline-flex items-center gap-1 px-2 py-1 font-mono text-[9.5px] text-[#8A929A] border border-white/12 rounded-[2px] hover:text-white hover:border-white/30"
                        >
                          <RotateCcw className="w-2.5 h-2.5" />
                          Clear overrides
                        </button>
                      )
                    ) : (
                      <button
                        type="button"
                        onClick={() => resetRoleDefaults(activeRoleKey)}
                        className="inline-flex items-center gap-1 px-2 py-1 font-mono text-[9.5px] text-[#8A929A] border border-white/12 rounded-[2px] hover:text-white hover:border-white/30"
                      >
                        <RotateCcw className="w-2.5 h-2.5" />
                        Reset role
                      </button>
                    )}
                  </div>

                  {/* Model Assignment */}
                  <ModelField
                    label={isActorSelected ? `Model for ${selectedTitle}` : "Model"}
                    hint={
                      isActorSelected
                        ? activeModel
                          ? "Override active"
                          : "Inherited"
                        : activeRoleKey === "arbiter"
                          ? effectiveArbiter
                          : undefined
                    }
                    value={activeModel}
                    discovered={activeDiscovered}
                    allowEmpty={isActorSelected}
                    emptyLabel={`Inherit Actors Default (${baseActorCfg.model})`}
                    onChange={(val) => {
                      if (isActorSelected && activeActorKey) {
                        updateActorModel(activeActorKey, activeActorLabel, val);
                      } else {
                        updateRoleModel(activeRoleKey, val);
                      }
                    }}
                  />

                  {/* Parameters for Selected Role / Actor */}
                  <div className="space-y-3 pt-2.5 border-t border-white/10">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className={labelTagCls}>
                        Parameters · {selectedTitle}
                      </span>
                      <span className="font-mono text-[9.5px] text-[#8A929A]">
                        {isArbiterGemini
                          ? "Decisions API (0 output tokens)"
                          : isGemini
                            ? "Thinking level active"
                            : "Sampling active"}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <label className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[10px] text-[#8A929A]">
                            Thinking effort (Gemini)
                          </span>
                          {renderParamBadge("thinkingLevel")}
                        </div>
                        <select
                          value={activeParams.thinkingLevel}
                          onChange={(e) =>
                            setParamValue("thinkingLevel", e.target.value as ThinkingLevel)
                          }
                          disabled={!isGemini || isArbiterGemini}
                          className={`${inputCls} ${
                            !isGemini || isArbiterGemini ? "opacity-45" : ""
                          }`}
                        >
                          <option value="minimal">minimal</option>
                          <option value="low">low</option>
                          <option value="medium">medium</option>
                          <option value="high">high</option>
                          <option value="xhigh">xhigh</option>
                        </select>
                      </label>

                      <label className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[10px] text-[#8A929A]">
                            Context size (local info)
                          </span>
                          {renderParamBadge("contextSize")}
                        </div>
                        <input
                          type="number"
                          min={1024}
                          max={131072}
                          step={1024}
                          value={activeParams.contextSize}
                          onChange={(e) =>
                            setParamValue("contextSize", Number(e.target.value || 16384))
                          }
                          className={`${inputCls} tabular-nums`}
                        />
                      </label>
                    </div>

                    <div
                      className={`space-y-2.5 ${
                        isGemini || isArbiterGemini ? "opacity-45" : ""
                      }`}
                    >
                      <label className="block space-y-1">
                        <div className="flex items-center justify-between font-mono text-[10px] text-[#8A929A]">
                          <span className="inline-flex items-center gap-2">
                            Temperature {renderParamBadge("temperature")}
                          </span>
                          <span className="tabular-nums text-white">
                            {activeParams.temperature.toFixed(2)}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={2}
                          step={0.02}
                          disabled={isGemini || isArbiterGemini}
                          value={activeParams.temperature}
                          onChange={(e) => setParamValue("temperature", Number(e.target.value))}
                          className="w-full accent-[#E03131]"
                        />
                      </label>

                      <label className="block space-y-1">
                        <div className="flex items-center justify-between font-mono text-[10px] text-[#8A929A]">
                          <span className="inline-flex items-center gap-2">
                            Top-P {renderParamBadge("topP")}
                          </span>
                          <span className="tabular-nums text-white">
                            {activeParams.topP.toFixed(2)}
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0.05}
                          max={1}
                          step={0.01}
                          disabled={isGemini || isArbiterGemini}
                          value={activeParams.topP}
                          onChange={(e) => setParamValue("topP", Number(e.target.value))}
                          className="w-full accent-[#E03131]"
                        />
                      </label>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <label className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-[10px] text-[#8A929A]">
                              Repeat penalty
                            </span>
                            {renderParamBadge("repeatPenalty")}
                          </div>
                          <input
                            type="number"
                            min={0.9}
                            max={1.5}
                            step={0.01}
                            disabled={!isLlama}
                            value={activeParams.repeatPenalty}
                            onChange={(e) =>
                              setParamValue("repeatPenalty", Number(e.target.value || 1.08))
                            }
                            className={`${inputCls} tabular-nums ${
                              !isLlama ? "opacity-60" : ""
                            }`}
                          />
                        </label>
                        <label className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-[10px] text-[#8A929A]">
                              Max output tokens
                            </span>
                            {renderParamBadge("maxTokens")}
                          </div>
                          <input
                            type="number"
                            min={64}
                            max={8192}
                            step={32}
                            disabled={isGemini || isArbiterGemini}
                            value={activeParams.maxTokens}
                            onChange={(e) =>
                              setParamValue("maxTokens", Number(e.target.value || 512))
                            }
                            className={`${inputCls} tabular-nums`}
                          />
                        </label>
                      </div>
                    </div>

                    {isArbiterGemini ? (
                      <p className="font-mono text-[10px] text-[#8A929A]">
                        Gemini Decisions API scores deterministically with 0 output tokens. Switch System 1 arbiter to OpenAI-Compat JSON or Kev-4B to tune arbiter sampling.
                      </p>
                    ) : isGemini ? (
                      <p className="font-mono text-[10px] text-[#8A929A]">
                        Gemini Interactions API uses{" "}
                        <span className="text-white">thinking_level</span> only; sampling sliders apply to llama.cpp and OpenAI-compatible runs.
                      </p>
                    ) : null}
                  </div>

                  {/* Optional LoRA Adapter (llama.cpp) */}
                  <div
                    className={`space-y-2 pt-2.5 border-t border-white/10 ${
                      isLlama ? "" : "opacity-45"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className={labelTagCls}>LoRA adapter (llama.cpp)</span>
                      {activeLora && isLlama && (
                        <button
                          type="button"
                          onClick={() => {
                            if (isActorSelected && activeActorKey) {
                              updateActorLora(activeActorKey, activeActorLabel, "", "");
                            } else {
                              updateRoleLora(activeRoleKey, "", "");
                            }
                          }}
                          className="font-mono text-[9.5px] text-[#8A929A] hover:text-white underline underline-offset-2"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <label className="space-y-0.5">
                        <span className="font-mono text-[9.5px] text-[#8A929A]">
                          LoRA index (0–64)
                        </span>
                        <input
                          type="number"
                          min={0}
                          max={64}
                          step={1}
                          disabled={!isLlama}
                          value={activeLora?.idx ?? ""}
                          placeholder="None"
                          onChange={(e) => {
                            const scaleVal = activeLora ? String(activeLora.scale) : "1.0";
                            if (isActorSelected && activeActorKey) {
                              updateActorLora(
                                activeActorKey,
                                activeActorLabel,
                                e.target.value,
                                scaleVal
                              );
                            } else {
                              updateRoleLora(activeRoleKey, e.target.value, scaleVal);
                            }
                          }}
                          className={`${inputCls} tabular-nums`}
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="font-mono text-[9.5px] text-[#8A929A]">
                          LoRA scale (0–2)
                        </span>
                        <input
                          type="number"
                          min={0}
                          max={2}
                          step={0.05}
                          disabled={!isLlama}
                          value={activeLora?.scale ?? ""}
                          placeholder="1.0"
                          onChange={(e) => {
                            const idxVal = activeLora ? String(activeLora.idx) : "0";
                            if (isActorSelected && activeActorKey) {
                              updateActorLora(
                                activeActorKey,
                                activeActorLabel,
                                idxVal,
                                e.target.value
                              );
                            } else {
                              updateRoleLora(activeRoleKey, idxVal, e.target.value);
                            }
                          }}
                          className={`${inputCls} tabular-nums`}
                        />
                      </label>
                    </div>
                  </div>
                </div>
              </div>
            </section>
          );
        })()}

        {/* Column 3: Guardrails & 5 Tuning Groups */}
        <section className="bg-[#141618] border border-white/12 rounded-[2px] overflow-hidden">
          <div className="bg-[#1B1E21] border-b border-white/12 px-4 py-2.5 flex items-center justify-between">
            <h2 className="font-mono text-xs font-bold uppercase tracking-[0.08em] text-white">
              Guardrails &amp; tuning
            </h2>
            <span className="font-mono text-[10px] text-[#E03131] uppercase">
              5 tuning groups
            </span>
          </div>

          <div className="p-4 space-y-4">
            {/* Group 1: Rehearsal Limits */}
            <div className="space-y-2">
              <span className={labelTagCls}>1. Rehearsal limits &amp; breakers</span>
              <div className="grid grid-cols-3 gap-2">
                <label className="space-y-1">
                  <span className="font-mono text-[10px] text-[#8A929A]">Max auto</span>
                  <input
                    type="number"
                    min={1}
                    max={40}
                    value={settings.limits.maxAutoSteps}
                    onChange={(e) =>
                      updateLimit("maxAutoSteps", Number(e.target.value || 12))
                    }
                    className={`${inputCls} tabular-nums`}
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-mono text-[10px] text-[#8A929A]">Max rewinds</span>
                  <input
                    type="number"
                    min={0}
                    max={10}
                    value={settings.limits.maxRewinds}
                    onChange={(e) =>
                      updateLimit("maxRewinds", Number(e.target.value || 3))
                    }
                    className={`${inputCls} tabular-nums`}
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-mono text-[10px] text-[#8A929A]">Director N</span>
                  <input
                    type="number"
                    min={0}
                    max={12}
                    title="Force Director check every N beats (0 = off)"
                    value={settings.limits.forceDirectorEvery}
                    onChange={(e) =>
                      updateLimit("forceDirectorEvery", Number(e.target.value || 0))
                    }
                    className={`${inputCls} tabular-nums`}
                  />
                </label>
              </div>
            </div>

            {/* Group 2: System 1 Thresholds */}
            <div className="pt-3 border-t border-white/10 space-y-2">
              <span className={labelTagCls}>2. System 1 fast-skip thresholds</span>
              <div className="space-y-2">
                <label className="block space-y-1">
                  <div className="flex justify-between font-mono text-[10px] text-[#8A929A]">
                    <span>Director skip confidence</span>
                    <span className="tabular-nums text-white">
                      {settings.thresholds.directorSkipConfidence.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.3}
                    max={0.98}
                    step={0.01}
                    value={settings.thresholds.directorSkipConfidence}
                    onChange={(e) =>
                      updateThreshold("directorSkipConfidence", Number(e.target.value))
                    }
                    className="w-full accent-[#E03131]"
                  />
                </label>
                <label className="block space-y-1">
                  <div className="flex justify-between font-mono text-[10px] text-[#8A929A]">
                    <span>Folded-too-early max</span>
                    <span className="tabular-nums text-white">
                      {settings.thresholds.foldedTooEarlyMax.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.05}
                    max={0.9}
                    step={0.01}
                    value={settings.thresholds.foldedTooEarlyMax}
                    onChange={(e) =>
                      updateThreshold("foldedTooEarlyMax", Number(e.target.value))
                    }
                    className="w-full accent-[#E03131]"
                  />
                </label>
                <label className="block space-y-1">
                  <div className="flex justify-between font-mono text-[10px] text-[#8A929A]">
                    <span>Physics auto-approve min</span>
                    <span className="tabular-nums text-white">
                      {settings.thresholds.physicsAutoApproveMin.toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={0.99}
                    step={0.01}
                    value={settings.thresholds.physicsAutoApproveMin}
                    onChange={(e) =>
                      updateThreshold("physicsAutoApproveMin", Number(e.target.value))
                    }
                    className="w-full accent-[#E03131]"
                  />
                </label>
              </div>
            </div>

            {/* Group 3: Echo Guard & Interruption */}
            <div className="pt-3 border-t border-white/10 space-y-2">
              <div className="flex items-center justify-between">
                <span className={labelTagCls}>3. Echo guard &amp; interruption</span>
                <label className="inline-flex items-center gap-1.5 font-mono text-[10px] text-[#E6E8EA] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.guardrails.echoGuardEnabled}
                    onChange={(e) => updateGuardrail("echoGuardEnabled", e.target.checked)}
                    className="accent-[#E03131]"
                  />
                  Echo guard
                </label>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <label className="space-y-1">
                  <div className="flex justify-between font-mono text-[10px] text-[#8A929A]">
                    <span>Echo threshold</span>
                    <span className="tabular-nums text-white">
                      {settings.guardrails.echoThreshold}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={35}
                    max={95}
                    step={1}
                    disabled={!settings.guardrails.echoGuardEnabled}
                    value={settings.guardrails.echoThreshold}
                    onChange={(e) =>
                      updateGuardrail("echoThreshold", Number(e.target.value))
                    }
                    className="w-full accent-[#E03131]"
                  />
                </label>
                <label className="space-y-1">
                  <div className="flex justify-between font-mono text-[10px] text-[#8A929A]">
                    <span>Interrupt cut</span>
                    <span className="tabular-nums text-white">
                      {Math.round(settings.guardrails.interruptCutRatio * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.25}
                    max={0.9}
                    step={0.01}
                    value={settings.guardrails.interruptCutRatio}
                    onChange={(e) =>
                      updateGuardrail("interruptCutRatio", Number(e.target.value))
                    }
                    className="w-full accent-[#E03131]"
                  />
                </label>
              </div>
            </div>

            {/* Group 4: Playwright Export Defaults */}
            <div className="pt-3 border-t border-white/10 space-y-2">
              <span className={labelTagCls}>4. Playwright export defaults</span>
              <div className="flex flex-wrap gap-4 font-mono text-[11px] text-[#E6E8EA]">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.playwright.defaultIncludeAnchors}
                    onChange={(e) =>
                      updatePlaywright("defaultIncludeAnchors", e.target.checked)
                    }
                    className="accent-[#E03131]"
                  />
                  Include [[beat_id]] anchors
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.playwright.defaultBodyOnly}
                    onChange={(e) =>
                      updatePlaywright("defaultBodyOnly", e.target.checked)
                    }
                    className="accent-[#E03131]"
                  />
                  Heading-free body default
                </label>
              </div>
            </div>

            {/* Group 5: Local llama.cpp Options */}
            <div
              className={`pt-3 border-t border-white/10 space-y-2 ${
                isLlama ? "" : "opacity-55"
              }`}
            >
              <span className={labelTagCls}>5. llama.cpp slot cache &amp; GBNF</span>
              <div className="flex flex-wrap gap-3 font-mono text-[10.5px] text-[#E6E8EA]">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.llama.useKvSlots}
                    onChange={(e) => updateLlama("useKvSlots", e.target.checked)}
                    className="accent-[#E03131]"
                  />
                  KV slots
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.llama.cachePrompt}
                    onChange={(e) => updateLlama("cachePrompt", e.target.checked)}
                    className="accent-[#E03131]"
                  />
                  cache_prompt
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settings.llama.useGbnfGrammars}
                    onChange={(e) => updateLlama("useGbnfGrammars", e.target.checked)}
                    className="accent-[#E03131]"
                  />
                  GBNF grammars
                </label>
              </div>
              <label className="block space-y-1">
                <span className="font-mono text-[10px] text-[#8A929A]">
                  Slot save path
                </span>
                <input
                  type="text"
                  value={settings.llama.slotSavePath}
                  onChange={(e) => updateLlama("slotSavePath", e.target.value)}
                  className={inputCls}
                />
              </label>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
