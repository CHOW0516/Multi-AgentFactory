import json
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.core.config import settings
from app.llm import client, document_block, image_block, pricing
from app.llm.client import ContextTooLarge, LlmTruncated, call_ai, from_provider_reply, to_provider_messages
from app.llm.tokens import Limits, estimate_request_tokens, estimate_tokens, model_limits
from app.models import LlmCall


@pytest.fixture
def priced_ai(monkeypatch):
    monkeypatch.setattr(settings, "ai_model_orchestrator", "test-model")
    monkeypatch.setattr(settings, "ai_prices", json.dumps({"test-model": [1, 4, 0.5]}))
    pricing.prices.cache_clear()
    yield
    pricing.prices.cache_clear()


def tool_reply(arguments):
    return {
        "choices": [
            {
                "finish_reason": "tool_calls",
                "message": {
                    "tool_calls": [
                        {
                            "id": "call_1",
                            "type": "function",
                            "function": {"name": "get_order", "arguments": arguments},
                        }
                    ]
                },
            }
        ]
    }


@pytest.mark.parametrize("arguments", ['{"order":', "", None, "null", "[]", '"text"', "7", '{"x": NaN}'])
def test_malformed_tool_arguments_are_flagged(arguments):
    (block,) = from_provider_reply(tool_reply(arguments)).content
    assert block.input == {} and block.input_error


def test_empty_object_is_a_valid_tool_input():
    (block,) = from_provider_reply(tool_reply("{}")).content
    assert block.input == {} and block.input_error is None


def test_provider_extra_round_trip():
    reply = tool_reply('{"order": "SO-1"}')
    extra = {"extra_content": {"google": {"thought_signature": "synthetic-test-marker"}}}
    reply["choices"][0]["message"]["tool_calls"][0].update(extra)
    (block,) = from_provider_reply(reply).content
    (converted,) = to_provider_messages([{"role": "assistant", "content": [vars(block)]}], None)
    assert block.provider_extra == extra
    assert converted["tool_calls"][0] == reply["choices"][0]["message"]["tool_calls"][0]


@pytest.mark.parametrize(
    "usage",
    [
        None,
        {},
        {"prompt_tokens": 20},
        {"completion_tokens": 5},
        {"prompt_tokens": -1, "completion_tokens": 5},
    ],
)
async def test_missing_usage_is_charged_and_enforces_daily_limit(
    fake_ai, priced_ai, db_session, monkeypatch, usage
):
    fake_ai.add_response(text="answer")
    fake_ai.responses[0]["usage"] = usage
    monkeypatch.setattr(settings, "llm_daily_cost_limit_usd", 0.000001)
    result = await call_ai(
        "orchestrator", "orchestrator", [{"role": "user", "content": "Hello"}], max_tokens=100
    )
    row = await db_session.scalar(select(LlmCall))
    assert not result.usage.reported and not row.usage_reported
    assert row.tokens_in == result.usage.estimated_in == row.estimated_tokens_in > 0
    assert row.tokens_out == 100
    assert row.cost_usd > 0 and result.cost_usd > 0
    assert row.cached_tokens_in is None and row.reasoning_tokens_out is None
    with pytest.raises(client.DailyCostLimitReached):
        await call_ai("orchestrator", "orchestrator", [{"role": "user", "content": "Again"}])
    assert len(fake_ai.requests) == 1


async def test_usage_details_latency_and_chat_link_are_stored(fake_ai, priced_ai, db_session):
    fake_ai.add_response(text="answer", tokens_in=1000, tokens_out=200)
    fake_ai.responses[0]["usage"].update(
        {
            "prompt_tokens_details": {"cached_tokens": 400},
            "completion_tokens_details": {"reasoning_tokens": 150},
        }
    )
    entry_id = uuid4()
    result = await call_ai(
        "orchestrator", "summary", [{"role": "user", "content": "Hello"}], chat_entry_id=entry_id
    )
    row = await db_session.scalar(select(LlmCall))
    assert result.usage.cached_in == row.cached_tokens_in == 400
    assert result.usage.reasoning_out == row.reasoning_tokens_out == 150
    assert result.usage.reported and row.usage_reported
    assert row.chat_entry_id == entry_id and row.latency_ms >= 0
    assert row.estimated_tokens_in == result.usage.estimated_in > 0
    assert result.cost_usd == Decimal("0.0016")


@pytest.mark.parametrize("details", [None, {}, [], "invalid"])
async def test_absent_usage_details_remain_null(fake_ai, priced_ai, db_session, details):
    fake_ai.add_response(text="answer")
    fake_ai.responses[0]["usage"].update(
        {"prompt_tokens_details": details, "completion_tokens_details": details}
    )
    result = await call_ai("orchestrator", "orchestrator", [{"role": "user", "content": "Hello"}])
    row = await db_session.scalar(select(LlmCall))
    assert result.usage.reported and result.usage.cached_in is None and result.usage.reasoning_out is None
    assert row.cached_tokens_in is None and row.reasoning_tokens_out is None


