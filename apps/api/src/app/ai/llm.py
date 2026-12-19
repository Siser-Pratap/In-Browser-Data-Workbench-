"""The model seam: a self-hosted, OpenAI-compatible model server.

Everything provider-specific lives here: the HTTP client, request building,
usage accounting, and the mapping from failures to the error events the SSE
contract defines. `service.py` and `chat_service.py` deal in plain dicts and
the small response objects below, so changing the model server means changing
this file and nothing else.

No third-party AI service is called. `LLM_BASE_URL` points at a model server
you run yourself — Ollama (`http://ollama:11434/v1`), llama.cpp's `llama-server`
or vLLM all speak the same `/chat/completions` protocol.

The conversation is kept in a provider-neutral shape (`{"role", "parts"}`, with
text, `function_call` and `function_response` parts) and translated to the
OpenAI message format on each request. Two rules follow from the browser
executing our tools:

**The server never runs a tool.** A tool call is returned to the agent loop,
which forwards it to the browser; nothing here executes one.

**Tool calls are only surfaced once complete.** A streamed call arrives as
fragments of JSON; it is assembled here and handed over whole at the end of the
stream, so the loop never sees half an argument object.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Any

import httpx

ROLE_USER = "user"
ROLE_MODEL = "model"


# -- request config ----------------------------------------------------------


@dataclass
class GenerationConfig:
    system_instruction: str
    max_output_tokens: int
    output_schema: dict[str, Any] | None = None
    tools: list[dict[str, Any]] | None = None
    force_no_tools: bool = False


def generation_config(
    *,
    system_instruction: str,
    max_output_tokens: int,
    output_schema: dict[str, Any] | None = None,
    tools: list[dict[str, Any]] | None = None,
    force_no_tools: bool = False,
) -> GenerationConfig:
    """Build one request config.

    `output_schema` and `tools` are mutually exclusive in practice: a response
    constrained to a JSON schema has no room to emit a function call.
    """
    return GenerationConfig(
        system_instruction=system_instruction,
        max_output_tokens=max_output_tokens,
        output_schema=output_schema,
        tools=None if output_schema is not None else tools,
        force_no_tools=force_no_tools,
    )


# -- responses ---------------------------------------------------------------


@dataclass
class FunctionCall:
    id: str
    name: str
    args: dict[str, Any]


@dataclass
class Part:
    text: str | None = None
    function_call: FunctionCall | None = None


@dataclass
class Response:
    parts: list[Part] = field(default_factory=list)
    usage: dict[str, int] = field(
        default_factory=lambda: {"input_tokens": 0, "output_tokens": 0}
    )


def usage_of(response: Response) -> dict[str, int]:
    return dict(response.usage)


def text_of(response: Response) -> str:
    return "".join(part.text or "" for part in response.parts if part.text)


def function_calls_of(response: Response) -> list[dict[str, Any]]:
    """Every function call in a response, as `{id, name, input}`."""
    return [
        {"id": part.function_call.id, "name": part.function_call.name,
         "input": dict(part.function_call.args)}
        for part in response.parts
        if part.function_call is not None
    ]


def model_parts(response: Response) -> dict[str, Any]:
    """The assistant turn, kept for the next request: text and calls both."""
    parts: list[dict[str, Any]] = []
    for part in response.parts:
        if part.function_call is not None:
            call = part.function_call
            parts.append(
                {"function_call": {"id": call.id, "name": call.name, "args": dict(call.args)}}
            )
        elif part.text:
            parts.append({"text": part.text})
    return {"role": ROLE_MODEL, "parts": parts}


# -- conversation building ---------------------------------------------------


def user_text(text: str) -> dict[str, Any]:
    return {"role": ROLE_USER, "parts": [{"text": text}]}


def model_text(text: str) -> dict[str, Any]:
    return {"role": ROLE_MODEL, "parts": [{"text": text}]}


def function_response_part(call_id: str, name: str, payload: Any) -> dict[str, Any]:
    """One tool result. Non-dict payloads are wrapped so the shape is uniform."""
    response = payload if isinstance(payload, dict) else {"result": payload}
    return {"function_response": {"id": call_id, "name": name, "response": response}}


def to_openai_messages(system: str, contents: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Translate the neutral conversation into OpenAI chat messages."""
    messages: list[dict[str, Any]] = [{"role": "system", "content": system}]
    for turn in contents:
        parts = turn.get("parts", [])
        if turn.get("role") == ROLE_MODEL:
            text = "".join(p.get("text", "") for p in parts if "text" in p)
            calls = [
                {
                    "id": p["function_call"]["id"],
                    "type": "function",
                    "function": {
                        "name": p["function_call"]["name"],
                        "arguments": json.dumps(p["function_call"].get("args") or {}),
                    },
                }
                for p in parts
                if "function_call" in p
            ]
            message: dict[str, Any] = {"role": "assistant", "content": text}
            if calls:
                message["tool_calls"] = calls
            messages.append(message)
            continue
        # A user turn may carry tool results, typed text, or both.
        for p in parts:
            if "function_response" in p:
                result = p["function_response"]
                messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": result["id"],
                        "name": result["name"],
                        "content": json.dumps(result["response"], default=str),
                    }
                )
        text = "".join(p.get("text", "") for p in parts if "text" in p)
        if text:
            messages.append({"role": "user", "content": text})
    return messages


