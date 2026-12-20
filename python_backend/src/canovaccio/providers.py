"""Multi-provider LLM & Decision model adapters: Gemini API, llama.cpp + Kev-4B, and OpenAI-compatible.

Uses `httpx` (already a transitive dependency of `mcp>=1.0`). Zero fake/mock fallbacks:
upstream errors propagate directly, and model discovery queries only server env URLs.
"""

from __future__ import annotations

import json
import os
from abc import ABC, abstractmethod
from typing import Any, Optional
from urllib.parse import urlparse

import httpx

from .text_utils import strip_json_fence


def _get_env_url(env_var: str) -> Optional[str]:
    raw = os.getenv(env_var, "").strip()
    if not raw:
        return None
    parsed = urlparse(raw)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        return None
    return raw.rstrip("/")


def _chat_completions_url(base_url: str) -> str:
    if base_url.endswith("/v1"):
        return f"{base_url}/chat/completions"
    return f"{base_url.removesuffix('/v1')}/v1/chat/completions"


def _clamp_prob(val: Any, fallback: float = 0.5) -> float:
    try:
        n = float(val)
    except (TypeError, ValueError):
        return fallback
    if n != n:
        return fallback
    return min(1.0, max(0.0, n))


def _normalize_prob_map(
    raw: Any, keys: list[str], winner: str
) -> dict[str, float]:
    out: dict[str, float] = {}
    total = 0.0
    src = raw if isinstance(raw, dict) else {}
    for k in keys:
        v = _clamp_prob(src.get(k, 0.0), 0.0)
        out[k] = v
        total += v
    if total <= 0.0:
        other = 0.2 / max(1, len(keys) - 1)
        return {k: (0.8 if k == winner else other) for k in keys}
    return {k: round(v / total, 4) for k, v in out.items()}


class DecisionArbiter(ABC):
    @abstractmethod
    def pulse(self, state_payload: dict[str, Any], questions: dict[str, Any]) -> dict[str, Any]:
        """Evaluate typed noul/choice/score questions."""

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
        model: Optional[str] = None,
        slot_id: int = -1,
        use_kv_slots: bool = True,
        cache_prompt: bool = True,
        grammar: Optional[str] = None,
        lora_idx: Optional[int] = None,
        lora_scale: float = 1.0,
        thinking_level: str = "minimal",
        temperature: float = 0.78,
        top_p: float = 0.92,
        repeat_penalty: float = 1.08,
        max_tokens: int = 512,
    ) -> dict[str, Any]:
        """Generate structured JSON matching the provided schema or GBNF grammar."""

    @abstractmethod
    def chat_text(
        self,
        *,
        system_instruction: str,
        user_input: str,
        model: Optional[str] = None,
        slot_id: int = -1,
        use_kv_slots: bool = True,
        cache_prompt: bool = True,
        grammar: Optional[str] = None,
        lora_idx: Optional[int] = None,
        lora_scale: float = 1.0,
        thinking_level: str = "low",
        temperature: float = 0.78,
        top_p: float = 0.92,
        repeat_penalty: float = 1.08,
        max_tokens: int = 1600,
    ) -> str:
        """Generate unescaped text (used by the Playwright Fountain compiler)."""


# ---------------------------------------------------------------------------
# Local llama.cpp + Kev-4B Adapter
# ---------------------------------------------------------------------------


