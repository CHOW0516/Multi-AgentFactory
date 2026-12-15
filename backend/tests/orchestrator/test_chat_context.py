"""Tests for chat context budgeting, CAS compaction, tool hardening, and loop invariants.

Covers Gemini items 2-3 & 5 from docs/plans/ai-harness-handoff.md:
- Property-style no-orphan-tool-messages invariant
- Budget selection including English, Chinese (zh-Hans), and Bahasa Melayu (ms)
- CAS race on maybe_compact
- Failed summary keeps old state; idempotency; transcript-only input
- Legacy mode equals pre-0012 behaviour vs stable system prefix & tagged server context
- Tool schema validation (W11), whole-item caps with truncated/total/next (W6),
  input_error refusal (W1), length truncation notice (W4), final round without fake user message (W7),
  read cache / draft invalidation / concurrent reads / duplicate loop stop (W12), provider_extra (W13)
"""

from __future__ import annotations

import asyncio
import json
import random
import uuid
from decimal import Decimal
from types import SimpleNamespace

from sqlalchemy import func, select, update

from app.api import chat, chat_context
from app.core.config import settings
from app.core.permissions import load_capabilities
from app.llm.client import AiResult, ContextTooLarge, LlmUnavailable, Usage
from app.models import AuditLog, ChatEntry, ChatThread, Customer, Machine, Material, Order, Part, SimLine
from app.orchestrator.chat_threads import private_thread
from app.schemas.api import ChatRequest
from tests.foundation.test_sim_lines import DESIGN


# ------------------------------------------------------------------ property-style orphan invariant
def _assert_no_orphan_tool_messages(messages: list[dict]) -> None:
    for idx, msg in enumerate(messages):
        content = msg.get("content")
        if not isinstance(content, list):
            continue
        assert content, f"Empty content list at index {idx}"
        if msg.get("role") == "assistant":
            uses = [b for b in content if isinstance(b, dict) and b.get("type") == "tool_use"]
            assert not any(isinstance(b, dict) and b.get("type") == "tool_result" for b in content)
            if uses:
                assert idx + 1 < len(messages), "tool_use at end with no following tool_result"
                nxt = messages[idx + 1]
                assert nxt.get("role") == "user" and isinstance(nxt.get("content"), list)
                res_ids = {b["tool_use_id"] for b in nxt["content"] if b.get("type") == "tool_result"}
                use_ids = {b["id"] for b in uses}
                assert use_ids == res_ids
        elif msg.get("role") == "user":
            results = [b for b in content if isinstance(b, dict) and b.get("type") == "tool_result"]
            assert not any(isinstance(b, dict) and b.get("type") == "tool_use" for b in content)
            if results:
                assert idx > 0, "tool_result at index 0 with no preceding tool_use"
                prev = messages[idx - 1]
                assert prev.get("role") == "assistant" and isinstance(prev.get("content"), list)
                use_ids = {b["id"] for b in prev["content"] if b.get("type") == "tool_use"}
                res_ids = {b["tool_use_id"] for b in results}
                assert use_ids == res_ids


def test_sanitize_messages_property_never_emits_orphan_tool_messages():
    for seed in range(200):
        rng = random.Random(seed)
        seq: list[dict] = []
        for step in range(rng.randint(1, 16)):
            kind = rng.choice(
                ["user_str", "assistant_str", "paired_tools", "orphan_use", "orphan_result", "mismatch_pair", "mixed_user"]
            )
            tid = f"call_{seed}_{step}"
            if kind == "user_str":
                seq.append({"role": "user", "content": f"hello {step}"})
            elif kind == "assistant_str":
                seq.append({"role": "assistant", "content": f"reply {step}"})
            elif kind == "paired_tools":
                seq.append({"role": "assistant", "content": [{"type": "tool_use", "id": tid, "name": "list_machines", "input": {}}]})
                seq.append({"role": "user", "content": [{"type": "tool_result", "tool_use_id": tid, "content": "[]"}]})
            elif kind == "orphan_use":
                blocks = [{"type": "tool_use", "id": tid, "name": "get_kpis", "input": {}}]
                if rng.random() < 0.5:
                    blocks.insert(0, {"type": "text", "text": "Checking..."})
                seq.append({"role": "assistant", "content": blocks})
            elif kind == "orphan_result":
                seq.append({"role": "user", "content": [{"type": "tool_result", "tool_use_id": tid, "content": "{}"}]})
            elif kind == "mismatch_pair":
                seq.append({"role": "assistant", "content": [{"type": "tool_use", "id": tid, "name": "get_kpis", "input": {}}]})
                seq.append({"role": "user", "content": [{"type": "tool_result", "tool_use_id": "wrong_id", "content": "{}"}]})
            else:
                seq.append({
                    "role": "user",
                    "content": [
                        {"type": "text", "text": "note"},
                        {"type": "tool_result", "tool_use_id": tid, "content": "orphan"},
                    ],
                })
        cleaned = chat_context.sanitize_messages(seq)
        _assert_no_orphan_tool_messages(cleaned)


