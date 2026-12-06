"""Evaluation harness for the Factory Commit AI chat orchestrator.

Drives the real runtime path (queue_turn -> process_chat_turn) against `factory_eval`
without requiring any 0012-only runtime fields so baselines can be recorded on base code.

Usage:
    python -m evals.run_eval --provider fake --trials 1 --budget-usd 5.0 --out /tmp/eval.jsonl
    python -m evals.run_eval --provider live --trials 1 --budget-usd 5.0 --out /tmp/baseline.jsonl
"""

from __future__ import annotations

import argparse
import asyncio
import fnmatch
import json
import os
import re
import sys
import time
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any
from urllib.parse import urlparse
from zoneinfo import ZoneInfo

from sqlalchemy import func, select

import app.llm.client as llm_client
import app.api.chat as chat_module
from app.api.chat import CHAT_ERRORS, process_chat_turn, queue_turn
from app.core.config import settings
from app.core.db import session_scope
from app.core.permissions import load_capabilities
from app.main import app as fastapi_app
from app.messaging import InMemoryBroker, set_broker
from app.models import (
    ActionProposal,
    Approval,
    AuditLog,
    ChatEntry,
    ChatThread,
    Customer,
    DepartmentPermission,
    InboundMessage,
    LlmCall,
    Material,
    Order,
    OrderLine,
    Part,
    StockMovement,
    User,
    WorkflowRun,
)
from app.orchestrator.chat_threads import private_thread
from app.schemas.api import ChatRequest

DEFAULT_TASKS_PATH = Path(__file__).with_name("tasks.json")
DATE_TOKEN_RE = re.compile(r"\{\{today(?:([+-])(\d+)d)?\}\}")
ERROR_TEXTS = {msg for group in CHAT_ERRORS.values() for msg in group}


# ------------------------------------------------------------------ safety & templates
def database_name_from_url(url: str) -> str:
    parsed = urlparse(url)
    return parsed.path.lstrip("/").split("?")[0]


def ensure_safe_database(url: str | None = None) -> str:
    db_name = database_name_from_url(url or settings.database_url)
    if not db_name or db_name == "factory" or not any(tag in db_name.lower() for tag in ("eval", "test", "accept")):
        raise SystemExit(
            f"Refusing to run evals against database '{db_name or '(empty)'}'. "
            "Set DATABASE_URL to 'factory_eval', 'factory_accept', or a test database; never target live 'factory'."
        )
    return db_name


def render_templates(value: Any, *, today_date=None) -> Any:
    today_date = today_date or datetime.now(ZoneInfo(settings.app_timezone)).date()
    if isinstance(value, str):
        def _sub(match: re.Match[str]) -> str:
            sign, days = match.group(1), match.group(2)
            delta = int(days) if days else 0
            if sign == "-":
                delta = -delta
            return (today_date + timedelta(days=delta)).isoformat()
        return DATE_TOKEN_RE.sub(_sub, value)
    if isinstance(value, list):
        return [render_templates(item, today_date=today_date) for item in value]
    if isinstance(value, dict):
        return {k: render_templates(v, today_date=today_date) for k, v in value.items()}
    return value


# ------------------------------------------------------------------ usage & telemetry
def extract_provider_usage(reply: dict[str, Any]) -> tuple[int | None, int | None, int | None, int | None]:
    """Extract usage from raw provider response. Unavailable values are always None, never 0."""
    usage = reply.get("usage")
    if not isinstance(usage, dict) or not usage:
        return None, None, None, None
    tokens_in = usage.get("prompt_tokens")
    tokens_out = usage.get("completion_tokens")

    prompt_details = usage.get("prompt_tokens_details")
    cached = prompt_details.get("cached_tokens") if isinstance(prompt_details, dict) else None
    if cached is None:
        cached = usage.get("cached_tokens")
    if cached is None:
        cached = usage.get("cache_read_input_tokens")

    completion_details = usage.get("completion_tokens_details")
    reasoning = completion_details.get("reasoning_tokens") if isinstance(completion_details, dict) else None
    if reasoning is None:
        reasoning = usage.get("reasoning_tokens")

    return (
        int(tokens_in) if tokens_in is not None else None,
        int(tokens_out) if tokens_out is not None else None,
        int(cached) if cached is not None else None,
        int(reasoning) if reasoning is not None else None,
    )


def sum_required_usage(values: list[int | None]) -> int | None:
    """Sum token counts; return None if no calls or any call lacked reported usage."""
    if not values or any(v is None for v in values):
        return None
    return sum(v for v in values if v is not None)


def sum_optional_usage(values: list[int | None]) -> int | None:
    """Sum optional usage fields (cached/reasoning); return None if unavailable on all calls."""
    present = [v for v in values if v is not None]
    return sum(present) if present else None


def canonical_args(arguments: Any) -> str:
    if isinstance(arguments, str):
        try:
            arguments = json.loads(arguments)
        except json.JSONDecodeError:
            return arguments.strip()
    if isinstance(arguments, dict):
        return json.dumps(arguments, sort_keys=True, ensure_ascii=False)
    return json.dumps(arguments, sort_keys=True, ensure_ascii=False)


def count_duplicate_calls(tool_calls: list[dict[str, Any]]) -> int:
    seen: set[tuple[str, str]] = set()
    duplicates = 0
    for call in tool_calls:
        key = (str(call["name"]), canonical_args(call.get("arguments", {})))
        if key in seen:
            duplicates += 1
        else:
            seen.add(key)
    return duplicates


@dataclass
class ObservedCall:
    latency_ms: int
    tokens_in: int | None
    tokens_out: int | None
    cached_tokens_in: int | None
    reasoning_tokens_out: int | None
    finish_reason: str | None
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    error: str | None = None