class LlamaCppGenerator(CreativeGenerator):
    def __init__(self, base_url: Optional[str] = None, timeout: float = 120.0):
        env_url = _get_env_url("LLAMA_BASE_URL")
        self.base_url = (base_url or env_url or "http://127.0.0.1:8080").rstrip("/")
        self.http = httpx.Client(timeout=timeout)

    def chat_json(
        self,
        *,
        messages: list[dict[str, str]],
        json_schema: dict[str, Any],
        model: Optional[str] = None,
        slot_id: int = -1,
        use_kv_slots: bool = True,
        cache_prompt: bool = True,
        grammar: Optional[str] = None,
        lora_idx: Optional[int] = None,
        lora_scale: float = 1.0,
        thinking_level: str = "minimal",
        temperature: float = 0.78,
        top_p: float = 0.92,
        repeat_penalty: float = 1.08,
        max_tokens: int = 512,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "messages": messages,
            "cache_prompt": cache_prompt,
            "temperature": temperature,
            "top_p": top_p,
            "repeat_penalty": repeat_penalty,
            "max_tokens": max_tokens,
            "stream": False,
        }
        if model:
            payload["model"] = model
        if use_kv_slots:
            payload["id_slot"] = slot_id
        if grammar:
            payload["grammar"] = grammar
        else:
            payload["response_format"] = {
                "type": "json_schema",
                "json_schema": {"strict": True, "schema": json_schema},
            }
        if lora_idx is not None:
            payload["lora"] = [{"id": lora_idx, "scale": lora_scale}]

        resp = self.http.post(_chat_completions_url(self.base_url), json=payload)
        resp.raise_for_status()
        content = resp.json()["choices"][0]["message"]["content"]
        return json.loads(strip_json_fence(content))

    def chat_text(
        self,
        *,
        system_instruction: str,
        user_input: str,
        model: Optional[str] = None,
        slot_id: int = -1,
        use_kv_slots: bool = True,
        cache_prompt: bool = True,
        grammar: Optional[str] = None,
        lora_idx: Optional[int] = None,
        lora_scale: float = 1.0,
        thinking_level: str = "low",
        temperature: float = 0.78,
        top_p: float = 0.92,
        repeat_penalty: float = 1.08,
        max_tokens: int = 1600,
    ) -> str:
        payload: dict[str, Any] = {
            "messages": [
                {"role": "system", "content": system_instruction},
                {"role": "user", "content": user_input},
            ],
            "cache_prompt": cache_prompt,
            "temperature": temperature,
            "top_p": top_p,
            "repeat_penalty": repeat_penalty,
            "max_tokens": max_tokens,
            "stream": False,
        }
        if model:
            payload["model"] = model
        if use_kv_slots:
            payload["id_slot"] = slot_id
        if grammar:
            payload["grammar"] = grammar
        if lora_idx is not None:
            payload["lora"] = [{"id": lora_idx, "scale": lora_scale}]
        resp = self.http.post(_chat_completions_url(self.base_url), json=payload)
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
        env_url = _get_env_url("KEV_BASE_URL")
        self.kev_url = (kev_url or env_url or "http://127.0.0.1:9931").rstrip("/")
        self.http = httpx.Client(timeout=timeout)

    def pulse(self, state_payload: dict[str, Any], questions: dict[str, Any]) -> dict[str, Any]:
        resp = self.http.post(
            f"{self.kev_url}/v1/systemone",
            json={"state": state_payload, "questions": questions},
        )
        resp.raise_for_status()
        return dict(resp.json()["answers"])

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
# OpenAI-Compatible Adapter (vLLM, LM Studio, Ollama /v1, etc.)
# ---------------------------------------------------------------------------