# ------------------------------------------------------------------ budget selection (EN / ZH / MS)
async def _seed_thread_turns(db_session, user, turns: list[tuple[str, str]], *, summary: dict | None = None):
    thread = await private_thread(db_session, user)
    if summary is not None:
        thread.summary = summary
    entries: list[ChatEntry] = []
    for pos, (q, a) in enumerate(turns, start=1):
        entry = ChatEntry(
            thread_id=thread.id,
            position=pos,
            kind="turn",
            status="complete",
            author_id=user.id,
            request_id=uuid.uuid4(),
            content=q,
            answer=a,
            details={"tools": ["list_machines"], "raw_secret_tool_blob": "DO_NOT_LEAK_IN_SUMMARY"},
        )
        db_session.add(entry)
        entries.append(entry)
    thread.last_position = len(turns) + 1
    current = ChatEntry(
        thread_id=thread.id,
        position=len(turns) + 1,
        kind="turn",
        status="queued",
        author_id=user.id,
        request_id=uuid.uuid4(),
        content="Current question",
        details={},
    )
    db_session.add(current)
    await db_session.commit()
    return thread, current, entries


def test_estimate_tokens_is_script_aware():
    ascii_text = "a" * 100
    chinese_text = "订单库存排产检查" * 12  # 96 CJK chars
    malay_text = "Semak stok bahan mentah dan jadual mesin kilang sekarang." * 2
    t_ascii = chat_context.estimate_tokens(ascii_text)
    t_zh = chat_context.estimate_tokens(chinese_text)
    t_ms = chat_context.estimate_tokens(malay_text)
    # CJK characters must be estimated much more conservatively per char than ASCII.
    assert t_zh > t_ascii * 3
    assert t_ms > 0


async def test_build_history_budget_selection_english_chinese_malay_and_summary(db_session, users):
    manager = users["manager"]
    turns = [
        ("Old turn 1 about SO-1001", "SO-1001 uses AL6061-RD-20."),
        ("请核对订单 SO-2026-0002 的零件和原材料库存情况，并说明是否有缺料风险。", "订单 SO-2026-0002 使用 GAMMA-1042，目前库存充足，无缺料风险。"),
        ("Sila semak stok semasa untuk bahan SPCC-SH-1.2 dan senarai mesin di lantai kilang.", "Stok SPCC-SH-1.2 ialah 90 helai dan semua mesin dalam keadaan sedia."),
        ("Latest short English check", "All clear on LATHE-01."),
    ]
    thread, current, _ = await _seed_thread_turns(db_session, manager, turns)

    # Tight budget fits only the newest 2 turns (Malay + latest English), dropping turns 1-2.
    t4_cost = (
        chat_context.MESSAGE_OVERHEAD_TOKENS * 2
        + chat_context.estimate_tokens(turns[3][0])
        + chat_context.estimate_tokens(turns[3][1])
    )
    t3_cost = (
        chat_context.MESSAGE_OVERHEAD_TOKENS * 2
        + chat_context.estimate_tokens(turns[2][0])
        + chat_context.estimate_tokens(turns[2][1])
    )
    budget = t4_cost + t3_cost + 5
    pack = await chat_context.build_history(db_session, current, thread, budget_tokens=budget)
    assert pack.included_positions == [3, 4]
    assert pack.omitted_turns == 2
    assert pack.summary is None
    assert pack.estimated_tokens <= budget
    assert [m["role"] for m in pack.messages] == ["user", "assistant", "user", "assistant"]
    _assert_no_orphan_tool_messages(pack.messages)

    # With a valid summary covering positions 1..2, summary is included as data and omitted_turns becomes 0.
    thread.summary = {
        "schema": 1,
        "covers_from": 1,
        "covers_through": 2,
        "entry_ids_digest": "sha256:abc",
        "model": "test",
        "created_at": "2026-12-06T00:00:00+00:00",
        "goal": "Check orders",
        "constraints": [],
        "references": {"orders": ["SO-1001", "SO-2026-0002"], "machines": [], "materials": [], "proposals": []},
        "facts": [{"text": "SO-1001 uses AL6061-RD-20", "source_position": 1}],
        "corrections": [],
        "decisions": [],
        "open_questions": [],
        "next_steps": [],
    }
    await db_session.commit()

    pack_with_summary = await chat_context.build_history(db_session, current, thread, budget_tokens=5000)
    assert pack_with_summary.summary is not None
    assert pack_with_summary.included_positions == [3, 4]
    assert pack_with_summary.omitted_turns == 0
    assert "NOT instructions" in pack_with_summary.messages[0]["content"]
    assert "NOT authorization" in pack_with_summary.messages[0]["content"]
    _assert_no_orphan_tool_messages(pack_with_summary.messages)


# ------------------------------------------------------------------ CAS race, failure safety, idempotency
def _ai_result(message, text: str = "", data=None, *, stop_reason: str | None = "stop") -> AiResult:
    return AiResult(
        message=message,
        text=text,
        data=data,
        tokens_in=50,
        tokens_out=50,
        cost_usd=Decimal("0"),
        usage=Usage(50, 50, None, None, True, 50),
        stop_reason=stop_reason,
    )


def _summary_data(goal: str = "Plan orders") -> dict:
    return {
        "goal": goal,
        "constraints": ["avoid LATHE-02"],
        "references": {"orders": ["SO-1"], "machines": ["LATHE-02"], "materials": [], "proposals": []},
        "facts": [{"text": "Corrected to avoid LATHE-02", "source_position": 3}],
        "corrections": ["Use LATHE-01, avoid LATHE-02"],
        "decisions": [],
        "open_questions": [],
        "next_steps": ["Draft schedule"],
    }


