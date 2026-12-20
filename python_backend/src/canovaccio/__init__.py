"""Canovaccio headless multi-agent rehearsal engine."""

from .models import (
    BeatNode,
    CanovaccioPacket,
    TakeTreeState,
    compose_scene_heading,
    compute_interrupt_cut,
    create_initial_take_tree,
    fork_from,
    get_all_branches,
    get_branch,
    get_effective_dialogue,
)
from .projection import (
    build_actor_messages,
    build_actor_system_prompt,
    serialize_branch_for_director,
    serialize_branch_for_playwright,
)

__all__ = [
    "BeatNode",
    "CanovaccioPacket",
    "TakeTreeState",
    "build_actor_messages",
    "build_actor_system_prompt",
    "compose_scene_heading",
    "compute_interrupt_cut",
    "create_initial_take_tree",
    "fork_from",
    "get_all_branches",
    "get_branch",
    "get_effective_dialogue",
    "serialize_branch_for_director",
    "serialize_branch_for_playwright",
]
