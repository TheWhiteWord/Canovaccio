"""Dual LLM & Decision model adapters: Gemini API (REST) and local llama.cpp + Kev-4B.

Select via environment variable `CANOVACCIO_BACKEND`:
- "gemini" (default): Gemini Interactions API (gemini-helium) + v1beta Decisions API (gemini-decision-2)
- "llama": Local llama-server (/v1/chat/completions with id_slot, cache_prompt, GBNF, LoRA)
           + Kev-4B (/v1/systemone)

Uses `httpx` (already a transitive dependency of `mcp>=1.0`). Zero fake/mock fallbacks:
upstream errors propagate directly.
"""

from __future__ import annotations

import json
import os
from abc import ABC, abstractmethod
from typing import Any, Optional

import httpx

from .text_utils import strip_json_fence


class DecisionArbiter(ABC):
    @abstractmethod
    def pulse(self, state_payload: dict[str, Any], questions: dict[str, Any]) -> dict[str, Any]:
        """Evaluate typed noul/choice/score questions in one single forward pass."""

    @abstractmethod
    def check_physics(self, payload: dict[str, Any]) -> float:
        """Return P(action physically valid) in [0.0, 1.0]."""


class CreativeGenerator(ABC):
    @abstractmethod
    def chat_json(
        self,
        *,
        messages: list[dict[str, str]],
        json_schema: dict[str, Any],
        slot_id: int = -1,
        grammar: Optional[str] = None,
        lora_idx: Optional[int] = None,
        thinking_level: str = "minimal",
        temperature: float = 0.78,
        max_tokens: int = 400,
    ) -> dict[str, Any]:
        """Generate structured JSON matching the provided schema or GBNF grammar."""

    @abstractmethod
    def chat_text(
        self,
        *,
        system_instruction: str,
        user_input: str,
        slot_id: int = -1,
        grammar: Optional[str] = None,
        lora_idx: Optional[int] = None,
        thinking_level: str = "low",
        max_tokens: int = 1600,
    ) -> str:
        """Generate unescaped text (used by the Playwright Fountain compiler)."""


# ---------------------------------------------------------------------------
# Local llama.cpp + Kev-4B Adapter
# ---------------------------------------------------------------------------


class LlamaCppGenerator(CreativeGenerator):
    def __init__(self, base_url: Optional[str] = None, timeout: float = 120.0):
        self.base_url = (base_url or os.getenv("LLAMA_BASE_URL") or "http://127.0.0.1:8080").rstrip("/")
        self.http = httpx.Client(timeout=timeout)

    def chat_json(
        self,
        *,
        messages: list[dict[str, str]],
        json_schema: dict[str, Any],
        slot_id: int = -1,
        grammar: Optional[str] = None,
        lora_idx: Optional[int] = None,
        thinking_level: str = "minimal",
        temperature: float = 0.78,
        max_tokens: int = 400,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "messages": messages,
            "id_slot": slot_id,
            "cache_prompt": True,
            "temperature": temperature,
            "max_tokens": max_tokens,
            "stream": False,
        }
        if grammar:
            payload["grammar"] = grammar
        else:
            payload["response_format"] = {
                "type": "json_schema",
                "json_schema": {"strict": True, "schema": json_schema},
            }
        if lora_idx is not None:
            payload["lora"] = [{"id": lora_idx, "scale": 1.0}]

        resp = self.http.post(f"{self.base_url}/v1/chat/completions", json=payload)
        resp.raise_for_status()
        content = resp.json()["choices"][0]["message"]["content"]
        return json.loads(strip_json_fence(content))

    def chat_text(
        self,
        *,
        system_instruction: str,
        user_input: str,
        slot_id: int = -1,
        grammar: Optional[str] = None,
        lora_idx: Optional[int] = None,
        thinking_level: str = "low",
        max_tokens: int = 1600,
    ) -> str:
        payload: dict[str, Any] = {
            "messages": [
                {"role": "system", "content": system_instruction},
                {"role": "user", "content": user_input},
            ],
            "id_slot": slot_id,
            "cache_prompt": True,
            "max_tokens": max_tokens,
            "stream": False,
        }
        if grammar:
            payload["grammar"] = grammar
        if lora_idx is not None:
            payload["lora"] = [{"id": lora_idx, "scale": 1.0}]
        resp = self.http.post(f"{self.base_url}/v1/chat/completions", json=payload)
        resp.raise_for_status()
        return str(resp.json()["choices"][0]["message"]["content"])

    def save_slot(self, slot_id: int, filename: str) -> None:
        self.http.post(
            f"{self.base_url}/slots/{slot_id}?action=save",
            json={"filename": filename},
        ).raise_for_status()

    def restore_slot(self, slot_id: int, filename: str) -> None:
        self.http.post(
            f"{self.base_url}/slots/{slot_id}?action=restore",
            json={"filename": filename},
        ).raise_for_status()


class KevSystemOneArbiter(DecisionArbiter):
    def __init__(self, kev_url: Optional[str] = None, timeout: float = 15.0):
        self.kev_url = (kev_url or os.getenv("KEV_BASE_URL") or "http://127.0.0.1:9931").rstrip("/")
        self.http = httpx.Client(timeout=timeout)

    def pulse(self, state_payload: dict[str, Any], questions: dict[str, Any]) -> dict[str, Any]:
        resp = self.http.post(
            f"{self.kev_url}/v1/systemone",
            json={"state": state_payload, "questions": questions},
        )
        resp.raise_for_status()
        data = resp.json()
        return dict(data["answers"])

    def check_physics(self, payload: dict[str, Any]) -> float:
        answers = self.pulse(
            payload,
            {
                "is_valid": {
                    "type": "noul",
                    "instructions": (
                        "Is `proposed_action` physically possible given `current_state`, "
                        "`zones`, and `world_rules` without teleporting or inventing unreachable props?"
                    ),
                }
            },
        )
        return float(answers["is_valid"]["noul"])