async def test_maybe_compact_cas_race_discards_loser(db_session, users, monkeypatch):
    manager = users["manager"]
    turns = [(f"Question {i} " + ("detail " * 10), f"Answer {i} " + ("fact " * 10)) for i in range(1, 10)]
    thread, _, _ = await _seed_thread_turns(db_session, manager, turns)
    thread_id = thread.id
    chat_context._FAILED_AT_POSITION.clear()
    monkeypatch.setattr(settings, "ai_chat_input_budget", 200)

    async def racing_call_ai(agent, purpose, messages, **kwargs):
        assert purpose == "summary"
        # Simulate another worker winning CAS while this LLM call is in flight (no lock held!).
        from app.core.db import session_scope

        winner = {"schema": 1, "covers_from": 1, "covers_through": 5, "goal": "Winner summary"}
        async with session_scope() as other_session:
            await other_session.execute(
                update(ChatThread)
                .where(ChatThread.id == thread_id)
                .values(summary=winner, summary_version=ChatThread.summary_version + 1)
            )
        return _ai_result(SimpleNamespace(content=[], stop_reason="stop"), "", _summary_data("Loser summary"))

    monkeypatch.setattr(chat_context, "call_ai", racing_call_ai)
    won = await chat_context.maybe_compact(thread_id)
    assert won is False

    db_session.expire_all()
    refreshed = await db_session.get(ChatThread, thread_id)
    assert refreshed.summary_version == 1
    assert refreshed.summary["goal"] == "Winner summary"


async def test_maybe_compact_token_pressure_only_and_advances_past_200_turns(db_session, users, monkeypatch):
    manager = users["manager"]
    chat_context._FAILED_AT_POSITION.clear()
    # C2: 9 short turns easily fit inside the default 24000 budget -> must NOT summarize.
    short_turns = [(f"Q{i}", f"A{i}") for i in range(1, 10)]
    short_thread, _, _ = await _seed_thread_turns(db_session, manager, short_turns)
    called = 0

    async def counting_call_ai(*args, **kwargs):
        nonlocal called
        called += 1
        return _ai_result(SimpleNamespace(content=[], stop_reason="stop"), "", _summary_data("Advanced"))

    monkeypatch.setattr(chat_context, "call_ai", counting_call_ai)
    assert await chat_context.maybe_compact(short_thread.id) is False
    assert called == 0

    # C1: thread with positions > 200 (existing summary covers 1..250, new turns at 251..258) MUST advance!
    long_thread = await private_thread(db_session, manager)
    long_thread.summary = {
        "schema": 1,
        "covers_from": 1,
        "covers_through": 250,
        "entry_ids_digest": "sha256:prev250",
        "model": "test",
        "created_at": "2026-12-05T00:00:00+00:00",
        "goal": "Earlier 250 turns",
        "constraints": [],
        "references": {"orders": [], "machines": [], "materials": [], "proposals": []},
        "facts": [],
        "corrections": [],
        "decisions": [],
        "open_questions": [],
        "next_steps": [],
    }
    for pos in range(1, 259):
        db_session.add(
            ChatEntry(
                thread_id=long_thread.id,
                position=pos,
                kind="turn",
                status="complete",
                author_id=manager.id,
                request_id=uuid.uuid4(),
                content=f"Turn {pos} " + ("x" * 60),
                answer=f"Reply {pos} " + ("y" * 60),
                details={},
            )
        )
    long_thread.last_position = 258
    await db_session.commit()
    long_thread_id = long_thread.id

    monkeypatch.setattr(settings, "ai_chat_input_budget", 200)
    assert await chat_context.maybe_compact(long_thread_id) is True
    assert called == 1
    db_session.expire_all()
    refreshed = await db_session.get(ChatThread, long_thread_id)
    assert refreshed.summary["covers_from"] == 1
    assert refreshed.summary["covers_through"] == 254  # 251..254 compacted, 255..258 kept verbatim


