"""Stdlib unit tests for deterministic Canovaccio Python core logic."""

from __future__ import annotations

import copy
import unittest

from canovaccio.models import (
    CanovaccioPacket,
    clamp_engine_settings,
    compose_scene_heading,
    compute_interrupt_cut,
    create_beat_revision_snapshot,
    create_initial_take_tree,
    detect_bridge_lexical_overlap,
    detect_tail_state_mismatches,
    fork_from,
    get_active_rhythm_note,
    get_all_branches,
    get_beat_display_number_map,
    get_branch,
    get_effective_dialogue,
    resolve_actor_config,
    resolve_actor_model,
    resolve_effective_arbiter,
    resolve_role_config,
    slice_branch_segments,
    splice_locked_tail,
)
from canovaccio.projection import build_actor_messages, build_refinement_messages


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

    def test_settings_clamping_and_role_resolution(self) -> None:
        settings = clamp_engine_settings(
            {
                "provider": "openai_compat",
                "arbiterProvider": "auto",
                "roleModels": {"actorDefault": "shared-model-a"},
                "actorModelOverrides": {"marco": "custom-marco-b", "empty": "   "},
                "actorLoraOverrides": {"elena": {"idx": 99, "scale": 3.5}},
                "params": {"temperature": 9.0, "topP": 0.0, "repeatPenalty": 0.1, "maxTokens": 999999},
                "limits": {"maxAutoSteps": 100, "maxRewinds": -2, "forceDirectorEvery": 20},
                "thresholds": {"directorSkipConfidence": 0.1, "foldedTooEarlyMax": 5.0, "physicsAutoApproveMin": 0.2},
                "guardrails": {"echoThreshold": 120, "interruptCutRatio": 0.1},
            }
        )
        self.assertEqual(settings["params"]["temperature"], 2.0)
        self.assertEqual(settings["params"]["topP"], 0.05)
        self.assertEqual(settings["params"]["repeatPenalty"], 0.9)
        self.assertEqual(settings["params"]["maxTokens"], 8192)
        self.assertEqual(settings["limits"]["maxAutoSteps"], 40)
        self.assertEqual(settings["limits"]["maxRewinds"], 0)
        self.assertEqual(settings["limits"]["forceDirectorEvery"], 12)
        self.assertEqual(settings["thresholds"]["directorSkipConfidence"], 0.3)
        self.assertEqual(settings["thresholds"]["foldedTooEarlyMax"], 0.9)
        self.assertEqual(settings["thresholds"]["physicsAutoApproveMin"], 0.5)
        self.assertEqual(settings["guardrails"]["echoThreshold"], 95)
        self.assertEqual(settings["guardrails"]["interruptCutRatio"], 0.25)
        self.assertEqual(settings["actorLoraOverrides"]["elena"], {"idx": 64, "scale": 2.0})
        self.assertNotIn("empty", settings["actorModelOverrides"])
        self.assertEqual(resolve_actor_model(settings, "elena"), "shared-model-a")
        self.assertEqual(resolve_actor_model(settings, "marco"), "custom-marco-b")
        self.assertEqual(resolve_effective_arbiter(settings), "openai_compat")

    def test_custom_interrupt_cut_ratio(self) -> None:
        line = "one two three four five six seven eight nine ten"
        short_cut = compute_interrupt_cut(line, cut_ratio=0.35)
        long_cut = compute_interrupt_cut(line, cut_ratio=0.85)
        self.assertTrue(short_cut.endswith("—"))
        self.assertTrue(long_cut.endswith("—"))
        self.assertLess(len(short_cut.split()), len(long_cut.split()))

    def test_endpoint_url_sanitization(self) -> None:
        settings = clamp_engine_settings(
            {
                "endpoints": {
                    "llamaBaseUrl": "http://127.0.0.1:8080/",
                    "kevBaseUrl": "http://169.254.169.254/latest/meta-data",
                    "openAiCompatBaseUrl": "file:///etc/passwd",
                    "pythonBackendUrl": "http://user:pass@127.0.0.1:8000",
                }
            }
        )
        self.assertEqual(settings["endpoints"]["llamaBaseUrl"], "http://127.0.0.1:8080")
        self.assertEqual(settings["endpoints"]["kevBaseUrl"], "")
        self.assertEqual(settings["endpoints"]["openAiCompatBaseUrl"], "")
        self.assertEqual(settings["endpoints"]["pythonBackendUrl"], "")

    def test_per_role_configs_and_named_actor_profiles(self) -> None:
        settings = clamp_engine_settings(
            {
                "roleConfigs": {
                    "actor": {
                        "model": "shared-actor-model",
                        "params": {
                            "temperature": 0.85,
                            "topP": 0.9,
                            "maxTokens": 500,
                            "thinkingLevel": "minimal",
                        },
                    },
                    "director": {
                        "model": "director-model",
                        "params": {"temperature": 0.35, "thinkingLevel": "high", "maxTokens": 720},
                    },
                },
                "actorProfiles": {
                    "Detective Hale": {
                        "label": "Detective Hale",
                        "model": "hale-custom",
                        "params": {"temperature": 0.42},
                        "lora": {"idx": 3, "scale": 0.75},
                    }
                },
            }
        )
        director_cfg = resolve_role_config(settings, "director")
        self.assertEqual(director_cfg["model"], "director-model")
        self.assertEqual(director_cfg["params"]["temperature"], 0.35)
        self.assertEqual(director_cfg["params"]["thinkingLevel"], "high")
        self.assertEqual(director_cfg["params"]["maxTokens"], 720)

        # Matches pre-registered actor profile by name even with a different ID
        hale_cfg = resolve_actor_config(settings, "actor_99", "Detective Hale")
        self.assertEqual(hale_cfg["model"], "hale-custom")
        self.assertEqual(hale_cfg["params"]["temperature"], 0.42)
        self.assertEqual(hale_cfg["params"]["maxTokens"], 500)  # inherited from actor default
        self.assertEqual(hale_cfg["lora"], {"idx": 3, "scale": 0.75})

        # Unregistered actor inherits Actors (Default)
        other_cfg = resolve_actor_config(settings, "guest_1", "Waitress")
        self.assertEqual(other_cfg["model"], "shared-actor-model")
        self.assertEqual(other_cfg["params"]["temperature"], 0.85)

    def test_dynamic_rhythm_note_and_fork_restore(self) -> None:
        raw = copy.deepcopy(SAMPLE_PACKET)
        raw["rhythm_arc"] = "Slow and watchful early, tighter once Tuesday surfaces."
        pkt = CanovaccioPacket.from_dict(raw)
        self.assertEqual(pkt.rhythm_arc, raw["rhythm_arc"])
        self.assertEqual(pkt.to_dict()["rhythm_arc"], raw["rhythm_arc"])

        b1 = {
            "beat_id": "beat_001",
            "parent_id": "beat_000",
            "branch_name": "take_1",
            "speaker_id": "elena",
            "speaker_name": "Elena",
            "impulse_type": "SILENT_ACTION",
            "private_subtext": "measuring him",
            "tactic": "WITHDRAW",
            "resolved_action": "sets the glass down softly",
            "dialogue": None,
            "interrupted_dialogue_override": None,
            "ambient_event": None,
            "world_state": copy.deepcopy(self.tree["nodes"]["beat_000"]["world_state"]),
            "consumed_whisper": None,
            "director_decision": {
                "command": "LET_PLAY",
                "rhythm_note": "Keep it unhurried and watchful; let silences carry weight.",
            },
        }
        b2 = {
            **copy.deepcopy(b1),
            "beat_id": "beat_002",
            "parent_id": "beat_001",
            "director_decision": {
                "command": "LET_PLAY",
                "rhythm_note": "Tighten the tempo and allow sharp interruptions.",
            },
        }
        self.tree["nodes"]["beat_001"] = b1
        self.tree["nodes"]["beat_002"] = b2
        self.tree["head_id"] = "beat_002"
        self.assertEqual(
            get_active_rhythm_note(get_branch(self.tree)),
            "Tighten the tempo and allow sharp interruptions.",
        )

        # Forking back to beat_001 automatically restores beat_001's rhythm note
        forked = fork_from(self.tree, "beat_001")
        self.assertEqual(
            get_active_rhythm_note(get_branch(forked)),
            "Keep it unhurried and watchful; let silences carry weight.",
        )

    def test_consecutive_same_actor_alternation(self) -> None:
        base_state = copy.deepcopy(self.tree["nodes"]["beat_000"]["world_state"])
        b1 = {
            "beat_id": "beat_001",
            "parent_id": "beat_000",
            "branch_name": "take_1",
            "speaker_id": "elena",
            "speaker_name": "Elena",
            "impulse_type": "SILENT_ACTION",
            "private_subtext": "holding back",
            "tactic": "WITHDRAW",
            "resolved_action": "looks at the rain",
            "dialogue": None,
            "interrupted_dialogue_override": None,
            "ambient_event": None,
            "world_state": base_state,
            "consumed_whisper": None,
        }
        b2 = {
            **copy.deepcopy(b1),
            "beat_id": "beat_002",
            "parent_id": "beat_001",
            "impulse_type": "SPEAK",
            "resolved_action": "turns slightly",
            "dialogue": "You didn't answer.",
            "consumed_whisper": "Keep it flat.",
        }
        self.tree["nodes"]["beat_001"] = b1
        self.tree["nodes"]["beat_002"] = b2
        self.tree["head_id"] = "beat_002"
        msgs = build_actor_messages(self.packet, "elena", get_branch(self.tree), "SPEAK")
        roles = [m["role"] for m in msgs]
        self.assertEqual(roles[0], "system")
        for i in range(1, len(roles) - 1):
            self.assertNotEqual(roles[i], roles[i + 1], f"Adjacent duplicate roles: {roles}")
        self.assertEqual(roles[-1], "user")
        # Consecutive whisper should be preserved
        joined = "\n".join(m["content"] for m in msgs)
        self.assertIn("Keep it flat.", joined)
        self.assertIn("dialogue as null", joined)

    def test_section_slicing_and_locked_tail_splice(self) -> None:
        base_state = copy.deepcopy(self.tree["nodes"]["beat_000"]["world_state"])
        prev = "beat_000"
        for i in range(1, 5):
            bid = f"beat_{i:03d}"
            self.tree["nodes"][bid] = {
                "beat_id": bid,
                "parent_id": prev,
                "branch_name": "take_1",
                "speaker_id": "elena" if i % 2 else "marco",
                "speaker_name": "Elena" if i % 2 else "Marco",
                "impulse_type": "SPEAK",
                "private_subtext": f"sub_{i}",
                "tactic": "PROBE",
                "resolved_action": f"action_{i}",
                "dialogue": f"line_{i}",
                "interrupted_dialogue_override": None,
                "ambient_event": None,
                "world_state": copy.deepcopy(base_state),
                "consumed_whisper": None,
            }
            prev = bid
        self.tree["head_id"] = "beat_004"
        self.tree["seq"] = 4

        branch = get_branch(self.tree)
        prefix, section, tail = slice_branch_segments(branch, "beat_002", "beat_003")
        self.assertEqual([b["beat_id"] for b in prefix], ["beat_000", "beat_001"])
        self.assertEqual([b["beat_id"] for b in section], ["beat_002", "beat_003"])
        self.assertEqual([b["beat_id"] for b in tail], ["beat_004"])

        # Fork mode clones locked tail without mutating original beat_004
        fork_bridge = {
            **copy.deepcopy(section[0]),
            "beat_id": "beat_005",
            "parent_id": "beat_001",
            "branch_name": "take_2",
        }
        self.tree["nodes"]["beat_005"] = fork_bridge
        self.tree["seq"] = 5
        tail_ids, final_head = splice_locked_tail(self.tree, tail, "beat_005", "take_2", "fork")
        self.assertEqual(tail_ids, ["beat_006"])
        self.assertEqual(final_head, "beat_006")
        self.assertEqual(self.tree["nodes"]["beat_006"]["dialogue"], "line_4")
        self.assertTrue(self.tree["nodes"]["beat_006"]["is_locked_tail_copy"])
        self.assertEqual(self.tree["nodes"]["beat_004"]["parent_id"], "beat_003")

        # In-place mode re-links beat_004 directly without duplicating
        tail_ids_ip, final_head_ip = splice_locked_tail(
            self.tree, tail, "beat_005", "take_1", "in_place"
        )
        self.assertEqual(tail_ids_ip, ["beat_004"])
        self.assertEqual(final_head_ip, "beat_004")
        self.assertEqual(self.tree["nodes"]["beat_004"]["parent_id"], "beat_005")

    def test_refinement_messages_preserve_blindness(self) -> None:
        base_state = copy.deepcopy(self.tree["nodes"]["beat_000"]["world_state"])
        b1 = {
            "beat_id": "beat_001",
            "parent_id": "beat_000",
            "branch_name": "take_1",
            "speaker_id": "elena",
            "speaker_name": "Elena",
            "impulse_type": "SPEAK",
            "private_subtext": "ELENA_HIDDEN_PREFIX",
            "tactic": "DEFLECT",
            "resolved_action": "sets glass down",
            "dialogue": "It was just Tuesday.",
            "interrupted_dialogue_override": None,
            "ambient_event": None,
            "world_state": base_state,
            "consumed_whisper": None,
        }
        b2 = {
            "beat_id": "beat_002",
            "parent_id": "beat_001",
            "branch_name": "take_1",
            "speaker_id": "marco",
            "speaker_name": "Marco",
            "impulse_type": "SPEAK",
            "private_subtext": "MARCO_DRAFT_THOUGHT",
            "tactic": "PROBE",
            "resolved_action": "watches her eyes",
            "dialogue": "You sure about that?",
            "interrupted_dialogue_override": None,
            "ambient_event": None,
            "world_state": base_state,
            "consumed_whisper": None,
            "revision_history": [
                create_beat_revision_snapshot(
                    {
                        "dialogue": "Sure.",
                        "resolved_action": "shrugs",
                        "ambient_event": None,
                        "private_subtext": "old",
                        "tactic": "DEFLECT",
                    },
                    "Play it sharper.",
                )
            ],
        }
        self.tree["nodes"]["beat_001"] = b1
        self.tree["nodes"]["beat_002"] = b2
        msgs = build_refinement_messages(
            self.packet,
            "marco",
            [self.tree["nodes"]["beat_000"], b1],
            b2,
            "Pause longer before asking.",
        )
        joined = "\n".join(m["content"] for m in msgs)
        self.assertNotIn("ELENA_HIDDEN_PREFIX", joined)
        self.assertIn("Pause longer before asking.", joined)
        self.assertIn("MARCO_DRAFT_THOUGHT", joined)
        self.assertIn("Play it sharper.", joined)

    def test_retake_sequential_numbering_and_tail_shift(self) -> None:
        base_state = copy.deepcopy(self.tree["nodes"]["beat_000"]["world_state"])
        prev = "beat_000"
        for i in range(1, 5):
            bid = f"beat_{i:03d}"
            self.tree["nodes"][bid] = {
                "beat_id": bid,
                "parent_id": prev,
                "branch_name": "take_1",
                "speaker_id": "elena" if i % 2 else "marco",
                "speaker_name": "Elena" if i % 2 else "Marco",
                "impulse_type": "SPEAK",
                "private_subtext": f"sub_{i}",
                "tactic": "PROBE",
                "resolved_action": f"action_{i}",
                "dialogue": f"line_{i}",
                "interrupted_dialogue_override": None,
                "ambient_event": None,
                "world_state": copy.deepcopy(base_state),
                "consumed_whisper": None,
            }
            prev = bid
        self.tree["head_id"] = "beat_004"
        self.tree["seq"] = 4

        branch = get_branch(self.tree)
        prefix, _, tail = slice_branch_segments(branch, "beat_002", "beat_003")

        # Case 1: Retake 2-3 with 3 new beats (2, 3, 4) -> old tail beat 4 shifts to Beat 5 (was #4)
        expanded_tree = copy.deepcopy(self.tree)
        anchor = prefix[-1]["beat_id"]
        for idx in range(3):
            expanded_tree["seq"] += 1
            nid = f"beat_{expanded_tree['seq']:03d}"
            expanded_tree["nodes"][nid] = {
                **copy.deepcopy(self.tree["nodes"]["beat_002"]),
                "beat_id": nid,
                "parent_id": anchor,
                "branch_name": "take_2",
                "dialogue": f"new_{idx + 1}",
                "is_retake_beat": True,
            }
            anchor = nid
        tail_ids_exp, head_exp = splice_locked_tail(expanded_tree, tail, anchor, "take_2", "fork")
        num_map_exp = get_beat_display_number_map(get_branch(expanded_tree, head_exp))
        self.assertEqual(num_map_exp[tail_ids_exp[0]], 5)
        self.assertEqual(expanded_tree["nodes"][tail_ids_exp[0]]["original_beat_number"], 4)

        # Case 2: Retake 2-3 with only 1 new beat (2) -> old tail beat 4 shifts down to Beat 3 (was #4)
        short_tree = copy.deepcopy(self.tree)
        short_tree["seq"] += 1
        nid = f"beat_{short_tree['seq']:03d}"
        short_tree["nodes"][nid] = {
            **copy.deepcopy(self.tree["nodes"]["beat_002"]),
            "beat_id": nid,
            "parent_id": prefix[-1]["beat_id"],
            "branch_name": "take_3",
            "dialogue": "compressed_1",
            "is_retake_beat": True,
        }
        tail_ids_short, head_short = splice_locked_tail(short_tree, tail, nid, "take_3", "fork")
        num_map_short = get_beat_display_number_map(get_branch(short_tree, head_short))
        self.assertEqual(num_map_short[tail_ids_short[0]], 3)
        self.assertEqual(short_tree["nodes"][tail_ids_short[0]]["original_beat_number"], 4)

    def test_bridge_lexical_overlap_detection(self) -> None:
        tail = {
            "speaker_id": "elena",
            "dialogue": "You kept the spare key in your coat pocket all week.",
            "resolved_action": "Drops the brass key onto the kitchen table.",
            "ambient_event": None,
        }
        # Same speaker echoing the line -> flagged as same_speaker_redundant
        same_echo = {
            "speaker_id": "elena",
            "dialogue": "You kept the spare key in your pocket the whole week.",
            "resolved_action": "Stares across the table.",
            "ambient_event": None,
        }
        res_same = detect_bridge_lexical_overlap(same_echo, tail)
        self.assertIsNotNone(res_same)
        self.assertEqual(res_same["conflict_type"], "same_speaker_redundant")

        # Different speaker stealing the line -> dialogue_echo
        diff_echo = {
            "speaker_id": "marco",
            "dialogue": "I kept the spare key in my coat pocket all week.",
            "resolved_action": "Shrugs toward the window.",
            "ambient_event": None,
        }
        res_echo = detect_bridge_lexical_overlap(diff_echo, tail)
        self.assertIsNotNone(res_echo)
        self.assertEqual(res_echo["conflict_type"], "dialogue_echo")

        # Duplicated physical action -> action_duplicate
        dup_action = {
            "speaker_id": "marco",
            "dialogue": "Say it plainly.",
            "resolved_action": "Drops the brass key onto the kitchen table slowly.",
            "ambient_event": None,
        }
        res_act = detect_bridge_lexical_overlap(dup_action, tail)
        self.assertIsNotNone(res_act)
        self.assertEqual(res_act["conflict_type"], "action_duplicate")

        # Clean lead-in setup -> None
        clean_lead_in = {
            "speaker_id": "marco",
            "dialogue": "Then empty your coat before I ask again.",
            "resolved_action": "Folds his arms and watches her hand.",
            "ambient_event": None,
        }
        self.assertIsNone(detect_bridge_lexical_overlap(clean_lead_in, tail))

    def test_full_tail_state_mismatch_propagation(self) -> None:
        prior_state = {
            "positions": {"elena": "window", "marco": "table"},
            "props": {"key": {"location": "pocket", "state": "hidden"}},
        }
        updated_upstream = {
            "beat_id": "beat_002",
            "world_state": {
                "positions": {"elena": "door", "marco": "table"},
                "props": {"key": {"location": "table", "state": "exposed"}},
            },
        }
        # 8 tail beats: beats 3..9 keep assuming old state; beat 10 explicitly resets both
        tail_beats = []
        for i in range(3, 11):
            tail_beats.append(
                {
                    "beat_id": f"beat_{i:03d}",
                    "world_state": {
                        "positions": {"elena": "sofa" if i == 10 else "window", "marco": "table"},
                        "props": {
                            "key": {
                                "location": "floor" if i == 10 else "pocket",
                                "state": "dropped" if i == 10 else "hidden",
                            }
                        },
                    },
                }
            )
        num_map = {f"beat_{i:03d}": i for i in range(1, 11)}
        findings = detect_tail_state_mismatches(updated_upstream, prior_state, tail_beats, num_map)
        flagged_positions = [f["beat_id"] for f in findings if f["warning"]["category"] == "position"]
        flagged_props = [f["beat_id"] for f in findings if f["warning"]["category"] == "prop"]

        # Must scan beyond beat #6 (up through beat_009!) and stop once beat_010 updates them
        self.assertEqual(flagged_positions, [f"beat_{i:03d}" for i in range(3, 10)])
        self.assertEqual(flagged_props, [f"beat_{i:03d}" for i in range(3, 10)])
        self.assertIn("Beat 9", next(f["warning"]["detail"] for f in findings if f["beat_id"] == "beat_009"))


if __name__ == "__main__":
    unittest.main()