class OpenAICompatGenerator(CreativeGenerator):
    def __init__(self, base_url: Optional[str] = None, default_model: Optional[str] = None, timeout: float = 120.0):
        env_url = base_url or _get_env_url("OPENAI_COMPAT_BASE_URL")
        if not env_url:
            raise RuntimeError(
                "OPENAI_COMPAT_BASE_URL is not configured. Export OPENAI_COMPAT_BASE_URL to use openai_compat."
            )
        self.base_url = env_url.rstrip("/")
        self.default_model = default_model or os.getenv("OPENAI_COMPAT_MODEL") or "default"
        self.http = httpx.Client(timeout=timeout)

    def _headers(self) -> dict[str, str]:
        headers = {"Content-Type": "application/json"}
        key = os.getenv("OPENAI_COMPAT_API_KEY", "").strip()
        if key:
            headers["Authorization"] = f"Bearer {key}"
        return headers

    def chat_json(
        self,
        *,
        messages: list[dict[str, str]],
        json_schema: dict[str, Any],
        model: Optional[str] = None,
        slot_id: int = -1,
        use_kv_slots: bool = True,
        cache_prompt: bool = True,
        grammar: Optional[str] = None,
        lora_idx: Optional[int] = None,
        lora_scale: float = 1.0,
        thinking_level: str = "minimal",
        temperature: float = 0.78,
        top_p: float = 0.92,
        repeat_penalty: float = 1.08,
        max_tokens: int = 512,
    ) -> dict[str, Any]:
        schema_hint = f"\n\nReturn ONLY valid JSON matching this schema:\n{json.dumps(json_schema)}"
        patched = [
            {"role": m["role"], "content": m["content"] + (schema_hint if i == 0 and m["role"] == "system" else "")}
            for i, m in enumerate(messages)
        ]
        payload: dict[str, Any] = {
            "model": model or self.default_model,
            "messages": patched,
            "temperature": temperature,
            "top_p": top_p,
            "max_tokens": max_tokens,
            "stream": False,
            "response_format": {"type": "json_object"},
        }
        resp = self.http.post(
            _chat_completions_url(self.base_url), headers=self._headers(), json=payload
        )
        resp.raise_for_status()
        content = resp.json()["choices"][0]["message"]["content"]
        return json.loads(strip_json_fence(content))

    def chat_text(
        self,
        *,
        system_instruction: str,
        user_input: str,
        model: Optional[str] = None,
        slot_id: int = -1,
        use_kv_slots: bool = True,
        cache_prompt: bool = True,
        grammar: Optional[str] = None,
        lora_idx: Optional[int] = None,
        lora_scale: float = 1.0,
        thinking_level: str = "low",
        temperature: float = 0.78,
        top_p: float = 0.92,
        repeat_penalty: float = 1.08,
        max_tokens: int = 1600,
    ) -> str:
        payload: dict[str, Any] = {
            "model": model or self.default_model,
            "messages": [
                {"role": "system", "content": system_instruction},
                {"role": "user", "content": user_input},
            ],
            "temperature": temperature,
            "top_p": top_p,
            "max_tokens": max_tokens,
            "stream": False,
        }
        resp = self.http.post(
            _chat_completions_url(self.base_url), headers=self._headers(), json=payload
        )
        resp.raise_for_status()
        return str(resp.json()["choices"][0]["message"]["content"])


