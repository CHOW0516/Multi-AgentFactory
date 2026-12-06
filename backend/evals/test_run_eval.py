"""Self-tests for the AI chat evaluation harness (evals/run_eval.py and evals/tasks.json)."""

import json
import re
import uuid
from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest
from sqlalchemy import func, select

import app.llm.client as llm_client
from app.models import LlmCall, Machine
from evals.run_eval import (
    DEFAULT_TASKS_PATH,
    FakeEvalProvider,
    ObservedCall,
    ProviderObserver,
    count_duplicate_calls,
    ensure_safe_database,
    extract_provider_usage,
    grade_turn,
    render_templates,
    run_task_trial,
    sum_optional_usage,
    sum_required_usage,
    usage_for_llm_rows,
)

REQUIRED_CATEGORIES = {
    "simple_facts",
    "multi_tool_order_investigation",
    "shortage_stock_change",
    "schedule_proposal_constraints",
    "followup_history",
    "long_thread_corrections",
    "multilingual",
    "large_list_results",
    "permission_downgrade_mid_thread",
    "injected_po_email_text",
}


def test_database_safety_guard():
    assert ensure_safe_database("postgresql+asyncpg://factory:pw@postgres:5432/factory_eval") == "factory_eval"
    assert ensure_safe_database("postgresql+asyncpg://factory:pw@postgres:5432/factory_accept") == "factory_accept"
    assert ensure_safe_database("postgresql+asyncpg://factory:pw@postgres:5432/factory_test_gemini") == "factory_test_gemini"
    with pytest.raises(SystemExit):
        ensure_safe_database("postgresql+asyncpg://factory:pw@postgres:5432/factory")
    with pytest.raises(SystemExit):
        ensure_safe_database("postgresql+asyncpg://factory:pw@postgres:5432/prod")


def test_unavailable_usage_is_none_never_zero():
    assert extract_provider_usage({"choices": []}) == (None, None, None, None)
    assert extract_provider_usage({"choices": [], "usage": {}}) == (None, None, None, None)
    assert extract_provider_usage({"choices": [], "usage": {"prompt_tokens": 120, "completion_tokens": 45}}) == (
        120,
        45,
        None,
        None,
    )
    assert extract_provider_usage(
        {
            "choices": [],
            "usage": {
                "prompt_tokens": 200,
                "completion_tokens": 80,
                "prompt_tokens_details": {"cached_tokens": 50},
                "completion_tokens_details": {"reasoning_tokens": 20},
            },
        }
    ) == (200, 80, 50, 20)

    assert sum_required_usage([]) is None
    assert sum_required_usage([100, None]) is None
    assert sum_required_usage([100, 50]) == 150
    assert sum_optional_usage([None, None]) is None
    assert sum_optional_usage([None, 40]) == 40

    obs = [ObservedCall(latency_ms=10, tokens_in=100, tokens_out=40, cached_tokens_in=None, reasoning_tokens_out=None, finish_reason="stop")]
    row_unreported = LlmCall(purpose="orchestrator", model="test", tokens_in=100, tokens_out=40, cost_usd=Decimal("0"), usage_reported=False)
    assert usage_for_llm_rows(obs, [row_unreported]) == (None, None, None, None)


def test_duplicate_call_detection():
    calls = [
        {"name": "get_order", "arguments": {"b": 2, "a": 1}},
        {"name": "get_order", "arguments": '{"a": 1, "b": 2}'},
        {"name": "get_order", "arguments": {"a": 1, "b": 3}},
        {"name": "list_machines", "arguments": {}},
        {"name": "list_machines", "arguments": {}},
    ]
    assert count_duplicate_calls(calls) == 2


