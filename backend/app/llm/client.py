"""One wrapper for every AI call: model choice per agent, cost logging, and the daily cost limit.

The provider is any OpenAI-compatible endpoint (Grafilab by default), set with AI_BASE_URL and AI_API_KEY.
Each agent can use its own model: AI_MODEL_<AGENT> in .env, falling back to AI_MODEL.

Usage:
    result = await call_ai("order", "extraction", messages=[...], response_schema=MY_JSON_SCHEMA)
    result.text, result.data (parsed JSON when response_schema is given), result.message (normalised reply)

Callers write messages in one simple block format, and this module converts it to the provider's format:
- content is a string, or a list of blocks: {"type": "text"}, `image_block(...)`, `document_block(...)`,
  {"type": "tool_use", id, name, input} (assistant) and {"type": "tool_result", tool_use_id, content} (user).
- tools are {"name", "description", "input_schema"}.
- result.message.content is a list of blocks with .type "text" (.text) or "tool_use" (.id, .name, .input).
"""

import asyncio
import base64
import json
import logging
import re
import uuid
from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, time
from decimal import Decimal
from time import perf_counter
from types import SimpleNamespace
from typing import Any, Literal
from zoneinfo import ZoneInfo

import httpx
from sqlalchemy import func, select

from app.core.config import settings
from app.core.db import session_scope
from app.llm.pricing import cost_usd, prices
from app.llm.tokens import estimate_request_tokens, model_limits
from app.llm.usage import add_usage, current_chat_entry
from app.models import AppSetting, LlmCall

logger = logging.getLogger(__name__)

Agent = Literal["orchestrator", "order", "planning", "material", "quality", "maintenance", "monitoring"]
Purpose = Literal["orchestrator", "extraction", "drawing", "explain", "huddle", "reply", "summary", "translate"]
# Purposes that keep working after the daily limit is reached (core order flow).
CRITICAL_PURPOSES: set[str] = {"extraction"}
REQUEST_TIMEOUT_SECONDS = 180
# A streamed reply is cut here, whatever the provider keeps sending. Far above any real max_tokens.
MAX_STREAM_CHARS = 100_000

# Control characters PostgreSQL or a screen cannot show, and characters that people cannot see but a model
# still reads (Unicode tags, zero-width space, text direction overrides): a place to hide instructions.
_HIDDEN = re.compile("[\x00-\x08\x0e-\x1f\x7f\u200b\u2060\ufeff\u202a-\u202e\u2066-\u2069\U000e0000-\U000e007f]")


def visible_text(value: Any) -> Any:
    """The value with hidden and unstorable characters removed from every string in it."""
    if isinstance(value, str):
        # Joins the two halves of an emoji split over stream chunks and drops a half on its own.
        joined = value.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "ignore")
        return _HIDDEN.sub("", joined)
    if isinstance(value, list):
        return [visible_text(item) for item in value]
    if isinstance(value, dict):
        return {visible_text(key): visible_text(item) for key, item in value.items()}
    return value


class DailyCostLimitReached(RuntimeError):
    pass


class LlmRefused(RuntimeError):
    pass


class LlmUnavailable(RuntimeError):
    """The provider could not be reached or returned an error."""

    def __init__(self, message: str, retryable: bool = True):
        super().__init__(message)
        self.retryable = retryable  # False for 4xx errors (bad request, auth), which repeat on retry


class LlmTruncated(RuntimeError):
    """The reply hit max_tokens, so structured output is incomplete. Retrying gives the same result."""


class ContextTooLarge(RuntimeError):
    """The estimated request plus output budget exceeds the context; no request was sent."""

    def __init__(self, estimated: int, limit: int):
        super().__init__(f"AI context needs approximately {estimated} tokens; model limit is {limit}")
        self.estimated = estimated
        self.limit = limit


@dataclass
class Usage:
    tokens_in: int
    tokens_out: int
    cached_in: int | None
    reasoning_out: int | None
    reported: bool
    estimated_in: int


@dataclass
class AiResult:
    message: Any
    text: str
    data: Any | None
    tokens_in: int
    tokens_out: int
    cost_usd: Decimal
    usage: Usage
    stop_reason: str | None


def model_for(agent: Agent) -> str:
    """The agent's own model from AI_MODEL_<AGENT>, or AI_MODEL when that is empty."""
    return getattr(settings, f"ai_model_{agent}", "") or settings.ai_model


def document_block(pdf_bytes: bytes) -> dict:
    return {"type": "document", "media_type": "application/pdf", "data": base64.b64encode(pdf_bytes).decode()}


