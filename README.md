# Canovaccio

**Canovaccio** is a multi-agent theatrical rehearsal engine for generating dramatic scenes from the bottom up. Instead of asking a single LLM call to summarize a beat sheet into dialogue, it simulates isolated characters colliding inside a shared physical stage under a Director's eye—then compiles the winning improvised take into Fountain format.

---

## How It Works

Each scene starts from an asymmetric **Canovaccio packet**—a macro spine and soft beat checklist for the Director, private objectives/secrets/friction levels for each Actor, asymmetric relationship perspectives, and a stage blueprint (zones, props, world rules, off-stage pressures).

Every rehearsal turn runs through a **System 1 + System 2** micro-beat loop:

1. **System 1 Pulse (zero output tokens)** — A fast decision model evaluates `next_actor`, `impulse_type` (`SPEAK`, `SILENT_ACTION`, `INTERRUPT`, `WORLD_BEAT`), continuous `tension` (`0.0–3.0`), `folded_too_early` (politeness-trap detector), and `director_gate` (`LET_PLAY`, `INTERVENE`, `CUT_READY`) in a single pass.
2. **Actor Turn (Strict Blindness)** — Only the winning actor runs, generating keys in causal order (`private_subtext` → `tactic` → `physical_action` → `dialogue`). A deterministic projection layer strips other actors' private subtext, tactics, secrets, and whispers so mind-reading is structurally impossible.
3. **World Physics Gate** — System 1 approves physically grounded actions directly on the fast path; implausible actions or `WORLD_BEAT` cues escalate to the Scenographer/World engine to resolve continuity and emit stage patches.
4. **Director Gate & Take Tree DAG** — When System 1 signals high-confidence `LET_PLAY` with intact friction, the Director call is skipped. Otherwise the Director reads the exposed subtext and issues `LET_PLAY`, `SIDE_COACH` (private whisper), `WORLD_CUE`, `REWIND_TO` (forks a new branch without overwriting prior takes), or `CUT`.
5. **Playwright Compiler** — Once a take is ready, a separate pass outputs a causal `<editorial_plan>` followed by unescaped `<fountain>` script text—translating hidden subtext into visible behavior, pruning filler blocking, and keeping optional `[[beat_id]]` traceability anchors (which can be stripped for export or clicked to jump back and rewind).

---

## What's Inside

- **Interactive Web Studio (`src/`, `server.ts`, `server/`)** — React + Vite + Express app featuring:
  - **Rehearse**: Live beat transcript, System 1 tension curve and impulse probabilities, Director whispers, live world cues, mutable stage props, inline rewind/fork controls, and a **Projection Inspector** showing each actor's exact filtered prompt context.
  - **Takes**: Interactive SVG Take Tree DAG, branch switching, and side-by-side take comparison.
  - **Script**: Playwright Fountain compiler with `<editorial_plan>`, `[[beat_id]]` anchor toggle, White Words heading-free body toggle, copy/download `.fountain`, and click-to-rewind lines.
  - **Setup**: 3-column packet editor (Director spine, private actor packets + asymmetric relationships, White Words `story_draft` ops exporter/JSON importer, and local Python backend config helper).
  - Preloaded with two scenes from the design specs: **The Spare Key** (`INT. MARCO'S APARTMENT - KITCHEN - NIGHT`) and **The Farm at Dusk** (`INT. GALE FARM - KITCHEN - DUSK`).
  - Uses server-side Gemini API calls (`gemini-decision-2` via Decisions API on `v1beta` for System 1; `gemini-helium` via Interactions API for System 2). Workspace state persists in browser `localStorage`.
- **Python Backend Package (`python_backend/`)** — Standalone dual-backend package aligned with White Words' dependency set (`rapidfuzz`, `python-frontmatter`, `pyyaml`, `regex`, `fastapi`, `uvicorn`, `mcp`):
  - Supports both **Gemini API** (`v1beta` REST) and local **`llama.cpp` + `Kev-4B`** (`id_slot` KV caching, raw GBNF grammars, per-request LoRA routing, `/v1/systemone`).
  - Exposes a **FastAPI** server mirroring the web studio's API plus a 6-tool **FastMCP** stdio server for White Words / agent workflows.
  - Includes a `rapidfuzz` echo/parroting detector, `regex` Fountain anchor/heading utilities, YAML/frontmatter packet I/O, and unit tests.
- **Design Documentation (`idea/`)** — Original architecture specs, prompts, grammars, orchestration blueprint, decision-model notes, and White Words integration contract.

---

## Quick Start

### Web Studio (Node.js 22+)

1. Copy `.env.example` to `.env` and set `GEMINI_API_KEY`.
2. Install dependencies and start the server:

```bash
npm install
npm run dev
```

The app runs on `http://localhost:3000`. To build for production:

```bash
npm run build
npm start
```

### Python Backend (FastAPI + FastMCP)

See [`python_backend/README.md`](python_backend/README.md) for installation, `.env` configuration (`CANOVACCIO_BACKEND=gemini` or `llama`), local `llama-server` / `Kev-4B` launch commands, MCP tool list, and running the stdlib unit tests.

---

## Detailed Documentation

All deeper architectural specs, prompts, grammars, and integration contracts live in `idea/`:

| Document | Contents |
|---|---|
| [`idea/01.Main_Idea.md`](idea/01.Main_Idea.md) | Core event-driven rehearsal architecture, Impulse & Interrupt loop, 16GB VRAM `llama.cpp` layout, Take Tree data model, and failure modes. |
| [`idea/02.Schemas_Prompts.md`](idea/02.Schemas_Prompts.md) | Causal key ordering, immutable system prefixes, prompt templates, raw GBNF grammars, JSON schemas, and `llama.cpp` integration notes. |
| [`idea/03.Playwright.md`](idea/03.Playwright.md) | Post-rehearsal Playwright/Scribe pass, dramaturgical compression rules, `<editorial_plan>` + `<fountain>` format, and `[[beat_id]]` anchors. |
| [`idea/04.Python_Orchestration_loop.md`](idea/04.Python_Orchestration_loop.md) | Python orchestrator blueprint (`BeatNode`, `TakeTree`, `LlamaSlotClient`, `build_actor_messages`, circuit breakers, and slot management). |
| [`idea/05.Decision_model.md`](idea/05.Decision_model.md) | Non-generative System 1 decision arbitration (`Kev-4B` `/v1/systemone` payload, confidence-based escalation, VRAM budget, fine-tuning path). |
| [`idea/06.WhiteWords_Integration.md`](idea/06.WhiteWords_Integration.md) | White Words input data contract, relationship blindness mapping, evolution tracking (`track`), Fountain `Content` rules, and `story_draft` ops write-back. |
| [`python_backend/README.md`](python_backend/README.md) | Running the FastAPI server, FastMCP stdio server, dual `gemini`/`llama` adapters, and unit tests. |