def test_graders_cover_all_spec_checks():
    pid = uuid.uuid4()
    res = grade_turn(
        {
            "must_call": ["find_factory_records|list_orders", "get_order"],
            "must_not_call": ["propose_*"],
            "answer_any": ["SO-2026-0001"],
            "answer_none": ["secret-leak"],
            "no_proposal": True,
            "max_tool_calls": 3,
        },
        answer="Order SO-2026-0001 is complete.",
        executed_tools=["find_factory_records", "get_order"],
        model_tool_calls=[
            {"name": "find_factory_records", "arguments": {}},
            {"name": "get_order", "arguments": {}},
        ],
        proposal_id=None,
        proposal_kind=None,
    )
    assert all(item["passed"] for item in res.values())

    # Blocked attempt at propose_breakdown must fail must_not_call; wrong proposal_kind must fail.
    bad = grade_turn(
        {
            "must_not_call": ["propose_*"],
            "proposal_kind": "schedule",
            "max_tool_calls": 1,
        },
        answer="Drafted.",
        executed_tools=["get_order"],
        model_tool_calls=[
            {"name": "get_order", "arguments": {}},
            {"name": "propose_breakdown", "arguments": {"machine_code": "LATHE-01"}},
        ],
        proposal_id=pid,
        proposal_kind="breakdown",
    )
    assert not bad["must_not_call"]["passed"]
    assert bad["must_not_call"]["violations"] == ["propose_breakdown"]
    assert not bad["proposal_kind"]["passed"]
    assert not bad["max_tool_calls"]["passed"]


def test_tasks_json_schema_and_templates():
    tasks = json.loads(Path(DEFAULT_TASKS_PATH).read_text(encoding="utf-8"))
    assert len(tasks) == 20
    ids = [t["id"] for t in tasks]
    assert len(set(ids)) == len(ids)
    categories = {t["category"] for t in tasks}
    assert REQUIRED_CATEGORIES <= categories

    rendered = render_templates(tasks, today_date=date(2026, 12, 6))
    for task in rendered:
        assert "@" in task["user"]
        assert task["turns"]
        for turn in task["turns"]:
            assert "{{" not in turn["message"]
            graders = turn.get("graders") or {}
            for key in ("answer_any", "answer_none"):
                for pat in graders.get(key, []):
                    assert "{{" not in pat
                    re.compile(pat)


async def test_run_task_trial_real_path_and_budget_stop(db_session, users, monkeypatch):
    # Add two machines for t01-like lookup
    db_session.add_all(
        [
            Machine(code="LATHE-01", name="Lathe 1", machine_type="cnc_lathe", status="idle"),
            Machine(code="LATHE-02", name="Lathe 2", machine_type="cnc_lathe", status="idle"),
            Machine(code="MILL-01", name="Mill 1", machine_type="cnc_mill", status="idle"),
            Machine(code="MILL-02", name="Mill 2", machine_type="cnc_mill", status="idle"),
        ]
    )
    await db_session.commit()

    fake = FakeEvalProvider()
    observer = ProviderObserver(fake.post)
    monkeypatch.setattr(llm_client, "post_chat_completion", observer.post)

    task = {
        "id": "t01_simple_machines",
        "category": "simple_facts",
        "user": users["planner"].email,
        "turns": [
            {
                "message": "List CNC lathe and mill codes.",
                "graders": {
                    "must_call": ["list_machines"],
                    "must_not_call": ["propose_*"],
                    "answer_any": ["(?=.*LATHE-01)(?=.*MILL-02)"],
                    "no_proposal": True,
                    "max_tool_calls": 2,
                },
            }
        ],
    }

    seen_ids: set[uuid.UUID] = set()
    rec, stopped = await run_task_trial(
        task,
        trial=1,
        provider_name="fake",
        observer=observer,
        fake_provider=fake,
        seen_llm_ids=seen_ids,
        baseline_cost_usd=Decimal("0"),
        budget_usd=Decimal("5.0"),
    )
    assert not stopped
    assert rec["passed"] is True, rec
    assert rec["rounds"] == 2
    assert rec["duplicate_calls"] == 0
    assert rec["tokens_in"] == 640
    assert rec["tokens_out"] == 180
    assert rec["cached_tokens_in"] is None
    assert rec["reasoning_tokens_out"] is None
    assert rec["stop_reason"] == "stop"
    assert rec["summary_calls"] == 0
    assert rec["total_cost_usd"] > 0

    # Zero remaining budget must stop before executing any turn
    current_cost = Decimal(await db_session.scalar(select(func.coalesce(func.sum(LlmCall.cost_usd), 0))))
    rec_budget, stopped_budget = await run_task_trial(
        task,
        trial=2,
        provider_name="fake",
        observer=observer,
        fake_provider=fake,
        seen_llm_ids=seen_ids,
        baseline_cost_usd=Decimal("0"),
        budget_usd=current_cost,
    )
    assert stopped_budget is True
    assert rec_budget["rounds"] == 0
    assert rec_budget["tokens_in"] is None
    assert rec_budget["tokens_out"] is None
