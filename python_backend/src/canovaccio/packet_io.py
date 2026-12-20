"""Packet serialization (YAML / Markdown frontmatter / JSON) and White Words draft ops.

Uses `pyyaml>=6.0` and `python-frontmatter>=1.0` matching White Words.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import frontmatter
import yaml

from .models import CanovaccioPacket, get_branch, get_effective_dialogue


def load_packet_file(path: str | Path) -> CanovaccioPacket:
    p = Path(path)
    text = p.read_text(encoding="utf-8")
    suffix = p.suffix.lower()
    if suffix in {".yaml", ".yml"}:
        data = yaml.safe_load(text)
    elif suffix in {".md", ".markdown"}:
        post = frontmatter.loads(text)
        data = dict(post.metadata)
        if post.content.strip() and "opening_description" not in data:
            data["opening_description"] = post.content.strip()
    else:
        data = json.loads(text)
    return CanovaccioPacket.from_dict(data)


def dump_packet_yaml(packet: CanovaccioPacket) -> str:
    return yaml.safe_dump(packet.to_dict(), sort_keys=False, allow_unicode=True)


def dump_packet_frontmatter(packet: CanovaccioPacket) -> str:
    data = packet.to_dict()
    body = data.pop("opening_description", "")
    post = frontmatter.Post(body, **data)
    return frontmatter.dumps(post)


def build_white_words_draft_ops(
    packet: CanovaccioPacket,
    tree: dict[str, Any],
    fountain_body: str,
) -> dict[str, Any]:
    """Build exact White Words `story_draft` ops per 06.WhiteWords_Integration.md §4.3."""
    branch = get_branch(tree)
    non_start = [b for b in branch if b.get("impulse_type") != "START"]

    executed_beats: list[dict[str, Any]] = []
    for i, b in enumerate(non_start):
        nxt = non_start[i + 1] if i + 1 < len(non_start) else None
        surface = " ".join(
            part for part in [b.get("resolved_action"), get_effective_dialogue(non_start, i)] if part
        ).strip()
        if not surface:
            surface = str(b.get("ambient_event") or "")
        executed_beats.append(
            {
                "action": {
                    "by": str(b["speaker_id"]).lower(),
                    "surface": surface,
                    "subtext": str(b.get("private_subtext") or ""),
                },
                "reaction": (
                    {
                        "by": str(nxt["speaker_id"]).lower(),
                        "surface": str(
                            nxt.get("dialogue")
                            or nxt.get("resolved_action")
                            or nxt.get("ambient_event")
                            or ""
                        ),
                        "subtext": str(nxt.get("private_subtext") or ""),
                    }
                    if nxt
                    else None
                ),
                "gap": str(
                    (b.get("director_decision") or {}).get("diagnosis")
                    or (b.get("pulse") or {}).get("trigger_reason")
                    or ""
                ),
            }
        )

    changes: list[dict[str, str]] = []
    last_world = branch[-1].get("world_state") if branch else None
    if last_world:
        for actor in packet.actors:
            new_pos = last_world.get("positions", {}).get(actor.id)
            if new_pos and new_pos != actor.initial_position:
                changes.append(
                    {
                        "entity": actor.id,
                        "change": f"moved from {actor.initial_position} to {new_pos}",
                    }
                )
        for prop_name, prop_val in last_world.get("props", {}).items():
            init_prop = packet.stage.initial_props.get(prop_name)
            if (
                init_prop is None
                or init_prop.get("location") != prop_val.get("location")
                or init_prop.get("state") != prop_val.get("state")
            ):
                changes.append(
                    {
                        "entity": f"{packet.stage.location_slug}:{prop_name}",
                        "change": f"{prop_name} is now {prop_val.get('state')} at {prop_val.get('location')}",
                    }
                )

    last_director = next(
        (
            b["director_decision"]
            for b in reversed(branch)
            if (b.get("director_decision") or {}).get("diagnosis")
        ),
        None,
    )

    scene_data: dict[str, Any] = {"status": "written" if tree.get("status") == "cut" else "drafted"}
    if packet.value_turn:
        scene_data["value_turns"] = [
            {
                "plot": packet.value_turn.get("plot", "main"),
                "value": packet.value_turn["value"],
                "from": packet.value_turn["from"],
                "to": packet.value_turn["to"],
            }
        ]

    ops: list[dict[str, Any]] = [
        {
            "op": "edit",
            "entity_type": "scene",
            "entity_id": packet.scene_slug,
            "section": "Content",
            "data": {
                "body": fountain_body.strip(),
                "note": "Heading-free Fountain body with [[beat_id]] anchors (strip before PDF export).",
            },
        },
        {
            "op": "edit",
            "entity_type": "scene_beats",
            "entity_id": f"{packet.scene_slug}-beats",
            "data": {
                "scene": packet.scene_slug,
                "driver": next(
                    (b["speaker_id"] for b in non_start if b["speaker_id"] != "WORLD"),
                    packet.actors[0].id if packet.actors else "",
                ),
                "scene_objective": packet.spine,
                "turning_point": (
                    last_director["diagnosis"]
                    if last_director
                    else f"Rehearsed branch {tree['current_branch_name']} ({len(non_start)} beats)"
                ),
                "changes": changes,
                "beats": executed_beats,
            },
        },
        {
            "op": "edit",
            "entity_type": "scene",
            "entity_id": packet.scene_slug,
            "data": scene_data,
        },
    ]

    if packet.relationships and last_director:
        rel = packet.relationships[0]
        ops.append(
            {
                "op": "review_hint",
                "entity_type": "relationship",
                "entity_id": rel.id,
                "data": {
                    "note": "Confirm whether strength/feeling/secret drifted during rehearsal before committing.",
                    "current_perspectives": {
                        cid: {
                            "label": p.label,
                            "feeling": p.feeling,
                            "type": p.type,
                            "strength": p.strength,
                            "secret": p.secret,
                        }
                        for cid, p in rel.perspectives.items()
                    },
                },
            }
        )

    return {
        "schema_version": "white_words.story_draft.v1",
        "scene_id": packet.scene_slug,
        "take_branch": tree["current_branch_name"],
        "ops": ops,
    }