def image_block(image_bytes: bytes, media_type: str) -> dict:
    return {"type": "image", "media_type": media_type, "data": base64.b64encode(image_bytes).decode()}


# ---------------------------------------------------------------- format conversion
def _content_part(block: dict) -> dict:
    if block["type"] == "text":
        return {"type": "text", "text": visible_text(block["text"])}
    data_url = f"data:{block['media_type']};base64,{block['data']}"
    # Grafilab rejects "file" parts but reads PDFs sent as an image_url data URL (checked 2026-11-25).
    if block["type"] in ("image", "document"):
        return {"type": "image_url", "image_url": {"url": data_url}}
    raise ValueError(f"Unsupported content block: {block['type']}")


def to_provider_messages(messages: list[dict], system: str | None) -> list[dict]:
    converted: list[dict] = [{"role": "system", "content": system}] if system else []
    for message in messages:
        content = message["content"]
        if isinstance(content, str):
            converted.append({"role": message["role"], "content": visible_text(content)})
            continue
        tool_calls = [
            {
                **block.get("provider_extra", {}),
                "id": block["id"],
                "type": "function",
                "function": {"name": block["name"], "arguments": json.dumps(block["input"])},
            }
            for block in content
            if block["type"] == "tool_use"
        ]
        tool_results = [block for block in content if block["type"] == "tool_result"]
        parts = [
            _content_part(block) for block in content if block["type"] not in ("tool_use", "tool_result")
        ]
        if message["role"] == "assistant":
            text = "".join(part["text"] for part in parts if part["type"] == "text")
            entry: dict[str, Any] = {"role": "assistant", "content": text or None}
            if tool_calls:
                entry["tool_calls"] = tool_calls
            converted.append(entry)
            continue
        for result in tool_results:
            converted.append(
                {"role": "tool", "tool_call_id": result["tool_use_id"], "content": visible_text(result["content"])}
            )
        if parts:
            converted.append({"role": "user", "content": parts})
    return converted


def to_provider_tools(tools: list[dict]) -> list[dict]:
    return [
        {
            "type": "function",
            "function": {
                "name": tool["name"],
                "description": tool.get("description", ""),
                "parameters": tool["input_schema"],
            },
        }
        for tool in tools
    ]


def _reject_json_constant(value: str):
    raise ValueError("Non-finite JSON number")


def from_provider_reply(reply: dict) -> SimpleNamespace:
    choice = reply["choices"][0]
    message = choice.get("message") or {}
    blocks = []
    if message.get("content"):
        blocks.append(SimpleNamespace(type="text", text=visible_text(message["content"])))
    for call in message.get("tool_calls") or []:
        arguments = call["function"].get("arguments")
        input_error = None
        try:
            parsed = (
                json.loads(arguments, parse_constant=_reject_json_constant)
                if isinstance(arguments, str)
                else arguments
            )
            if not isinstance(parsed, dict):
                raise ValueError("Tool arguments must be a JSON object")
        except (ValueError, TypeError):
            parsed = {}
            input_error = "Tool arguments must be a valid JSON object"
        blocks.append(
            SimpleNamespace(
                type="tool_use",
                id=call["id"],
                name=visible_text(call["function"]["name"]),
                input=visible_text(parsed),
                input_error=input_error,
                provider_extra={
                    key: value for key, value in call.items() if key not in ("id", "type", "function")
                },
            )
        )
    return SimpleNamespace(
        content=blocks,
        stop_reason=choice.get("finish_reason"),
        usage=reply["usage"] if isinstance(reply.get("usage"), dict) else {},
    )


def parse_json_text(text: str) -> Any:
    """Models sometimes wrap JSON in ```json fences even when asked for JSON only."""
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = cleaned.split("\n", 1)[1] if "\n" in cleaned else ""
        cleaned = cleaned.rsplit("```", 1)[0]
    return json.loads(cleaned, parse_constant=_reject_json_constant)


# ---------------------------------------------------------------- provider call
_REAL_ASYNC_CLIENT = httpx.AsyncClient
_SHARED_HTTP_CLIENT: httpx.AsyncClient | None = None
_SHARED_HTTP_LOOP: asyncio.AbstractEventLoop | None = None