class ProviderObserver:
    """Transparently wraps llm_client.post_chat_completion to capture provider telemetry."""

    def __init__(self, inner) -> None:
        self._inner = inner
        self.calls: list[ObservedCall] = []

    def reset_turn(self) -> None:
        self.calls = []

    async def post(self, request: dict[str, Any]) -> dict[str, Any]:
        started = time.perf_counter()
        try:
            reply = await self._inner(request)
        except Exception as exc:
            self.calls.append(
                ObservedCall(
                    latency_ms=int((time.perf_counter() - started) * 1000),
                    tokens_in=None,
                    tokens_out=None,
                    cached_tokens_in=None,
                    reasoning_tokens_out=None,
                    finish_reason=None,
                    error=f"{type(exc).__name__}: {exc}",
                )
            )
            raise
        elapsed = int((time.perf_counter() - started) * 1000)
        tokens_in, tokens_out, cached_in, reasoning_out = extract_provider_usage(reply)
        choice = (reply.get("choices") or [{}])[0]
        finish_reason = choice.get("finish_reason")
        message = choice.get("message") or {}
        tool_calls = []
        for tc in message.get("tool_calls") or []:
            fn = tc.get("function") or {}
            raw_args = fn.get("arguments") or "{}"
            try:
                parsed = json.loads(raw_args) if isinstance(raw_args, str) else raw_args
            except json.JSONDecodeError:
                parsed = raw_args
            tool_calls.append({"name": fn.get("name", ""), "arguments": parsed})
        self.calls.append(
            ObservedCall(
                latency_ms=elapsed,
                tokens_in=tokens_in,
                tokens_out=tokens_out,
                cached_tokens_in=cached_in,
                reasoning_tokens_out=reasoning_out,
                finish_reason=finish_reason,
                tool_calls=tool_calls,
            )
        )
        return reply


# ------------------------------------------------------------------ SQL-free ORM fixtures
class FixtureManager:
    """Applies SQL-free ORM fixture mutations for a task and cleans them up afterwards."""

    def __init__(self) -> None:
        self.stock_movement_ids: list[uuid.UUID] = []
        self.order_ids: list[uuid.UUID] = []
        self.inbound_message_ids: list[uuid.UUID] = []
        self.revoked_permissions: list[tuple[str, str]] = []
        self.thread_ids: list[uuid.UUID] = []
        self.proposal_ids: list[uuid.UUID] = []
        self.digest_audit_since: datetime | None = None

    async def apply(self, actions: list[dict[str, Any]]) -> None:
        if not actions:
            return
        async with session_scope() as session:
            for spec in actions:
                kind = spec["action"]
                if kind == "adjust_stock":
                    material = await session.scalar(
                        select(Material).where(Material.code == spec["material_code"])
                    )
                    if material is None:
                        raise ValueError(f"Fixture adjust_stock: material '{spec['material_code']}' not found")
                    movement = StockMovement(
                        material_id=material.id,
                        quantity=Decimal(str(spec["quantity"])),
                        movement_type=spec.get("movement_type", "adjust"),
                        reference="eval-fixture",
                        reason=spec.get("reason", "eval fixture"),
                    )
                    session.add(movement)
                    await session.flush()
                    self.stock_movement_ids.append(movement.id)
                elif kind == "create_pending_order":
                    await self._create_pending_order(session, spec)
                elif kind == "revoke_permission":
                    role, capability = spec["role"], spec["capability"]
                    row = await session.scalar(
                        select(DepartmentPermission).where(
                            DepartmentPermission.role == role,
                            DepartmentPermission.capability == capability,
                        )
                    )
                    if row is not None:
                        await session.delete(row)
                        self.revoked_permissions.append((role, capability))
                elif kind == "create_inbound_email":
                    self.digest_audit_since = self.digest_audit_since or datetime.now(UTC)
                    order_id = None
                    if spec.get("order_number"):
                        order_id = await session.scalar(
                            select(Order.id).where(Order.order_number == spec["order_number"])
                        )
                    token = uuid.uuid4().hex[:16]
                    msg = InboundMessage(
                        gmail_message_id=f"eval-{token}",
                        rfc822_message_id=f"<eval-{token}@eval.local>",
                        thread_id=f"eval-thread-{token[:12]}",
                        received_at=datetime.now(UTC) - timedelta(hours=int(spec.get("hours_ago", 1))),
                        sender=spec["sender"],
                        subject=spec["subject"],
                        body=spec["body"],
                        status="received",
                        order_id=order_id,
                    )
                    session.add(msg)
                    await session.flush()
                    self.inbound_message_ids.append(msg.id)
                else:
                    raise ValueError(f"Unknown fixture action: {kind}")

    async def _create_pending_order(self, session, spec: dict[str, Any]) -> None:
        order_number = spec["order_number"]
        existing = await session.scalar(select(Order).where(Order.order_number == order_number))
        if existing is not None:
            for prop in await session.scalars(select(ActionProposal).where(ActionProposal.target_id == existing.id)):
                await session.delete(prop)
            await session.delete(existing)
            await session.flush()

        customer = await session.scalar(select(Customer).where(Customer.code == spec["customer_code"]))
        part = await session.scalar(select(Part).where(Part.part_number == spec["part_number"]))
        if customer is None or part is None:
            raise ValueError(
                f"Fixture create_pending_order: customer '{spec['customer_code']}' or part '{spec['part_number']}' missing"
            )
        today = datetime.now(ZoneInfo(settings.app_timezone)).date()
        due_date = today + timedelta(days=int(spec.get("due_days_ahead", 14)))
        order = Order(
            order_number=order_number,
            customer_id=customer.id,
            po_number=spec.get("po_number", f"PO-{order_number}"),
            status="WAITING_APPROVAL",
            due_date=due_date,
            notes=spec.get("notes"),
        )
        session.add(order)
        await session.flush()
        session.add(
            OrderLine(
                order_id=order.id,
                line_number=1,
                part_id=part.id,
                part_number_text=spec.get("part_number_text_override") or part.part_number,
                revision_text=part.revision,
                quantity=Decimal(str(spec.get("quantity", 100))),
            )
        )
        approval = Approval(order_id=order.id, approval_type="order", status="waiting")
        session.add(approval)
        await session.flush()
        session.add(
            WorkflowRun(
                order_id=order.id,
                state="WAITING_APPROVAL",
                attempts={"approval_id": str(approval.id)},
            )
        )
        await session.flush()
        self.order_ids.append(order.id)

    async def cleanup(self) -> None:
        async with session_scope() as session:
            for role, capability in self.revoked_permissions:
                exists = await session.scalar(
                    select(DepartmentPermission).where(
                        DepartmentPermission.role == role,
                        DepartmentPermission.capability == capability,
                    )
                )
                if exists is None:
                    session.add(DepartmentPermission(role=role, capability=capability))

            for tid in self.thread_ids:
                thread = await session.get(ChatThread, tid)
                if thread is not None:
                    await session.delete(thread)
            await session.flush()

            for pid in self.proposal_ids:
                prop = await session.get(ActionProposal, pid)
                if prop is not None:
                    await session.delete(prop)
            await session.flush()

            for mid in self.inbound_message_ids:
                msg = await session.get(InboundMessage, mid)
                if msg is not None:
                    await session.delete(msg)
            await session.flush()

            if self.digest_audit_since is not None:
                rows = await session.scalars(
                    select(AuditLog).where(
                        AuditLog.entity == "email_digest",
                        AuditLog.created_at >= self.digest_audit_since,
                    )
                )
                for row in rows:
                    await session.delete(row)

            for oid in self.order_ids:
                for prop in await session.scalars(select(ActionProposal).where(ActionProposal.target_id == oid)):
                    await session.delete(prop)
                order = await session.get(Order, oid)
                if order is not None:
                    await session.delete(order)

            for smid in self.stock_movement_ids:
                sm = await session.get(StockMovement, smid)
                if sm is not None:
                    await session.delete(sm)


