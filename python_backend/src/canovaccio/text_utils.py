"""Text utilities powered by `regex>=2026.0` and `rapidfuzz>=3.0`.

Both libraries match the user's White Words dependency list and serve real
engine functions:
- `regex`: Fountain heading stripping, [[beat_id]] anchors, causal tag splitting
- `rapidfuzz`: Echo/parroting guard (01.Main_Idea.md failure mode #3) and
  fuzzy zone/prop resolution
"""

from __future__ import annotations

from typing import Optional

import regex
from rapidfuzz import fuzz, process

_ANCHOR_RE = regex.compile(r"[ \t]*\[\[beat_\d+\]\]")
_EXTRACT_ANCHOR_RE = regex.compile(r"\[\[(beat_\d+)\]\]")
_TRAILING_WS_RE = regex.compile(r"[ \t]+\n")
_HEADING_LINE_RE = regex.compile(r"^(?:INT\.|EXT\.|INT\.\/EXT\.|INT\/EXT|EST\.|I\/E|\.)")
_PLAN_TAG_RE = regex.compile(r"<editorial_plan>(.*?)</editorial_plan>", regex.DOTALL | regex.IGNORECASE)
_FOUNTAIN_TAG_RE = regex.compile(r"<fountain>(.*?)</fountain>", regex.DOTALL | regex.IGNORECASE)
_JSON_FENCE_RE = regex.compile(r"^```(?:json)?\s*|\s*```$", regex.IGNORECASE)


def strip_fountain_anchors(text: str) -> str:
    return _TRAILING_WS_RE.sub("\n", _ANCHOR_RE.sub("", text))


def extract_fountain_anchors(text: str) -> list[str]:
    return _EXTRACT_ANCHOR_RE.findall(text)


def strip_fountain_heading(text: str) -> str:
    """Ensure White Words scene `Content` bodies never contain a heading line."""
    lines = text.lstrip().splitlines()
    if not lines:
        return ""
    if _HEADING_LINE_RE.match(lines[0].strip()):
        lines.pop(0)
        while lines and lines[0].strip() == "":
            lines.pop(0)
    return "\n".join(lines).strip()


def split_playwright_output(raw_text: str) -> tuple[str, str]:
    plan_match = _PLAN_TAG_RE.search(raw_text)
    fountain_match = _FOUNTAIN_TAG_RE.search(raw_text)
    plan = plan_match.group(1).strip() if plan_match else ""
    fountain = fountain_match.group(1).strip() if fountain_match else raw_text.strip()
    return plan, fountain


def strip_json_fence(raw_text: str) -> str:
    return _JSON_FENCE_RE.sub("", (raw_text or "").strip()).strip()


def detect_echo(
    previous_dialogue: Optional[str],
    candidate_dialogue: Optional[str],
    threshold: float = 68.0,
) -> tuple[bool, float]:
    """Detect echoing/parroting against the previous spoken line via rapidfuzz.

    Returns (is_echo, similarity_score_0_to_100).
    """
    if not previous_dialogue or not candidate_dialogue:
        return False, 0.0
    prev = previous_dialogue.strip().lower()
    cand = candidate_dialogue.strip().lower()
    if len(prev) < 8 or len(cand) < 8:
        return False, 0.0
    score = float(fuzz.token_set_ratio(prev, cand))
    return score >= threshold, round(score, 1)


def resolve_stage_entity(query: str, candidates: list[str], score_cutoff: float = 72.0) -> Optional[str]:
    """Fuzzy-match a spoken/proposed zone or prop name against valid stage names."""
    if not query or not candidates:
        return None
    hit = process.extractOne(query, candidates, scorer=fuzz.WRatio, score_cutoff=score_cutoff)
    return str(hit[0]) if hit else None
