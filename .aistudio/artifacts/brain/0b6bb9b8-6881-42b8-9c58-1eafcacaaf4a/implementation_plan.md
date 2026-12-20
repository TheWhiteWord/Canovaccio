# Canovaccio Python Backend Package

Add a standalone, White Words–aligned Python backend package alongside the live Node.js studio so Canovaccio can run locally against `llama.cpp` / `Kev-4B`, cloud Gemini APIs, or as an MCP tool server—without disrupting AI Studio's live preview and deployment on port 3000.

## User Review & Critical Decisions

> [!IMPORTANT]
> Confirmed alignment from your answers: the live AI Studio app remains on Node.js 22 (since `pip`/`uv` are unavailable and deployments run a single Node process), while the new Python package is authored directly in the repository matching your exact dependency set.

- **Confirmed Decision — Dual Runtime Layout**: Keep the Node.js + Express backend live for the AI Studio web studio, and add a complete runnable Python backend package inside the repository.
- **Confirmed Decision — Model Backends**: Support both **Gemini API** (`gemini-helium` Interactions + `gemini-decision-2` Decisions on `v1beta`) and **local `llama.cpp` + `Kev-4B`** (`id_slot` KV-cache slots, raw GBNF grammars, per-request LoRA routing, and `/v1/systemone` multi-question arbitration).
- **Confirmed Decision — Python Dependencies**: Match your other app's exact core dependency list: `rapidfuzz>=3.0`, `python-frontmatter>=1.0`, `pyyaml>=6.0`, `regex>=2026.0`, `fastapi>=0.110`, `uvicorn>=0.29`, and `mcp>=1.0` (with optional `google-genai` extra and standard HTTP fallback via `httpx`, which `mcp` already provides).

## 1. Overview & Core Concept

- **What It Does**: Provides a production-structured Python implementation of the Canovaccio rehearsal engine featuring an HTTP API mirroring the web studio's routes, an MCP server exposing rehearsal actions as agent tools, and deterministic YAML/frontmatter packet and Fountain processing.
- **Target Audience / Persona**: You as the engine author and White Words builder, switching seamlessly between the hosted browser studio, local 16GB VRAM `llama.cpp` + `Kev-4B` runs, and agentic MCP orchestration.
- **Key Value**: One consistent Canovaccio data contract and API surface across Node.js, Python FastAPI, MCP tools, and White Words `story_draft` write-back.

## 2. User Experience & Visual Design

- **Key User Flows**:
  - Continue rehearsing, inspecting strict actor blindness, branching the Take Tree, and compiling Fountain scripts live in the browser studio with zero regression.
  - Open **Setup** to inspect the local Python backend configuration (active mode: `gemini` or `llama`, endpoint URLs, and copyable launch commands for both FastAPI and the MCP server).
  - Run the Python backend locally in a single command (`uvicorn` for REST API or `python -m` for MCP stdio transport) against either `GEMINI_API_KEY` or local `llama-server` + `Kev-4B`.
