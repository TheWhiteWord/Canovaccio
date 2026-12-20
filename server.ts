import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as createViteServer } from "vite";
import { extractApiError } from "./server/aiClients.js";
import {
  compilePlaywrightScript,
  executeRehearsalStep,
  runSystemOnePulse,
} from "./server/rehearsalEngine.js";
import { getBranch } from "./src/shared/engineHelpers.js";
import type { CanovaccioPacket, ImpulseType, TakeTreeState } from "./src/shared/types.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "2mb" }));

  // Health check
  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, hasKey: Boolean(process.env.GEMINI_API_KEY) });
  });

  // Standalone System 1 Pulse check (gemini-decision-2, 0 output tokens)
  app.post("/api/rehearsal/pulse", async (req, res) => {
    try {
      const { packet, tree } = req.body as { packet: CanovaccioPacket; tree: TakeTreeState };
      if (!packet || !tree) {
        return res.status(400).json({ error: "Missing packet or tree" });
      }
      const pulse = await runSystemOnePulse(packet, getBranch(tree));
      res.json({ pulse });
    } catch (err) {
      const { status, message } = extractApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Execute one full Canovaccio micro-beat (System 1 -> Actor -> Physics -> Director Gate)
  app.post("/api/rehearsal/step", async (req, res) => {
    try {
      const { packet, tree, options } = req.body as {
        packet: CanovaccioPacket;
        tree: TakeTreeState;
        options?: {
          maxRewinds?: number;
          forceActorId?: string;
          forceImpulseType?: Exclude<ImpulseType, "START">;
          forceDirectorCheck?: boolean;
        };
      };
      if (!packet || !tree) {
        return res.status(400).json({ error: "Missing packet or tree" });
      }
      const result = await executeRehearsalStep(packet, tree, options);
      res.json(result);
    } catch (err) {
      const { status, message } = extractApiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Compile winning branch into Fountain screenplay via Playwright / Scribe pass
  app.post("/api/playwright/compile", async (req, res) => {
    try {
      const { packet, tree, includeAnchors } = req.body as {
        packet: CanovaccioPacket;
        tree: TakeTreeState;
        includeAnchors?: boolean;
      };
      if (!packet || !tree) {
        return res.status(400).json({ error: "Missing packet or tree" });
      }
      const output = await compilePlaywrightScript(packet, tree, includeAnchors !== false);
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