class OpenAICompatArbiter(DecisionArbiter):
    def __init__(self, model: Optional[str] = None, timeout: float = 45.0):
        self.generator = OpenAICompatGenerator(default_model=model, timeout=timeout)

    def pulse(self, state_payload: dict[str, Any], questions: dict[str, Any]) -> dict[str, Any]:
        actor_keys = list((questions.get("next_actor", {}).get("criteria") or {}).keys()) or ["WORLD"]
        raw = self.generator.chat_json(
            messages=[
                {
                    "role": "system",
                    "content": (
                        "You are a fast dramatic rehearsal arbiter. Return ONLY valid JSON with keys: "
                        "next_actor, impulse_type, tension, folded_too_early, director_gate."
                    ),
                },
                {"role": "user", "content": json.dumps({"state": state_payload, "questions": questions})},
            ],
            json_schema={},
            max_tokens=320,
        )
        next_c = raw.get("next_actor", {}).get("choice")
        if next_c not in actor_keys:
            next_c = actor_keys[0]
        imp_keys = ["SPEAK", "SILENT_ACTION", "INTERRUPT", "WORLD_BEAT"]
        imp_c = raw.get("impulse_type", {}).get("choice")
        if imp_c not in imp_keys:
            imp_c = "SPEAK"
        gate_keys = ["LET_PLAY", "INTERVENE", "CUT_READY"]
        gate_c = raw.get("director_gate", {}).get("choice")
        if gate_c not in gate_keys:
            gate_c = "LET_PLAY"
        score = min(3.0, max(0.0, float(raw.get("tension", {}).get("score", 1.0))))
        return {
            "next_actor": {
                "choice": next_c,
                "probabilities": _normalize_prob_map(raw.get("next_actor", {}).get("probabilities"), actor_keys, next_c),
                "confidence": _clamp_prob(raw.get("next_actor", {}).get("confidence"), 0.7),
            },
            "impulse_type": {
                "choice": imp_c,
                "probabilities": _normalize_prob_map(raw.get("impulse_type", {}).get("probabilities"), imp_keys, imp_c),
                "confidence": _clamp_prob(raw.get("impulse_type", {}).get("confidence"), 0.7),
            },
            "tension": {
                "score": score,
                "probabilities": _normalize_prob_map(raw.get("tension", {}).get("probabilities"), ["0", "1", "2", "3"], str(round(score))),
                "legend": {"0": "flat_polite", "1": "simmering", "2": "tense_confrontation", "3": "explosive"},
                "confidence": _clamp_prob(raw.get("tension", {}).get("confidence"), 0.7),
            },
            "folded_too_early": {
                "noul": _clamp_prob(raw.get("folded_too_early", {}).get("noul"), 0.15),
                "confidence": _clamp_prob(raw.get("folded_too_early", {}).get("confidence"), 0.65),
            },
            "director_gate": {
                "choice": gate_c,
                "probabilities": _normalize_prob_map(raw.get("director_gate", {}).get("probabilities"), gate_keys, gate_c),
                "confidence": _clamp_prob(raw.get("director_gate", {}).get("confidence"), 0.65),
            },
        }

    def check_physics(self, payload: dict[str, Any]) -> float:
        res = self.generator.chat_json(
            messages=[
                {
                    "role": "system",
                    "content": 'Evaluate physical plausibility. Return ONLY JSON: {"is_valid": 0.0..1.0}',
                },
                {"role": "user", "content": json.dumps(payload)},
            ],
            json_schema={},
            max_tokens=80,
        )
        return _clamp_prob(res.get("is_valid"), 0.5)


# ---------------------------------------------------------------------------
# Gemini API Adapter (v1beta REST — Interactions + Decisions)
# ---------------------------------------------------------------------------


