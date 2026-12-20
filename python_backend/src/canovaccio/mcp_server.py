"""FastMCP stdio server exposing Canovaccio rehearsal operations to White Words / Hermes."""

from __future__ import annotations

from typing import Any, Optional

from mcp.server.fastmcp import FastMCP

from .engine import RehearsalEngine
from .models import CanovaccioPacket, fork_from, get_branch
from .packet_io import build_white_words_draft_ops
from .projection import build_actor_messages

mcp = FastMCP("Canovaccio")


@mcp.tool()
def canovaccio_pulse(packet: dict[str, Any], tree: dict[str, Any]) -> dict[str, Any]:
    """Run a zero-output-token System 1 pulse check on the current rehearsal branch."""
    pkt = CanovaccioPacket.from_dict(packet)
    return RehearsalEngine().run_pulse(pkt, get_branch(tree))


@mcp.tool()
def canovaccio_step(
    packet: dict[str, Any],
    tree: dict[str, Any],
    max_rewinds: int = 3,
    force_director_check: bool = False,
) -> dict[str, Any]:
    """Execute one micro-beat: System 1 impulse -> Actor -> Physics gate -> Director gate."""
    pkt = CanovaccioPacket.from_dict(packet)
    return RehearsalEngine().step(
        pkt,
        tree,
        max_rewinds=max_rewinds,
        force_director_check=force_director_check,
    )


@mcp.tool()
def canovaccio_rewind(
    tree: dict[str, Any],
    target_beat_id: str,
    target_actor: Optional[str] = None,
    note: Optional[str] = None,
) -> dict[str, Any]:
    """Fork a new take branch from an earlier beat ID without mutating prior takes."""
    return fork_from(tree, target_beat_id, target_actor, note)


@mcp.tool()
def canovaccio_inspect_projection(
    packet: dict[str, Any],
    tree: dict[str, Any],
    actor_id: str,
    beat_id: Optional[str] = None,
    impulse_type: str = "SPEAK",
    pending_whisper: Optional[str] = None,
) -> list[dict[str, str]]:
    """Return the exact strict anti-mind-reading messages array visible to one actor."""
    pkt = CanovaccioPacket.from_dict(packet)
    return build_actor_messages(
        pkt,
        actor_id,
        get_branch(tree, beat_id),
        impulse_type,
        pending_whisper,
    )


@mcp.tool()
def canovaccio_compile_fountain(
    packet: dict[str, Any],
    tree: dict[str, Any],
    include_anchors: bool = True,
) -> dict[str, Any]:
    """Compile the active rehearsal branch into a Fountain script with editorial plan."""
    pkt = CanovaccioPacket.from_dict(packet)
    return RehearsalEngine().compile_playwright(pkt, tree, include_anchors=include_anchors)


@mcp.tool()
def canovaccio_export_white_words_draft(
    packet: dict[str, Any],
    tree: dict[str, Any],
    fountain_body: str = "",
) -> dict[str, Any]:
    """Generate White Words-compatible story_draft ops from the rehearsed branch."""
    pkt = CanovaccioPacket.from_dict(packet)
    return build_white_words_draft_ops(pkt, tree, fountain_body)


def main() -> None:
    mcp.run(transport="stdio")


if __name__ == "__main__":
    main()