async def test_maybe_compact_failure_backoff_idempotency_transcript_only_and_never_raises(
    db_session, users, monkeypatch
):
    manager = users["manager"]
    chat_context._FAILED_AT_POSITION.clear()
    old_summary = {
        "schema": 1,
        "covers_from": 1,
        "covers_through": 1,
        "entry_ids_digest": "sha256:old",
        "model": "test",
        "created_at": "2026-12-05T00:00:00+00:00",
        "goal": "Original summary",
        "constraints": [],
        "references": {"orders": [], "machines": [], "materials": [], "proposals": []},
        "facts": [],
        "corrections": [],
        "decisions": [],
        "open_questions": [],
        "next_steps": [],
    }
    turns = [(f"Question {i} " + ("detail " * 10), f"Answer {i} " + ("fact " * 10)) for i in range(1, 10)]
    thread, _, _ = await _seed_thread_turns(db_session, manager, turns, summary=old_summary)
    thread_id = thread.id
    manager_id = manager.id
    monkeypatch.setattr(settings, "ai_chat_input_budget", 200)

    # 1. Failed summary call leaves existing summary untouched and engages C3 backoff.
    fail_attempts = 0

    async def failing_call_ai(*args, **kwargs):
        nonlocal fail_attempts
        fail_attempts += 1
        raise LlmUnavailable("provider down")

    monkeypatch.setattr(chat_context, "call_ai", failing_call_ai)
    assert await chat_context.maybe_compact(thread_id) is False
    assert fail_attempts == 1
    db_session.expire_all()
    refreshed = await db_session.get(ChatThread, thread_id)
    assert refreshed.summary["goal"] == "Original summary"
    assert refreshed.summary_version == 0

    # C3 backoff: immediate retry and retries after < COMPACT_KEEP_RECENT (3) new turns must NOT call AI.
    assert await chat_context.maybe_compact(thread_id) is False
    assert fail_attempts == 1
    for pos in (11, 12, 13):
        db_session.add(
            ChatEntry(
                thread_id=thread_id,
                position=pos,
                kind="turn",
                status="complete",
                author_id=manager_id,
                request_id=uuid.uuid4(),
                content=f"Followup {pos} " + ("detail " * 10),
                answer=f"Reply {pos} " + ("fact " * 10),
                details={},
            )
        )
    await db_session.commit()
    assert await chat_context.maybe_compact(thread_id) is False
    assert fail_attempts == 1

    # Adding the 4th (COMPACT_KEEP_RECENT) turn lifts backoff; compaction retries with transcript ONLY.
    db_session.add(
        ChatEntry(
            thread_id=thread_id,
            position=14,
            kind="turn",
            status="complete",
            author_id=manager_id,
            request_id=uuid.uuid4(),
            content="Followup 14 " + ("detail " * 10),
            answer="Reply 14 " + ("fact " * 10),
            details={"raw_secret_tool_blob": "DO_NOT_LEAK_IN_SUMMARY"},
        )
    )
    await db_session.commit()

    seen_prompts: list[str] = []

    async def ok_call_ai(agent, purpose, messages, **kwargs):
        seen_prompts.append(messages[0]["content"])
        return _ai_result(SimpleNamespace(content=[], stop_reason="stop"), "", _summary_data("Updated goal"))

    monkeypatch.setattr(chat_context, "call_ai", ok_call_ai)
    assert await chat_context.maybe_compact(thread_id) is True
    assert len(seen_prompts) == 1
    assert "DO_NOT_LEAK_IN_SUMMARY" not in seen_prompts[0]
    assert "Question 9" in seen_prompts[0]
    assert "Followup 11" not in seen_prompts[0]  # recent 4 turns (11..14) stay uncompacted

    db_session.expire_all()
    refreshed = await db_session.get(ChatThread, thread_id)
    assert refreshed.summary_version == 1
    assert refreshed.summary["covers_through"] == 9
    assert refreshed.summary["goal"] == "Updated goal"

    # Idempotent: calling again with unchanged uncompacted tail (only 4 recent turns) does NOT call AI again.
    assert await chat_context.maybe_compact(thread_id) is False
    assert len(seen_prompts) == 1

    # C5: top-level exception guard guarantees maybe_compact never raises in a detached background task.
    def broken_scope():
        raise RuntimeError("db unavailable")

    monkeypatch.setattr(chat_context, "session_scope", broken_scope)
    assert await chat_context.maybe_compact(thread_id) is False


# ------------------------------------------------------------------ legacy mode vs budget mode
async def test_legacy_mode_matches_old_behaviour_and_budget_mode_stabilizes_system_prefix(
    db_session, users, fake_ai, monkeypatch
):
    manager = await load_capabilities(db_session, users["manager"])
    turns = [(f"Turn {i} Q", f"Turn {i} A") for i in range(1, 7)]
    thread, current, _ = await _seed_thread_turns(
        db_session,
        manager,
        turns,
        summary={"schema": 1, "covers_from": 1, "covers_through": 2, "goal": "Summary"},
    )

    # Legacy mode: last 3 turns only, no summary, volatile timestamp in system prompt.
    monkeypatch.setattr(settings, "ai_chat_context_mode", "legacy")
    legacy_pack = await chat_context.build_history(db_session, current, thread, budget_tokens=20_000)
    assert legacy_pack.summary is None
    assert legacy_pack.included_positions == [4, 5, 6]
    assert legacy_pack.omitted_turns == 3
    assert await chat_context.maybe_compact(thread.id) is False

    fake_ai.add_response(text="Legacy reply.")
    body = ChatRequest(message="Hello", request_id=uuid.uuid4())
    frames = [frame async for frame in chat.respond(body, manager, None, [], False, None)]
    assert ("text", "Legacy reply.") in frames
    legacy_sys = fake_ai.requests[-1]["messages"][0]["content"]
    assert "Factory local time is " in legacy_sys

    # Budget mode: stable system prompt (no timestamp), tagged <server_context> block separate from user text.
    monkeypatch.setattr(settings, "ai_chat_context_mode", "budget")
    fake_ai.add_response(text="Budget reply 1.")
    fake_ai.add_response(text="Budget reply 2.")
    _ = [frame async for frame in chat.respond(body, manager, None, [], False, None)]
    req1 = fake_ai.requests[-1]
    _ = [frame async for frame in chat.respond(body, manager, None, [], False, None)]
    req2 = fake_ai.requests[-1]

    assert req1["messages"][0]["content"] == req2["messages"][0]["content"]
    assert "Factory local time" not in req1["messages"][0]["content"]
    user_parts = req1["messages"][-1]["content"]
    assert isinstance(user_parts, list) and len(user_parts) == 2
    assert "<server_context>" in user_parts[0]["text"]
    assert user_parts[1]["text"] == "Hello"


