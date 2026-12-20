import express from "express";
import path from "node:path";
import { createServer as createViteServer } from "vite";
import {
  discoverModelsForProvider,
  extractApiError,
  getHealthStatus,
  resolveEndpointUrl,
} from "./server/aiClients.js";
import {
  compilePlaywrightScript,
  executeBridgeBeat,
  executeBridgeReadiness,
  executeCheckContinuity,
  executeEvaluateScene,
  executeRefineBeat,
  executeRehearsalStep,
  runSystemOnePulse,
} from "./server/rehearsalEngine.js";
import { getBranch } from "./src/shared/engineHelpers.js";
import { clampEngineSettings } from "./src/shared/settings.js";
import type {
  CanovaccioPacket,
  EditMode,
  EngineSettings,
  ImpulseType,
  InferenceProvider,
  TakeTreeState,
} from "./src/shared/types.js";

const VALID_DISCOVER_PROVIDERS = new Set<string>([
  "gemini",
  "llama",
  "kev",
  "openai_compat",
]);

async function maybeProxyToPython(
  routePath: string,
  settings: EngineSettings,
  body: Record<string, unknown>
): Promise<{ handled: boolean; status?: number; json?: unknown }> {
  if (settings.runtimeTarget !== "python_env") {
    return { handled: false };
  }
  const resolved = resolveEndpointUrl(
    "PYTHON_BACKEND_URL",
    settings.endpoints.pythonBackendUrl
  );
  if (resolved.error) {
    throw Object.assign(new Error(resolved.error), { statusCode: 400 });
  }
  const pyUrl = resolved.url;
  if (!pyUrl) {
    throw Object.assign(
      new Error(
        "No Python backend URL is registered. Enter your local FastAPI URL in Settings (e.g. http://127.0.0.1:8000), set PYTHON_BACKEND_URL, or switch Execution Runtime to Node.js."
      ),
      { statusCode: 400 }
    );
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90000);
  try {
    const upstream = await fetch(`${pyUrl}${routePath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await upstream.text();
    let json: unknown = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { error: text || `Python backend returned HTTP ${upstream.status}` };
    }
    return { handled: true, status: upstream.status, json };
  } finally {
    clearTimeout(timer);
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "2mb" }));

  // Health & server-side provider readiness flags (never exposes secret values)
  app.get("/api/health", (_req, res) => {
    res.json(getHealthStatus());
  });

  // Model discovery via validated Settings URL or server-configured env URL
  app.post("/api/models/discover", async (req, res) => {
    try {
      const rawProvider = String(req.body?.provider ?? "gemini").trim().toLowerCase();
      if (!VALID_DISCOVER_PROVIDERS.has(rawProvider)) {
        return res.status(400).json({ error: `Unsupported provider: ${rawProvider}` });
      }
      const overrideBaseUrl =
        typeof req.body?.baseUrl === "string" ? req.body.baseUrl : undefined;
      const result = await discoverModelsForProvider(
        rawProvider as InferenceProvider | "kev",
        overrideBaseUrl
      );
      res.json(result);
    } catch (err) {
      const { status, message } = extractApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Standalone System 1 Pulse check
  app.post("/api/rehearsal/pulse", async (req, res) => {
    try {
      const { packet, tree, settings: rawSettings } = req.body as {
        packet: CanovaccioPacket;
        tree: TakeTreeState;
        settings?: unknown;
      };
      if (!packet || !tree) {
        return res.status(400).json({ error: "Missing packet or tree" });
      }
      const settings = clampEngineSettings(rawSettings);
      const proxied = await maybeProxyToPython("/api/rehearsal/pulse", settings, {
        packet,
        tree,
        settings,
      });
      if (proxied.handled) {
        return res.status(proxied.status ?? 200).json(proxied.json);
      }
      const pulse = await runSystemOnePulse(packet, getBranch(tree), settings, tree.completed_beats);
      res.json({ pulse });
    } catch (err) {
      const { status, message } = extractApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Execute one full Canovaccio micro-beat
  app.post("/api/rehearsal/step", async (req, res) => {
    try {
      const { packet, tree, options, settings: rawSettings } = req.body as {
        packet: CanovaccioPacket;
        tree: TakeTreeState;
        options?: {
          maxRewinds?: number;
          forceActorId?: string;
          forceImpulseType?: Exclude<ImpulseType, "START">;
          forceDirectorCheck?: boolean;
        };
        settings?: unknown;
      };
      if (!packet || !tree) {
        return res.status(400).json({ error: "Missing packet or tree" });
      }
      const settings = clampEngineSettings(rawSettings);
      const proxied = await maybeProxyToPython("/api/rehearsal/step", settings, {
        packet,
        tree,
        options,
        settings,
      });
      if (proxied.handled) {
        return res.status(proxied.status ?? 200).json(proxied.json);
      }
      const result = await executeRehearsalStep(packet, tree, options, settings);
      res.json(result);
    } catch (err) {
      const { status, message } = extractApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Refine a single delivered beat by addressing its owner directly
  app.post("/api/rehearsal/refine", async (req, res) => {
    try {
      const {
        packet,
        tree,
        targetBeatId,
        instruction,
        mode,
        preserveElements,
        settings: rawSettings,
      } = req.body as {
        packet: CanovaccioPacket;
        tree: TakeTreeState;
        targetBeatId: string;
        instruction: string;
        mode?: EditMode;
        preserveElements?: string[];
        settings?: unknown;
      };
      if (!packet || !tree || !targetBeatId || typeof instruction !== "string") {
        return res.status(400).json({ error: "Missing packet, tree, targetBeatId, or instruction" });
      }
      const cleanPreserve = Array.isArray(preserveElements)
        ? preserveElements.map((s) => String(s).trim()).filter(Boolean)
        : undefined;
      const settings = clampEngineSettings(rawSettings);
      const proxied = await maybeProxyToPython("/api/rehearsal/refine", settings, {
        packet,
        tree,
        targetBeatId,
        instruction,
        mode: mode === "in_place" ? "in_place" : "fork",
        preserveElements: cleanPreserve,
        settings,
      });
      if (proxied.handled) {
        return res.status(proxied.status ?? 200).json(proxied.json);
      }
      const result = await executeRefineBeat(
        packet,
        tree,
        { targetBeatId, instruction, mode, preserveElements: cleanPreserve },
        settings
      );
      res.json(result);
    } catch (err) {
      const { status, message } = extractApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // On-demand whole-run scene evaluation & objective tracking
  app.post("/api/rehearsal/evaluate", async (req, res) => {
    try {
      const { packet, tree, priorObjective, settings: rawSettings } = req.body as {
        packet: CanovaccioPacket;
        tree: TakeTreeState;
        priorObjective?: string | null;
        settings?: unknown;
      };
      if (!packet || !tree) {
        return res.status(400).json({ error: "Missing packet or tree" });
      }
      const settings = clampEngineSettings(rawSettings);
      const proxied = await maybeProxyToPython("/api/rehearsal/evaluate", settings, {
        packet,
        tree,
        priorObjective: priorObjective ?? null,
        settings,
      });
      if (proxied.handled) {
        return res.status(proxied.status ?? 200).json(proxied.json);
      }
      const result = await executeEvaluateScene(packet, tree, priorObjective, settings);
      res.json(result);
    } catch (err) {
      const { status, message } = extractApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Check whether an active variable-length section retake is ready to bridge back
  app.post("/api/rehearsal/bridge-readiness", async (req, res) => {
    try {
      const { packet, tree, settings: rawSettings } = req.body as {
        packet: CanovaccioPacket;
        tree: TakeTreeState;
        settings?: unknown;
      };
      if (!packet || !tree) {
        return res.status(400).json({ error: "Missing packet or tree" });
      }
      const settings = clampEngineSettings(rawSettings);
      const proxied = await maybeProxyToPython("/api/rehearsal/bridge-readiness", settings, {
        packet,
        tree,
        settings,
      });
      if (proxied.handled) {
        return res.status(proxied.status ?? 200).json(proxied.json);
      }
      const result = await executeBridgeReadiness(packet, tree, settings);
      res.json(result);
    } catch (err) {
      const { status, message } = extractApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Execute an auto-directed bridge beat and splice locked tail beats back on
  app.post("/api/rehearsal/bridge", async (req, res) => {
    try {
      const { packet, tree, settings: rawSettings } = req.body as {
        packet: CanovaccioPacket;
        tree: TakeTreeState;
        settings?: unknown;
      };
      if (!packet || !tree) {
        return res.status(400).json({ error: "Missing packet or tree" });
      }
      const settings = clampEngineSettings(rawSettings);
      const proxied = await maybeProxyToPython("/api/rehearsal/bridge", settings, {
        packet,
        tree,
        settings,
      });
      if (proxied.handled) {
        return res.status(proxied.status ?? 200).json(proxied.json);
      }
      const result = await executeBridgeBeat(packet, tree, settings);
      res.json(result);
    } catch (err) {
      const { status, message } = extractApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // On-demand full-take continuity check across the entire active branch
  app.post("/api/rehearsal/continuity", async (req, res) => {
    try {
      const { packet, tree, settings: rawSettings } = req.body as {
        packet: CanovaccioPacket;
        tree: TakeTreeState;
        settings?: unknown;
      };
      if (!packet || !tree) {
        return res.status(400).json({ error: "Missing packet or tree" });
      }
      const settings = clampEngineSettings(rawSettings);
      const proxied = await maybeProxyToPython("/api/rehearsal/continuity", settings, {
        packet,
        tree,
        settings,
      });
      if (proxied.handled) {
        return res.status(proxied.status ?? 200).json(proxied.json);
      }
      const result = await executeCheckContinuity(packet, tree, settings);
      res.json(result);
    } catch (err) {
      const { status, message } = extractApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Compile winning branch into Fountain screenplay via Playwright / Scribe pass
  app.post("/api/playwright/compile", async (req, res) => {
    try {
      const { packet, tree, includeAnchors, settings: rawSettings } = req.body as {
        packet: CanovaccioPacket;
        tree: TakeTreeState;
        includeAnchors?: boolean;
        settings?: unknown;
      };
      if (!packet || !tree) {
        return res.status(400).json({ error: "Missing packet or tree" });
      }
      const settings = clampEngineSettings(rawSettings);
      const anchors =
        typeof includeAnchors === "boolean"
          ? includeAnchors
          : settings.playwright.defaultIncludeAnchors;
      const proxied = await maybeProxyToPython("/api/playwright/compile", settings, {
        packet,
        tree,
        includeAnchors: anchors,
        settings,
      });
      if (proxied.handled) {
        return res.status(proxied.status ?? 200).json(proxied.json);
      }
      const output = await compilePlaywrightScript(packet, tree, anchors, settings);
      res.json(output);
    } catch (err) {
      const { status, message } = extractApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Production static serving vs Vite dev middleware
  const isProd = process.env.NODE_ENV === "production";
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true, host: "0.0.0.0", port: 3000 },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  const port = Number(process.env.PORT ?? 3000);
  app.listen(port, "0.0.0.0", () => {
    console.log(`Canovaccio rehearsal server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