@asynccontextmanager
async def _http_client():
    """Reuse a keep-alive AsyncClient across LLM rounds to avoid repeated TLS handshakes on low-CPU hosts."""
    global _SHARED_HTTP_CLIENT, _SHARED_HTTP_LOOP
    if httpx.AsyncClient is not _REAL_ASYNC_CLIENT:
        async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT_SECONDS) as client:
            yield client
        return
    loop = asyncio.get_running_loop()
    if _SHARED_HTTP_CLIENT is None or _SHARED_HTTP_CLIENT.is_closed or _SHARED_HTTP_LOOP is not loop:
        _SHARED_HTTP_CLIENT = httpx.AsyncClient(
            timeout=REQUEST_TIMEOUT_SECONDS,
            limits=httpx.Limits(max_connections=10, max_keepalive_connections=5),
        )
        _SHARED_HTTP_LOOP = loop
    yield _SHARED_HTTP_CLIENT


async def close_http_client() -> None:
    global _SHARED_HTTP_CLIENT, _SHARED_HTTP_LOOP
    client = _SHARED_HTTP_CLIENT
    _SHARED_HTTP_CLIENT = None
    _SHARED_HTTP_LOOP = None
    if client is not None and not client.is_closed:
        await client.aclose()


async def post_chat_completion(request: dict) -> dict:
    """POST /chat/completions. Tests replace this function."""
    headers = {"Authorization": f"Bearer {settings.ai_api_key}"} if settings.ai_api_key else {}
    url = settings.ai_base_url.rstrip("/") + "/chat/completions"
    try:
        async with _http_client() as client:
            response = await client.post(url, json=request, headers=headers)
    except httpx.HTTPError as error:
        raise LlmUnavailable(f"AI provider not reachable: {error}") from error
    if response.status_code >= 400:
        retryable = response.status_code in (408, 409, 429) or response.status_code >= 500
        raise LlmUnavailable(
            f"AI provider returned {response.status_code}: {response.text[:300]}", retryable=retryable
        )
    try:
        return response.json()
    except ValueError as error:
        raise LlmUnavailable("AI provider returned an invalid JSON response") from error


_DEFAULT_POST_CHAT_COMPLETION = post_chat_completion


async def post_chat_completion_stream(
    request: dict,
    on_token: Callable[[str], Awaitable[None]],
) -> dict:
    """POST /chat/completions with SSE streaming, emitting text deltas via on_token."""
    headers = {"Authorization": f"Bearer {settings.ai_api_key}"} if settings.ai_api_key else {}
    url = settings.ai_base_url.rstrip("/") + "/chat/completions"
    stream_req = {**request, "stream": True, "stream_options": {"include_usage": True}}
    text_parts: list[str] = []
    tool_calls_acc: dict[int, dict[str, Any]] = {}
    finish_reason: str | None = None
    finished = False
    received = 0
    usage: dict[str, Any] = {}
    try:
        async with _http_client() as client:
            async with client.stream("POST", url, json=stream_req, headers=headers) as response:
                if response.status_code >= 400:
                    body = (await response.aread()).decode("utf-8", errors="replace")
                    if response.status_code in (400, 422):
                        # Provider rejected stream/stream_options: fall back cleanly to non-streaming call.
                        return await post_chat_completion(request)
                    retryable = response.status_code in (408, 409, 429) or response.status_code >= 500
                    raise LlmUnavailable(
                        f"AI provider returned {response.status_code}: {body[:300]}", retryable=retryable
                    )
                async for line in response.aiter_lines():
                    if not line or not line.startswith("data:"):
                        continue
                    payload = line[5:].strip()
                    if payload == "[DONE]":
                        finished = True
                        break
                    try:
                        chunk = json.loads(payload)
                    except json.JSONDecodeError:
                        continue
                    if isinstance(chunk.get("usage"), dict):
                        usage = chunk["usage"]
                    choices = chunk.get("choices") or []
                    if not choices:
                        continue
                    choice = choices[0]
                    if choice.get("finish_reason"):
                        finish_reason = choice["finish_reason"]
                    delta = choice.get("delta") or {}
                    content_piece = delta.get("content")
                    if isinstance(content_piece, str) and content_piece:
                        text_parts.append(content_piece)
                        received += len(content_piece)
                        if not tool_calls_acc:
                            await on_token(content_piece)
                    for tc in delta.get("tool_calls") or []:
                        idx = tc.get("index", 0)
                        acc = tool_calls_acc.setdefault(
                            idx,
                            {"id": "", "type": "function", "function": {"name": "", "arguments": ""}},
                        )
                        if tc.get("id"):
                            acc["id"] = tc["id"]
                        fn = tc.get("function") or {}
                        if fn.get("name"):
                            acc["function"]["name"] += fn["name"]
                        if fn.get("arguments"):
                            acc["function"]["arguments"] += fn["arguments"]
                            received += len(fn["arguments"])
                        for extra_key, extra_val in tc.items():
                            if extra_key not in ("index", "id", "type", "function"):
                                acc[extra_key] = extra_val
                    if received > MAX_STREAM_CHARS:
                        finish_reason = "length"
                        break
    except httpx.HTTPError as error:
        raise LlmUnavailable(f"AI provider not reachable: {error}") from error
    except (AttributeError, IndexError, KeyError, TypeError) as error:
        raise LlmUnavailable("AI provider returned a malformed stream") from error
    if finish_reason is None and not finished:
        # Half an answer must not look like a whole one, and half a tool call must not run.
        raise LlmUnavailable("AI provider ended the reply early")

    message: dict[str, Any] = {"role": "assistant", "content": "".join(text_parts) or None}
    if tool_calls_acc:
        message["tool_calls"] = [tool_calls_acc[i] for i in sorted(tool_calls_acc)]
    return {
        "choices": [{"message": message, "finish_reason": finish_reason}],
        "usage": usage,
    }