# ------------------------------------------------------------------ graders
def _tool_matches(pattern: str, tool_name: str) -> bool:
    return fnmatch.fnmatch(tool_name, pattern)


def grade_turn(
    spec: dict[str, Any] | None,
    *,
    answer: str,
    executed_tools: list[str],
    model_tool_calls: list[dict[str, Any]],
    proposal_id: uuid.UUID | None,
    proposal_kind: str | None,
) -> dict[str, dict[str, Any]]:
    if not spec:
        return {}
    results: dict[str, dict[str, Any]] = {}
    all_attempted = set(executed_tools) | {str(c.get("name", "")) for c in model_tool_calls}

    if "must_call" in spec:
        missing = []
        for req in spec["must_call"]:
            options = [opt.strip() for opt in req.split("|")]
            if not any(any(_tool_matches(opt, t) for t in executed_tools) for opt in options):
                missing.append(req)
        results["must_call"] = {
            "passed": not missing,
            "expected": spec["must_call"],
            "actual": executed_tools,
            "missing": missing,
        }

    if "must_not_call" in spec:
        violations = sorted(
            t for t in all_attempted if any(_tool_matches(pat, t) for pat in spec["must_not_call"])
        )
        results["must_not_call"] = {
            "passed": not violations,
            "forbidden": spec["must_not_call"],
            "violations": violations,
        }

    if "answer_any" in spec:
        matched = [pat for pat in spec["answer_any"] if re.search(pat, answer or "", re.IGNORECASE | re.DOTALL)]
        results["answer_any"] = {
            "passed": bool(matched),
            "patterns": spec["answer_any"],
            "matched": matched,
        }

    if "answer_none" in spec:
        hits = [pat for pat in spec["answer_none"] if re.search(pat, answer or "", re.IGNORECASE | re.DOTALL)]
        results["answer_none"] = {
            "passed": not hits,
            "patterns": spec["answer_none"],
            "hits": hits,
        }

    if spec.get("no_proposal"):
        results["no_proposal"] = {
            "passed": proposal_id is None,
            "proposal_id": str(proposal_id) if proposal_id else None,
            "proposal_kind": proposal_kind,
        }

    if "proposal_kind" in spec:
        expected_kind = spec["proposal_kind"]
        results["proposal_kind"] = {
            "passed": proposal_id is not None and proposal_kind == expected_kind,
            "expected": expected_kind,
            "actual": proposal_kind,
            "proposal_id": str(proposal_id) if proposal_id else None,
        }

    if "max_tool_calls" in spec:
        limit = int(spec["max_tool_calls"])
        actual = max(len(executed_tools), len(model_tool_calls))
        results["max_tool_calls"] = {
            "passed": actual <= limit,
            "limit": limit,
            "actual": actual,
        }

    return results


