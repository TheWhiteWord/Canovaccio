"""Headless RehearsalEngine orchestrator shared by FastAPI and FastMCP."""

from __future__ import annotations

import copy
import json
from typing import Any, Optional

from .grammars import (
    ACTOR_GBNF_SILENT,
    ACTOR_GBNF_SPEAK,
    ACTOR_JSON_SCHEMA,
    DIRECTOR_JSON_SCHEMA,
    PLAYWRIGHT_GBNF,
    WORLD_JSON_SCHEMA,
)
from .models import (
    TACTICS,
    CanovaccioPacket,
    compose_scene_heading,
    compute_interrupt_cut,
    get_branch,
    get_effective_dialogue,
    next_beat_id,
    utc_now_iso,
)
from .projection import (
    build_actor_messages,
    serialize_branch_for_director,
    serialize_branch_for_playwright,
)
from .providers import CreativeGenerator, DecisionArbiter, create_providers
from .text_utils import (
    detect_echo,
    split_playwright_output,
    strip_fountain_anchors,
    strip_fountain_heading,
)


def _apply_state_patches(
    state: dict[str, Any], patches: list[dict[str, str]]
) -> dict[str, Any]:
    nxt = copy.deepcopy(state)
    for p in patches:
        ent = p.get("entity")
        attr = p.get("attribute")
        val = p.get("new_value")
        if ent == "positions" and attr in nxt.get("positions", {}):
            nxt["positions"][attr] = val
        elif ent == "atmosphere":
            nxt["atmosphere"] = val
        elif ent in nxt.get("props", {}) and attr in {"location", "state"}:
            nxt["props"][ent][attr] = val
    return nxt


