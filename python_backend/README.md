# Canovaccio Python Backend

Standalone Python package implementing the Canovaccio headless rehearsal engine with the same dependency set as White Words.

## Install

```bash
cd python_backend
python3 -m venv .venv
source .venv/bin/activate
pip install -e .
```

Optional Gemini SDK extra (not required — the default adapter uses `httpx`, installed via `mcp>=1.0`):

```bash
pip install -e ".[gemini]"
```

## Run

### FastAPI REST Server

```bash
cp .env.example .env
# Edit .env: set CANOVACCIO_BACKEND=gemini (with GEMINI_API_KEY)
# or CANOVACCIO_BACKEND=llama (with local llama-server + Kev-4B running)
uvicorn canovaccio.api:app --host 127.0.0.1 --port 8000 --reload
```

### Local `llama.cpp` + `Kev-4B` (16GB VRAM)

```bash
llama-server -m ./models/qwen2.5-12b-instruct-q4_k_m.gguf --port 8080 -ngl 99 -c 32768 -np 4 -ctk q8_0 -ctv q8_0
llama serve -hf ggml-org/Kev-4B-GGUF:Q4_K_M --port 9931
```

### MCP Tool Server (for White Words / Hermes)

```bash
python -m canovaccio.mcp_server
```

Exposed tools:
- `canovaccio_pulse`
- `canovaccio_step`
- `canovaccio_rewind`
- `canovaccio_inspect_projection`
- `canovaccio_compile_fountain`
- `canovaccio_export_white_words_draft`

## Tests (stdlib only)

```bash
PYTHONPATH=src python3 -m unittest discover -s tests -v
```