# ---------------------------------------------------------------------------
# Gemini API Adapter (v1beta REST — Interactions + Decisions)
# ---------------------------------------------------------------------------


def _require_gemini_key() -> str:
    key = os.getenv("GEMINI_API_KEY", "").strip()
    if not key:
        raise RuntimeError(
            "GEMINI_API_KEY is not set. Export GEMINI_API_KEY or set CANOVACCIO_BACKEND=llama."
        )
    return key


class GeminiRestGenerator(CreativeGenerator):
    BASE_URL = "https://generativelanguage.googleapis.com/v1beta"

    def __init__(self, model: Optional[str] = None, timeout: float = 90.0):
        self.model = model or os.getenv("CANOVACCIO_GEMINI_GEN_MODEL") or "gemini-helium"
        self.http = httpx.Client(timeout=timeout)

    def _headers(self) -> dict[str, str]:
        return {
            "x-goog-api-key": _require_gemini_key(),
            "Content-Type": "application/json",
            "User-Agent": "aistudio-build",
        }

    def _extract_output_text(self, body: dict[str, Any]) -> str:
        if isinstance(body.get("output_text"), str):
            return body["output_text"]
        steps = body.get("steps") or []
        chunks: list[str] = []
        for step in reversed(steps):
            if step.get("type") == "model_output":
                for block in step.get("content") or []:
                    if block.get("type") == "text" and block.get("text"):
                        chunks.append(block["text"])
                if chunks:
                    break
        return "".join(chunks)

    def chat_json(
        self,
        *,
        messages: list[dict[str, str]],
        json_schema: dict[str, Any],
        slot_id: int = -1,
        grammar: Optional[str] = None,
        lora_idx: Optional[int] = None,
        thinking_level: str = "minimal",
        temperature: float = 0.78,
        max_tokens: int = 400,
    ) -> dict[str, Any]:
        sys_msg = next((m["content"] for m in messages if m["role"] == "system"), "")
        convo = "\n\n".join(
            f"[{m['role'].upper()}]\n{m['content']}" for m in messages if m["role"] != "system"
        )
        payload: dict[str, Any] = {
            "model": self.model,
            "system_instruction": sys_msg,
            "input": convo,
            "store": False,
            "generation_config": {"thinking_level": thinking_level},
            "response_format": {
                "type": "text",
                "mime_type": "application/json",
                "schema": json_schema,
            },
        }
        resp = self.http.post(
            f"{self.BASE_URL}/interactions",
            headers=self._headers(),
            json=payload,
        )
        resp.raise_for_status()
        text = self._extract_output_text(resp.json())
        return json.loads(strip_json_fence(text))

    def chat_text(
        self,
        *,
        system_instruction: str,
        user_input: str,
        slot_id: int = -1,
        grammar: Optional[str] = None,
        lora_idx: Optional[int] = None,
        thinking_level: str = "low",
        max_tokens: int = 1600,
    ) -> str:
        payload: dict[str, Any] = {
            "model": self.model,
            "system_instruction": system_instruction,
            "input": user_input,
            "store": False,
            "generation_config": {"thinking_level": thinking_level},
        }
        resp = self.http.post(
            f"{self.BASE_URL}/interactions",
            headers=self._headers(),
            json=payload,
        )
        resp.raise_for_status()
        return self._extract_output_text(resp.json())


class GeminiRestArbiter(DecisionArbiter):
    BASE_URL = "https://generativelanguage.googleapis.com/v1beta"

    def __init__(self, model: Optional[str] = None, timeout: float = 30.0):
        self.model = model or os.getenv("CANOVACCIO_GEMINI_DECISION_MODEL") or "gemini-decision-2"
        self.http = httpx.Client(timeout=timeout)

    def _headers(self) -> dict[str, str]:
        return {
            "x-goog-api-key": _require_gemini_key(),
            "Content-Type": "application/json",
            "User-Agent": "aistudio-build",
        }

    def pulse(self, state_payload: dict[str, Any], questions: dict[str, Any]) -> dict[str, Any]:
        payload = {
            "model": self.model,
            "input": [{"type": "text", "text": json.dumps(state_payload)}],
            "questions": questions,
        }
        resp = self.http.post(
            f"{self.BASE_URL}/decisions",
            headers=self._headers(),
            json=payload,
        )
        resp.raise_for_status()
        body = resp.json()
        if "answers" not in body or not body["answers"]:
            raise RuntimeError("Decisions API returned no answers.")
        return dict(body["answers"])

    def check_physics(self, payload: dict[str, Any]) -> float:
        answers = self.pulse(
            payload,
            {
                "is_valid": {
                    "type": "noul",
                    "instructions": (
                        "Is `proposed_action` physically possible given `current_state`, "
                        "`zones`, and `world_rules` without teleporting or inventing unreachable props?"
                    ),
                    "criteria": {
                        "true_description": "Action respects stage layout, prop locations, and physical rules.",
                        "false_description": "Action invents missing objects, teleports, or grabs an unreachable prop.",
                    },
                }
            },
        )
        return float(answers["is_valid"]["noul"])


def create_providers(backend: Optional[str] = None) -> tuple[str, DecisionArbiter, CreativeGenerator]:
    mode = (backend or os.getenv("CANOVACCIO_BACKEND") or "gemini").strip().lower()
    if mode in {"llama", "local", "llamacpp", "llama.cpp"}:
        return "llama", KevSystemOneArbiter(), LlamaCppGenerator()
    return "gemini", GeminiRestArbiter(), GeminiRestGenerator()