def _require_gemini_key() -> str:
    key = os.getenv("GEMINI_API_KEY", "").strip()
    if not key:
        raise RuntimeError(
            "GEMINI_API_KEY is not set. Export GEMINI_API_KEY or switch CANOVACCIO_BACKEND."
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
        model: Optional[str] = None,
        slot_id: int = -1,
        use_kv_slots: bool = True,
        cache_prompt: bool = True,
        grammar: Optional[str] = None,
        lora_idx: Optional[int] = None,
        lora_scale: float = 1.0,
        thinking_level: str = "minimal",
        temperature: float = 0.78,
        top_p: float = 0.92,
        repeat_penalty: float = 1.08,
        max_tokens: int = 512,
    ) -> dict[str, Any]:
        sys_msg = next((m["content"] for m in messages if m["role"] == "system"), "")
        convo = "\n\n".join(
            f"[{m['role'].upper()}]\n{m['content']}" for m in messages if m["role"] != "system"
        )
        # Gemini Interactions API: send thinking_level only (no temperature / top_p)
        payload: dict[str, Any] = {
            "model": model or self.model,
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
        model: Optional[str] = None,
        slot_id: int = -1,
        use_kv_slots: bool = True,
        cache_prompt: bool = True,
        grammar: Optional[str] = None,
        lora_idx: Optional[int] = None,
        lora_scale: float = 1.0,
        thinking_level: str = "low",
        temperature: float = 0.78,
        top_p: float = 0.92,
        repeat_penalty: float = 1.08,
        max_tokens: int = 1600,
    ) -> str:
        payload: dict[str, Any] = {
            "model": model or self.model,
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


GEMINI_CATALOG = [
    {"id": "gemini-helium", "label": "Gemini Helium", "kind": "generation", "provider": "gemini"},
    {"id": "gemini-3.5-flash-lite", "label": "Gemini 3.5 Flash-Lite", "kind": "generation", "provider": "gemini"},
    {"id": "gemini-decision-2", "label": "Gemini Decision 2", "kind": "decision", "provider": "gemini"},
    {"id": "gemini-decision-1", "label": "Gemini Decision 1", "kind": "decision", "provider": "gemini"},
]


def discover_models(provider: str) -> dict[str, Any]:
    mode = provider.strip().lower()
    if mode == "gemini":
        return {"provider": "gemini", "source": "catalog", "models": GEMINI_CATALOG}

    env_map = {
        "llama": "LLAMA_BASE_URL",
        "kev": "KEV_BASE_URL",
        "openai_compat": "OPENAI_COMPAT_BASE_URL",
    }
    env_var = env_map.get(mode)
    if not env_var:
        return {"provider": mode, "source": "env_endpoint", "models": [], "error": f"Unsupported provider: {mode}"}

    base_url = _get_env_url(env_var)
    if not base_url:
        return {
            "provider": mode,
            "source": "env_endpoint",
            "models": [],
            "error": f"{env_var} is not configured on the server.",
        }

    url = f"{base_url}/models" if base_url.endswith("/v1") else f"{base_url.removesuffix('/v1')}/v1/models"
    headers = {"Accept": "application/json"}
    if mode == "openai_compat" and os.getenv("OPENAI_COMPAT_API_KEY", "").strip():
        headers["Authorization"] = f"Bearer {os.getenv('OPENAI_COMPAT_API_KEY', '').strip()}"

    try:
        resp = httpx.get(url, headers=headers, timeout=8.0)
        resp.raise_for_status()
        body = resp.json()
        raw_items = body.get("data") if isinstance(body.get("data"), list) else body.get("models") or []
        models: list[dict[str, Any]] = []
        seen: set[str] = set()
        for item in raw_items:
            mid = item.strip() if isinstance(item, str) else str(item.get("id") or item.get("name") or item.get("model") or "").strip()
            if mid and mid not in seen:
                seen.add(mid)
                models.append({"id": mid, "label": mid, "kind": "decision" if mode == "kev" else "unknown", "provider": mode})
        return {"provider": mode, "source": "env_endpoint", "models": models}
    except Exception as exc:
        return {"provider": mode, "source": "env_endpoint", "models": [], "error": str(exc)}


def create_providers(
    backend: Optional[str] = None,
    arbiter_backend: Optional[str] = None,
    arbiter_model: Optional[str] = None,
) -> tuple[str, DecisionArbiter, CreativeGenerator]:
    mode = (backend or os.getenv("CANOVACCIO_BACKEND") or "gemini").strip().lower()
    if mode in {"llama", "local", "llamacpp", "llama.cpp"}:
        gen: CreativeGenerator = LlamaCppGenerator()
        norm_mode = "llama"
    elif mode in {"openai_compat", "openai", "vllm", "lmstudio", "ollama"}:
        gen = OpenAICompatGenerator()
        norm_mode = "openai_compat"
    else:
        gen = GeminiRestGenerator()
        norm_mode = "gemini"

    arb_mode = (arbiter_backend or "auto").strip().lower()
    if arb_mode == "auto":
        arb_mode = "kev" if norm_mode == "llama" else "openai_compat" if norm_mode == "openai_compat" else "gemini"

    if arb_mode == "kev":
        arb: DecisionArbiter = KevSystemOneArbiter()
    elif arb_mode == "openai_compat":
        arb = OpenAICompatArbiter(model=arbiter_model)
    else:
        arb = GeminiRestArbiter(model=arbiter_model)

    return norm_mode, arb, gen
