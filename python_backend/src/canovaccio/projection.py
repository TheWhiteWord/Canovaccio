"""Strict anti-mind-reading projection builder and immutable prefix formatter.

Mirrors 02.Schemas_Prompts.md & 04.Python_Orchestration_loop.md:
- System prompt stays 100% static per scene (for llama-server KV slot reuse).
- Other actors' private_subtext, tactic, and whispers are structurally stripped.
"""

from __future__ import annotations

import json
from typing import Any, Optional

from .models import CanovaccioPacket, get_effective_dialogue


def build_actor_system_prompt(packet: CanovaccioPacket, actor_id: str) -> str:
    actor = next((a for a in packet.actors if a.id == actor_id), None)
    if actor is None:
        raise ValueError(f"Unknown actor: {actor_id}")

    actor_names = {a.id: a.name for a in packet.actors}
    own_rel_lines: list[str] = []
    for rel in packet.relationships:
        if actor_id not in rel.characters:
            continue
        other_id = next((c for c in rel.characters if c != actor_id), "")
        own_view = rel.perspectives.get(actor_id)
        if own_view is None:
            continue
        other_name = actor_names.get(other_id, other_id)
        own_rel_lines.append(
            f"- Toward {other_name} ({own_view.label}): {own_view.feeling} "
            f"[type: {own_view.type}, bond strength: {own_view.strength:.1f}, "
            f"keep secret from them: {'YES' if own_view.secret else 'NO'}]"
        )

    knowledge_block = (
        "\n".join(f"  - {item}" for item in actor.knowledge)
        if actor.knowledge
        else "  - (No extra private facts listed.)"
    )
    rel_section = (
        "\n[YOUR PRIVATE VIEW OF OTHERS]\n" + "\n".join(own_rel_lines)
        if own_rel_lines
        else ""
    )

    return (
        f"You are an improvisation actor inhabiting the role of {actor.name}. "
        "Stay completely inside your character's perspective.\n\n"
        "[CHARACTER TRUTH]\n"
        f"- Identity & Voice: {actor.voice_profile}\n"
        f"- Super-Objective: {actor.super_objective}\n"
        f"- Scene Objective: {actor.scene_objective}\n"
        f"- Entry State: {actor.entry_state}\n"
        f"- Hidden Secret (NEVER state this directly unless broken): {actor.hidden_secret}\n"
        f"- Friction Level: {actor.friction}/10 (Do NOT apologize, forgive, or compromise easily.)\n"
        f"- Tactic Ladder: {' -> '.join(actor.tactic_ladder)}\n"
        f"- Private Knowledge:\n{knowledge_block}"
        f"{rel_section}\n\n"
        "[STAGE BOUNDARIES]\n"
        f"- Zones available: {', '.join(packet.stage.zones)}\n"
        f"- World rules: {' | '.join(packet.stage.world_rules)}\n\n"
        "[IMPROV RULES]\n"
        "1. SUBTEXT FIRST: Never say exactly what you are thinking. Let your physical action carry what your words hide.\n"
        "2. ACTIONS CAN ANSWER: Sometimes a gesture, stillness, look away, or continuing a task says more than words. "
        "Actions can be small, subtle, passive, reactive, or reflective — not every beat needs bold blocking.\n"
        "3. NO ECHOING: Never repeat the other character's key words back at them. Pivot, attack, deflect, or stay silent.\n"
        "4. PHYSICAL GROUNDING: Interact only with props/zones listed in the Stage State.\n"
        "5. ECONOMICAL SPEECH OR SILENCE: Film/stage dialogue is short (max 1-2 sentences) — or null when silence, hesitation, or a quiet reaction is stronger.\n"
        "6. Output ONLY valid JSON with keys in this exact order: private_subtext, tactic, physical_action, dialogue."
    )


def build_actor_messages(
    packet: CanovaccioPacket,
    actor_id: str,
    branch: list[dict[str, Any]],
    impulse_type: str,
    pending_whisper: Optional[str] = None,
) -> list[dict[str, str]]:
    actor = next((a for a in packet.actors if a.id == actor_id), None)
    actor_name = actor.name if actor else actor_id
    messages: list[dict[str, str]] = [
        {"role": "system", "content": build_actor_system_prompt(packet, actor_id)}
    ]
    pending_public_events: list[str] = []

    for i, node in enumerate(branch):
        if node["speaker_id"] == actor_id:
            if pending_public_events:
                prompt_text = "\n".join(pending_public_events)
                if node.get("consumed_whisper"):
                    prompt_text += (
                        f"\n\n[DIRECTOR WHISPER TO YOU ONLY]: {node['consumed_whisper']}"
                    )
                messages.append({"role": "user", "content": prompt_text})
                pending_public_events.clear()
            elif messages and messages[-1]["role"] == "assistant":
                # Keep strict user/assistant alternation across consecutive same-actor beats
                cont = "[The moment holds — you still have the floor.]"
                if node.get("consumed_whisper"):
                    cont += f"\n\n[DIRECTOR WHISPER TO YOU ONLY]: {node['consumed_whisper']}"
                messages.append({"role": "user", "content": cont})
            eff_dialogue = get_effective_dialogue(branch, i)
            self_json = json.dumps(
                {
                    "private_subtext": node.get("private_subtext"),
                    "tactic": node.get("tactic"),
                    "physical_action": node.get("resolved_action"),
                    "dialogue": eff_dialogue,
                }
            )
            messages.append({"role": "assistant", "content": self_json})
        else:
            if node["speaker_id"] == "WORLD":
                event_txt = node.get("ambient_event") or node.get("resolved_action") or ""
                pending_public_events.append(f"[{node['beat_id']}] WORLD: {event_txt}")
            else:
                eff_dialogue = get_effective_dialogue(branch, i)
                action_txt = node.get("resolved_action") or "stays still"
                tail = f'"{eff_dialogue}"' if eff_dialogue else "[Remains silent]"
                pending_public_events.append(
                    f"[{node['beat_id']}] {node['speaker_name']}: (Action: {action_txt}) {tail}"
                )

    latest_state = branch[-1].get("world_state") if branch else None
    tail_parts: list[str] = []
    if pending_public_events:
        tail_parts.append("\n".join(pending_public_events))
    if latest_state is not None:
        tail_parts.append(f"\n[CURRENT STAGE STATE]: {json.dumps(latest_state)}")
    if pending_whisper:
        tail_parts.append(f"[DIRECTOR WHISPER TO YOU ONLY]: {pending_whisper}")

    if impulse_type == "SILENT_ACTION":
        hint = " (Output dialogue as null — pure non-verbal beat: subtle, passive, reactive, reflective, hesitant, or tense stillness.)"
    elif impulse_type == "INTERRUPT":
        hint = " (Cut off the previous speaker mid-thought with sharp urgency!)"
    else:
        hint = " (Spoken line optional — you may still output dialogue as null if a quiet reaction, pause, or physical action answers more strongly than words.)"

    tail_parts.append(
        f"[YOUR IMPULSE TYPE]: {impulse_type}{hint}\nRespond in character as {actor_name}."
    )
    messages.append({"role": "user", "content": "\n".join(tail_parts)})
    return messages