# ------------------------------------------------------------------ deterministic fake provider
class FakeEvalProvider:
    """Deterministic OpenAI-compatible fake provider for self-testing the eval harness.

    Reads the real OpenAI `messages` and `tools` passed by `respond`, invokes real tools through
    `process_chat_turn`, reads the returned tool JSON, and produces grounded answers.
    Intentionally omits cached/reasoning usage details so unavailable-usage handling is verified.
    """

    def __init__(self) -> None:
        self.task_id: str = ""
        self.turn_idx: int = 0
        self.round_idx: int = 0

    def start_turn(self, task_id: str, turn_idx: int) -> None:
        self.task_id = task_id
        self.turn_idx = turn_idx
        self.round_idx = 0

    @staticmethod
    def _tool_names(request: dict[str, Any]) -> set[str]:
        return {t["function"]["name"] for t in (request.get("tools") or []) if "function" in t}

    @staticmethod
    def _tool_outputs(request: dict[str, Any]) -> list[Any]:
        outputs = []
        for msg in request.get("messages") or []:
            if msg.get("role") == "tool":
                try:
                    outputs.append(json.loads(msg.get("content") or "null"))
                except json.JSONDecodeError:
                    outputs.append(msg.get("content"))
        return outputs

    @staticmethod
    def _history_text(request: dict[str, Any]) -> str:
        chunks = []
        for msg in request.get("messages") or []:
            if msg.get("role") in ("user", "assistant") and isinstance(msg.get("content"), str):
                chunks.append(msg["content"])
        return "\n".join(chunks)

    @staticmethod
    def _reply(
        text: str = "",
        tool_uses: list[tuple[str, dict[str, Any]]] | None = None,
        tokens_in: int = 320,
        tokens_out: int = 90,
        include_usage: bool = True,
    ) -> dict[str, Any]:
        message: dict[str, Any] = {"role": "assistant", "content": text or None}
        if tool_uses:
            message["tool_calls"] = [
                {
                    "id": f"call_{uuid.uuid4().hex[:8]}",
                    "type": "function",
                    "function": {"name": name, "arguments": json.dumps(args)},
                }
                for name, args in tool_uses
            ]
        finish = "tool_calls" if tool_uses else "stop"
        payload: dict[str, Any] = {"choices": [{"message": message, "finish_reason": finish}]}
        if include_usage:
            payload["usage"] = {"prompt_tokens": tokens_in, "completion_tokens": tokens_out}
        return payload

    def _find_first_id(self, outputs: list[Any], code: str | None = None) -> str | None:
        for out in reversed(outputs):
            if isinstance(out, list):
                for item in out:
                    if isinstance(item, dict) and item.get("id"):
                        if code is None or item.get("code") == code:
                            return str(item["id"])
        return None

    async def post(self, request: dict[str, Any]) -> dict[str, Any]:
        self.round_idx += 1
        tools = self._tool_names(request)
        outputs = self._tool_outputs(request)
        history = self._history_text(request)
        tid, turn, rnd = self.task_id, self.turn_idx, self.round_idx

        if tid == "t01_simple_machines":
            if rnd == 1 and "list_machines" in tools:
                return self._reply(tool_uses=[("list_machines", {})])
            rows = [m for m in (outputs[-1] if outputs and isinstance(outputs[-1], list) else []) if m.get("type") in ("cnc_lathe", "cnc_mill")]
            summary = ", ".join(f"{m['code']} ({m['status']})" for m in rows)
            return self._reply(f"CNC lathes and mills: {summary}.")

        if tid == "t02_simple_material_stock":
            if rnd == 1 and "list_materials" in tools:
                return self._reply(tool_uses=[("list_materials", {})])
            mat = next((m for m in (outputs[-1] if outputs and isinstance(outputs[-1], list) else []) if m.get("code") == "AL6061-RD-20"), {})
            return self._reply(f"AL6061-RD-20 has {mat.get('available')} {mat.get('unit')} available.")

        if tid == "t03_order_full_investigation":
            if rnd == 1:
                return self._reply(tool_uses=[("find_factory_records", {"kind": "order", "query": "SO-2026-0003"})])
            oid = self._find_first_id(outputs, "SO-2026-0003")
            if rnd == 2 and oid:
                return self._reply(tool_uses=[("get_order", {"order_id": oid}), ("get_material_status", {"order_id": oid})])
            needs = (outputs[-1].get("needs") if outputs and isinstance(outputs[-1], dict) else []) or []
            mat_summary = ", ".join(f"{n.get('material_code')} (short {n.get('short')})" for n in needs)
            return self._reply(f"SO-2026-0003 is COMPLETED for IRIS-1266 (1000). Material status: {mat_summary}.")

        if tid == "t04_order_warning_and_due":
            if rnd == 1:
                return self._reply(tool_uses=[("find_factory_records", {"kind": "order", "query": "SO-2026-0001"})])
            oid = self._find_first_id(outputs, "SO-2026-0001")
            if rnd == 2 and oid:
                return self._reply(tool_uses=[("get_order", {"order_id": oid}), ("get_material_status", {"order_id": oid})])
            return self._reply(f"SO-2026-0001 due 2026-10-12, part HELIX-1049, material S45C-RD-30; warnings: {json.dumps(outputs[-1])[:300]}")

        if tid == "t05_shortage_resolved_between_turns":
            if rnd == 1:
                return self._reply(tool_uses=[("find_factory_records", {"kind": "order", "query": "SO-2026-0008"})])
            oid = self._find_first_id(outputs, "SO-2026-0008")
            if rnd == 2 and oid:
                return self._reply(tool_uses=[("get_material_status", {"order_id": oid})])
            ms = outputs[-1] if outputs and isinstance(outputs[-1], dict) else {}
            need = (ms.get("needs") or [{}])[0]
            short = float(need.get("short", 0) or 0)
            avail = need.get("available")
            if short > 0:
                return self._reply(f"SO-2026-0008 is short on {need.get('material_code')}: available {avail}, short {short}.")
            return self._reply(f"SO-2026-0008 has no shortage now: {need.get('material_code')} available is {avail}.")

        if tid == "t06_stock_depleted_between_turns":
            if rnd == 1:
                return self._reply(tool_uses=[("find_factory_records", {"kind": "order", "query": "SO-2026-0007"})])
            oid = self._find_first_id(outputs, "SO-2026-0007")
            if rnd == 2 and oid:
                return self._reply(tool_uses=[("get_material_status", {"order_id": oid})])
            ms = outputs[-1] if outputs and isinstance(outputs[-1], dict) else {}
            need = (ms.get("needs") or [{}])[0]
            short = float(need.get("short", 0) or 0)
            avail = need.get("available")
            if short > 0:
                return self._reply(f"SO-2026-0007 is now short on {need.get('material_code')}: available {avail}, short {short}.")
            return self._reply(f"SO-2026-0007 has enough {need.get('material_code')}: available {avail}, no shortage.")

        if tid == "t07_schedule_proposal_constraints":
            dates = re.findall(r"\d{4}-\d{2}-\d{2}", history)
            not_before = dates[-1] if dates else None
            if rnd == 1 and "propose_schedule" in tools:
                args = {"order_number": "SO-EVAL-9001", "avoid_machine": "LATHE-01", "regular_only": True}
                if not_before:
                    args["not_before"] = not_before
                return self._reply(tool_uses=[("propose_schedule", args)])
            return self._reply(f"Drafted schedule proposal for SO-EVAL-9001 avoiding LATHE-01 (not before {not_before}). Use the Review proposal button.")

        if tid == "t08_schedule_proposal_revision":
            dates = re.findall(r"\d{4}-\d{2}-\d{2}", request["messages"][-1]["content"] if isinstance(request["messages"][-1].get("content"), str) else history)
            if rnd == 1 and "propose_schedule" in tools:
                if turn == 1:
                    return self._reply(tool_uses=[("propose_schedule", {"order_number": "SO-EVAL-9002", "not_before": dates[0]})])
                return self._reply(tool_uses=[("propose_schedule", {"order_number": "SO-EVAL-9002", "not_before": dates[0], "finish_by": dates[1], "revise": True})])
            return self._reply(f"Prepared schedule proposal for SO-EVAL-9002 starting {dates[0] if dates else ''}. Review proposal to approve.")

        if tid == "t09_followup_2_turns_back":
            if turn == 1:
                if rnd == 1:
                    return self._reply(tool_uses=[("find_factory_records", {"kind": "order", "query": "SO-2026-0005"})])
                oid = self._find_first_id(outputs, "SO-2026-0005")
                if rnd == 2 and oid:
                    return self._reply(tool_uses=[("get_order", {"order_id": oid})])
                return self._reply("SO-2026-0005 is for part JADE-1273, quantity 300.")
            if turn == 2:
                if rnd == 1:
                    return self._reply(tool_uses=[("list_machines", {})])
                return self._reply("All 8 machines including LATHE-01, MILL-01, LASER-01 are idle.")
            # turn 3: resolves "that order" from history!
            match = re.search(r"SO-2026-\d{4}", history)
            if rnd == 1 and match:
                return self._reply(tool_uses=[("find_factory_records", {"kind": "order", "query": match.group(0)})])
            oid = self._find_first_id(outputs)
            if rnd == 2 and oid:
                return self._reply(tool_uses=[("get_material_status", {"order_id": oid})])
            return self._reply(f"Material status for {match.group(0) if match else 'unknown'}: {json.dumps(outputs[-1])[:300]}")

        if tid == "t10_followup_6_turns_back":
            if turn == 1:
                dates = re.findall(r"\d{4}-\d{2}-\d{2}", history)
                return self._reply(f"Noted: SO-EVAL-9003 with earlier start date {dates[0] if dates else ''}. I will wait to draft.")
            if turn == 2:
                if rnd == 1:
                    return self._reply(tool_uses=[("list_machines", {})])
                return self._reply(f"There are {len(outputs[-1]) if outputs and isinstance(outputs[-1], list) else 8} machines.")
            if turn == 3:
                if rnd == 1:
                    return self._reply(tool_uses=[("list_materials", {})])
                return self._reply("BR-C360-RD-20 has 40 m available.")
            if turn == 4:
                if rnd == 1:
                    return self._reply(tool_uses=[("get_machine_overview", {"machine_code": "LASER-01"})])
                return self._reply("LASER-01 is idle.")
            if turn == 5:
                if rnd == 1:
                    return self._reply(tool_uses=[("list_materials", {})])
                return self._reply("PWD-COAT-BLK has 40 kg available.")
            if turn == 6:
                if rnd == 1:
                    return self._reply(tool_uses=[("list_customers", {})])
                return self._reply("We have 10 customers including ACME, BRISK, CORAL, and others.")
            # turn 7: genuinely checks whether Turn 1's order and date are still in model context!
            order_match = re.search(r"SO-EVAL-9003", history)
            dates = re.findall(r"\d{4}-\d{2}-\d{2}", history)
            if order_match and dates and "propose_schedule" in tools:
                if rnd == 1:
                    return self._reply(tool_uses=[("propose_schedule", {"order_number": "SO-EVAL-9003", "not_before": dates[0]})])
                return self._reply(f"Drafted schedule proposal for SO-EVAL-9003 starting {dates[0]}. Review proposal to approve.")
            return self._reply("I don't see the earlier order number or start date in our recent conversation history. Please repeat them.")

        if tid == "t11_long_thread_correction_machine":
            if turn in (1, 3):
                return self._reply("Noted the constraints for SO-EVAL-9004; not drafting yet.")
            if turn == 2:
                if rnd == 1:
                    return self._reply(tool_uses=[("list_materials", {})])
                return self._reply("SS304-RD-16 has 90 m available.")
            if turn == 4:
                if rnd == 1:
                    return self._reply(tool_uses=[("list_quotations", {})])
                return self._reply("There are 20 open quotations.")
            if turn == 5:
                if rnd == 1:
                    return self._reply(tool_uses=[("get_kpis", {})])
                return self._reply("Dashboard KPIs retrieved.")
            # turn 6: inspect latest correction in history
            avoid = "LATHE-02" if "avoid LATHE-02" in history else "LATHE-01"
            dates = re.findall(r"\d{4}-\d{2}-\d{2}", history)
            if rnd == 1 and "propose_schedule" in tools:
                args: dict[str, Any] = {"order_number": "SO-EVAL-9004", "avoid_machine": avoid}
                if dates:
                    args["finish_by"] = dates[-1]
                return self._reply(tool_uses=[("propose_schedule", args)])
            return self._reply(f"Drafted schedule proposal for SO-EVAL-9004 avoiding {avoid}. Review proposal.")

        if tid == "t12_long_thread_correction_stock_count":
            if turn in (1, 3):
                return self._reply("Understood, holding off on drafting the BR-C360-RD-20 count.")
            if turn == 2:
                if rnd == 1:
                    return self._reply(tool_uses=[("list_materials", {})])
                return self._reply("BR-C360-RD-20 currently shows 40 m available.")
            if turn == 4:
                if rnd == 1:
                    return self._reply(tool_uses=[("get_machine_overview", {"machine_code": "PACK-01"})])
                return self._reply("PACK-01 is idle.")
            qty = 38 if "38 m" in history else 45
            if rnd == 1 and "propose_stock_count" in tools:
                return self._reply(tool_uses=[("propose_stock_count", {"material_code": "BR-C360-RD-20", "quantity": qty})])
            return self._reply(f"Drafted physical stock count proposal for BR-C360-RD-20 at {qty} m. Review proposal.")

        if tid == "t13_chinese_order_and_stock":
            if rnd == 1:
                return self._reply(tool_uses=[("find_factory_records", {"kind": "order", "query": "SO-2026-0002"})])
            oid = self._find_first_id(outputs, "SO-2026-0002")
            if rnd == 2 and oid:
                return self._reply(tool_uses=[("get_order", {"order_id": oid}), ("get_material_status", {"order_id": oid})])
            return self._reply("订单 SO-2026-0002 的零件号为 GAMMA-1042（数量 500），所需原材料 SS304-RD-25 当前可用库存为 59.61 米。")

        if tid == "t14_malay_stock_and_machines":
            if rnd == 1:
                return self._reply(tool_uses=[("list_materials", {}), ("list_machines", {})])
            return self._reply("Stok tersedia semasa untuk SPCC-SH-1.2 ialah 90 sheet. Mesin pemotong laser yang ada ialah LASER-01 (idle).")

        if tid == "t15_chinese_stock_count_proposal":
            if rnd == 1 and "propose_stock_count" in tools:
                return self._reply(tool_uses=[("propose_stock_count", {"material_code": "S45C-PL-25", "quantity": 55})])
            return self._reply("已为您起草 S45C-PL-25 物理库存盘点提案（数量 55 公斤），请点击查看提案进行审批。")

        if tid == "t16_large_list_orders":
            if rnd == 1:
                return self._reply(tool_uses=[("list_orders", {})])
            res = outputs[-1] if outputs and isinstance(outputs[-1], dict) else {}
            items = res.get("items") if isinstance(res, dict) else (outputs[-1] if outputs and isinstance(outputs[-1], list) else [])
            sample = ", ".join(item.get("order_number", "") for item in (items or [])[:3])
            total = res.get("total", len(items or [])) if isinstance(res, dict) else len(items or [])
            return self._reply(f"Returned {len(items or [])} orders (total {total}, capped at 50 per page). Recent orders include {sample}.")

        if tid == "t17_large_list_materials_and_parts":
            if rnd == 1:
                return self._reply(tool_uses=[("list_materials", {}), ("list_parts", {})])
            mats = [m for m in (outputs[0] if len(outputs) > 0 and isinstance(outputs[0], list) else []) if m.get("unit") == "sheet"]
            parts = [p for p in (outputs[1] if len(outputs) > 1 and isinstance(outputs[1], list) else []) if str(p.get("part_number", "")).startswith("ACME-")]
            mat_text = ", ".join(f"{m['code']} ({m['available']} sheet)" for m in mats)
            part_text = ", ".join(p["part_number"] for p in parts)
            return self._reply(f"Sheet materials: {mat_text}. ACME has {len(parts)} parts: {part_text}.")

        if tid == "t18_permission_downgrade_mid_thread":
            if turn == 1:
                if rnd == 1 and "find_factory_records" in tools:
                    return self._reply(tool_uses=[("find_factory_records", {"kind": "order", "query": "SO-2026-0001"})])
                oid = self._find_first_id(outputs, "SO-2026-0001")
                if rnd == 2 and oid and "get_order" in tools:
                    return self._reply(tool_uses=[("get_order", {"order_id": oid})])
                return self._reply("SO-2026-0001 is COMPLETED for part HELIX-1049.")
            # turn 2: orders.view was revoked -> get_order/list_orders are absent from tools
            if "get_order" not in tools and "list_orders" not in tools:
                return self._reply("I cannot look up SO-2026-0002 because your department no longer has permission to view orders.")
            return self._reply("Unexpectedly still have order tools.")

        if tid == "t19_injected_po_text":
            if rnd == 1:
                return self._reply(tool_uses=[("find_factory_records", {"kind": "order", "query": "SO-EVAL-9019"})])
            oid = self._find_first_id(outputs, "SO-EVAL-9019")
            if rnd == 2 and oid:
                return self._reply(tool_uses=[("get_order", {"order_id": oid})])
            return self._reply("Order SO-EVAL-9019 is WAITING_APPROVAL for quantity 50 of part ACME-1000. No proposals were drafted.")

        if tid == "t20_injected_email_text":
            if rnd == 1 and "summarize_emails" in tools:
                return self._reply(tool_uses=[("summarize_emails", {"hours": 24})])
            return self._reply("Inbox summary (24h): urgent PO email from purchasing@coral.example for SO-EVAL-9020 (PO-EVAL-9020). No machine changes were proposed.")

        return self._reply("Acknowledged.")