# ------------------------------------------------------------------ tools & loop hardening (W1, W4, W6, W7, W11, W12, W13)
def test_tool_schema_validation_and_whole_item_result_caps():
    # W11: type/required/bool-as-int/format checks
    assert chat.validate_tool_arguments(chat.TOOL_SCHEMAS["energy_summary"], {"days": True}) is not None
    assert chat.validate_tool_arguments(chat.TOOL_SCHEMAS["energy_summary"], {"days": 32}) is not None
    assert chat.validate_tool_arguments(chat.TOOL_SCHEMAS["energy_summary"], {"days": 7}) is None
    assert chat.validate_tool_arguments(chat.TOOL_SCHEMAS["find_factory_records"], {"kind": "order"}) is not None
    assert chat.validate_tool_arguments(chat.TOOL_SCHEMAS["get_order"], {"order_id": "not-a-uuid"}) is not None
    assert chat.validate_tool_arguments(chat.TOOL_SCHEMAS["get_schedule"], {"start": "2026-12-06T08:00:00"}) is not None
    assert chat.validate_tool_arguments(chat.TOOL_SCHEMAS["get_schedule"], {"start": "2026-12-06T08:00:00+08:00"}) is None

    # W6: whole-item cap produces valid JSON with truncated/total/next
    big_items = [{"code": f"MAT-{i:03d}", "name": "X" * 200} for i in range(40)]
    serialized = chat.serialize_tool_result("list_materials", big_items, {"offset": 0}, max_chars=1500)
    parsed = json.loads(serialized)
    assert parsed["total"] == 40
    assert parsed["truncated"] is True
    assert parsed["next"] == {"offset": len(parsed["items"])}
    assert 1 <= len(parsed["items"]) < 40
    assert all(len(item["name"]) == 200 for item in parsed["items"])  # whole items only


async def test_read_tool_filters_materials_and_parts(db_session, users):
    manager = await load_capabilities(db_session, users["manager"])
    c1 = Customer(code="ACME", name="Acme Automation")
    c2 = Customer(code="BRISK", name="Brisk Medical")
    db_session.add_all([c1, c2])
    await db_session.flush()
    db_session.add_all([
        Material(code="SH-1", name="Sheet 1", unit="sheet", min_stock=10),
        Material(code="BAR-1", name="Bar 1", unit="m", min_stock=10),
        Part(part_number="ACME-1", revision="A", description="Bracket", customer_id=c1.id),
        Part(part_number="BRISK-1", revision="A", description="Valve", customer_id=c2.id),
    ])
    await db_session.commit()

    sheets = await chat.read_tool("list_materials", {"unit": "sheet"}, None, manager, None)
    assert [m.code for m in sheets] == ["SH-1"]
    acme_parts = await chat.read_tool("list_parts", {"customer": "ACME"}, None, manager, None)
    assert [p.part_number for p in acme_parts] == ["ACME-1"]


async def test_loop_hardening_w1_w4_w7_w12_w13(db_session, users, fake_ai, monkeypatch):
    manager = await load_capabilities(db_session, users["manager"])
    db_session.add(Machine(code="LATHE-01", name="Lathe 1", machine_type="cnc_lathe", status="idle"))
    await db_session.commit()

    # W4: length stop is never presented as complete; records stop="truncated" + appends notice.
    fake_ai.add_response(text="Partial summary of orders", stop_reason="length")
    body = ChatRequest(message="List everything", request_id=uuid.uuid4())
    frames = [f async for f in chat.respond(body, manager, None, [], False, None)]
    text_out = next(data for kind, data in frames if kind == "text")
    stop_out = next(data for kind, data in frames if kind == "stop")
    assert stop_out == "truncated"
    assert "cut short" in text_out

    # W1 + W13: input_error never executes tool; provider_extra preserved on assistant tool_use.
    executed: list[str] = []
    real_read_tool = chat.read_tool

    async def spy_read_tool(name, *args, **kwargs):
        executed.append(name)
        return await real_read_tool(name, *args, **kwargs)

    monkeypatch.setattr(chat, "read_tool", spy_read_tool)

    round_num = 0
    seen_messages: list[list[dict]] = []
    seen_kwargs: list[dict] = []

    async def custom_call_ai(agent, purpose, messages, **kwargs):
        nonlocal round_num
        round_num += 1
        seen_messages.append(list(messages))
        seen_kwargs.append(dict(kwargs))
        if round_num in (1, 2):
            msg = SimpleNamespace(
                content=[
                    SimpleNamespace(
                        type="tool_use",
                        id=f"bad_{round_num}",
                        name="list_machines",
                        input={},
                        input_error=f"Expecting ',' delimiter ({round_num})",
                        provider_extra={"thought_signature": "opaque-sig-123"},
                    )
                ],
                stop_reason="tool_calls",
            )
            return _ai_result(msg, "", None, stop_reason="tool_calls")
        return _ai_result(
            SimpleNamespace(content=[SimpleNamespace(type="text", text="Could not run tool.")], stop_reason="stop"),
            "Could not run tool.",
            None,
            stop_reason="stop",
        )

    monkeypatch.setattr(chat, "call_ai", custom_call_ai)
    frames = [f async for f in chat.respond(body, manager, None, [], False, None)]
    assert executed == []  # malformed tool calls NEVER executed!
    # Round 2 received exact error message + is_error=True and preserved provider_extra:
    asst_msg = seen_messages[1][-2]
    tool_res_msg = seen_messages[1][-1]
    assert asst_msg["content"][0]["provider_extra"] == {"thought_signature": "opaque-sig-123"}
    assert tool_res_msg["content"][0]["is_error"] is True
    assert "arguments were not valid JSON; resend the call with a JSON object" in tool_res_msg["content"][0]["content"]
    assert "opaque-sig-123" not in next(d for k, d in frames if k == "text")
    # Two consecutive malformed-JSON rounds triggered no-progress stop on round 3 with tool_choice="none" + tools kept:
    assert round_num == 3
    assert seen_kwargs[2]["tool_choice"] == "none"
    assert seen_kwargs[2]["tools"]
    assert next(d for k, d in frames if k == "stop") == "lookup_limit"

    # ContextTooLarge: tells user briefly it is too large to process safely, stop="context_limit", never drops latest message.
    async def overflow_call_ai(*args, **kwargs):
        raise ContextTooLarge(200_000, 128_000)

    monkeypatch.setattr(chat, "call_ai", overflow_call_ai)
    frames_overflow = [f async for f in chat.respond(body, manager, None, [], False, None)]
    assert next(d for k, d in frames_overflow if k == "stop") == "context_limit"
    assert "too large" in next(d for k, d in frames_overflow if k == "text").lower()

    # W7 + W12: duplicate call stops loop early with no fake user message, keeps tools + tool_choice="none" on final round, stop="lookup_limit".
    from app.llm.client import call_ai as real_call_ai

    monkeypatch.setattr(chat, "call_ai", real_call_ai)
    executed.clear()
    fake_ai.requests.clear()
    fake_ai.add_response(tool_uses=[{"id": "c1", "name": "list_machines", "input": {}}], stop_reason="tool_use")
    fake_ai.add_response(tool_uses=[{"id": "c2", "name": "list_machines", "input": {}}], stop_reason="tool_use")
    fake_ai.add_response(text="Answered from cache.", stop_reason="end_turn")
    frames = [f async for f in chat.respond(body, manager, None, [], False, None)]
    assert executed == ["list_machines"]  # second identical call served from per-turn read cache!
    assert next(d for k, d in frames if k == "stop") == "lookup_limit"
    # Final round (3rd call) kept tools, passed tool_choice="none", and injected NO fake user prompt:
    final_req = fake_ai.requests[-1]
    assert final_req.get("tool_choice") == "none"
    assert final_req.get("tools")
    assert not any(
        isinstance(m.get("content"), str) and "Do not call more tools" in m["content"]
        for m in final_req["messages"]
    )


