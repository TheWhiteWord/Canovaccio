"""Shared Canovaccio data models and deterministic Take Tree DAG helpers.

JSON keys match the TypeScript studio schema (src/shared/types.ts) exactly so
packets, take trees, and White Words story_draft payloads round-trip cleanly.
"""

from __future__ import annotations

import copy
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Any, Literal, Optional

ImpulseType = Literal["SPEAK", "SILENT_ACTION", "INTERRUPT", "WORLD_BEAT", "START"]
TacticType = Literal[
    "DEFLECT",
    "CHARM",
    "PROBE",
    "ACCUSE",
    "INTIMIDATE",
    "WITHDRAW",
    "CONFESS",
]
DirectorCommand = Literal["LET_PLAY", "SIDE_COACH", "WORLD_CUE", "REWIND_TO", "CUT"]

TACTICS: tuple[TacticType, ...] = (
    "DEFLECT",
    "CHARM",
    "PROBE",
    "ACCUSE",
    "INTIMIDATE",
    "WITHDRAW",
    "CONFESS",
)


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


@dataclass
class ActorPacket:
    id: str
    name: str
    voice_profile: str
    super_objective: str
    scene_objective: str
    hidden_secret: str
    friction: int
    tactic_ladder: list[str]
    entry_state: str
    initial_position: str
    knowledge: list[str] = field(default_factory=list)
    story_role: Optional[str] = None
    lora_idx: Optional[int] = None


@dataclass
class RelationshipPerspective:
    label: str
    feeling: str
    type: str
    strength: float
    secret: bool = False


@dataclass
class RelationshipPacket:
    id: str
    name: str
    characters: list[str]
    perspectives: dict[str, RelationshipPerspective]
    tension_note: str
    history_note: str


@dataclass
class WorldStageConfig:
    location_slug: str
    location_name: str
    int_ext: str
    place: str
    time_of_day: str
    zones: list[str]
    initial_props: dict[str, dict[str, str]]
    atmosphere: str
    world_rules: list[str] = field(default_factory=list)
    offstage_pressures: list[str] = field(default_factory=list)


@dataclass
class ValueTurnSpec:
    value: str
    from_: str
    to: str
    plot: Optional[str] = "main"

    def to_dict(self) -> dict[str, Any]:
        return {"value": self.value, "from": self.from_, "to": self.to, "plot": self.plot}


@dataclass
class CanovaccioPacket:
    id: str
    title: str
    scene_slug: str
    source_format: str
    format_mode: str
    spine: str
    start_polarity: str
    end_polarity: str
    soft_beats: list[str]
    continuity_warnings: list[str]
    opening_description: str
    actors: list[ActorPacket]
    relationships: list[RelationshipPacket]
    stage: WorldStageConfig
    value_turn: Optional[dict[str, Any]] = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "CanovaccioPacket":
        actors = [
            ActorPacket(
                id=a["id"],
                name=a["name"],
                voice_profile=a.get("voice_profile", ""),
                super_objective=a.get("super_objective", ""),
                scene_objective=a.get("scene_objective", ""),
                hidden_secret=a.get("hidden_secret", ""),
                friction=int(a.get("friction", 7)),
                tactic_ladder=list(a.get("tactic_ladder", ["DEFLECT", "PROBE", "ACCUSE"])),
                entry_state=a.get("entry_state", ""),
                initial_position=a.get("initial_position", "center"),
                knowledge=list(a.get("knowledge", [])),
                story_role=a.get("story_role"),
                lora_idx=a.get("lora_idx"),
            )
            for a in data["actors"]
        ]
        relationships = [
            RelationshipPacket(
                id=r["id"],
                name=r["name"],
                characters=list(r["characters"]),
                perspectives={
                    cid: RelationshipPerspective(
                        label=p["label"],
                        feeling=p["feeling"],
                        type=p.get("type", "custom"),
                        strength=float(p.get("strength", 0.0)),
                        secret=bool(p.get("secret", False)),
                    )
                    for cid, p in r.get("perspectives", {}).items()
                },
                tension_note=r.get("tension_note", ""),
                history_note=r.get("history_note", ""),
            )
            for r in data.get("relationships", [])
        ]
        st = data["stage"]
        stage = WorldStageConfig(
            location_slug=st.get("location_slug", "stage"),
            location_name=st["location_name"],
            int_ext=st.get("int_ext", "INT."),
            place=st.get("place", ""),
            time_of_day=st.get("time_of_day", "UNSPECIFIED"),
            zones=list(st.get("zones", [])),
            initial_props={k: dict(v) for k, v in st.get("initial_props", {}).items()},
            atmosphere=st.get("atmosphere", ""),
            world_rules=list(st.get("world_rules", [])),
            offstage_pressures=list(st.get("offstage_pressures", [])),
        )
        return cls(
            id=data.get("id", data.get("scene_slug", "scene")),
            title=data["title"],
            scene_slug=data.get("scene_slug", data.get("id", "scene")),
            source_format=data.get("source_format", "standalone"),
            format_mode=data.get("format_mode", "Screenplay"),
            spine=data["spine"],
            start_polarity=data.get("start_polarity", "Guarded"),
            end_polarity=data.get("end_polarity", "Exposed"),
            soft_beats=list(data.get("soft_beats", [])),
            continuity_warnings=list(data.get("continuity_warnings", [])),
            opening_description=data.get("opening_description", ""),
            actors=actors,
            relationships=relationships,
            stage=stage,
            value_turn=data.get("value_turn"),
        )


