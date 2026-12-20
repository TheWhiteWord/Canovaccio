import { GoogleGenAI } from "@google/genai";

let interactionsClient: GoogleGenAI | null = null;
let decisionsClient: GoogleGenAI | null = null;

function ensureKey(): string {
  const key = process.env.GEMINI_API_KEY;
  if (!key || !key.trim()) {
    throw Object.assign(
      new Error("GEMINI_API_KEY is not configured. Check your Settings > Secrets panel."),
      { statusCode: 400 }
    );
  }
  return key;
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

export function extractApiError(err: unknown): { status: number; message: string } {
  if (typeof err === "object" && err !== null) {
    const e = err as { status?: number; statusCode?: number; message?: string };
    const status = e.statusCode ?? e.status ?? 500;
    const message = e.message ?? "Unexpected server error";
    return { status: status >= 400 && status < 600 ? status : 500, message };
  }
  return { status: 500, message: String(err) };
}