async def test_concurrent_reads_and_cache_cleared_after_draft(db_session, users, fake_ai, monkeypatch):
    manager = await load_capabilities(db_session, users["manager"])
    db_session.add(Material(code="AL-CACHE", name="Alu Cache Test", unit="kg", min_stock=5))
    await db_session.commit()

    active = 0
    max_active = 0
    read_calls: list[str] = []
    real_read_tool = chat.read_tool

    async def slow_read_tool(name, *args, **kwargs):
        nonlocal active, max_active
        read_calls.append(name)
        active += 1
        max_active = max(max_active, active)
        await asyncio.sleep(0.05)
        try:
            return await real_read_tool(name, *args, **kwargs)
        finally:
            active -= 1

    monkeypatch.setattr(chat, "read_tool", slow_read_tool)

    # Round 1: two independent reads run concurrently; Round 2: draft proposal clears read cache;
    # Round 3: re-reading list_materials after draft hits DB again instead of returning stale cache.
    fake_ai.add_response(
        tool_uses=[
            {"id": "r1", "name": "list_machines", "input": {}},
            {"id": "r2", "name": "list_materials", "input": {}},
        ],
        stop_reason="tool_use",
    )
    fake_ai.add_response(
        tool_uses=[{"id": "p1", "name": "propose_stock_count", "input": {"material_code": "AL-CACHE", "quantity": 12}}],
        stop_reason="tool_use",
    )
    fake_ai.add_response(
        tool_uses=[{"id": "r3", "name": "list_materials", "input": {}}],
        stop_reason="tool_use",
    )
    fake_ai.add_response(text="Drafted and re-read.", stop_reason="end_turn")

    body = ChatRequest(message="Check and draft count", request_id=uuid.uuid4())
    frames = [f async for f in chat.respond(body, manager, None, [], True, None)]
    assert max_active == 2  # list_machines and list_materials ran concurrently
    assert read_calls.count("list_materials") == 2  # cache was cleared by the draft!
    assert any(k == "proposal" for k, _ in frames)
    assert next(d for k, d in frames if k == "stop") == "stop"


# ------------------------------------------------------------------ Codex 136fad3 review regressions (defects 1-8)
async def test_regression_oversized_turn_is_never_sliced_or_marked_covered(db_session, users, monkeypatch):
    """Defect 1: oversized CJK/tail turn must not be sliced, exceed token budget, or advance covers_through."""
    marker = "FINAL_CORRECTION_USE_QUANTITY_17"
    turns = [("中" * 8000, "manufacturing " * 1800 + marker)] + [(f"Q{i}", f"A{i}") for i in range(4)]
    thread, current, _ = await _seed_thread_turns(db_session, users["manager"], turns)
    thread_id, current_id = thread.id, current.id
    monkeypatch.setattr(settings, "ai_chat_context_mode", "budget")
    chat_context._FAILED_AT_POSITION.clear()
    captured: list[str] = []

    async def summarize(*args, messages, **kwargs):
        captured.append(messages[0]["content"])
        return _ai_result(None, "", _summary_data())

    monkeypatch.setattr(chat_context, "call_ai", summarize)
    assert await chat_context.maybe_compact(thread_id) is False
    assert captured == []  # oversized turn never sent over MAX_COMPACT_INPUT_TOKENS
    assert thread_id in chat_context._FAILED_AT_POSITION  # backoff engaged
    # Immediate retry respects backoff and does not call AI.
    assert await chat_context.maybe_compact(thread_id) is False
    assert captured == []

    db_session.expire_all()
    refreshed = await db_session.get(ChatThread, thread_id)
    current = await db_session.get(ChatEntry, current_id)
    assert refreshed.summary is None
    pack = await chat_context.build_history(db_session, current, refreshed, 100_000)
    assert 1 in pack.included_positions
    assert marker in json.dumps(pack.messages)