def compose_scene_heading(packet: CanovaccioPacket | dict[str, Any]) -> str:
    """Matches White Words core/scene_script.py compose_heading() format."""
    stage = packet["stage"] if isinstance(packet, dict) else asdict(packet.stage)
    loc = str(stage["location_name"]).upper().strip()
    place = str(stage.get("place", "")).strip()
    pl = f" - {place.upper()}" if place else ""
    tod = str(stage.get("time_of_day") or "UNSPECIFIED").upper().strip()
    return f"{stage.get('int_ext', 'INT.')} {loc}{pl} - {tod}"


def create_initial_take_tree(packet: CanovaccioPacket) -> dict[str, Any]:
    positions = {a.id: a.initial_position for a in packet.actors}
    world_state = {
        "positions": positions,
        "props": copy.deepcopy(packet.stage.initial_props),
        "atmosphere": packet.stage.atmosphere,
    }
    root: dict[str, Any] = {
        "beat_id": "beat_000",
        "parent_id": None,
        "branch_name": "take_1",
        "speaker_id": "WORLD",
        "speaker_name": "WORLD",
        "impulse_type": "START",
        "private_subtext": None,
        "tactic": None,
        "resolved_action": None,
        "dialogue": None,
        "interrupted_dialogue_override": None,
        "ambient_event": packet.opening_description,
        "world_state": world_state,
        "consumed_whisper": None,
        "created_at": utc_now_iso(),
    }
    return {
        "nodes": {root["beat_id"]: root},
        "head_id": root["beat_id"],
        "take_counter": 1,
        "seq": 0,
        "current_branch_name": "take_1",
        "whispers": {},
        "rewinds_used": 0,
        "completed_beats": [],
        "status": "idle",
    }


def next_beat_id(seq: int) -> tuple[int, str]:
    nxt = seq + 1
    return nxt, f"beat_{nxt:03d}"


def get_branch(tree: dict[str, Any], leaf_id: Optional[str] = None) -> list[dict[str, Any]]:
    chain: list[dict[str, Any]] = []
    curr: Optional[str] = leaf_id or tree["head_id"]
    visited: set[str] = set()
    nodes = tree["nodes"]
    while curr and curr not in visited:
        visited.add(curr)
        node = nodes.get(curr)
        if not node:
            break
        chain.append(node)
        curr = node.get("parent_id")
    chain.reverse()
    return chain


def fork_from(
    tree: dict[str, Any],
    target_beat_id: str,
    target_actor: Optional[str] = None,
    note: Optional[str] = None,
) -> dict[str, Any]:
    """Rewind head immutably to an earlier beat and fork a new take branch."""
    if target_beat_id not in tree["nodes"]:
        raise ValueError(f"Unknown beat_id: {target_beat_id}")
    updated = copy.deepcopy(tree)
    updated["take_counter"] = int(updated.get("take_counter", 1)) + 1
    updated["current_branch_name"] = f"take_{updated['take_counter']}"
    updated["head_id"] = target_beat_id
    updated["rewinds_used"] = int(updated.get("rewinds_used", 0)) + 1
    updated["status"] = "idle"
    if target_actor and note:
        updated.setdefault("whispers", {})[target_actor] = f"[RETAKE NOTE]: {note}"
    return updated


def get_all_branches(tree: dict[str, Any]) -> list[dict[str, Any]]:
    nodes: dict[str, dict[str, Any]] = tree["nodes"]
    parent_ids = {n["parent_id"] for n in nodes.values() if n.get("parent_id")}
    leaves = [
        n
        for n in nodes.values()
        if n["beat_id"] not in parent_ids or n["beat_id"] == tree["head_id"]
    ]
    unique = {n["beat_id"]: n for n in leaves}
    result: list[dict[str, Any]] = []
    for leaf in unique.values():
        beats = get_branch(tree, leaf["beat_id"])
        tensions = [
            float(b["pulse"]["tension"]["score"])
            for b in beats
            if b.get("pulse") and b["pulse"].get("tension")
        ]
        result.append(
            {
                "branch_name": leaf["branch_name"],
                "leaf_id": leaf["beat_id"],
                "length": len(beats),
                "max_tension": max(tensions) if tensions else 0.0,
                "avg_tension": (sum(tensions) / len(tensions)) if tensions else 0.0,
                "has_cut": any(
                    (b.get("director_decision") or {}).get("command") == "CUT"
                    for b in beats
                ),
                "beats": beats,
            }
        )
    result.sort(key=lambda item: item["branch_name"])
    return result


def get_effective_dialogue(branch: list[dict[str, Any]], index: int) -> Optional[str]:
    node = branch[index]
    dialogue = node.get("dialogue")
    if not dialogue:
        return None
    if index + 1 < len(branch):
        nxt = branch[index + 1]
        if nxt.get("impulse_type") == "INTERRUPT" and nxt.get("interrupted_dialogue_override"):
            return str(nxt["interrupted_dialogue_override"])
    return str(dialogue)


def compute_interrupt_cut(dialogue: str) -> str:
    words = dialogue.strip().split()
    if len(words) <= 4:
        return dialogue.rstrip(",.;!?—") + "—"
    cut_idx = max(3, int(len(words) * 0.62))
    return " ".join(words[:cut_idx]).rstrip(",.;!?—") + "—"


BeatNode = dict[str, Any]
TakeTreeState = dict[str, Any]