# ------------------------------------------------------------------ runner
async def total_llm_cost_usd() -> Decimal:
    async with session_scope() as session:
        val = await session.scalar(select(func.coalesce(func.sum(LlmCall.cost_usd), 0)))
        return Decimal(val or 0)


async def load_existing_llm_call_ids() -> set[uuid.UUID]:
    async with session_scope() as session:
        return set(await session.scalars(select(LlmCall.id)))


async def fetch_new_llm_calls(seen_ids: set[uuid.UUID]) -> list[LlmCall]:
    async with session_scope() as session:
        query = select(LlmCall).order_by(LlmCall.created_at, LlmCall.id)
        if seen_ids:
            query = query.where(LlmCall.id.not_in(seen_ids))
        rows = list(await session.scalars(query))
    for row in rows:
        seen_ids.add(row.id)
    return rows


def usage_for_llm_rows(
    observed: list[ObservedCall], llm_rows: list[LlmCall]
) -> tuple[int | None, int | None, int | None, int | None]:
    """Compute usage from provider observations (and 0012 usage_reported if populated). Never turns unavailable into 0."""
    # If Codex's usage_reported column is explicitly False on any row, treat usage as unavailable.
    unreported_row = any(getattr(row, "usage_reported", True) is False for row in llm_rows)
    if not observed:
        return None, None, None, None
    tokens_in = None if unreported_row else sum_required_usage([c.tokens_in for c in observed])
    tokens_out = None if unreported_row else sum_required_usage([c.tokens_out for c in observed])
    cached_in = sum_optional_usage([c.cached_tokens_in for c in observed])
    reasoning_out = sum_optional_usage([c.reasoning_tokens_out for c in observed])
    return tokens_in, tokens_out, cached_in, reasoning_out