class RehearsalEngine:
    def __init__(
        self,
        arbiter: Optional[DecisionArbiter] = None,
        generator: Optional[CreativeGenerator] = None,
        backend: Optional[str] = None,
    ):
        if arbiter is not None and generator is not None:
            self.backend = backend or "custom"
            self.arbiter = arbiter
            self.generator = generator
        else:
            mode, arb, gen = create_providers(backend)
            self.backend = mode
            self.arbiter = arb
            self.generator = gen

    def run_pulse(self, packet: CanovaccioPacket, branch: list[dict[str, Any]]) -> dict[str, Any]:
        recent = [
            {
                "beat_id": n["beat_id"],
                "speaker": n["speaker_name"],
                "impulse": n["impulse_type"],
                "tactic": n.get("tactic"),
                "subtext": n.get("private_subtext"),
                "action": n.get("resolved_action"),
                "dialogue": get_effective_dialogue(branch[-6:], i),
                "ambient_event": n.get("ambient_event"),
            }
            for i, n in enumerate(branch[-6:])
        ]
        state_payload = {
            "scene_spine": packet.spine,
            "start_polarity": packet.start_polarity,
            "end_polarity": packet.end_polarity,
            "soft_beats": packet.soft_beats,
            "continuity_warnings": packet.continuity_warnings,
            "beat_count": max(0, len(branch) - 1),
            "last_speaker": branch[-1]["speaker_id"] if branch else "WORLD",
            "cast": [
                {
                    "id": a.id,
                    "name": a.name,
                    "friction": a.friction,
                    "scene_objective": a.scene_objective,
                }
                for a in packet.actors
            ],
            "stage_state": branch[-1].get("world_state") if branch else {},
            "recent_beats": recent,
        }
        actor_criteria = {
            a.id: f"{a.name} speaks or physically reacts immediately next."
            for a in packet.actors
        }
        actor_criteria["WORLD"] = "Silence hangs or the room/off-stage environment shifts."

        questions = {
            "next_actor": {
                "type": "choice",
                "instructions": (
                    "Given the emotional pressure and who spoke last in `recent_beats`, "
                    "who has the strongest dramatic impulse to act RIGHT NOW? "
                    "Avoid opening silently on WORLD at beat 0."
                ),
                "criteria": actor_criteria,
            },
            "impulse_type": {
                "type": "choice",
                "instructions": "What kind of dramatic beat should immediately follow the last beat?",
                "criteria": {
                    "SPEAK": "Verbal response with concise physical blocking.",
                    "SILENT_ACTION": "Non-verbal physical reaction or heavy silence (no dialogue).",
                    "INTERRUPT": "Cuts off the previous speaker mid-thought due to high trigger.",
                    "WORLD_BEAT": "Off-stage noise, lighting, or prop shift interrupts the stalemate.",
                },
            },
            "tension": {
                "type": "score",
                "instructions": "Rate the current dramatic tension and subtextual friction.",
                "criteria": [
                    "flat_polite: warm-up small talk, cooperative, or echoing",
                    "simmering: guarded subtext, testing boundaries, mild friction",
                    "tense_confrontation: sharp deflection, conflicting tactics, high stakes",
                    "explosive: raw nerve hit, interruption, silence breaking, or major turn",
                ],
            },
            "folded_too_early": {
                "type": "noul",
                "instructions": (
                    "Did an actor break friction by apologizing, compromising, revealing their "
                    "hidden secret prematurely, or violating `continuity_warnings`?"
                ),
                "criteria": {
                    "true_description": "Actor folded, apologized, confessed too fast, or broke continuity.",
                    "false_description": "Actors maintained friction, subtext, and character truth.",
                },
            },
            "director_gate": {
                "type": "choice",
                "instructions": "Does this rehearsal need a Director intervention right now?",
                "criteria": {
                    "LET_PLAY": "Strong friction and subtext; let the actors continue unguided.",
                    "INTERVENE": "Energy is flat, dialogue echoes, or an actor folded too early.",
                    "CUT_READY": "Target ending polarity landed cleanly (only after >= 5 beats).",
                },
            },
        }
        a = self.arbiter.pulse(state_payload, questions)
        return {
            "next_actor": {
                "choice": a["next_actor"]["choice"],
                "probabilities": a["next_actor"]["probabilities"],
                "confidence": float(a["next_actor"]["confidence"]),
            },
            "impulse_type": {
                "choice": a["impulse_type"]["choice"],
                "probabilities": a["impulse_type"]["probabilities"],
                "confidence": float(a["impulse_type"]["confidence"]),
            },
            "tension": {
                "score": float(a["tension"]["score"]),
                "probabilities": a["tension"]["probabilities"],
                "legend": a["tension"]["legend"],
                "confidence": float(a["tension"]["confidence"]),
            },
            "folded_too_early": {
                "noul": float(a["folded_too_early"]["noul"]),
                "confidence": float(a["folded_too_early"]["confidence"]),
            },
            "director_gate": {
                "choice": a["director_gate"]["choice"],
                "probabilities": a["director_gate"]["probabilities"],
                "confidence": float(a["director_gate"]["confidence"]),
            },
            "trigger_reason": (
                f"{a['next_actor']['choice']} via {a['impulse_type']['choice']} "
                f"({round(float(a['next_actor']['confidence']) * 100)}% conf)"
            ),
        }

    def step(
        self,
        packet: CanovaccioPacket,
        input_tree: dict[str, Any],
        *,
        max_rewinds: int = 3,
        force_actor_id: Optional[str] = None,
        force_impulse_type: Optional[str] = None,
        force_director_check: bool = False,
    ) -> dict[str, Any]:
        tree = copy.deepcopy(input_tree)
        branch = get_branch(tree)
        prev_node = branch[-1]
        pulse = self.run_pulse(packet, branch)

        chosen_actor = force_actor_id or pulse["next_actor"]["choice"]
        chosen_impulse = force_impulse_type or pulse["impulse_type"]["choice"]

        if len(branch) == 1 and (chosen_actor == "WORLD" or chosen_impulse == "WORLD_BEAT"):
            chosen_actor = packet.actors[0].id
            chosen_impulse = "SPEAK"

        actor_ids = {a.id for a in packet.actors}
        if chosen_actor != "WORLD" and chosen_actor not in actor_ids:
            chosen_actor = packet.actors[0].id
        if chosen_impulse == "INTERRUPT" and (
            not prev_node.get("dialogue") or prev_node["speaker_id"] == "WORLD"
        ):
            chosen_impulse = "SPEAK"

        system_one_saved_world = False
        echo_warning: Optional[str] = None

        if chosen_actor == "WORLD" or chosen_impulse == "WORLD_BEAT":
            world_res = self._run_world_step(packet, prev_node["world_state"], None, None, True)
            tree["seq"], beat_id = next_beat_id(int(tree["seq"]))
            committed: dict[str, Any] = {
                "beat_id": beat_id,
                "parent_id": tree["head_id"],
                "branch_name": tree["current_branch_name"],
                "speaker_id": "WORLD",
                "speaker_name": "WORLD",
                "impulse_type": "WORLD_BEAT",
                "private_subtext": None,
                "tactic": None,
                "resolved_action": world_res["resolved_action"],
                "dialogue": None,
                "interrupted_dialogue_override": None,
                "ambient_event": world_res.get("ambient_event") or world_res["resolved_action"],
                "world_state": _apply_state_patches(
                    prev_node["world_state"], world_res.get("state_patches", [])
                ),
                "consumed_whisper": None,
                "pulse": pulse,
                "physics_check": {
                    "valid_probability": 1.0,
                    "action_approved": True,
                    "resolved_action": world_res["resolved_action"],
                    "state_patches": world_res.get("state_patches", []),
                    "ambient_event": world_res.get("ambient_event"),
                    "escalated_to_world_llm": True,
                },
                "created_at": utc_now_iso(),
            }
        else:
            actor_idx = next(i for i, a in enumerate(packet.actors) if a.id == chosen_actor)
            actor = packet.actors[actor_idx]
            whisper = tree.get("whispers", {}).pop(actor.id, None)
            msgs = build_actor_messages(packet, actor.id, branch, chosen_impulse, whisper)
            grammar = ACTOR_GBNF_SILENT if chosen_impulse == "SILENT_ACTION" else ACTOR_GBNF_SPEAK

            proposal = self.generator.chat_json(
                messages=msgs,
                json_schema=ACTOR_JSON_SCHEMA,
                slot_id=actor_idx,
                grammar=grammar,
                lora_idx=actor.lora_idx,
                thinking_level="minimal",
            )
            dialogue = None if chosen_impulse == "SILENT_ACTION" else proposal.get("dialogue")
            tactic = proposal.get("tactic") if proposal.get("tactic") in TACTICS else "DEFLECT"

            # Deterministic rapidfuzz echo guard (01.Main_Idea.md failure mode #3)
            prev_dialogue = get_effective_dialogue(branch, len(branch) - 1)
            is_echo, echo_score = detect_echo(prev_dialogue, dialogue)
            if is_echo:
                echo_warning = f"Echo similarity {echo_score}% detected against previous line."

            # System 1 fast physics gate
            valid_prob = self.arbiter.check_physics(
                {
                    "zones": packet.stage.zones,
                    "world_rules": packet.stage.world_rules,
                    "current_state": prev_node["world_state"],
                    "actor": actor.name,
                    "proposed_action": proposal.get("physical_action", ""),
                }
            )
            if valid_prob >= 0.85:
                system_one_saved_world = True
                next_world = prev_node["world_state"]
                physics_check = {
                    "valid_probability": valid_prob,
                    "action_approved": True,
                    "resolved_action": proposal.get("physical_action", "holds still."),
                    "state_patches": [],
                    "ambient_event": None,
                    "escalated_to_world_llm": False,
                }
            else:
                world_res = self._run_world_step(
                    packet,
                    prev_node["world_state"],
                    actor.name,
                    proposal.get("physical_action", ""),
                    False,
                )
                next_world = _apply_state_patches(
                    prev_node["world_state"], world_res.get("state_patches", [])
                )
                physics_check = {
                    "valid_probability": valid_prob,
                    "action_approved": bool(world_res["action_approved"]),
                    "resolved_action": world_res["resolved_action"],
                    "state_patches": world_res.get("state_patches", []),
                    "ambient_event": world_res.get("ambient_event"),
                    "escalated_to_world_llm": True,
                }

            interrupt_override = (
                compute_interrupt_cut(prev_node["dialogue"])
                if chosen_impulse == "INTERRUPT" and prev_node.get("dialogue")
                else None
            )

            tree["seq"], beat_id = next_beat_id(int(tree["seq"]))
            committed = {
                "beat_id": beat_id,
                "parent_id": tree["head_id"],
                "branch_name": tree["current_branch_name"],
                "speaker_id": actor.id,
                "speaker_name": actor.name,
                "impulse_type": chosen_impulse,
                "private_subtext": proposal.get("private_subtext", ""),
                "tactic": tactic,
                "resolved_action": physics_check["resolved_action"],
                "dialogue": dialogue,
                "interrupted_dialogue_override": interrupt_override,
                "ambient_event": physics_check.get("ambient_event"),
                "world_state": next_world,
                "consumed_whisper": whisper,
                "pulse": pulse,
                "physics_check": physics_check,
                "created_at": utc_now_iso(),
            }

        tree["nodes"][committed["beat_id"]] = committed
        tree["head_id"] = committed["beat_id"]

        updated_branch = get_branch(tree)
        can_skip_director = (
            not force_director_check
            and not echo_warning
            and pulse["director_gate"]["choice"] == "LET_PLAY"
            and pulse["director_gate"]["confidence"] > 0.70
            and pulse["folded_too_early"]["noul"] < 0.30
        )

        system_one_saved_director = False
        did_rewind = False
        did_cut = False

        if can_skip_director:
            system_one_saved_director = True
            director_decision = {
                "tension_score": max(1, min(10, round(((pulse["tension"]["score"] + 0.3) / 3.0) * 10))),
                "completed_beats": list(tree.get("completed_beats", [])),
                "diagnosis": "System 1 kept rolling (high confidence LET_PLAY, friction intact).",
                "command": "LET_PLAY",
                "target_actor": None,
                "instruction": None,
                "rewind_to_beat_id": None,
                "escalated_from_system_one": False,
            }
        else:
            rewinds_left = max(0, max_rewinds - int(tree.get("rewinds_used", 0)))
            director_decision = self._run_director(
                packet, updated_branch, rewinds_left, pulse, echo_warning
            )
            merged = sorted(
                set(tree.get("completed_beats", [])) | set(director_decision.get("completed_beats", []))
            )
            tree["completed_beats"] = merged
            cmd = director_decision["command"]
            if cmd == "CUT" and len(updated_branch) >= 5:
                tree["status"] = "cut"
                did_cut = True
            elif cmd == "SIDE_COACH" and director_decision.get("target_actor") and director_decision.get("instruction"):
                tree.setdefault("whispers", {})[director_decision["target_actor"]] = director_decision["instruction"]
            elif cmd == "WORLD_CUE":
                cue_res = self._run_world_step(
                    packet, committed["world_state"], None, None, True, director_decision.get("instruction")
                )
                tree["seq"], cue_id = next_beat_id(int(tree["seq"]))
                tree["nodes"][cue_id] = {
                    "beat_id": cue_id,
                    "parent_id": tree["head_id"],
                    "branch_name": tree["current_branch_name"],
                    "speaker_id": "WORLD",
                    "speaker_name": "WORLD",
                    "impulse_type": "WORLD_BEAT",
                    "private_subtext": None,
                    "tactic": None,
                    "resolved_action": cue_res["resolved_action"],
                    "dialogue": None,
                    "interrupted_dialogue_override": None,
                    "ambient_event": cue_res.get("ambient_event") or cue_res["resolved_action"],
                    "world_state": _apply_state_patches(
                        committed["world_state"], cue_res.get("state_patches", [])
                    ),
                    "consumed_whisper": None,
                    "created_at": utc_now_iso(),
                }
                tree["head_id"] = cue_id
            elif (
                cmd == "REWIND_TO"
                and rewinds_left > 0
                and director_decision.get("rewind_to_beat_id") in tree["nodes"]
            ):
                tree["take_counter"] = int(tree.get("take_counter", 1)) + 1
                tree["current_branch_name"] = f"take_{tree['take_counter']}"
                tree["head_id"] = director_decision["rewind_to_beat_id"]
                tree["rewinds_used"] = int(tree.get("rewinds_used", 0)) + 1
                if director_decision.get("target_actor") and director_decision.get("instruction"):
                    tree.setdefault("whispers", {})[director_decision["target_actor"]] = (
                        f"[RETAKE NOTE]: {director_decision['instruction']}"
                    )
                did_rewind = True

        committed["director_decision"] = director_decision
        tree["nodes"][committed["beat_id"]] = committed

        return {
            "tree": tree,
            "committed_beat": committed,
            "pulse": pulse,
            "director_decision": director_decision,
            "did_rewind": did_rewind,
            "did_cut": did_cut,
            "system_one_saved_director": system_one_saved_director,
            "system_one_saved_world": system_one_saved_world,
        }

    def compile_playwright(
        self,
        packet: CanovaccioPacket,
        tree: dict[str, Any],
        include_anchors: bool = True,
    ) -> dict[str, Any]:
        branch = get_branch(tree)
        heading = compose_scene_heading(packet)
        anchor_rule = (
            "Place a Fountain Note [[beat_xxx]] at the end of key lines/blocks for DAG traceability."
            if include_anchors
            else "Do NOT include [[beat_xxx]] anchors."
        )
        system_instruction = (
            f"You are an acclaimed Screenwriter compiling a raw rehearsal log into a finished "
            f"{packet.format_mode} scene (Fountain format).\n\n"
            "[MANDATE]\n"
            "- STRICT FIDELITY: Preserve exact causal chain, choices, and ending polarity.\n"
            "- SUBTEXT INTO BEHAVIOR: Translate hidden [Subtext] into visual action, pauses, or cuts.\n"
            "- PRUNE BLOAT: Cut redundant filler blocking.\n"
            "- ENTER LATE, LEAVE EARLY: Trim warm-up small talk; land cleanly on the final button.\n"
            f"- {anchor_rule}\n\n"
            "Output ONLY <editorial_plan>...</editorial_plan> followed by <fountain>...</fountain>."
        )
        user_input = (
            f"[SCENE METADATA]\n"
            f"Slugline: {heading}\n"
            f"Spine: {packet.spine}\n"
            f"Shift: {packet.start_polarity} -> {packet.end_polarity}\n\n"
            f"[WINNING REHEARSAL LOG]\n{serialize_branch_for_playwright(branch)}"
        )
        raw = self.generator.chat_text(
            system_instruction=system_instruction,
            user_input=user_input,
            slot_id=3,
            grammar=PLAYWRIGHT_GBNF if self.backend == "llama" else None,
            thinking_level="low",
        )
        editorial_plan, raw_fountain = split_playwright_output(raw)
        fountain_body = strip_fountain_heading(raw_fountain)
        fountain_body_clean = strip_fountain_anchors(fountain_body)
        return {
            "editorial_plan": editorial_plan,
            "fountain_full": f"{heading}\n\n{fountain_body}",
            "fountain_body": fountain_body,
            "fountain_body_clean": fountain_body_clean,
            "heading": heading,
            "branch_head_id": tree["head_id"],
            "branch_name": tree["current_branch_name"],
            "generated_at": utc_now_iso(),
        }

    def _run_world_step(
        self,
        packet: CanovaccioPacket,
        stage_state: dict[str, Any],
        proposed_actor: Optional[str],
        proposed_action: Optional[str],
        force_cue: bool,
        director_cue: Optional[str] = None,
    ) -> dict[str, Any]:
        sys_prompt = (
            "You are the Scenographer & World Physics Engine. Track physical reality and atmosphere.\n"
            f"Location: {compose_scene_heading(packet)}\n"
            f"Zones: {', '.join(packet.stage.zones)}\n"
            f"World Rules: {' | '.join(packet.stage.world_rules)}\n"
            f"Off-Stage Pressures: {' | '.join(packet.stage.offstage_pressures)}\n"
            "Return valid JSON matching WORLD_JSON_SCHEMA."
        )
        user_content = json.dumps(
            {
                "current_state": stage_state,
                "proposed_actor": proposed_actor,
                "proposed_action": proposed_action,
                "force_cue": force_cue,
                "director_cue": director_cue,
            }
        )
        return self.generator.chat_json(
            messages=[
                {"role": "system", "content": sys_prompt},
                {"role": "user", "content": user_content},
            ],
            json_schema=WORLD_JSON_SCHEMA,
            slot_id=3,
            thinking_level="minimal",
        )

    def _run_director(
        self,
        packet: CanovaccioPacket,
        branch: list[dict[str, Any]],
        rewinds_remaining: int,
        pulse: dict[str, Any],
        echo_warning: Optional[str] = None,
    ) -> dict[str, Any]:
        sys_prompt = (
            "You are the Stage/Film Director running a live improvisation rehearsal.\n"
            "Do NOT write dialogue. Protect dramatic tension, subtext, and the Canovaccio spine.\n"
            f"Spine: {packet.spine}\n"
            f"Polarity: {packet.start_polarity} -> {packet.end_polarity}\n"
            "Soft Beats:\n"
            + "\n".join(f"  {i + 1}. {b}" for i, b in enumerate(packet.soft_beats))
            + "\nContinuity Warnings:\n"
            + "\n".join(f"  - {w}" for w in packet.continuity_warnings)
            + f"\nValid Actor IDs: {', '.join(a.id for a in packet.actors)}"
            + f"\nRewinds remaining: {rewinds_remaining}"
        )
        echo_block = f"\n[ECHO GUARD WARNING]: {echo_warning}" if echo_warning else ""
        user_content = (
            f"[RECENT REHEARSAL LOG (WITH PRIVATE SUBTEXT EXPOSED)]\n"
            f"{serialize_branch_for_director(branch)}\n\n"
            f"[SYSTEM 1 PULSE]\n"
            f"- Tension (0-3): {pulse['tension']['score']:.2f}\n"
            f"- Folded-too-early prob: {pulse['folded_too_early']['noul']:.2f}\n"
            f"- Gate: {pulse['director_gate']['choice']} (conf {pulse['director_gate']['confidence']:.2f})"
            f"{echo_block}\n\nIssue your Director command as JSON."
        )
        res = self.generator.chat_json(
            messages=[
                {"role": "system", "content": sys_prompt},
                {"role": "user", "content": user_content},
            ],
            json_schema=DIRECTOR_JSON_SCHEMA,
            slot_id=2,
            thinking_level="low",
        )
        res["escalated_from_system_one"] = True
        return res
