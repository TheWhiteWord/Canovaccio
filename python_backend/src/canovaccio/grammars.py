"""Raw GBNF grammars & JSON Schemas from 02.Schemas_Prompts.md and 03.Playwright.md."""

from __future__ import annotations

ACTOR_GBNF_SPEAK = r'''root ::= "{" ws
  "\"private_subtext\":" ws short-text "," ws
  "\"tactic\":" ws tactic-enum "," ws
  "\"physical_action\":" ws action-text "," ws
  "\"dialogue\":" ws (dialogue-text | "null")
ws "}"

tactic-enum ::= "\"DEFLECT\"" | "\"CHARM\"" | "\"PROBE\"" | "\"ACCUSE\"" | "\"INTIMIDATE\"" | "\"WITHDRAW\"" | "\"CONFESS\""
short-text ::= "\"" safe-char{10,220} "\""
action-text ::= "\"" safe-char{5,160} "\""
dialogue-text ::= "\"" safe-char{1,240} "\""
safe-char ::= [^"\\\x00-\x1F] | "\\\"" | "\\\\"
ws ::= [ \t\n]*
'''

ACTOR_GBNF_SILENT = ACTOR_GBNF_SPEAK.replace(
    '(dialogue-text | "null")',
    '"null"',
)

PLAYWRIGHT_GBNF = r'''root ::= "<editorial_plan>\n" plan-body "</editorial_plan>\n\n<fountain>\n" script-body "</fountain>"
plan-body ::= ([^<] | "<" [^/])*
script-body ::= ([^<] | "<" [^/])*
'''

ACTOR_JSON_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["private_subtext", "tactic", "physical_action", "dialogue"],
    "properties": {
        "private_subtext": {"type": "string"},
        "tactic": {
            "type": "string",
            "enum": ["DEFLECT", "CHARM", "PROBE", "ACCUSE", "INTIMIDATE", "WITHDRAW", "CONFESS"],
        },
        "physical_action": {"type": "string"},
        "dialogue": {"type": ["string", "null"]},
    },
}

WORLD_JSON_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["action_approved", "resolved_action", "state_patches", "ambient_event"],
    "properties": {
        "action_approved": {"type": "boolean"},
        "resolved_action": {"type": "string"},
        "state_patches": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["entity", "attribute", "new_value"],
                "properties": {
                    "entity": {"type": "string"},
                    "attribute": {"type": "string"},
                    "new_value": {"type": "string"},
                },
            },
        },
        "ambient_event": {"type": ["string", "null"]},
    },
}

DIRECTOR_JSON_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": [
        "tension_score",
        "completed_beats",
        "diagnosis",
        "command",
        "target_actor",
        "instruction",
        "rewind_to_beat_id",
        "rhythm_note",
    ],
    "properties": {
        "tension_score": {"type": "integer", "minimum": 1, "maximum": 10},
        "completed_beats": {"type": "array", "items": {"type": "integer"}},
        "diagnosis": {"type": "string"},
        "command": {
            "type": "string",
            "enum": ["LET_PLAY", "SIDE_COACH", "WORLD_CUE", "REWIND_TO", "CUT"],
        },
        "target_actor": {"type": ["string", "null"]},
        "instruction": {"type": ["string", "null"]},
        "rewind_to_beat_id": {"type": ["string", "null"]},
        "rhythm_note": {"type": ["string", "null"]},
    },
}