def request_body(
    model: str, contents: list[dict[str, Any]], config: GenerationConfig, stream: bool
) -> dict[str, Any]:
    body: dict[str, Any] = {
        "model": model,
        "messages": to_openai_messages(config.system_instruction, contents),
        "max_tokens": config.max_output_tokens,
        "stream": stream,
    }
    if stream:
        body["stream_options"] = {"include_usage": True}
    if config.output_schema is not None:
        body["response_format"] = {
            "type": "json_schema",
            "json_schema": {"name": "output", "schema": config.output_schema},
        }
    elif config.tools:
        body["tools"] = [
            {
                "type": "function",
                "function": {
                    "name": tool["name"],
                    "description": tool.get("description", ""),
                    "parameters": tool.get("input_schema") or {"type": "object"},
                },
            }
            for tool in config.tools
        ]
        if config.force_no_tools:
            body["tool_choice"] = "none"
    return body


def _usage(raw: dict[str, Any] | None) -> dict[str, int]:
    raw = raw or {}
    return {
        "input_tokens": int(raw.get("prompt_tokens") or 0),
        "output_tokens": int(raw.get("completion_tokens") or 0),
    }


def _args(raw: str | None) -> dict[str, Any]:
    try:
        value = json.loads(raw or "{}")
    except json.JSONDecodeError:
        return {}
    return value if isinstance(value, dict) else {}


def response_from_message(message: dict[str, Any], usage: dict[str, Any] | None) -> Response:
    parts: list[Part] = []
    if message.get("content"):
        parts.append(Part(text=message["content"]))
    for index, call in enumerate(message.get("tool_calls") or []):
        fn = call.get("function") or {}
        parts.append(
            Part(
                function_call=FunctionCall(
                    id=call.get("id") or f"call_{index}",
                    name=fn.get("name") or "",
                    args=_args(fn.get("arguments")),
                )
            )
        )
    return Response(parts=parts, usage=_usage(usage))


# -- client ------------------------------------------------------------------


class APIError(Exception):
    """A failed call to the model server; `code` is the HTTP status, if any."""

    def __init__(self, message: str, code: int | None = None) -> None:
        super().__init__(message)
        self.code = code


class _Models:
    def __init__(self, client: LocalModelClient) -> None:
        self._client = client

    async def generate_content(
        self, *, model: str, contents: list[dict[str, Any]], config: GenerationConfig
    ) -> Response:
        data = await self._client.post(request_body(model, contents, config, stream=False))
        choice = (data.get("choices") or [{}])[0]
        return response_from_message(choice.get("message") or {}, data.get("usage"))

    async def generate_content_stream(
        self, *, model: str, contents: list[dict[str, Any]], config: GenerationConfig
    ) -> AsyncIterator[Response]:
        return self._client.stream(request_body(model, contents, config, stream=True))