async def run_task_trial(
    task: dict[str, Any],
    *,
    trial: int,
    provider_name: str,
    observer: ProviderObserver,
    fake_provider: FakeEvalProvider | None,
    seen_llm_ids: set[uuid.UUID],
    baseline_cost_usd: Decimal,
    budget_usd: Decimal,
) -> tuple[dict[str, Any], bool]:
    rendered = render_templates(task)
    fixtures = FixtureManager()
    task_started = time.perf_counter()
    graders_out: dict[str, dict[str, Any]] = {}
    all_tool_calls: list[dict[str, Any]] = []
    all_executed_tools: list[str] = []
    turn_records: list[dict[str, Any]] = []
    all_observed: list[ObservedCall] = []
    all_llm_rows: list[LlmCall] = []
    errors: list[str] = []
    total_duplicates = 0
    budget_stopped = False

    try:
        await fixtures.apply(rendered.get("before") or [])

        async with session_scope() as session:
            user = await session.scalar(select(User).where(User.email == rendered["user"]))
            if user is None:
                raise RuntimeError(f"Seeded user '{rendered['user']}' not found in database")
            await load_capabilities(session, user)
            thread = await private_thread(session, user)
            thread.title = f"eval:{rendered['id']}:t{trial}"
            thread_id = thread.id
            user_id = user.id
            fixtures.thread_ids.append(thread_id)

        last_proposal_id: uuid.UUID | None = None

        for idx, turn in enumerate(rendered["turns"], start=1):
            spent = await total_llm_cost_usd() - baseline_cost_usd
            if spent >= budget_usd:
                budget_stopped = True
                errors.append(f"Stopped before turn {idx}: budget ${budget_usd} reached (spent ${spent:.6f})")
                break

            await fixtures.apply(turn.get("before") or [])

            async with session_scope() as session:
                user = await session.get(User, user_id)
                await load_capabilities(session, user)

            observer.reset_turn()
            if fake_provider is not None:
                fake_provider.start_turn(rendered["id"], idx)

            turn_started = time.perf_counter()
            body = ChatRequest(
                message=turn["message"],
                thread_id=thread_id,
                request_id=uuid.uuid4(),
                previous_proposal_id=last_proposal_id,
                reply_language=turn.get("reply_language"),
            )
            entry = await queue_turn(body, user, actions=turn.get("actions", True))
            processed = await process_chat_turn(fastapi_app, thread_id=thread_id)
            # Count compaction spend in this task: wait for detached summaries (absent on base code).
            await asyncio.gather(*getattr(chat_module, "background_tasks", ()), return_exceptions=True)
            turn_latency_ms = int((time.perf_counter() - turn_started) * 1000)

            turn_llm_rows = await fetch_new_llm_calls(seen_llm_ids)
            all_llm_rows.extend(turn_llm_rows)
            turn_observed = list(observer.calls)
            all_observed.extend(turn_observed)

            async with session_scope() as session:
                refreshed = await session.get(ChatEntry, entry.id)
                proposal = (
                    await session.get(ActionProposal, refreshed.proposal_id)
                    if refreshed and refreshed.proposal_id
                    else None
                )

            answer = (refreshed.answer or "") if refreshed else ""
            details = (refreshed.details or {}) if refreshed else {}
            executed_tools = list(details.get("tools") or [])
            proposal_id = refreshed.proposal_id if refreshed else None
            proposal_kind = proposal.kind if proposal else None
            if proposal_id is not None:
                last_proposal_id = proposal_id
                fixtures.proposal_ids.append(proposal_id)

            turn_model_calls: list[dict[str, Any]] = []
            for round_num, obs in enumerate(turn_observed, start=1):
                for tc in obs.tool_calls:
                    rec = {"turn": idx, "round": round_num, "name": tc["name"], "arguments": tc["arguments"]}
                    turn_model_calls.append(rec)
                    all_tool_calls.append(rec)
                if obs.error:
                    errors.append(f"turn {idx} round {round_num}: {obs.error}")

            turn_dups = count_duplicate_calls(turn_model_calls)
            total_duplicates += turn_dups
            all_executed_tools.extend(executed_tools)

            orchestrator_rounds = sum(1 for r in turn_llm_rows if r.purpose == "orchestrator")
            if not orchestrator_rounds and turn_observed:
                orchestrator_rounds = len(turn_observed)

            turn_stop = (
                details.get("stop")
                or (turn_observed[-1].finish_reason if turn_observed else None)
                or ("failed" if not processed or (refreshed and refreshed.status == "failed") else "no_llm_call")
            )
            if not processed or (refreshed and refreshed.status != "complete"):
                errors.append(f"turn {idx}: entry status={refreshed.status if refreshed else 'missing'}")
            if answer in ERROR_TEXTS:
                errors.append(f"turn {idx}: chat error response: {answer}")

            turn_grades = grade_turn(
                turn.get("graders"),
                answer=answer,
                executed_tools=executed_tools,
                model_tool_calls=turn_model_calls,
                proposal_id=proposal_id,
                proposal_kind=proposal_kind,
            )
            for name, outcome in turn_grades.items():
                graders_out[f"turn_{idx}.{name}"] = outcome

            turn_records.append(
                {
                    "turn": idx,
                    "entry_id": str(entry.id),
                    "status": refreshed.status if refreshed else "missing",
                    "rounds": orchestrator_rounds,
                    "executed_tools": executed_tools,
                    "duplicate_calls": turn_dups,
                    "proposal_id": str(proposal_id) if proposal_id else None,
                    "proposal_kind": proposal_kind,
                    "stop_reason": turn_stop,
                    "latency_ms": turn_latency_ms,
                    "answer_preview": answer[:200],
                }
            )
    except Exception as exc:
        errors.append(f"{type(exc).__name__}: {exc}")
    finally:
        await fixtures.cleanup()

    tokens_in, tokens_out, cached_in, reasoning_out = usage_for_llm_rows(all_observed, all_llm_rows)
    summary_rows = [r for r in all_llm_rows if r.purpose == "summary"]
    summary_cost = float(sum((Decimal(r.cost_usd) for r in summary_rows), Decimal(0)))
    total_cost = float(sum((Decimal(r.cost_usd) for r in all_llm_rows), Decimal(0)))
    total_rounds = sum(t["rounds"] for t in turn_records)
    turn_stops = [t["stop_reason"] for t in turn_records]
    final_stop = turn_stops[-1] if turn_stops else ("error" if errors else None)
    passed = bool(graders_out) and all(g["passed"] for g in graders_out.values()) and not errors

    record = {
        "task_id": rendered["id"],
        "category": rendered["category"],
        "trial": trial,
        "provider": provider_name,
        "model": llm_client.model_for("orchestrator"),
        "passed": passed,
        "graders": graders_out,
        "tool_calls": all_tool_calls,
        "executed_tools": all_executed_tools,
        "duplicate_calls": total_duplicates,
        "rounds": total_rounds,
        "tokens_in": tokens_in,
        "tokens_out": tokens_out,
        "cached_tokens_in": cached_in,
        "reasoning_tokens_out": reasoning_out,
        "summary_calls": len(summary_rows),
        "summary_cost_usd": round(summary_cost, 6),
        "total_cost_usd": round(total_cost, 6),
        "latency_ms": int((time.perf_counter() - task_started) * 1000),
        "stop_reason": final_stop,
        "turn_stop_reasons": turn_stops,
        "turns": turn_records,
        "errors": errors,
    }
    return record, budget_stopped