async def test_explicit_zero_usage_details_are_preserved(fake_ai, priced_ai, db_session):
    fake_ai.add_response(text="answer")
    fake_ai.responses[0]["usage"].update(
        {"prompt_tokens_details": {"cached_tokens": 0}, "completion_tokens_details": {"reasoning_tokens": 0}}
    )
    result = await call_ai("orchestrator", "orchestrator", [{"role": "user", "content": "Hello"}])
    row = await db_session.scalar(select(LlmCall))
    assert result.usage.cached_in == row.cached_tokens_in == 0
    assert result.usage.reasoning_out == row.reasoning_tokens_out == 0


async def test_length_is_returned_for_chat_but_raised_for_structured_output(fake_ai, priced_ai):
    for schema in (None, {"type": "object"}):
        fake_ai.add_response(text='{"partial":', stop_reason="length")
        if schema:
            with pytest.raises(LlmTruncated):
                await call_ai(
                    "orchestrator",
                    "orchestrator",
                    [{"role": "user", "content": "Hello"}],
                    response_schema=schema,
                )
        else:
            result = await call_ai("orchestrator", "orchestrator", [{"role": "user", "content": "Hello"}])
            assert result.stop_reason == result.message.stop_reason == "length"


async def test_context_overflow_is_rejected_before_provider_or_recording(
    fake_ai, priced_ai, db_session, monkeypatch
):
    monkeypatch.setattr(settings, "ai_model_limits", '{"test-model": [100, 50]}')
    with pytest.raises(ContextTooLarge) as error:
        await call_ai("orchestrator", "orchestrator", [{"role": "user", "content": "x" * 300}], max_tokens=50)
    assert error.value.estimated > error.value.limit == 100
    assert fake_ai.requests == [] and await db_session.scalar(select(LlmCall)) is None


@pytest.mark.parametrize("attachment", [document_block, lambda data: image_block(data, "image/png")])
async def test_large_attachment_does_not_count_base64_as_text(fake_ai, priced_ai, monkeypatch, attachment):
    monkeypatch.setattr(settings, "ai_model_limits", '{"test-model": [1048576, 65536]}')
    fake_ai.add_response(text="Read the attachment.")
    messages = [{"role": "user", "content": [attachment(b"x" * (5 * 1024 * 1024))]}]
    result = await call_ai("orchestrator", "extraction", messages)
    assert result.text == "Read the attachment." and len(fake_ai.requests) == 1
    assert 0 < result.usage.estimated_in < 100000
    assert len(fake_ai.requests[0]["messages"][0]["content"][0]["image_url"]["url"]) > 6000000
    # The attachment allowance must not hide actual oversized text in the same request.
    messages[0]["content"].append({"type": "text", "text": "x" * (3 * 1048576)})
    with pytest.raises(ContextTooLarge):
        await call_ai("orchestrator", "extraction", messages)
    assert len(fake_ai.requests) == 1


async def test_output_is_capped_and_tool_choice_is_forwarded(fake_ai, priced_ai, monkeypatch):
    monkeypatch.setattr(settings, "ai_model_limits", '{"test-model": [1000, 50]}')
    fake_ai.add_response(text="answer")
    await call_ai(
        "orchestrator",
        "orchestrator",
        [{"role": "user", "content": "Hello"}],
        max_tokens=200,
        tool_choice="none",
    )
    assert fake_ai.requests[0]["max_tokens"] == 50 and fake_ai.requests[0]["tool_choice"] == "none"


@pytest.mark.parametrize("limits", ["{}", "not json", '{"m": [0, 4]}', '{"m": [3]}', '{"m": null}'])
def test_unknown_or_invalid_limits_use_conservative_default(monkeypatch, limits):
    monkeypatch.setattr(settings, "ai_model_limits", limits)
    assert model_limits("m") == Limits(128000, 8192)


def test_estimates_are_script_aware_and_include_tools_and_overhead():
    assert estimate_tokens("中" * 100) >= 200
    assert estimate_tokens("中" * 100) > estimate_tokens("a" * 100)
    assert estimate_tokens("Sila semak pesanan.") > 0
    request = {"messages": [{"role": "user", "content": "Hello"}]}
    plain = estimate_request_tokens(request)
    request["tools"] = [{"name": "get_order", "description": "x" * 300}]
    assert estimate_request_tokens(request) > plain > estimate_tokens("Hello")