def build_refinement_messages(
    packet: CanovaccioPacket,
    actor_id: str,
    prefix_branch: list[dict[str, Any]],
    target_beat: dict[str, Any],
    instruction: str,
) -> list[dict[str, str]]:
    """Build owner-targeted refinement messages preserving strict anti-mind-reading blindness."""
    actor = next((a for a in packet.actors if a.id == actor_id), None)
    actor_name = actor.name if actor else actor_id
    impulse = target_beat.get("impulse_type") or "SPEAK"
    base = build_actor_messages(
        packet, actor_id, prefix_branch, "SPEAK" if impulse == "START" else impulse, None
    )
    current_draft = json.dumps(
        {
            "private_subtext": target_beat.get("private_subtext"),
            "tactic": target_beat.get("tactic"),
            "physical_action": target_beat.get("resolved_action"),
            "dialogue": target_beat.get("dialogue"),
        }
    )
    prior_notes = "\n".join(
        f'  {idx + 1}. "{rev["instruction"]}"'
        for idx, rev in enumerate((target_beat.get("revision_history") or [])[-3:])
    )
    parts = [
        f"[REFINEMENT REQUEST — KEEP THIS SAME TURN AS {actor_name}]",
        "You already delivered this beat:",
        current_draft,
    ]
    if prior_notes:
        parts.append(f"\n[EARLIER NOTES ON THIS BEAT]\n{prior_notes}")
    parts.append(f"\n[DIRECTOR REFINEMENT NOTE TO YOU ONLY]: {instruction}")
    parts.append(
        f"Revise ONLY this same beat (do NOT skip ahead or react to future turns). "
        f"Keep your character truth, impulse type ({impulse}), and stage continuity."
    )
    if impulse == "SILENT_ACTION":
        parts.append("Output dialogue as null.")
    else:
        parts.append("Output dialogue as a short spoken line or null if silence answers stronger.")
    note_block = "\n".join(parts)
    if base and base[-1]["role"] == "user":
        base[-1] = {"role": "user", "content": f"{base[-1]['content']}\n\n{note_block}"}
    else:
        base.append({"role": "user", "content": note_block})
    return base


def serialize_branch_for_director(branch: list[dict[str, Any]]) -> str:
    parts: list[str] = []
    for idx, node in enumerate(branch):
        if node["speaker_id"] == "WORLD":
            parts.append(
                f"[{node['beat_id']}] WORLD ({node['impulse_type']}): "
                f"{node.get('ambient_event') or node.get('resolved_action') or ''}"
            )
            continue
        eff = get_effective_dialogue(branch, idx)
        whisper_line = (
            f"\n  [Prior Whisper]: {node['consumed_whisper']}"
            if node.get("consumed_whisper")
            else ""
        )
        parts.append(
            f"[{node['beat_id']}] {node['speaker_name']} ({node['impulse_type']}):\n"
            f'  Subtext: "{node.get("private_subtext") or ""}"\n'
            f"  Tactic: {node.get('tactic') or 'UNKNOWN'}\n"
            f"  Action: {node.get('resolved_action') or ''}\n"
            f"  Dialogue: {json.dumps(eff) if eff else 'null (SILENT_ACTION)'}"
            f"{whisper_line}"
        )
    return "\n\n".join(parts)


def serialize_branch_for_playwright(branch: list[dict[str, Any]]) -> str:
    parts: list[str] = []
    for idx, node in enumerate(branch):
        if node["speaker_id"] == "WORLD":
            parts.append(
                f"[{node['beat_id']}] WORLD_{node['impulse_type']}: "
                f"{node.get('ambient_event') or node.get('resolved_action') or ''}"
            )
            continue
        eff = get_effective_dialogue(branch, idx)
        label = node["speaker_name"].upper()
        if node.get("impulse_type") == "INTERRUPT":
            label += " (INTERRUPTING)"
        parts.append(
            f"[{node['beat_id']}] {label}\n"
            f'  Subtext: "{node.get("private_subtext") or ""}"\n'
            f"  Tactic: {node.get('tactic') or ''}\n"
            f"  Action: {node.get('resolved_action') or ''}\n"
            f"  Dialogue: {json.dumps(eff) if eff else 'null (SILENT_ACTION)'}"
        )
    return "\n\n".join(parts)