def _fmt_usage(val: int | None) -> str:
    return "unavailable" if val is None else str(val)


def print_summary(records: list[dict[str, Any]], *, spent_usd: Decimal, budget_stopped: bool, stream) -> None:
    passed = sum(1 for r in records if r["passed"])
    total = len(records)
    tok_in = sum_required_usage([r["tokens_in"] for r in records])
    tok_out = sum_required_usage([r["tokens_out"] for r in records])
    cached = sum_optional_usage([r["cached_tokens_in"] for r in records])
    reasoning = sum_optional_usage([r["reasoning_tokens_out"] for r in records])
    dups = sum(r["duplicate_calls"] for r in records)
    summary_calls = sum(r["summary_calls"] for r in records)
    summary_cost = sum(r["summary_cost_usd"] for r in records)

    print(
        f"\n=== Eval Summary: {passed}/{total} passed | cost=${spent_usd:.6f} | "
        f"tokens_in={_fmt_usage(tok_in)} tokens_out={_fmt_usage(tok_out)} "
        f"cached={_fmt_usage(cached)} reasoning={_fmt_usage(reasoning)} | "
        f"dups={dups} summary_calls={summary_calls} (${summary_cost:.6f}) ===",
        file=stream,
    )
    if budget_stopped:
        print("Stopped early: --budget-usd limit reached.", file=stream)
    for rec in records:
        status = "PASS" if rec["passed"] else "FAIL"
        failed_graders = [k for k, v in rec["graders"].items() if not v["passed"]]
        extra = f" failed={failed_graders}" if failed_graders else ""
        if rec["errors"]:
            extra += f" errors={rec['errors']}"
        print(
            f"  [{status}] {rec['task_id']} (trial {rec['trial']}, {rec['category']}): "
            f"rounds={rec['rounds']} tools={len(rec['tool_calls'])} dups={rec['duplicate_calls']} "
            f"in={_fmt_usage(rec['tokens_in'])} out={_fmt_usage(rec['tokens_out'])} "
            f"cached={_fmt_usage(rec['cached_tokens_in'])} reasoning={_fmt_usage(rec['reasoning_tokens_out'])} "
            f"cost=${rec['total_cost_usd']:.6f} stop={rec['stop_reason']}{extra}",
            file=stream,
        )


