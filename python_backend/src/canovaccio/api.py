"""FastAPI HTTP server mirroring the Node.js studio routes plus White Words utilities."""

from __future__ import annotations

import os
from typing import Any, Optional

import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from .engine import RehearsalEngine
from .models import CanovaccioPacket, fork_from, get_branch
from .packet_io import build_white_words_draft_ops, dump_packet_yaml
from .projection import build_actor_messages
from .providers import discover_models

app = FastAPI(title="Canovaccio Rehearsal Engine", version="0.2.0")

cors_origins = [
    o.strip()
    for o in os.getenv(
        "CANOVACCIO_CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000"
    ).split(",")
    if o.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _engine(settings: Optional[dict[str, Any]] = None) -> RehearsalEngine:
    return RehearsalEngine(settings=settings)


class DiscoverRequest(BaseModel):
    provider: str = "gemini"


class PacketTreeRequest(BaseModel):
    packet: dict[str, Any]
    tree: dict[str, Any]
    settings: Optional[dict[str, Any]] = None


class StepRequest(PacketTreeRequest):
    options: Optional[dict[str, Any]] = None


class CompileRequest(PacketTreeRequest):
    includeAnchors: Optional[bool] = None


class RewindRequest(BaseModel):
    tree: dict[str, Any]
    target_beat_id: str
    target_actor: Optional[str] = None
    note: Optional[str] = None


class ProjectionRequest(PacketTreeRequest):
    actor_id: str
    beat_id: Optional[str] = None
    impulse_type: str = "SPEAK"
    pending_whisper: Optional[str] = None


class DraftOpsRequest(PacketTreeRequest):
    fountain_body: str = ""


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {
        "ok": True,
        "hasGeminiKey": bool(os.getenv("GEMINI_API_KEY", "").strip()),
        "hasLlamaUrl": bool(os.getenv("LLAMA_BASE_URL", "").strip()),
        "hasKevUrl": bool(os.getenv("KEV_BASE_URL", "").strip()),
        "hasOpenAiCompatUrl": bool(os.getenv("OPENAI_COMPAT_BASE_URL", "").strip()),
        "hasOpenAiCompatKey": bool(os.getenv("OPENAI_COMPAT_API_KEY", "").strip()),
        "hasPythonBackendUrl": True,
        "activeRuntime": "python",
    }


@app.post("/api/models/discover")
def models_discover(req: DiscoverRequest) -> dict[str, Any]:
    return discover_models(req.provider)


@app.post("/api/rehearsal/pulse")
def pulse(req: PacketTreeRequest) -> dict[str, Any]:
    try:
        packet = CanovaccioPacket.from_dict(req.packet)
        result = _engine(req.settings).run_pulse(packet, get_branch(req.tree))
        return {"pulse": result}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/rehearsal/step")
def step(req: StepRequest) -> dict[str, Any]:
    try:
        packet = CanovaccioPacket.from_dict(req.packet)
        opts = req.options or {}
        max_rewinds = int(opts["maxRewinds"]) if "maxRewinds" in opts and opts["maxRewinds"] is not None else None
        return _engine(req.settings).step(
            packet,
            req.tree,
            max_rewinds=max_rewinds,
            force_actor_id=opts.get("forceActorId"),
            force_impulse_type=opts.get("forceImpulseType"),
            force_director_check=bool(opts.get("forceDirectorCheck", False)),
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/rehearsal/rewind")
def rewind(req: RewindRequest) -> dict[str, Any]:
    try:
        updated = fork_from(req.tree, req.target_beat_id, req.target_actor, req.note)
        return {"tree": updated}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/projection/inspect")
def inspect_projection(req: ProjectionRequest) -> dict[str, Any]:
    try:
        packet = CanovaccioPacket.from_dict(req.packet)
        branch = get_branch(req.tree, req.beat_id)
        messages = build_actor_messages(
            packet, req.actor_id, branch, req.impulse_type, req.pending_whisper
        )
        return {"actor_id": req.actor_id, "messages": messages}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/playwright/compile")
def compile_script(req: CompileRequest) -> dict[str, Any]:
    try:
        packet = CanovaccioPacket.from_dict(req.packet)
        return _engine(req.settings).compile_playwright(
            packet, req.tree, include_anchors=req.includeAnchors
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/white-words/draft")
def white_words_draft(req: DraftOpsRequest) -> dict[str, Any]:
    packet = CanovaccioPacket.from_dict(req.packet)
    return build_white_words_draft_ops(packet, req.tree, req.fountain_body)


@app.post("/api/packets/yaml")
def packet_to_yaml(packet_body: dict[str, Any]) -> dict[str, str]:
    packet = CanovaccioPacket.from_dict(packet_body)
    return {"yaml": dump_packet_yaml(packet)}


def main() -> None:
    host = os.getenv("CANOVACCIO_HOST", "127.0.0.1")
    port = int(os.getenv("CANOVACCIO_PORT", "8000"))
    uvicorn.run("canovaccio.api:app", host=host, port=port, reload=False)


if __name__ == "__main__":
    main()