class LocalModelClient:
    """A minimal async client for `/chat/completions` on a self-hosted server."""

    def __init__(
        self,
        base_url: str,
        api_key: str = "",
        timeout: float = 120.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}
        self.timeout = timeout
        self.transport = transport
        self.aio = SimpleNamespace(models=_Models(self))

    @property
    def url(self) -> str:
        return f"{self.base_url}/chat/completions"

    async def post(self, body: dict[str, Any]) -> dict[str, Any]:
        try:
            async with httpx.AsyncClient(timeout=self.timeout, transport=self.transport) as http:
                resp = await http.post(self.url, json=body, headers=self.headers)
        except httpx.HTTPError as e:
            raise APIError(f"model server unreachable: {e}") from e
        if resp.status_code >= 400:
            raise APIError(resp.text[:500], resp.status_code)
        return resp.json()

    async def stream(self, body: dict[str, Any]) -> AsyncIterator[Response]:
        calls: dict[int, dict[str, str]] = {}
        usage: dict[str, Any] | None = None
        try:
            async with httpx.AsyncClient(timeout=self.timeout, transport=self.transport) as http:
                async with http.stream(
                    "POST", self.url, json=body, headers=self.headers
                ) as resp:
                    if resp.status_code >= 400:
                        detail = (await resp.aread()).decode(errors="replace")[:500]
                        raise APIError(detail, resp.status_code)
                    async for line in resp.aiter_lines():
                        if not line.startswith("data:"):
                            continue
                        payload = line[5:].strip()
                        if payload == "[DONE]":
                            break
                        chunk = json.loads(payload)
                        usage = chunk.get("usage") or usage
                        for choice in chunk.get("choices") or []:
                            delta = choice.get("delta") or {}
                            if delta.get("content"):
                                yield Response(parts=[Part(text=delta["content"])])
                            for fragment in delta.get("tool_calls") or []:
                                slot = calls.setdefault(
                                    fragment.get("index", len(calls)),
                                    {"id": "", "name": "", "arguments": ""},
                                )
                                fn = fragment.get("function") or {}
                                slot["id"] = fragment.get("id") or slot["id"]
                                slot["name"] += fn.get("name") or ""
                                slot["arguments"] += fn.get("arguments") or ""
        except httpx.HTTPError as e:
            raise APIError(f"model server unreachable: {e}") from e

        final = response_from_message(
            {
                "tool_calls": [
                    {"id": c["id"], "function": {"name": c["name"], "arguments": c["arguments"]}}
                    for _, c in sorted(calls.items())
                ]
            },
            usage,
        )
        yield final


def build_client(base_url: str, api_key: str = "") -> LocalModelClient:
    """A client for the configured server.

    Constructed even when no URL is set so the services can be instantiated at
    import time; every endpoint checks `settings.ai_unconfigured_reason` first,
    so a missing URL surfaces as a 503 rather than a crash.
    """
    return LocalModelClient(base_url or "http://unset.invalid/v1", api_key)


# -- errors ------------------------------------------------------------------


def error_event(exc: Exception) -> dict[str, str]:
    """Map a model-server failure onto the SSE `error` event clients understand."""
    status = getattr(exc, "code", None)
    if status in (401, 403):
        return _error(
            "not_configured", "The model server rejected the request (check LLM_API_KEY)."
        )
    if status == 429:
        return _error("upstream_rate_limited", "The model server is busy; try again shortly.")
    if status == 404:
        return _error(
            "model_not_found",
            "The configured model was not found on the model server. Pull it first "
            "(for Ollama: `ollama pull <AI_MODEL>`).",
        )
    if status is None:
        return _error("upstream_error", "The model server is not reachable.")
    if status == 400:
        return _error("upstream_error", "The model server rejected the request.")
    return _error("upstream_error", "The model server failed to respond.")


def _error(code: str, message: str) -> dict[str, str]:
    return {"type": "error", "code": code, "message": message}