# ---------------------------------------------------------------- cost limit
async def daily_limit_usd() -> Decimal:
    async with session_scope() as session:
        override = await session.scalar(
            select(AppSetting.value).where(AppSetting.key == "llm_daily_cost_limit_usd")
        )
    return Decimal(override) if override is not None else Decimal(str(settings.llm_daily_cost_limit_usd))


async def spent_today_usd(purposes: set[str] | None = None) -> Decimal:
    """Spend since midnight in the factory's time zone (not UTC), optionally for some purposes only."""
    zone = ZoneInfo(settings.app_timezone)
    start_of_day = datetime.combine(datetime.now(zone).date(), time.min, tzinfo=zone)
    query = select(func.coalesce(func.sum(LlmCall.cost_usd), 0)).where(LlmCall.created_at >= start_of_day)
    if purposes:
        query = query.where(LlmCall.purpose.in_(purposes))
    async with session_scope() as session:
        total = await session.scalar(query)
    return Decimal(total)


async def check_daily_limit(purpose: Purpose) -> None:
    zone = ZoneInfo(settings.app_timezone)
    start_of_day = datetime.combine(datetime.now(zone).date(), time.min, tzinfo=zone)
    if purpose in CRITICAL_PURPOSES:
        # PO reading keeps working after the general limit, but has its own cap so a flood of
        # emails cannot spend without limit.
        if await spent_today_usd(CRITICAL_PURPOSES) >= Decimal(
            str(settings.llm_extraction_daily_cost_limit_usd)
        ):
            raise DailyCostLimitReached(
                "AI daily cost limit for PO reading reached; new POs wait until tomorrow"
            )
        return
    # Single session checkout for both spend and override (avoids 2 WAN round-trips per LLM round).
    async with session_scope() as session:
        total = await session.scalar(
            select(func.coalesce(func.sum(LlmCall.cost_usd), 0)).where(LlmCall.created_at >= start_of_day)
        )
        override = await session.scalar(
            select(AppSetting.value).where(AppSetting.key == "llm_daily_cost_limit_usd")
        )
    limit = Decimal(override) if override is not None else Decimal(str(settings.llm_daily_cost_limit_usd))
    if Decimal(total) >= limit:
        raise DailyCostLimitReached(
            f"AI daily cost limit reached; '{purpose}' calls are paused until tomorrow"
        )


async def record_call(
    purpose: str,
    model: str,
    order_id: uuid.UUID | None,
    tokens_in: int,
    tokens_out: int,
    stop_reason: str | None,
    cached_tokens_in: int | None = None,
    *,
    reasoning_tokens_out: int | None = None,
    estimated_tokens_in: int | None = None,
    usage_reported: bool = True,
    chat_entry_id: uuid.UUID | None = None,
    latency_ms: int | None = None,
) -> Decimal:
    call_cost = cost_usd(model, tokens_in, tokens_out, (cached_tokens_in or 0) if usage_reported else 0)
    async with session_scope() as session:
        session.add(
            LlmCall(
                purpose=purpose,
                model=model,
                order_id=order_id,
                tokens_in=tokens_in,
                tokens_out=tokens_out,
                cost_usd=call_cost,
                stop_reason=stop_reason,
                cached_tokens_in=cached_tokens_in,
                reasoning_tokens_out=reasoning_tokens_out,
                estimated_tokens_in=estimated_tokens_in,
                usage_reported=usage_reported,
                chat_entry_id=chat_entry_id,
                latency_ms=latency_ms,
            )
        )
    add_usage(tokens_in, tokens_out, call_cost)
    return call_cost