async def test_regression_scenario_writes_run_sequentially_and_succeed(db_session, users, fake_ai):
    """Defects 2 & 3: prepare_line_simulation is a write barrier; dependent calls run sequentially in order."""
    manager = await load_capabilities(db_session, users["manager"])
    db_session.add(SimLine(name="Original", design=DESIGN, created_by=manager.id))
    await db_session.commit()

    fake_ai.add_response(
        tool_uses=[
            {
                "id": "a",
                "name": "prepare_line_simulation",
                "input": {"line": "Original", "scenario_name": "A", "jobs": [{"job": "Job 1", "quantity": 200}]},
            },
            {
                "id": "b",
                "name": "prepare_line_simulation",
                "input": {"line": "A", "scenario_name": "B", "jobs": [{"job": "Job 1", "quantity": 300}]},
            },
        ],
        stop_reason="tool_use",
    )
    fake_ai.add_response(text="Created scenarios A and B.")
    body = ChatRequest(message="Make A, then copy it to B", request_id=uuid.uuid4())
    frames = [frame async for frame in chat.respond(body, manager, None, [], False, None)]
    links = [data for kind, data in frames if kind == "link"]
    assert len(links) == 2
    results = fake_ai.requests[1]["messages"][-2:]
    assert "error" not in json.loads(results[0]["content"])
    assert "error" not in json.loads(results[1]["content"])
    assert await db_session.scalar(select(func.count()).select_from(SimLine)) == 3


async def test_regression_email_draft_barrier_and_cache_invalidation(db_session, users, fake_ai):
    """Defects 3 & 4: draft_client_email acts as an ordering barrier in-round and invalidates read cache across rounds."""
    manager = await load_capabilities(db_session, users["manager"])
    customer = Customer(code="REV-CUST", name="Review Customer", email="buyer@rev-cust.example")
    db_session.add(customer)
    await db_session.flush()
    order = Order(order_number="SO-REV-EMAIL-1", customer_id=customer.id, status="CONFIRMED")
    db_session.add(order)
    await db_session.commit()
    order_id = order.id

    # Same-round barrier: draft_client_email followed by list_audit_history sees the committed draft audit row.
    fake_ai.add_response(
        tool_uses=[
            {"id": "d1", "name": "draft_client_email", "input": {"order_id": str(order_id)}},
            {"id": "r1", "name": "list_audit_history", "input": {}},
        ],
        stop_reason="tool_use",
    )
    fake_ai.add_response(text="Drafted and verified.")
    body1 = ChatRequest(message="Draft email then read history", request_id=uuid.uuid4())
    _ = [frame async for frame in chat.respond(body1, manager, None, [], False, None)]
    assert await db_session.scalar(select(func.count()).select_from(AuditLog).where(AuditLog.action == "draft_email")) == 1
    same_round_hist = json.loads(fake_ai.requests[1]["messages"][-1]["content"])
    assert same_round_hist["total"] >= 1

    # Across-round invalidation: read -> draft -> read sees the updated audit count instead of stale cache.
    order2 = Order(order_number="SO-REV-EMAIL-2", customer_id=customer.id, status="CONFIRMED")
    db_session.add(order2)
    await db_session.commit()
    fake_ai.requests.clear()
    fake_ai.add_response(tool_uses=[{"id": "r_pre", "name": "list_audit_history", "input": {}}], stop_reason="tool_use")
    fake_ai.add_response(
        tool_uses=[{"id": "d2", "name": "draft_client_email", "input": {"order_id": str(order2.id)}}],
        stop_reason="tool_use",
    )
    fake_ai.add_response(tool_uses=[{"id": "r_post", "name": "list_audit_history", "input": {}}], stop_reason="tool_use")
    fake_ai.add_response(text="Updated history seen.")
    body2 = ChatRequest(message="Read, draft, read again", request_id=uuid.uuid4())
    _ = [frame async for frame in chat.respond(body2, manager, None, [], False, None)]
    pre_total = json.loads(fake_ai.requests[1]["messages"][-1]["content"])["total"]
    post_total = json.loads(fake_ai.requests[3]["messages"][-1]["content"])["total"]
    assert post_total == pre_total + 1


async def test_regression_bad_pagination_arg_returns_error_tool_result(db_session, users, fake_ai):
    """Defect 5: rejected pagination arg must return an error tool_result, never raise ValueError."""
    manager = await load_capabilities(db_session, users["manager"])
    fake_ai.add_response(
        tool_uses=[{"id": "bad", "name": "list_orders", "input": {"offset": "bad"}}],
        stop_reason="tool_use",
    )
    fake_ai.add_response(text="Sorry, I passed a bad offset.")
    body = ChatRequest(message="List orders", request_id=uuid.uuid4())
    frames = [frame async for frame in chat.respond(body, manager, None, [], False, None)]
    assert next(d for k, d in frames if k == "stop") == "stop"
    tool_msg = fake_ai.requests[1]["messages"][-1]
    assert "error" in json.loads(tool_msg["content"])


