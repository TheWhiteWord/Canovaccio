"""Stdlib unit tests for deterministic Canovaccio Python core logic."""

from __future__ import annotations

import copy
import unittest

from canovaccio.models import (
    CanovaccioPacket,
    compose_scene_heading,
    compute_interrupt_cut,
    create_initial_take_tree,
    fork_from,
    get_all_branches,
    get_branch,
    get_effective_dialogue,
)
from canovaccio.projection import build_actor_messages


SAMPLE_PACKET = {
    "id": "spare-key",
    "title": "The Spare Key",
    "scene_slug": "the-spare-key",
    "source_format": "standalone",
    "format_mode": "Screenplay",
    "spine": "Elena checks whether Marco knows she used the spare key on Tuesday.",
    "start_polarity": "Polite Guardedness",
    "end_polarity": "Exposed Suspicion",
    "soft_beats": ["Deflect", "Probe", "Pivot", "Button"],
    "continuity_warnings": ["Never admit what was taken on Tuesday."],
    "opening_description": "Heavy rain on the skylight.",
    "actors": [
        {
            "id": "elena",
            "name": "Elena",
            "voice_profile": "Clipped, sarcastic.",
            "super_objective": "Protect Tuesday's secret.",
            "scene_objective": "Find out what Marco knows.",
            "hidden_secret": "ELENA_SECRET_KEY_IN_POCKET",
            "friction": 8,
            "tactic_ladder": ["DEFLECT", "ACCUSE"],
            "entry_state": "Wet coat.",
            "initial_position": "kitchen_table",
            "knowledge": ["Keys are in her pocket."],
        },
        {
            "id": "marco",
            "name": "Marco",
            "voice_profile": "Flat, unhurried.",
            "super_objective": "Hide why he lied about Rome.",
            "scene_objective": "Force Elena to slip.",
            "hidden_secret": "MARCO_SECRET_MUDDY_PRINTS",
            "friction": 9,
            "tactic_ladder": ["PROBE", "WITHDRAW"],
            "entry_state": "Watching rain.",
            "initial_position": "window",
            "knowledge": ["Saw muddy prints."],
        },
    ],
    "relationships": [
        {
            "id": "elena-marco",
            "name": "Elena & Marco",
            "characters": ["elena", "marco"],
            "perspectives": {
                "elena": {
                    "label": "Marco",
                    "feeling": "ELENA_PRIVATE_VIEW",
                    "type": "family",
                    "strength": -0.3,
                    "secret": False,
                },
                "marco": {
                    "label": "Elena",
                    "feeling": "MARCO_SECRET_VIEW",
                    "type": "family",
                    "strength": -0.5,
                    "secret": True,
                },
            },
            "tension_note": "Both hide Tuesday.",
            "history_note": "Estranged siblings.",
        }
    ],
    "stage": {
        "location_slug": "marcos-apartment",
        "location_name": "MARCO'S APARTMENT",
        "int_ext": "INT.",
        "place": "KITCHEN",
        "time_of_day": "NIGHT",
        "zones": ["window", "kitchen_table"],
        "initial_props": {"whiskey_bottle": {"location": "kitchen_table", "state": "half_full"}},
        "atmosphere": "Heavy rain.",
        "world_rules": ["Realistic apartment."],
        "offstage_pressures": ["Radiator clanks."],
    },
}


class CanovaccioCoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self.packet = CanovaccioPacket.from_dict(SAMPLE_PACKET)
        self.tree = create_initial_take_tree(self.packet)

    def test_heading_composition(self) -> None:
        self.assertEqual(
            compose_scene_heading(self.packet),
            "INT. MARCO'S APARTMENT - KITCHEN - NIGHT",
        )

    def test_strict_anti_mind_reading(self) -> None:
        beat1 = {
            "beat_id": "beat_001",
            "parent_id": "beat_000",
            "branch_name": "take_1",
            "speaker_id": "elena",
            "speaker_name": "Elena",
            "impulse_type": "SPEAK",
            "private_subtext": "ELENA_PRIVATE_THOUGHT_XYZ",
            "tactic": "DEFLECT",
            "resolved_action": "Sets coat on chair.",
            "dialogue": "Long day. Got any clean glasses?",
            "interrupted_dialogue_override": None,
            "ambient_event": None,
            "world_state": copy.deepcopy(self.tree["nodes"]["beat_000"]["world_state"]),
            "consumed_whisper": "ELENA_PRIVATE_WHISPER",
        }
        self.tree["nodes"]["beat_001"] = beat1
        self.tree["head_id"] = "beat_001"
        branch = get_branch(self.tree)

        marco_msgs = build_actor_messages(self.packet, "marco", branch, "SPEAK")
        joined_marco = "\n".join(m["content"] for m in marco_msgs)

        self.assertNotIn("ELENA_PRIVATE_THOUGHT_XYZ", joined_marco)
        self.assertNotIn("ELENA_PRIVATE_WHISPER", joined_marco)
        self.assertNotIn("ELENA_PRIVATE_VIEW", joined_marco)
        self.assertNotIn("ELENA_SECRET_KEY_IN_POCKET", joined_marco)
        self.assertIn("MARCO_SECRET_VIEW", joined_marco)
        self.assertIn("Long day. Got any clean glasses?", joined_marco)

        elena_msgs = build_actor_messages(self.packet, "elena", branch, "SPEAK")
        joined_elena = "\n".join(m["content"] for m in elena_msgs)
        self.assertIn("ELENA_PRIVATE_THOUGHT_XYZ", joined_elena)

    def test_immutable_interrupt_and_fork(self) -> None:
        b1 = {
            "beat_id": "beat_001",
            "parent_id": "beat_000",
            "branch_name": "take_1",
            "speaker_id": "elena",
            "speaker_name": "Elena",
            "impulse_type": "SPEAK",
            "private_subtext": "testing him",
            "tactic": "PROBE",
            "resolved_action": "leans forward",
            "dialogue": "You never actually went to Rome on Tuesday night did you",
            "interrupted_dialogue_override": None,
            "ambient_event": None,
            "world_state": copy.deepcopy(self.tree["nodes"]["beat_000"]["world_state"]),
            "consumed_whisper": None,
        }
        b2 = {
            "beat_id": "beat_002",
            "parent_id": "beat_001",
            "branch_name": "take_1",
            "speaker_id": "marco",
            "speaker_name": "Marco",
            "impulse_type": "INTERRUPT",
            "private_subtext": "shut it down",
            "tactic": "INTIMIDATE",
            "resolved_action": "turns sharply",
            "dialogue": "Drop it.",
            "interrupted_dialogue_override": compute_interrupt_cut(b1["dialogue"]),
            "ambient_event": None,
            "world_state": copy.deepcopy(self.tree["nodes"]["beat_000"]["world_state"]),
            "consumed_whisper": None,
        }
        self.tree["nodes"]["beat_001"] = b1
        self.tree["nodes"]["beat_002"] = b2
        self.tree["head_id"] = "beat_002"

        branch = get_branch(self.tree)
        eff = get_effective_dialogue(branch, 1)
        self.assertIsNotNone(eff)
        self.assertTrue(eff.endswith("—"))
        # Original node stays untouched!
        self.assertFalse(b1["dialogue"].endswith("—"))

        forked = fork_from(self.tree, "beat_001", "marco", "Stay silent instead.")
        self.assertEqual(forked["current_branch_name"], "take_2")
        self.assertEqual(forked["head_id"], "beat_001")
        self.assertEqual(forked["rewinds_used"], 1)
        self.assertIn("marco", forked["whispers"])
        branches = get_all_branches(forked)
        self.assertEqual(len(branches), 2)


if __name__ == "__main__":
    unittest.main()