async def call_ai(
    agent: Agent,
    purpose: Purpose,
    messages: list[dict],
    system: str | None = None,
    tools: list[dict] | None = None,
    response_schema: dict | None = None,
    order_id: uuid.UUID | None = None,
    max_tokens: int | None = None,
    tool_choice: Literal["auto", "none"] | None = None,
    chat_entry_id: uuid.UUID | None = None,
    on_token: Callable[[str], Awaitable[None]] | None = None,
) -> AiResult:
    """Call the agent's model once. Raises DailyCostLimitReached, LlmRefused or LlmUnavailable."""
    await check_daily_limit(purpose)
    model = model_for(agent)
    if model not in prices():
        # A model without a price would count as free and slip past the daily cost limit.
        raise LlmUnavailable(f"No price for AI model '{model}'; add it to AI_PRICES", retryable=False)
    limits = model_limits(model)
    output_budget = min(max_tokens if max_tokens is not None else settings.llm_max_tokens, limits.max_output)
    if output_budget <= 0:
        raise ValueError("max_tokens must be positive")
    request: dict[str, Any] = {
        "model": model,
        "max_tokens": output_budget,
        "messages": to_provider_messages(messages, system),
    }
    if tools:
        request["tools"] = to_provider_tools(tools)
    if tool_choice is not None:
        request["tool_choice"] = tool_choice
    if response_schema:
        request["response_format"] = {
            "type": "json_schema",
            "json_schema": {"name": "result", "schema": response_schema},
        }

    estimated_in = estimate_request_tokens(request)
    if estimated_in + output_budget > limits.context:
        raise ContextTooLarge(estimated_in + output_budget, limits.context)
    started = perf_counter()
    use_stream = (
        on_token is not None
        and response_schema is None
        and post_chat_completion is _DEFAULT_POST_CHAT_COMPLETION
    )
    if use_stream:
        raw_reply = await post_chat_completion_stream(request, on_token)
    else:
        raw_reply = await post_chat_completion(request)
    latency_ms = round((perf_counter() - started) * 1000)
    try:
        reply = from_provider_reply(raw_reply)
        if any(block.type == "text" and not isinstance(block.text, str) for block in reply.content):
            raise ValueError("Expected text content")
    except (AttributeError, IndexError, KeyError, TypeError, ValueError) as error:
        raise LlmUnavailable("AI provider returned a malformed completion") from error
    tokens_in = reply.usage.get("prompt_tokens")
    tokens_out = reply.usage.get("completion_tokens")
    reported = all(type(value) is int and value >= 0 for value in (tokens_in, tokens_out))
    if not reported:
        # The output may include hidden reasoning; reserve the whole output budget when usage is absent.
        tokens_in, tokens_out = estimated_in, output_budget
    prompt_details = reply.usage.get("prompt_tokens_details")
    completion_details = reply.usage.get("completion_tokens_details")
    cached_in = prompt_details.get("cached_tokens") if isinstance(prompt_details, dict) else None
    reasoning_out = (
        completion_details.get("reasoning_tokens") if isinstance(completion_details, dict) else None
    )
    usage = Usage(
        tokens_in,
        tokens_out,
        cached_in if type(cached_in) is int and 0 <= cached_in <= tokens_in else None,
        reasoning_out if type(reasoning_out) is int and 0 <= reasoning_out <= tokens_out else None,
        reported,
        estimated_in,
    )
    call_cost = await record_call(
        purpose,
        model,
        order_id,
        tokens_in,
        tokens_out,
        reply.stop_reason,
        usage.cached_in,
        reasoning_tokens_out=usage.reasoning_out,
        estimated_tokens_in=estimated_in,
        usage_reported=reported,
        chat_entry_id=chat_entry_id if chat_entry_id is not None else current_chat_entry.get(),
        latency_ms=latency_ms,
    )

    if reply.stop_reason == "content_filter":
        raise LlmRefused(f"The AI declined the {purpose} request")

    text = "".join(block.text for block in reply.content if block.type == "text")
    if response_schema and reply.stop_reason == "length":
        raise LlmTruncated(f"The {purpose} reply was cut off at {request['max_tokens']} tokens")
    try:
        # Cleaned again: JSON can carry the same characters as \u escapes.
        data = visible_text(parse_json_text(text)) if response_schema and (text or not reply.content) else None
    except ValueError as error:
        raise LlmUnavailable("AI provider returned invalid structured output") from error
    return AiResult(reply, text, data, tokens_in, tokens_out, call_cost, usage, reply.stop_reason)
