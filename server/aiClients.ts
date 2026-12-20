import { GoogleGenAI } from "@google/genai";
import { validateEndpointUrl } from "../src/shared/settings.js";
import type {
  DiscoveredModel,
  DiscoveryResponse,
  HealthStatus,
  InferenceProvider,
} from "../src/shared/types.js";

let interactionsClient: GoogleGenAI | null = null;
let decisionsClient: GoogleGenAI | null = null;

function ensureKey(): string {
  const key = process.env.GEMINI_API_KEY;
  if (!key || !key.trim()) {
    throw Object.assign(
      new Error("GEMINI_API_KEY is not configured. Check your server environment secrets."),
      { statusCode: 400 }
    );
  }
  return key.trim();
}

export function getEnvUrl(name: string): string | null {
  const raw = process.env[name]?.trim();
  if (!raw) return null;
  const check = validateEndpointUrl(raw);
  return check.valid && check.url ? check.url : null;
}

export function resolveEndpointUrl(
  envVar: string,
  overrideUrl?: string | null
): { url: string | null; error?: string } {
  const rawOverride = typeof overrideUrl === "string" ? overrideUrl.trim() : "";
  if (rawOverride) {
    const check = validateEndpointUrl(rawOverride);
    if (!check.valid) {
      return { url: null, error: check.error ?? "Invalid endpoint URL." };
    }
    if (check.url) return { url: check.url };
  }
  const envUrl = getEnvUrl(envVar);
  if (envUrl) return { url: envUrl };
  return { url: null };
}

export function getHealthStatus(): HealthStatus {
  return {
    ok: true,
    hasGeminiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
    hasLlamaUrl: Boolean(getEnvUrl("LLAMA_BASE_URL")),
    hasKevUrl: Boolean(getEnvUrl("KEV_BASE_URL")),
    hasOpenAiCompatUrl: Boolean(getEnvUrl("OPENAI_COMPAT_BASE_URL")),
    hasOpenAiCompatKey: Boolean(process.env.OPENAI_COMPAT_API_KEY?.trim()),
    hasPythonBackendUrl: Boolean(getEnvUrl("PYTHON_BACKEND_URL")),
    activeRuntime: "node",
  };
}

/**
 * Shared client for Interactions API (`gemini-helium`) — System 2 generative brain
 */
export function getInteractionsAi(): GoogleGenAI {
  const apiKey = ensureKey();
  if (!interactionsClient) {
    interactionsClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return interactionsClient;
}

/**
 * Dedicated v1beta client for Decisions API (`gemini-decision-2`) — System 1 non-generative arbiter
 * Matches Kev-4B `/v1/systemone` semantics with output_tokens === 0!
 */
export function getDecisionsAi(): GoogleGenAI {
  const apiKey = ensureKey();
  if (!decisionsClient) {
    decisionsClient = new GoogleGenAI({
      apiKey,
      apiVersion: "v1beta",
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return decisionsClient;
}

const GEMINI_CATALOG: DiscoveredModel[] = [
  {
    id: "gemini-helium",
    label: "Gemini Helium",
    kind: "generation",
    provider: "gemini",
    note: "Default System 2 model (Interactions API)",
  },
  {
    id: "gemini-3.5-flash-lite",
    label: "Gemini 3.5 Flash-Lite",
    kind: "generation",
    provider: "gemini",
    note: "Fast lightweight generation option",
  },
  {
    id: "gemini-decision-2",
    label: "Gemini Decision 2",
    kind: "decision",
    provider: "gemini",
    note: "Default System 1 arbiter (v1beta Decisions API, 0 output tokens)",
  },
  {
    id: "gemini-decision-1",
    label: "Gemini Decision 1",
    kind: "decision",
    provider: "gemini",
    note: "Previous-generation System 1 arbiter",
  },
];

function parseModelsPayload(
  payload: unknown,
  provider: InferenceProvider | "kev"
): DiscoveredModel[] {
  const body = (payload && typeof payload === "object" ? payload : {}) as {
    data?: unknown;
    models?: unknown;
  };
  const items = Array.isArray(body.data)
    ? body.data
    : Array.isArray(body.models)
      ? body.models
      : [];

  const seen = new Set<string>();
  const out: DiscoveredModel[] = [];

  for (const item of items) {
    const id =
      typeof item === "string"
        ? item.trim()
        : item && typeof item === "object"
          ? String(
              (item as { id?: unknown; name?: unknown; model?: unknown }).id ??
                (item as { name?: unknown }).name ??
                (item as { model?: unknown }).model ??
                ""
            ).trim()
          : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label: id,
      kind: provider === "kev" ? "decision" : "unknown",
      provider,
    });
  }
  return out;
}

/**
 * Discovers available models from a validated Settings endpoint URL or server env URL
 * (or the verified Gemini catalog). Never fetches unsafe hosts or fabricates mock models.
 */
export async function discoverModelsForProvider(
  provider: InferenceProvider | "kev",
  overrideBaseUrl?: string
): Promise<DiscoveryResponse> {
  if (provider === "gemini") {
    return {
      provider: "gemini",
      source: "catalog",
      models: GEMINI_CATALOG,
    };
  }

  const envVar =
    provider === "llama"
      ? "LLAMA_BASE_URL"
      : provider === "kev"
        ? "KEV_BASE_URL"
        : "OPENAI_COMPAT_BASE_URL";

  const resolved = resolveEndpointUrl(envVar, overrideBaseUrl);
  if (resolved.error) {
    return {
      provider,
      source: "env_endpoint",
      models: [],
      error: resolved.error,
    };
  }
  const baseUrl = resolved.url;
  if (!baseUrl) {
    return {
      provider,
      source: "env_endpoint",
      models: [],
      error: `No URL registered for ${envVar}. Enter a service URL in Settings or set ${envVar} on the server.`,
    };
  }

  const label = overrideBaseUrl?.trim() ? baseUrl : envVar;
  const trimmedBase = baseUrl.replace(/\/v1$/i, "");
  const headers: Record<string, string> = { Accept: "application/json" };
  if (provider === "openai_compat" && process.env.OPENAI_COMPAT_API_KEY?.trim()) {
    headers.Authorization = `Bearer ${process.env.OPENAI_COMPAT_API_KEY.trim()}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const url =
      provider === "openai_compat" && baseUrl.endsWith("/v1")
        ? `${baseUrl}/models`
        : `${trimmedBase}/v1/models`;
    const res = await fetch(url, { method: "GET", headers, signal: controller.signal });
    if (!res.ok) {
      throw new Error(`Endpoint returned HTTP ${res.status} from ${label}`);
    }
    const json = (await res.json()) as unknown;
    const models = parseModelsPayload(json, provider);
    return {
      provider,
      source: "env_endpoint",
      models,
      ...(models.length === 0
        ? { error: `Connected to ${label}, but it returned an empty model list.` }
        : {}),
    };
  } catch (err) {
    const msg =
      err instanceof Error && err.name === "AbortError"
        ? `Timed out querying ${label}.`
        : err instanceof Error
          ? err.message
          : `Failed to query ${label}.`;
    return {
      provider,
      source: "env_endpoint",
      models: [],
      error: msg,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function extractApiError(err: unknown): { status: number; message: string } {
  if (typeof err === "object" && err !== null) {
    const e = err as { status?: number; statusCode?: number; message?: string };
    const status = e.statusCode ?? e.status ?? 500;
    const message = e.message ?? "Unexpected server error";
    return { status: status >= 400 && status < 600 ? status : 500, message };
  }
  return { status: 500, message: String(err) };
}