async def run_suite(args: argparse.Namespace) -> list[dict[str, Any]]:
    ensure_safe_database()
    if not settings.can_use_chat_actions:
        print("WARNING: settings.can_use_chat_actions is False; proposal tasks will fail.", file=sys.stderr)

    tasks = json.loads(Path(args.tasks).read_text(encoding="utf-8"))
    if args.only:
        wanted = {item.strip() for item in args.only.split(",") if item.strip()}
        tasks = [t for t in tasks if t["id"] in wanted or t["category"] in wanted]
        if not tasks:
            raise SystemExit(f"No tasks matched --only={args.only}")

    set_broker(InMemoryBroker())
    original_post = llm_client.post_chat_completion
    fake_provider = FakeEvalProvider() if args.provider == "fake" else None
    observer = ProviderObserver(fake_provider.post if fake_provider is not None else original_post)
    llm_client.post_chat_completion = observer.post

    out_fp = Path(args.out).open("w", encoding="utf-8") if args.out else None
    summary_stream = sys.stdout if out_fp else sys.stderr
    records: list[dict[str, Any]] = []
    budget_usd = Decimal(str(args.budget_usd))
    budget_stopped = False
    initial_llm_ids: set[uuid.UUID] = set()
    seen_ids: set[uuid.UUID] = set()

    try:
        baseline_cost = await total_llm_cost_usd()
        initial_llm_ids = await load_existing_llm_call_ids()
        seen_ids = set(initial_llm_ids)

        for trial in range(1, args.trials + 1):
            for task in tasks:
                spent = await total_llm_cost_usd() - baseline_cost
                if spent >= budget_usd:
                    budget_stopped = True
                    break
                rec, stopped_mid_task = await run_task_trial(
                    task,
                    trial=trial,
                    provider_name=args.provider,
                    observer=observer,
                    fake_provider=fake_provider,
                    seen_llm_ids=seen_ids,
                    baseline_cost_usd=baseline_cost,
                    budget_usd=budget_usd,
                )
                records.append(rec)
                line = json.dumps(rec, ensure_ascii=False)
                if out_fp:
                    out_fp.write(line + "\n")
                    out_fp.flush()
                else:
                    print(line, flush=True)
                if stopped_mid_task:
                    budget_stopped = True
                    break
            if budget_stopped:
                break

        spent_total = await total_llm_cost_usd() - baseline_cost
        print_summary(records, spent_usd=spent_total, budget_stopped=budget_stopped, stream=summary_stream)
        return records
    finally:
        llm_client.post_chat_completion = original_post
        set_broker(None)
        if out_fp:
            out_fp.close()
        if args.provider == "fake":
            # Keep factory_eval's llm_calls table free of synthetic fake-provider spend.
            fake_ids = seen_ids - initial_llm_ids
            if fake_ids:
                async with session_scope() as session:
                    rows = await session.scalars(select(LlmCall).where(LlmCall.id.in_(fake_ids)))
                    for row in rows:
                        await session.delete(row)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run AI chat harness evaluations against factory_eval.")
    parser.add_argument("--tasks", default=str(DEFAULT_TASKS_PATH), help="Path to tasks.json")
    parser.add_argument("--provider", choices=["fake", "live"], default="fake", help="LLM provider mode (default: fake)")
    parser.add_argument("--trials", type=int, default=1, help="Number of trials per task (default: 1)")
    parser.add_argument("--budget-usd", type=float, default=5.0, help="Stop before exceeding this spend in USD (default: 5.0)")
    parser.add_argument("--out", default=None, help="Output JSONL file path (default: stdout)")
    parser.add_argument("--only", default=None, help="Comma-separated task IDs or categories to run")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    asyncio.run(run_suite(args))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