- **Visual Identity & Theme**:
  - Preserves the existing archival daylight script-studio aesthetic (`#F6F6F4` paper canvas, `#FFFFFF` structured panels, `#111315` obsidian ink, `#E4E4E7` hairline borders, `#B91C1C` director's cinnabar accent).
  - Preserves the exact `Fraunces` (display) + `Plus Jakarta Sans` (UI) + `IBM Plex Mono` (script/telemetry) typography pairing and single-row 3-zone top bar contract.
  - Any new Setup panel section uses unboxed metadata separators (`·`), clean hairline borders, and copy buttons with instant inline feedback—zero pills or telemetry tickers.

## 3. Key Product Decisions & Trade-Offs

- **Decision 1 — Exact Dependency Alignment (`rapidfuzz`, `regex`, `python-frontmatter`, `pyyaml`, `fastapi`, `uvicorn`, `mcp`)**
  - *Chosen Approach*: Give every listed package a real job in the Python engine rather than listing unused imports:
    - `fastapi` + `uvicorn`: REST API matching the web studio's endpoints, CORS-enabled for local frontend pairing.
    - `mcp` (`FastMCP`): Exposes pulse, step, rewind, projection-inspect, Fountain compile, and `story_draft` export as callable MCP tools for White Words / Hermes.
    - `rapidfuzz`: Deterministic echo/parroting guard (measuring similarity against the prior spoken line and flagging it for the Director) plus fuzzy slug/entity matching during packet import.
    - `regex`: Crisp Fountain parsing, heading stripping for White Words `Content`, `[[beat_id]]` anchor stripping/extraction, and `<editorial_plan>` / `<fountain>` splitting.
    - `python-frontmatter` + `pyyaml`: Load and dump YAML or Markdown-with-frontmatter Canovaccio packets, presets, and White Words entity docs.
  - *Why*: Keeps the virtual environment identical to your existing White Words app while turning every dependency into working engine capability.
  - *Alternatives Considered*: Adding heavier frameworks like LangChain or SQLAlchemy, which would duplicate White Words' contract and bloat installs.
- **Decision 2 — Pluggable Provider Strategy (`gemini` | `llama`)**
  - *Chosen Approach*: Define two small abstract interfaces—a System 1 Decision Arbiter and a System 2 Creative Generator—selected by a single environment flag (`CANOVACCIO_BACKEND`).
  - *Why*: Keeps the Take Tree DAG, strict anti-mind-reading projection builder, interrupt override logic, and Playwright compiler 100% shared across both backends.
  - *Alternatives Considered*: Hardcoding `llama-server` calls only (breaks cloud testing) or Gemini only (loses local GBNF, KV-slot reuse, and LoRA hot-swapping).
- **Decision 3 — Pure HTTP Client Fallback vs. Required `google-genai` Pin**
  - *Chosen Approach*: Call Gemini's Interactions and Decisions `v1beta` REST endpoints (and local `llama-server` / `Kev-4B` HTTP endpoints) through `httpx` (already installed via `mcp>=1.0`), while optionally offering the `google-genai` Python SDK under an optional extra.
  - *Why*: Guarantees your exact 7-package core dependency list installs cleanly and boots both backends with zero missing imports.
- **Decision 4 — Strict Anti-Mind-Reading & Immutable Interrupts Parity**
  - *Chosen Approach*: Port the exact projection builder and immutable `interrupted_dialogue_override` field from the live engine into Python, keeping parent take branches untouched on `REWIND_TO`.
  - *Why*: Ensures takes exported from the web studio can be loaded into Python (and vice versa) with identical JSON shape.

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

- **Architecture & Component Diagram**:

```text
┌──────────────────────────────────────────────────────────────────────┐
│                   Browser Studio (React + Vite)                      │
│     Rehearse  ·  Takes DAG  ·  Playwright Script  ·  Setup & Ops     │
└───────────────────┬──────────────────────────────────┬───────────────┘
                    │ HTTP (live preview, port 3000)   │ Local dev / export
                    ▼                                  ▼
┌────────────────────────────────────┐   ┌─────────────────────────────┐
│   Node.js / Express Server (Live)  │   │  Python Backend Package     │
│   · Interactions (gemini-helium)   │   │  · FastAPI + Uvicorn API    │
│   · Decisions (gemini-decision-2)  │   │  · FastMCP Tool Server      │
└────────────────────────────────────┘   └──────────────┬──────────────┘
                                                        │
                         ┌──────────────────────────────┼──────────────────────────────┐
                         ▼                              ▼                              ▼
            ┌────────────────────────┐   ┌──────────────────────────┐   ┌──────────────────────────┐
            │   Core Engine (Shared) │   │   Text & Packet Utils    │   │   Dual Model Adapters    │
            │   · TakeTree DAG       │   │   · rapidfuzz echo guard │   │   · Gemini (Interactions │
            │   · Blind projection   │   │   · regex Fountain tools │   │     + v1beta Decisions)  │
            │   · Director/World     │   │   · YAML / frontmatter   │   │   · Local llama-server   │
            │   · Playwright pass    │   │     packet I/O           │   │     (GBNF/slots/LoRA) +  │
            │   · story_draft ops    │   │                          │   │     Kev-4B /v1/systemone │
            └────────────────────────┘   └──────────────────────────┘   └──────────────────────────┘
```

- **Data Model & State**:
  - Uses the exact same JSON schema across Node.js and Python for `CanovaccioPacket`, `BeatNode`, `TakeTreeState`, `SystemOnePulse`, `DirectorDecision`, `PhysicsCheckResult`, and `PlaywrightOutput`.
  - Adds YAML / Markdown-frontmatter serialization support in Python so scenes and character sheets can be authored as readable files alongside JSON.
  - Preserves existing `localStorage` persistence in the browser studio, with no server-side database required for the Python package (in-memory session state plus optional JSON/YAML file save & load helpers for local runs).
- **Interactive Component & State Mapping**:
  - **REST API Parity**: Health check (reports configured provider mode and key/endpoint readiness without exposing secrets), System 1 pulse evaluation, single micro-beat step (impulse → actor → echo check → physics gate → Director gate), manual rewind/fork, Playwright compilation, and White Words `story_draft` ops generation.
  - **MCP Tool Surface**: Six typed tools (`pulse`, `step_beat`, `rewind_take`, `inspect_projection`, `compile_fountain`, `export_white_words_draft`) validating inputs against the shared packet/tree structures and returning structured JSON results.
  - **Web Studio Setup Panel Addition**: Quiet read-only configuration helper card inside Setup with a provider toggle (`gemini` / `llama`) generating copyable environment variables and local launch commands for FastAPI and MCP.
  - **Error & Safety Handling**: Both backends propagate real upstream HTTP/API errors directly to callers—never substituting mocked or heuristic actor dialogue, pulse probabilities, or physics approvals when keys or local servers are unreachable.
- **Key Sequences & Verification**:
  - After approval, verify Python syntax and unit-test pure deterministic logic (Take Tree DAG, anti-mind-reading projection stripping, `rapidfuzz` echo detector, `regex` Fountain anchor/heading cleaners, and YAML packet round-trip) using the container's Python 3.11 runtime.
  - Clearly note which integration tests (live `pip` install of `fastapi`/`mcp`/`rapidfuzz`, local `llama-server` + `Kev-4B` sockets) require your local machine since the AI Studio sandbox has no `pip` or GPU.
  - Re-verify the live React + Express studio with `compile_applet` and `lint_applet` before finishing.