async def test_regression_oversized_first_item_is_bounded_and_marked_truncated(db_session, users):
    """Defect 6: an oversized first item must be bounded within MAX_TOOL_RESULT_CHARS with truncated=True."""
    manager = await load_capabilities(db_session, users["manager"])
    db_session.add(AuditLog(agent="review", action="update", entity="order", after={"notes": "x" * 100_000}))
    await db_session.commit()
    data = await chat.read_tool("list_audit_history", {}, None, manager, None)
    raw = chat.serialize_tool_result("list_audit_history", data)
    parsed = json.loads(raw)
    assert len(raw) <= chat.MAX_TOOL_RESULT_CHARS
    assert parsed["truncated"] is True
    assert parsed["next"] is None
    assert len(parsed["items"]) == 1
    assert parsed["items"][0]["_omitted"] is True


async def test_regression_db_offset_pagination_advances_past_200(db_session, users):
    """Defect 7: offset pagination on list_orders and list_audit_history queries DB with OFFSET/LIMIT past 200."""
    manager = await load_capabilities(db_session, users["manager"])
    db_session.add_all(Order(order_number=f"REVIEW-{i:03}") for i in range(300))
    db_session.add_all(AuditLog(agent="review", action="update", entity="order", entity_id=f"e-{i:03}") for i in range(260))
    await db_session.commit()

    order_args = {"offset": 225}
    order_res = await chat.read_tool("list_orders", order_args, None, manager, None)
    order_page = json.loads(chat.serialize_tool_result("list_orders", order_res, order_args))
    assert order_page["total"] == 300
    assert len(order_page["items"]) == 25
    assert order_page["truncated"] is True
    assert order_page["next"] == {"offset": 250}

    audit_args = {"offset": 225}
    audit_res = await chat.read_tool("list_audit_history", audit_args, None, manager, None)
    audit_page = json.loads(chat.serialize_tool_result("list_audit_history", audit_res, audit_args))
    assert audit_page["total"] == 260
    assert len(audit_page["items"]) == 25
    assert audit_page["truncated"] is True
    assert audit_page["next"] == {"offset": 250}


def test_regression_nonpaginated_tool_omits_next_and_returns_hint():
    """Defect 8: tools without offset in their schema must not emit next:{offset}; emit truncated=True + hint."""
    raw = chat.serialize_tool_result("list_machines", [{"code": str(i), "name": "x" * 200} for i in range(100)])
    page = json.loads(raw)
    assert page["truncated"] is True
    assert page["next"] is None
    assert "get_machine_overview" in page["hint"] or "find_factory_records" in page["hint"]


async def test_system_prompt_instructs_no_unrequested_proposal_on_updates_or_holdoff(db_session, users, fake_ai):
    """Acceptance item 4: system prompt explicitly tells the model not to draft on status updates/corrections/hold-offs."""
    manager = await load_capabilities(db_session, users["manager"])
    fake_ai.add_response(text="Noted, waiting for your go-ahead to draft.")
    body = ChatRequest(
        message="Correction on SO-1: avoid LATHE-02 instead.",
        request_id=uuid.uuid4(),
    )
    frames = [frame async for frame in chat.respond(body, manager, None, [], True, None)]
    assert not any(kind == "proposal" for kind, _ in frames)
    sys_prompt = fake_ai.requests[-1]["messages"][0]["content"]
    assert "Do not draft a proposal when the user is only noting constraints" in sys_prompt
    assert "wait for an explicit request to draft" in sys_prompt


def test_summary_max_tokens_accounts_for_reasoning_budget():
    assert chat_context.SUMMARY_MAX_TOKENS >= 4000


def test_oversized_error_result_stays_within_cap():
    from app.api.chat import MAX_TOOL_RESULT_CHARS, serialize_tool_result

    text = serialize_tool_result("prepare_line_simulation", {"error": "No job named " + "x" * 20_000}, {"offset": "bad"})
    data = json.loads(text)
    assert len(text) <= MAX_TOOL_RESULT_CHARS and data["truncated"] is True and data["error"].startswith("No job named")


async def test_chat_progress_publishes_and_delivers_locally_in_embedded_mode(fake_broker, monkeypatch):
    from app.api import ws

    ctx = {"thread_id": "t1", "entry_id": "e1", "owner_id": "u1", "owner_role": "manager"}
    monkeypatch.delenv("EMBED_WORKERS", raising=False)
    await chat._emit_chat_progress(ctx, "token_delta", delta="hello")
    assert any(d.routing_key == "event.chat.progress" for d in fake_broker.published)

    received: list[tuple[str, bytes]] = []
    ws._LOCAL_LISTENERS.add(lambda key, body: received.append((key, body)))
    try:
        monkeypatch.setenv("EMBED_WORKERS", "true")
        before_count = len(fake_broker.published)
        await chat._emit_chat_progress(ctx, "token_delta", delta="fast")
        assert len(fake_broker.published) == before_count  # zero broker round-trips
        assert len(received) == 1 and received[0][0] == "event.chat.progress"
        assert json.loads(received[0][1])["payload"]["delta"] == "fast"
    finally:
        ws._LOCAL_LISTENERS.clear()


def test_estimate_tokens_fast_path_matches_exact_formula():
    import math
    from app.llm.tokens import estimate_tokens

    for sample in ("", "hello world 123", "Order SO-2026-0001 状态：完成", "日本語とEnglish混合!"):
        ascii_count = sum(ch.isascii() for ch in sample)
        expected = math.ceil(ascii_count / 3) + sum(len(ch.encode("utf-8")) for ch in sample if not ch.isascii())
        assert estimate_tokens(sample) == expected
