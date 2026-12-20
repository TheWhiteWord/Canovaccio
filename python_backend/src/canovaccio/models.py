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
    rhythm_arc: Optional[str] = None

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
            rhythm_arc=data.get("rhythm_arc"),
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


def compute_interrupt_cut(dialogue: str, cut_ratio: float = 0.62) -> str:
    words = dialogue.strip().split()
    if len(words) <= 4:
        return dialogue.rstrip(",.;!?—") + "—"
    ratio = min(0.9, max(0.25, float(cut_ratio)))
    cut_idx = max(3, int(len(words) * ratio))
    return " ".join(words[:cut_idx]).rstrip(",.;!?—") + "—"


def get_active_rhythm_note(branch: list[dict[str, Any]]) -> Optional[str]:
    """Walk backward along the active take branch to find the latest Director rhythm_note."""
    for node in reversed(branch):
        dd = node.get("director_decision")
        if isinstance(dd, dict):
            note = str(dd.get("rhythm_note") or "").strip()
            if note:
                return note
    return None


def slice_branch_segments(
    branch: list[dict[str, Any]], start_beat_id: str, end_beat_id: str
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Slice a branch into (prefix, section, tail) for variable-length section retakes."""
    ids = [b["beat_id"] for b in branch]
    if start_beat_id not in ids or end_beat_id not in ids:
        raise ValueError(f"Invalid section range: {start_beat_id} -> {end_beat_id}")
    start_idx = ids.index(start_beat_id)
    end_idx = ids.index(end_beat_id)
    if start_idx < 1 or end_idx < start_idx:
        raise ValueError(f"Invalid section range: {start_beat_id} -> {end_beat_id}")
    return branch[:start_idx], branch[start_idx : end_idx + 1], branch[end_idx + 1 :]


def create_beat_revision_snapshot(beat: dict[str, Any], instruction: str) -> dict[str, Any]:
    """Capture a prior beat snapshot before refinement."""
    return {
        "dialogue": beat.get("dialogue"),
        "resolved_action": beat.get("resolved_action"),
        "ambient_event": beat.get("ambient_event"),
        "private_subtext": beat.get("private_subtext"),
        "tactic": beat.get("tactic"),
        "instruction": instruction,
        "revised_at": utc_now_iso(),
    }


def get_beat_display_number_map(branch: list[dict[str, Any]]) -> dict[str, int]:
    """Map each beat_id along a branch to its 1-based dramatic beat number (START=0)."""
    mapping: dict[str, int] = {}
    num = 0
    for node in branch:
        if node.get("impulse_type") == "START":
            mapping[node["beat_id"]] = 0
        else:
            num += 1
            mapping[node["beat_id"]] = num
    return mapping


def get_all_node_display_number_map(tree: dict[str, Any]) -> dict[str, int]:
    """Compute ordinal beat numbers across all nodes in a TakeTree DAG."""
    nodes = tree["nodes"]
    mapping: dict[str, int] = {}

    def compute(bid: str, visiting: set[str]) -> int:
        if bid in mapping:
            return mapping[bid]
        if bid in visiting:
            return 0
        node = nodes.get(bid)
        if not node or node.get("impulse_type") == "START" or not node.get("parent_id"):
            mapping[bid] = 0
            return 0
        visiting.add(bid)
        parent_num = compute(str(node["parent_id"]), visiting)
        visiting.discard(bid)
        num = parent_num + 1
        mapping[bid] = num
        return num

    for bid in nodes:
        compute(bid, set())
    return mapping


def splice_locked_tail(
    tree: dict[str, Any],
    tail_beats: list[dict[str, Any]],
    anchor_beat_id: str,
    branch_name: str,
    mode: str = "fork",
) -> tuple[list[str], str]:
    """Attach locked tail beats downstream of anchor_beat_id without mutating their dialogue/action."""
    if not tail_beats:
        return [], anchor_beat_id
    prior_num_map = get_all_node_display_number_map(tree)

    if mode == "in_place":
        tail_ids: list[str] = []
        for idx, orig in enumerate(tail_beats):
            node = tree["nodes"].get(orig["beat_id"])
            if node is None:
                continue
            orig_num = node.get("original_beat_number") or prior_num_map.get(node["beat_id"])
            updated = {
                **node,
                "parent_id": anchor_beat_id if idx == 0 else node.get("parent_id"),
                "is_locked_tail_copy": True,
            }
            if orig_num and orig_num > 0:
                updated["original_beat_number"] = orig_num
            tree["nodes"][node["beat_id"]] = updated
            tail_ids.append(node["beat_id"])
        return tail_ids, tail_ids[-1] if tail_ids else anchor_beat_id

    prev_id = anchor_beat_id
    tail_ids = []
    for orig in tail_beats:
        seq, beat_id = next_beat_id(int(tree.get("seq", 0)))
        tree["seq"] = seq
        orig_num = orig.get("original_beat_number") or prior_num_map.get(orig["beat_id"])
        cloned = copy.deepcopy(orig)
        cloned["beat_id"] = beat_id
        cloned["parent_id"] = prev_id
        cloned["branch_name"] = branch_name
        cloned["continuity_warnings"] = []
        cloned["is_locked_tail_copy"] = True
        if orig_num and orig_num > 0:
            cloned["original_beat_number"] = orig_num
        tree["nodes"][beat_id] = cloned
        tail_ids.append(beat_id)
        prev_id = beat_id
    return tail_ids, prev_id


_BRIDGE_STOPWORDS = {
    "the", "and", "for", "that", "this", "with", "from", "have", "has", "had",
    "was", "were", "are", "but", "not", "you", "your", "her", "his", "she", "him",
    "they", "them", "their", "our", "out", "into", "over", "back", "down", "just",
    "about", "what", "when", "where", "who", "why", "how", "will", "would", "can",
    "could", "should", "then", "than", "also", "very", "too", "off", "one", "all",
    "more", "some", "there", "here", "been", "being", "like", "dont", "cant",
}


def _normalize_overlap_text(text: Optional[str]) -> str:
    import re

    return re.sub(r"\s+", " ", re.sub(r"[^a-z0-9\s]", " ", (text or "").lower())).strip()


def _content_tokens(text: Optional[str]) -> set[str]:
    return {
        w
        for w in _normalize_overlap_text(text).split(" ")
        if len(w) >= 3 and w not in _BRIDGE_STOPWORDS
    }


def _token_overlap_ratio(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / min(len(a), len(b))


def detect_bridge_lexical_overlap(
    candidate: dict[str, Any], first_tail: dict[str, Any]
) -> Optional[dict[str, str]]:
    """Deterministic pre-check flagging lexical/action duplication with the first locked tail beat."""
    cand_diag_norm = _normalize_overlap_text(candidate.get("dialogue"))
    tail_diag_norm = _normalize_overlap_text(first_tail.get("dialogue"))
    cand_diag_toks = _content_tokens(candidate.get("dialogue"))
    tail_diag_toks = _content_tokens(first_tail.get("dialogue"))

    if cand_diag_norm and tail_diag_norm:
        min_len = min(len(cand_diag_norm), len(tail_diag_norm))
        is_sub = min_len >= 16 and (
            cand_diag_norm in tail_diag_norm or tail_diag_norm in cand_diag_norm
        )
        ratio = _token_overlap_ratio(cand_diag_toks, tail_diag_toks)
        same_speaker = (
            candidate.get("speaker_id") != "WORLD"
            and candidate.get("speaker_id") == first_tail.get("speaker_id")
        )
        if is_sub or (len(cand_diag_toks) >= 3 and len(tail_diag_toks) >= 3 and ratio >= 0.55):
            return {
                "conflict_type": "same_speaker_redundant" if same_speaker else "dialogue_echo",
                "detail": "Bridge dialogue closely repeats or mirrors the first locked tail line instead of setting it up.",
            }
        if same_speaker and len(cand_diag_toks) >= 2 and len(tail_diag_toks) >= 2 and ratio >= 0.4:
            return {
                "conflict_type": "same_speaker_redundant",
                "detail": "Same speaker delivers overlapping dialogue in both the bridge beat and the first locked tail beat.",
            }

    cand_act_raw = candidate.get("resolved_action") or candidate.get("ambient_event")
    tail_act_raw = first_tail.get("resolved_action") or first_tail.get("ambient_event")
    cand_act_norm = _normalize_overlap_text(cand_act_raw)
    tail_act_norm = _normalize_overlap_text(tail_act_raw)
    cand_act_toks = _content_tokens(cand_act_raw)
    tail_act_toks = _content_tokens(tail_act_raw)

    if cand_act_norm and tail_act_norm:
        min_len = min(len(cand_act_norm), len(tail_act_norm))
        is_sub = min_len >= 18 and (
            cand_act_norm in tail_act_norm or tail_act_norm in cand_act_norm
        )
        ratio = _token_overlap_ratio(cand_act_toks, tail_act_toks)
        if is_sub or (len(cand_act_toks) >= 3 and len(tail_act_toks) >= 3 and ratio >= 0.62):
            return {
                "conflict_type": "action_duplicate",
                "detail": "Bridge physical action duplicates the action already performed in the first locked tail beat.",
            }

    return None


def detect_tail_state_mismatches(
    upstream_beat: dict[str, Any],
    prior_upstream_state: Optional[dict[str, Any]],
    tail_beats: list[dict[str, Any]],
    num_map: Optional[dict[str, int]] = None,
) -> list[dict[str, Any]]:
    """Walk every downstream locked tail beat detecting position/prop drift until resolved."""
    if not tail_beats:
        return []

    def _label(bid: str) -> str:
        if num_map is None or bid not in num_map:
            return bid
        n = num_map[bid]
        return "Opening" if n == 0 else f"Beat {n}"

    up_id = upstream_beat["beat_id"]
    up_label = _label(up_id)
    up_state = upstream_beat.get("world_state") or {}
    up_positions = up_state.get("positions") or {}
    up_props = up_state.get("props") or {}

    drifted_positions: dict[str, tuple[str, str]] = {}
    if prior_upstream_state:
        prior_pos = prior_upstream_state.get("positions") or {}
        for actor_id, new_pos in up_positions.items():
            old_pos = prior_pos.get(actor_id)
            if old_pos and old_pos != new_pos:
                drifted_positions[actor_id] = (new_pos, old_pos)

    prior_props = (
        (prior_upstream_state.get("props") or {})
        if prior_upstream_state
        else ((tail_beats[0].get("world_state") or {}).get("props") or {})
    )
    drifted_props: dict[str, tuple[str, str, str, str]] = {}
    for prop_name, new_val in up_props.items():
        old_val = prior_props.get(prop_name)
        if old_val and (
            old_val.get("location") != new_val.get("location")
            or old_val.get("state") != new_val.get("state")
        ):
            drifted_props[prop_name] = (
                str(new_val.get("location", "")),
                str(new_val.get("state", "")),
                str(old_val.get("location", "")),
                str(old_val.get("state", "")),
            )

    findings: list[dict[str, Any]] = []
    for tb in tail_beats:
        tb_id = tb["beat_id"]
        tb_state = tb.get("world_state") or {}
        tb_positions = tb_state.get("positions") or {}
        tb_props = tb_state.get("props") or {}

        for actor_id in list(drifted_positions.keys()):
            exp_pos, assumed_pos = drifted_positions[actor_id]
            tb_pos = tb_positions.get(actor_id)
            if not tb_pos or tb_pos == exp_pos:
                del drifted_positions[actor_id]
            elif tb_pos == assumed_pos:
                findings.append(
                    {
                        "beat_id": tb_id,
                        "warning": {
                            "category": "position",
                            "severity": "warning",
                            "detail": (
                                f'{actor_id} is now at "{exp_pos}" after {up_label}, '
                                f'while {_label(tb_id)} assumes "{assumed_pos}".'
                            ),
                            "source_beat_id": up_id,
                        },
                    }
                )
            else:
                del drifted_positions[actor_id]

        for prop_name in list(drifted_props.keys()):
            exp_loc, exp_st, ass_loc, ass_st = drifted_props[prop_name]
            tb_prop = tb_props.get(prop_name)
            if not tb_prop:
                continue
            cur_loc = str(tb_prop.get("location", ""))
            cur_st = str(tb_prop.get("state", ""))
            if cur_loc == exp_loc and cur_st == exp_st:
                del drifted_props[prop_name]
            elif cur_loc == ass_loc and cur_st == ass_st:
                findings.append(
                    {
                        "beat_id": tb_id,
                        "warning": {
                            "category": "prop",
                            "severity": "warning",
                            "detail": (
                                f'Prop "{prop_name}" is now ({exp_loc}, {exp_st}) after {up_label}, '
                                f"vs ({ass_loc}, {ass_st}) in {_label(tb_id)}."
                            ),
                            "source_beat_id": up_id,
                        },
                    }
                )
            else:
                del drifted_props[prop_name]

    return findings


VALID_PROVIDERS = {"gemini", "llama", "openai_compat"}
VALID_ARBITERS = {"auto", "gemini", "kev", "openai_compat"}
VALID_RUNTIMES = {"node", "python_env"}
VALID_THINKING = {"minimal", "low", "medium", "high", "xhigh"}
CORE_ROLE_KEYS = ("arbiter", "actor", "world", "director", "playwright")


def default_model_params() -> dict[str, Any]:
    return {
        "contextSize": 16384,
        "thinkingLevel": "minimal",
        "temperature": 0.78,
        "topP": 0.92,
        "repeatPenalty": 1.08,
        "maxTokens": 512,
    }


def create_default_role_configs() -> dict[str, dict[str, Any]]:
    base = default_model_params()
    return {
        "arbiter": {
            "model": "gemini-decision-2",
            "params": {**base, "thinkingLevel": "minimal", "maxTokens": 320, "temperature": 0.2},
            "lora": None,
        },
        "actor": {
            "model": "gemini-helium",
            "params": {**base, "thinkingLevel": "minimal", "maxTokens": 512, "temperature": 0.78},
            "lora": None,
        },
        "world": {
            "model": "gemini-helium",
            "params": {**base, "thinkingLevel": "minimal", "maxTokens": 420, "temperature": 0.55},
            "lora": None,
        },
        "director": {
            "model": "gemini-helium",
            "params": {**base, "thinkingLevel": "low", "maxTokens": 640, "temperature": 0.45},
            "lora": None,
        },
        "playwright": {
            "model": "gemini-helium",
            "params": {**base, "thinkingLevel": "low", "maxTokens": 1600, "temperature": 0.65},
            "lora": None,
        },
    }


def default_engine_settings() -> dict[str, Any]:
    return {
        "provider": "gemini",
        "arbiterProvider": "auto",
        "runtimeTarget": "node",
        "endpoints": {
            "llamaBaseUrl": "",
            "kevBaseUrl": "",
            "openAiCompatBaseUrl": "",
            "pythonBackendUrl": "",
        },
        "roleConfigs": create_default_role_configs(),
        "actorProfiles": {},
        "roleModels": {
            "arbiter": "gemini-decision-2",
            "actorDefault": "gemini-helium",
            "world": "gemini-helium",
            "director": "gemini-helium",
            "playwright": "gemini-helium",
        },
        "actorModelOverrides": {},
        "actorLoraOverrides": {},
        "params": default_model_params(),
        "limits": {
            "maxAutoSteps": 12,
            "maxRewinds": 3,
            "forceDirectorEvery": 0,
        },
        "thresholds": {
            "directorSkipConfidence": 0.7,
            "foldedTooEarlyMax": 0.3,
            "physicsAutoApproveMin": 0.85,
        },
        "guardrails": {
            "echoGuardEnabled": True,
            "echoThreshold": 68,
            "interruptCutRatio": 0.62,
        },
        "playwright": {
            "defaultIncludeAnchors": True,
            "defaultBodyOnly": False,
        },
        "llama": {
            "useKvSlots": True,
            "cachePrompt": True,
            "useGbnfGrammars": True,
            "slotSavePath": "./slots",
        },
    }


def _clamp_num(val: Any, lo: float, hi: float, fallback: float) -> float:
    try:
        n = float(val)
    except (TypeError, ValueError):
        return fallback
    if n != n:  # NaN
        return fallback
    return min(hi, max(lo, n))


def _clamp_int(val: Any, lo: int, hi: int, fallback: int) -> int:
    return int(round(_clamp_num(val, float(lo), float(hi), float(fallback))))


def _clean_model_id(val: Any, fallback: str) -> str:
    if not isinstance(val, str):
        return fallback
    cleaned = val.strip()[:180]
    return cleaned or fallback


def slugify_actor_key(value: str) -> str:
    import re

    slug = re.sub(r"[^a-z0-9]+", "-", str(value or "").strip().lower()).strip("-")
    return slug[:64]


def _sanitize_lora(raw: Any) -> Optional[dict[str, Any]]:
    if not isinstance(raw, dict):
        return None
    if raw.get("idx") is None and raw.get("scale") is None:
        return None
    return {
        "idx": _clamp_int(raw.get("idx"), 0, 64, 0),
        "scale": round(_clamp_num(raw.get("scale"), 0.0, 2.0, 1.0), 2),
    }


def _clamp_model_params(raw: Any, fallback: dict[str, Any]) -> dict[str, Any]:
    p = raw if isinstance(raw, dict) else {}
    thinking = str(p.get("thinkingLevel", fallback["thinkingLevel"]))
    if thinking not in VALID_THINKING:
        thinking = str(fallback["thinkingLevel"])
    return {
        "contextSize": _clamp_int(p.get("contextSize"), 1024, 131072, int(fallback["contextSize"])),
        "thinkingLevel": thinking,
        "temperature": round(_clamp_num(p.get("temperature"), 0.0, 2.0, float(fallback["temperature"])), 2),
        "topP": round(_clamp_num(p.get("topP"), 0.05, 1.0, float(fallback["topP"])), 2),
        "repeatPenalty": round(_clamp_num(p.get("repeatPenalty"), 0.9, 1.5, float(fallback["repeatPenalty"])), 2),
        "maxTokens": _clamp_int(p.get("maxTokens"), 64, 8192, int(fallback["maxTokens"])),
    }


def _clamp_partial_model_params(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    out: dict[str, Any] = {}
    if raw.get("contextSize") is not None:
        out["contextSize"] = _clamp_int(raw.get("contextSize"), 1024, 131072, 16384)
    if raw.get("thinkingLevel") is not None and str(raw.get("thinkingLevel")) in VALID_THINKING:
        out["thinkingLevel"] = str(raw.get("thinkingLevel"))
    if raw.get("temperature") is not None:
        out["temperature"] = round(_clamp_num(raw.get("temperature"), 0.0, 2.0, 0.78), 2)
    if raw.get("topP") is not None:
        out["topP"] = round(_clamp_num(raw.get("topP"), 0.05, 1.0, 0.92), 2)
    if raw.get("repeatPenalty") is not None:
        out["repeatPenalty"] = round(_clamp_num(raw.get("repeatPenalty"), 0.9, 1.5, 1.08), 2)
    if raw.get("maxTokens") is not None:
        out["maxTokens"] = _clamp_int(raw.get("maxTokens"), 64, 8192, 512)
    return out


_BLOCKED_HOSTS = {
    "metadata.google.internal",
    "metadata.goog",
    "0.0.0.0",
    "::",
    "[::]",
    "fd00:ec2::254",
}


def _sanitize_endpoint_url(val: Any) -> str:
    if not isinstance(val, str):
        return ""
    trimmed = val.strip()[:300]
    if not trimmed:
        return ""
    from urllib.parse import urlparse

    parsed = urlparse(trimmed)
    host = (parsed.hostname or "").lower()
    if (
        parsed.scheme not in {"http", "https"}
        or not host
        or parsed.username
        or parsed.password
        or host in _BLOCKED_HOSTS
        or host.startswith("169.254.")
        or host.endswith(".metadata.internal")
    ):
        return ""
    return trimmed.rstrip("/")


def clamp_engine_settings(raw: Optional[dict[str, Any]]) -> dict[str, Any]:
    """Validate and clamp EngineSettings identically to src/shared/settings.ts."""
    d = default_engine_settings()
    inp = raw if isinstance(raw, dict) else {}

    provider = str(inp.get("provider", d["provider"]))
    if provider not in VALID_PROVIDERS:
        provider = d["provider"]

    arbiter_provider = str(inp.get("arbiterProvider", d["arbiterProvider"]))
    if arbiter_provider not in VALID_ARBITERS:
        arbiter_provider = d["arbiterProvider"]

    runtime_target = str(inp.get("runtimeTarget", d["runtimeTarget"]))
    if runtime_target not in VALID_RUNTIMES:
        runtime_target = d["runtimeTarget"]

    ep = inp.get("endpoints") if isinstance(inp.get("endpoints"), dict) else {}
    rm = inp.get("roleModels") if isinstance(inp.get("roleModels"), dict) else {}
    has_legacy_params = isinstance(inp.get("params"), dict)
    legacy_params = _clamp_model_params(inp.get("params"), default_model_params())
    limits = inp.get("limits") if isinstance(inp.get("limits"), dict) else {}
    thresholds = inp.get("thresholds") if isinstance(inp.get("thresholds"), dict) else {}
    guardrails = inp.get("guardrails") if isinstance(inp.get("guardrails"), dict) else {}
    playwright = inp.get("playwright") if isinstance(inp.get("playwright"), dict) else {}
    llama = inp.get("llama") if isinstance(inp.get("llama"), dict) else {}

    default_roles = create_default_role_configs()
    raw_role_configs = inp.get("roleConfigs") if isinstance(inp.get("roleConfigs"), dict) else {}
    legacy_model_map = {
        "arbiter": rm.get("arbiter"),
        "actor": rm.get("actorDefault"),
        "world": rm.get("world"),
        "director": rm.get("director"),
        "playwright": rm.get("playwright"),
    }

    role_configs: dict[str, dict[str, Any]] = {}
    for role_key in CORE_ROLE_KEYS:
        base_role = default_roles[role_key]
        incoming = raw_role_configs.get(role_key) if isinstance(raw_role_configs.get(role_key), dict) else {}
        has_incoming_params = isinstance(incoming.get("params"), dict)
        param_fallback = (
            base_role["params"]
            if has_incoming_params or not has_legacy_params
            else legacy_params
        )
        raw_model = incoming.get("model") if incoming.get("model") is not None else legacy_model_map[role_key]
        role_configs[role_key] = {
            "model": _clean_model_id(raw_model, base_role["model"]),
            "params": _clamp_model_params(incoming.get("params"), param_fallback),
            "lora": _sanitize_lora(incoming.get("lora")),
        }

    # Merge actorProfiles with legacy actorModelOverrides / actorLoraOverrides
    legacy_actor_models: dict[str, str] = {}
    if isinstance(inp.get("actorModelOverrides"), dict):
        for k, v in inp["actorModelOverrides"].items():
            key = slugify_actor_key(str(k))
            if key and isinstance(v, str) and v.strip():
                legacy_actor_models[key] = v.strip()[:180]

    legacy_actor_loras: dict[str, dict[str, Any]] = {}
    if isinstance(inp.get("actorLoraOverrides"), dict):
        for k, v in inp["actorLoraOverrides"].items():
            key = slugify_actor_key(str(k))
            lora = _sanitize_lora(v)
            if key and lora:
                legacy_actor_loras[key] = lora

    actor_profiles: dict[str, dict[str, Any]] = {}
    if isinstance(inp.get("actorProfiles"), dict):
        for raw_key, raw_val in inp["actorProfiles"].items():
            key = slugify_actor_key(str(raw_key))
            if not key or not isinstance(raw_val, dict):
                continue
            profile: dict[str, Any] = {}
            label_raw = raw_val.get("label")
            if isinstance(label_raw, str) and label_raw.strip():
                profile["label"] = label_raw.strip()[:80]
            model_raw = raw_val.get("model")
            if isinstance(model_raw, str) and model_raw.strip():
                profile["model"] = model_raw.strip()[:180]
            p_params = _clamp_partial_model_params(raw_val.get("params"))
            if p_params:
                profile["params"] = p_params
            lora = _sanitize_lora(raw_val.get("lora"))
            if lora:
                profile["lora"] = lora
            if profile:
                actor_profiles[key] = profile
    else:
        for key in set(legacy_actor_models.keys()) | set(legacy_actor_loras.keys()):
            profile = {}
            if key in legacy_actor_models:
                profile["model"] = legacy_actor_models[key]
            if key in legacy_actor_loras:
                profile["lora"] = legacy_actor_loras[key]
            if profile:
                actor_profiles[key] = profile

    synced_actor_models = {k: p["model"] for k, p in actor_profiles.items() if p.get("model")}
    synced_actor_loras = {k: p["lora"] for k, p in actor_profiles.items() if p.get("lora")}

    slot_path_raw = llama.get("slotSavePath")
    slot_save_path = (
        slot_path_raw.strip()[:160] or d["llama"]["slotSavePath"]
        if isinstance(slot_path_raw, str)
        else d["llama"]["slotSavePath"]
    )

    return {
        "provider": provider,
        "arbiterProvider": arbiter_provider,
        "runtimeTarget": runtime_target,
        "endpoints": {
            "llamaBaseUrl": _sanitize_endpoint_url(ep.get("llamaBaseUrl")),
            "kevBaseUrl": _sanitize_endpoint_url(ep.get("kevBaseUrl")),
            "openAiCompatBaseUrl": _sanitize_endpoint_url(ep.get("openAiCompatBaseUrl")),
            "pythonBackendUrl": _sanitize_endpoint_url(ep.get("pythonBackendUrl")),
        },
        "roleConfigs": role_configs,
        "actorProfiles": actor_profiles,
        "roleModels": {
            "arbiter": role_configs["arbiter"]["model"],
            "actorDefault": role_configs["actor"]["model"],
            "world": role_configs["world"]["model"],
            "director": role_configs["director"]["model"],
            "playwright": role_configs["playwright"]["model"],
        },
        "actorModelOverrides": synced_actor_models,
        "actorLoraOverrides": synced_actor_loras,
        "params": dict(role_configs["actor"]["params"]),
        "limits": {
            "maxAutoSteps": _clamp_int(limits.get("maxAutoSteps"), 1, 40, d["limits"]["maxAutoSteps"]),
            "maxRewinds": _clamp_int(limits.get("maxRewinds"), 0, 10, d["limits"]["maxRewinds"]),
            "forceDirectorEvery": _clamp_int(limits.get("forceDirectorEvery"), 0, 12, d["limits"]["forceDirectorEvery"]),
        },
        "thresholds": {
            "directorSkipConfidence": round(
                _clamp_num(thresholds.get("directorSkipConfidence"), 0.3, 0.98, d["thresholds"]["directorSkipConfidence"]),
                2,
            ),
            "foldedTooEarlyMax": round(
                _clamp_num(thresholds.get("foldedTooEarlyMax"), 0.05, 0.9, d["thresholds"]["foldedTooEarlyMax"]),
                2,
            ),
            "physicsAutoApproveMin": round(
                _clamp_num(thresholds.get("physicsAutoApproveMin"), 0.5, 0.99, d["thresholds"]["physicsAutoApproveMin"]),
                2,
            ),
        },
        "guardrails": {
            "echoGuardEnabled": bool(guardrails.get("echoGuardEnabled", d["guardrails"]["echoGuardEnabled"])),
            "echoThreshold": _clamp_int(guardrails.get("echoThreshold"), 35, 95, d["guardrails"]["echoThreshold"]),
            "interruptCutRatio": round(
                _clamp_num(guardrails.get("interruptCutRatio"), 0.25, 0.9, d["guardrails"]["interruptCutRatio"]),
                2,
            ),
        },
        "playwright": {
            "defaultIncludeAnchors": bool(
                playwright.get("defaultIncludeAnchors", d["playwright"]["defaultIncludeAnchors"])
            ),
            "defaultBodyOnly": bool(
                playwright.get("defaultBodyOnly", d["playwright"]["defaultBodyOnly"])
            ),
        },
        "llama": {
            "useKvSlots": bool(llama.get("useKvSlots", d["llama"]["useKvSlots"])),
            "cachePrompt": bool(llama.get("cachePrompt", d["llama"]["cachePrompt"])),
            "useGbnfGrammars": bool(llama.get("useGbnfGrammars", d["llama"]["useGbnfGrammars"])),
            "slotSavePath": slot_save_path,
        },
    }


def resolve_role_config(settings: dict[str, Any], role: str) -> dict[str, Any]:
    role_configs = settings.get("roleConfigs") or {}
    if role in role_configs:
        return role_configs[role]
    return create_default_role_configs().get(role, create_default_role_configs()["actor"])


def find_actor_profile(
    settings: dict[str, Any], actor_id: str, actor_name: Optional[str] = None
) -> Optional[dict[str, Any]]:
    profiles = settings.get("actorProfiles") or {}
    slug_id = slugify_actor_key(actor_id)
    if slug_id and slug_id in profiles:
        return profiles[slug_id]
    if actor_name:
        slug_name = slugify_actor_key(actor_name)
        if slug_name and slug_name in profiles:
            return profiles[slug_name]
    return None


def resolve_actor_config(
    settings: dict[str, Any], actor_id: str, actor_name: Optional[str] = None
) -> dict[str, Any]:
    base = resolve_role_config(settings, "actor")
    profile = find_actor_profile(settings, actor_id, actor_name)
    if not profile:
        return base
    return {
        "model": str(profile.get("model") or "").strip() or base["model"],
        "params": {**base["params"], **(profile.get("params") or {})},
        "lora": profile.get("lora") if profile.get("lora") is not None else base.get("lora"),
    }


def resolve_actor_model(
    settings: dict[str, Any], actor_id: str, actor_name: Optional[str] = None
) -> str:
    return str(resolve_actor_config(settings, actor_id, actor_name)["model"])


def resolve_effective_arbiter(settings: dict[str, Any]) -> str:
    arb = str(settings.get("arbiterProvider") or "auto")
    if arb != "auto":
        return arb
    prov = str(settings.get("provider") or "gemini")
    if prov == "llama":
        return "kev"
    if prov == "openai_compat":
        return "openai_compat"
    return "gemini"


BeatNode = dict[str, Any]
TakeTreeState = dict[str, Any]

