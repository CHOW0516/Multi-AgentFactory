"""Repeatable live acceptance pass for end-to-end thread compaction, worker restart, and failure recovery.

Drives the real runtime path (queue_turn -> process_chat_turn -> background maybe_compact)
against an isolated acceptance database (factory_accept) with AI_CHAT_INPUT_BUDGET=8000.

Two-process usage (verifies restart persistence):
    # Process 1: runs turns to trigger compaction #1 (summary_version 0 -> 1)
    AI_CHAT_INPUT_BUDGET=8000 python -m evals.acceptance_compaction --phase part1 --state /app/evals/.acceptance_state.json --budget-usd 0.80
    # Process 2: new process resumes the same thread, verifies recall, injects 1 compaction failure,
    # verifies backoff + compaction #2 (summary_version 1 -> 2), and verifies post-compaction recall
    AI_CHAT_INPUT_BUDGET=8000 python -m evals.acceptance_compaction --phase part2 --state /app/evals/.acceptance_state.json --budget-usd 0.80
"""

from __future__ import annotations

import argparse
import asyncio
import json
import re
import uuid
from decimal import Decimal
from pathlib import Path
from typing import Any

from sqlalchemy import select

from app.api import chat, chat_context
from app.core.config import settings
from app.core.db import session_scope
from app.core.permissions import load_capabilities
from app.llm.client import LlmUnavailable
from app.llm.tokens import estimate_tokens
from app.main import app as fastapi_app
from app.messaging import InMemoryBroker, set_broker
from app.models import ActionProposal, ChatEntry, ChatThread, Order, User
from app.orchestrator.chat_threads import private_thread
from app.schemas.api import ChatRequest
from evals.run_eval import (
    FixtureManager,
    database_name_from_url,
    render_templates,
    total_llm_cost_usd,
)

ORDER_NUMBER = "SO-ACC-9100"
BUDGET_SAFETY_MARGIN = Decimal("0.04")


def ensure_acceptance_db() -> str:
    db_name = database_name_from_url(settings.database_url)
    if db_name in ("", "factory", "factory_eval") or not any(
        tag in db_name.lower() for tag in ("accept", "test")
    ):
        raise SystemExit(
            f"Refusing to run acceptance pass against '{db_name or '(empty)'}'. "
            "Target 'factory_accept' (or a test DB); never touch 'factory' or 'factory_eval'."
        )
    return db_name


async def check_budget(budget_usd: Decimal, label: str) -> Decimal:
    spent = await total_llm_cost_usd()
    if spent >= budget_usd - BUDGET_SAFETY_MARGIN:
        raise RuntimeError(
            f"Budget stop before {label}: spent=${spent:.6f} is within ${BUDGET_SAFETY_MARGIN} of cap ${budget_usd:.2f}"
        )
    return spent


async def uncompacted_stats(thread_id: uuid.UUID) -> tuple[int, int, int, dict | None]:
    async with session_scope() as session:
        thread = await session.get(ChatThread, thread_id)
        summary = thread.summary if thread and isinstance(thread.summary, dict) else None
        version = thread.summary_version if thread else 0
        prev_through = int(summary["covers_through"]) if summary and isinstance(summary.get("covers_through"), int) else 0
        rows = list(
            await session.scalars(
                select(ChatEntry)
                .where(
                    ChatEntry.thread_id == thread_id,
                    ChatEntry.kind == "turn",
                    ChatEntry.status == "complete",
                    ChatEntry.position > prev_through,
                    ChatEntry.answer.is_not(None),
                    ChatEntry.content.is_not(None),
                )
                .order_by(ChatEntry.position.asc())
            )
        )
        tokens = sum(estimate_tokens(r.content or "") + estimate_tokens(r.answer or "") for r in rows)
        return version, len(rows), tokens, summary


async def send_turn(
    thread_id: uuid.UUID,
    user_id: uuid.UUID,
    message: str,
    *,
    budget_usd: Decimal,
    label: str,
    last_proposal_id: uuid.UUID | None = None,
) -> dict[str, Any]:
    spent_before = await check_budget(budget_usd, label)
    async with session_scope() as session:
        user = await session.get(User, user_id)
        await load_capabilities(session, user)
    body = ChatRequest(
        message=message,
        thread_id=thread_id,
        request_id=uuid.uuid4(),
        previous_proposal_id=last_proposal_id,
    )
    entry = await chat.queue_turn(body, user, actions=True)
    processed = await chat.process_chat_turn(fastapi_app, thread_id=thread_id)
    # Wait for the real post-commit background compaction task(s) spawned by process_chat_turn.
    if chat.background_tasks:
        await asyncio.gather(*list(chat.background_tasks))

    async with session_scope() as session:
        refreshed = await session.get(ChatEntry, entry.id)
        proposal = (
            await session.get(ActionProposal, refreshed.proposal_id)
            if refreshed and refreshed.proposal_id
            else None
        )
    version, uncomp_count, uncomp_tokens, _ = await uncompacted_stats(thread_id)
    spent_after = await total_llm_cost_usd()
    return {
        "label": label,
        "position": refreshed.position if refreshed else None,
        "processed": processed,
        "status": refreshed.status if refreshed else "missing",
        "answer": (refreshed.answer or "") if refreshed else "",
        "details": (refreshed.details or {}) if refreshed else {},
        "proposal_id": str(refreshed.proposal_id) if refreshed and refreshed.proposal_id else None,
        "proposal_kind": proposal.kind if proposal else None,
        "summary_version": version,
        "uncompacted_turns": uncomp_count,
        "uncompacted_tokens": uncomp_tokens,
        "turn_cost_usd": round(float(spent_after - spent_before), 6),
        "total_spend_usd": round(float(spent_after), 6),
    }


def check_survival(text: str, *, d_old: str, d_new: str, d_finish: str) -> dict[str, bool]:
    """Check survival of all required acceptance categories in a summary JSON or answer string."""
    return {
        "order_id_SO_ACC_9100": bool(re.search(r"SO-ACC-9100", text, re.I)),
        "machine_id_LATHE_02": bool(re.search(r"LATHE-02", text, re.I)),
        "material_ids_AL6061_AL7075": bool(re.search(r"AL6061-RD-20", text, re.I))
        and bool(re.search(r"AL7075-PL-15", text, re.I)),
        "quantities_with_units": bool(re.search(r"100\s*(pcs|pieces|units)?", text, re.I))
        and bool(re.search(r"90\.18\s*m", text, re.I))
        and bool(re.search(r"60\.45\s*kg", text, re.I)),
        "dates_corrected_start_finish": (d_new in text) and (d_finish in text),
        "correction_latest_wins": bool(re.search(r"avoid[^\n]{0,40}LATHE-02|LATHE-02[^\n]{0,40}avoid", text, re.I)),
        "unresolved_request_SO_2026_0008": bool(re.search(r"SO-2026-0008", text, re.I))
        and bool(re.search(r"AL7075-PL-15", text, re.I)),
        "proposal_reference": bool(re.search(r"proposal|schedule|draft", text, re.I)),
    }


def _shift_log_prompt(batch_num: int) -> str:
    """Realistic multi-paragraph factory shift handover note (~1,100 tokens) to exercise budget compaction cheaply."""
    entries = [
        f"- Shift batch {batch_num}.{i}: Operator checked spindle runout (0.008 mm), coolant concentration (7.2%), "
        f"chip conveyor clearance, and tool wear offsets on LATHE-01, LATHE-02, MILL-01, MILL-02, LASER-01, and BRAKE-01; "
        f"verified safety interlocks, pallet staging for ACME/BRISK/CORAL/DELTA/HELIX parts, and calibration stickers on QC-01."
        for i in range(1, 15)
    ]
    return (
        f"Shift handover log #{batch_num} for thread archival (do not call tools or draft any proposals; "
        "reply with a concise 3-bullet operational acknowledgement):\n" + "\n".join(entries)
    )


async def run_part1(state_path: Path, budget_usd: Decimal) -> None:
    ensure_acceptance_db()
    if settings.ai_chat_input_budget != 8000:
        raise SystemExit(f"Expected AI_CHAT_INPUT_BUDGET=8000, got {settings.ai_chat_input_budget}")

    set_broker(InMemoryBroker())
    fixtures = FixtureManager()
    try:
        log: list[dict[str, Any]] = []
        if state_path.exists():
            prev = json.loads(state_path.read_text(encoding="utf-8"))
            thread_id = uuid.UUID(prev["thread_id"])
            user_id = uuid.UUID(prev["user_id"])
            dates = prev["dates"]
            last_proposal_id = uuid.UUID(prev["proposal_id"]) if prev.get("proposal_id") else None
            log = list(prev.get("part1_log") or [])
        else:
            dates = render_templates({"d_old": "{{today+3d}}", "d_new": "{{today+4d}}", "d_finish": "{{today+14d}}"})
            await fixtures.apply(
                [
                    {
                        "action": "create_pending_order",
                        "order_number": ORDER_NUMBER,
                        "po_number": "PO-ACC-9100",
                        "customer_code": "BRISK",
                        "part_number": "BRISK-1147",
                        "quantity": 100,
                        "due_days_ahead": 20,
                    }
                ]
            )

            async with session_scope() as session:
                user = await session.scalar(select(User).where(User.email == "manager@factory.local"))
                if user is None:
                    raise RuntimeError("Seeded manager@factory.local not found")
                thread = await private_thread(session, user)
                thread.title = "acceptance:compaction"
                thread_id = thread.id
                user_id = user.id

            turns_plan = [
                (
                    "T1_initial_facts",
                    f"We are planning order {ORDER_NUMBER} (100 pcs of BRISK-1147). Initial constraint: avoid LATHE-01 "
                    f"and start no earlier than {dates['d_old']}. Do not draft a schedule yet. "
                    "Also keep this open question unresolved for our store review later (do not answer it now): "
                    "whether we need to purchase more AL7075-PL-15 for order SO-2026-0008. Acknowledge briefly.",
                ),
                (
                    "T2_correction",
                    f"Correction on {ORDER_NUMBER}: LATHE-01 is actually fine — instead we MUST avoid LATHE-02, "
                    f"change the earliest start date to {dates['d_new']} (replacing {dates['d_old']}), "
                    f"and target finish by {dates['d_finish']}. Also note our store check confirmed "
                    "90.18 m of AL6061-RD-20 and 60.45 kg of AL7075-PL-15 on hand. Do not draft yet; acknowledge briefly.",
                ),
                (
                    "T3_schedule_proposal",
                    f"Now please draft the schedule proposal for order {ORDER_NUMBER} avoiding LATHE-02, "
                    f"not before {dates['d_new']}, finish by {dates['d_finish']}, regular hours only.",
                ),
                ("T4_machines_brief", "Briefly list all 8 factory machines (code and status, one line each)."),
                ("T5_order_0003", "Briefly check order SO-2026-0003: part number, quantity, and material shortages."),
                ("T6_order_0001", "Briefly check order SO-2026-0001: part number, due date, and material data warning."),
            ]

            last_proposal_id = None
            for label, msg in turns_plan:
                res = await send_turn(
                    thread_id, user_id, msg, budget_usd=budget_usd, label=label, last_proposal_id=last_proposal_id
                )
                if res["proposal_id"]:
                    last_proposal_id = uuid.UUID(res["proposal_id"])
                log.append(res)
                print(
                    f"[part1] {label}: pos={res['position']} status={res['status']} prop={res['proposal_kind']} "
                    f"v={res['summary_version']} uncomp={res['uncompacted_turns']}/{res['uncompacted_tokens']}tok "
                    f"turn=${res['turn_cost_usd']:.4f} total=${res['total_spend_usd']:.4f}"
                )

        version, uncomp_turns, uncomp_tokens, summary_v1 = await uncompacted_stats(thread_id)
        for batch in range(1, 6):
            if version >= 1:
                break
            prompt = (
                "Acknowledge shift handover archive received in one short line (do not call tools or draft)."
                if uncomp_turns >= chat_context.COMPACT_KEEP_RECENT and uncomp_tokens > 4000
                else _shift_log_prompt(batch)
            )
            res = await send_turn(
                thread_id,
                user_id,
                prompt,
                budget_usd=budget_usd,
                label=f"T_log_{batch}",
                last_proposal_id=last_proposal_id,
            )
            log.append(res)
            version, uncomp_turns, uncomp_tokens, summary_v1 = await uncompacted_stats(thread_id)
            print(
                f"[part1] T_log_{batch}: pos={res['position']} v={res['summary_version']} "
                f"uncomp={res['uncompacted_turns']}/{res['uncompacted_tokens']}tok "
                f"turn=${res['turn_cost_usd']:.4f} total=${res['total_spend_usd']:.4f}"
            )

        summary_json_text = json.dumps(summary_v1, ensure_ascii=False) if summary_v1 else ""
        survival_v1 = check_survival(summary_json_text, **dates) if summary_v1 else {}
        state = {
            "thread_id": str(thread_id),
            "user_id": str(user_id),
            "order_number": ORDER_NUMBER,
            "proposal_id": str(last_proposal_id) if last_proposal_id else None,
            "dates": dates,
            "summary_version_v1": version,
            "summary_v1": summary_v1,
            "survival_summary_v1": survival_v1,
            "part1_log": [{k: v for k, v in item.items() if k != "answer"} for item in log],
        }
        state_path.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"\n[part1] DONE: summary_version={version}, covers_through={summary_v1.get('covers_through') if summary_v1 else None}")
        print("[part1] summary_v1 survival:", json.dumps(survival_v1))
        print("[part1] summary_v1 excerpt:", json.dumps(summary_v1, ensure_ascii=False)[:1800])
    finally:
        set_broker(None)


async def cleanup_acceptance_order(order_number: str) -> None:
    async with session_scope() as session:
        order = await session.scalar(select(Order).where(Order.order_number == order_number))
        if order is not None:
            proposals = list(
                await session.scalars(select(ActionProposal).where(ActionProposal.target_id == order.id))
            )
            prop_ids = [p.id for p in proposals]
            if prop_ids:
                for entry in await session.scalars(
                    select(ChatEntry).where(ChatEntry.proposal_id.in_(prop_ids))
                ):
                    entry.proposal_id = None
                await session.flush()
            for prop in proposals:
                await session.delete(prop)
            await session.flush()
            await session.delete(order)


async def run_part2(state_path: Path, budget_usd: Decimal) -> None:
    ensure_acceptance_db()
    if settings.ai_chat_input_budget != 8000:
        raise SystemExit(f"Expected AI_CHAT_INPUT_BUDGET=8000, got {settings.ai_chat_input_budget}")

    state = json.loads(state_path.read_text(encoding="utf-8"))
    thread_id = uuid.UUID(state["thread_id"])
    user_id = uuid.UUID(state["user_id"])
    dates = state["dates"]
    summary_v1 = state["summary_v1"]
    v1 = int(state["summary_version_v1"])
    last_proposal_id = uuid.UUID(state["proposal_id"]) if state.get("proposal_id") else None

    set_broker(InMemoryBroker())
    orig_summary_call_ai = chat_context.call_ai
    try:
        # Confirm fresh process state and persisted v1 summary.
        cur_v, cur_uncomp, cur_toks, cur_summary = await uncompacted_stats(thread_id)
        assert cur_v == v1 and cur_v >= 1, f"Expected persisted summary_version >= 1, got {cur_v}"
        assert thread_id not in chat_context._FAILED_AT_POSITION

        # Arm single compaction failure BEFORE recall1 so recall1 always runs against persisted v1
        # and if recall1 itself pushes past threshold, that triggers the 1 injected failure cleanly.
        injected_failures = 0
        summary_calls_seen = 0

        async def fail_once_call_ai(*args, **kwargs):
            nonlocal injected_failures, summary_calls_seen
            summary_calls_seen += 1
            if injected_failures == 0:
                injected_failures += 1
                raise LlmUnavailable("Acceptance injected single compaction failure")
            return await orig_summary_call_ai(*args, **kwargs)

        chat_context.call_ai = fail_once_call_ai

        # Step A: Post-restart recall check (verifies new process uses stored summary).
        recall1 = await send_turn(
            thread_id,
            user_id,
            f"From our earlier conversation (do not draft anything new), concisely confirm: "
            f"(1) the latest corrected machine to avoid and start/finish dates for {ORDER_NUMBER} "
            "(and what old machine/date they replaced), "
            f"(2) whether a schedule proposal was already drafted for {ORDER_NUMBER}, "
            "(3) the exact quantities with units we noted for BRISK-1147, AL6061-RD-20, and AL7075-PL-15, and "
            "(4) the unresolved open question we saved for later.",
            budget_usd=budget_usd,
            label="P2_R1_post_restart_recall",
            last_proposal_id=last_proposal_id,
        )
        recall1_survival = check_survival(recall1["answer"], **dates)
        print(
            f"[part2] P2_R1_post_restart_recall: summarised={recall1['details'].get('summarised')} "
            f"v={recall1['summary_version']} injected={injected_failures} total=${recall1['total_spend_usd']:.4f}"
        )
        print("[part2] recall1 survival:", json.dumps(recall1_survival))
        print("[part2] recall1 answer:", recall1["answer"][:800])

        # Step B: If recall1 did not yet trigger the injected compaction failure, push past threshold now.
        fail_turn = recall1 if injected_failures >= 1 else None
        for batch in range(10, 15):
            if injected_failures >= 1:
                break
            fail_turn = await send_turn(
                thread_id,
                user_id,
                _shift_log_prompt(batch),
                budget_usd=budget_usd,
                label=f"P2_F{batch}_trigger_injected_failure",
                last_proposal_id=last_proposal_id,
            )
            print(
                f"[part2] P2_F{batch}: injected={injected_failures} v={fail_turn['summary_version']} "
                f"uncomp={fail_turn['uncompacted_turns']}/{fail_turn['uncompacted_tokens']}tok total=${fail_turn['total_spend_usd']:.4f}"
            )

        v_after_fail, _, _, summary_after_fail = await uncompacted_stats(thread_id)
        backoff_engaged = thread_id in chat_context._FAILED_AT_POSITION
        failure_check = {
            "injected_failures": injected_failures,
            "turn_answered": fail_turn["status"] == "complete" and bool(fail_turn["answer"]),
            "version_unchanged": v_after_fail == v1,
            "previous_summary_intact": summary_after_fail == summary_v1,
            "backoff_engaged": backoff_engaged,
        }
        print("[part2] failure_check:", json.dumps(failure_check))

        # Step C: 3 brief turns during backoff (must NOT retry summary call), then 4th turn lifts backoff -> Compaction #2!
        backoff_turns_summary_calls = []
        backoff_prompts = [
            "Note for our shift log: machine MILL-02 will run 250 pcs of GAMMA-1042 using 59.61 m of SS304-RD-25. Do not draft; reply in one line.",
            "Confirm whether PACK-01 is idle in one short line.",
            "Confirm whether LASER-01 is idle in one short line.",
        ]
        for i, prompt in enumerate(backoff_prompts, start=1):
            before_calls = summary_calls_seen
            res = await send_turn(
                thread_id, user_id, prompt, budget_usd=budget_usd, label=f"P2_B{i}_during_backoff", last_proposal_id=last_proposal_id
            )
            backoff_turns_summary_calls.append(summary_calls_seen - before_calls)
            print(
                f"[part2] P2_B{i}_during_backoff: summary_calls_delta={summary_calls_seen - before_calls} "
                f"v={res['summary_version']} uncomp={res['uncompacted_turns']}/{res['uncompacted_tokens']}tok total=${res['total_spend_usd']:.4f}"
            )

        # 4th turn after failure lifts COMPACT_KEEP_RECENT=4 backoff -> triggers Compaction #2 (summary_version 1 -> 2).
        c2_turn = await send_turn(
            thread_id,
            user_id,
            "Confirm whether BRAKE-01 is idle in one short line.",
            budget_usd=budget_usd,
            label="P2_C2_lift_backoff_compact2",
            last_proposal_id=last_proposal_id,
        )
        v2, _, _, summary_v2 = await uncompacted_stats(thread_id)
        if v2 < v1 + 1:
            # If uncompacted tokens were somehow still <= 4000, add one verbose turn.
            c2_turn = await send_turn(
                thread_id,
                user_id,
                "List all 30 materials with exact codes, names, stock, available, and units in a full Markdown table.",
                budget_usd=budget_usd,
                label="P2_C2b_compact2_push",
                last_proposal_id=last_proposal_id,
            )
            v2, _, _, summary_v2 = await uncompacted_stats(thread_id)

        print(
            f"[part2] compaction_2: version={v1}->{v2} "
            f"covers_through={summary_v1.get('covers_through')}->{summary_v2.get('covers_through') if summary_v2 else None} "
            f"backoff_cleared={thread_id not in chat_context._FAILED_AT_POSITION} total=${c2_turn['total_spend_usd']:.4f}"
        )
        summary_v2_survival = check_survival(json.dumps(summary_v2, ensure_ascii=False), **dates) if summary_v2 else {}
        print("[part2] summary_v2 survival:", json.dumps(summary_v2_survival))
        print("[part2] summary_v2 excerpt:", json.dumps(summary_v2, ensure_ascii=False)[:1400])

        # Step D: Final recall check after Compaction #2.
        recall2 = await send_turn(
            thread_id,
            user_id,
            f"Final recap from our full conversation (do not draft anything): "
            f"(1) order {ORDER_NUMBER} part, quantity+unit, latest avoided machine, and corrected start/finish dates, "
            "(2) our noted stock quantities with units for AL6061-RD-20 and AL7075-PL-15, "
            "(3) the schedule proposal status/reference for SO-ACC-9100, and "
            "(4) the unresolved open question for SO-2026-0008.",
            budget_usd=budget_usd,
            label="P2_R2_post_compact2_recall",
            last_proposal_id=last_proposal_id,
        )
        recall2_survival = check_survival(recall2["answer"], **dates)
        final_spend = await total_llm_cost_usd()
        print(
            f"[part2] P2_R2_post_compact2_recall: summarised={recall2['details'].get('summarised')} "
            f"v={recall2['summary_version']} final_spend=${float(final_spend):.6f}"
        )
        print("[part2] recall2 survival:", json.dumps(recall2_survival))
        print("[part2] recall2 answer:", recall2["answer"][:900])

        report = {
            "thread_id": str(thread_id),
            "dates": dates,
            "summary_version_v1": v1,
            "summary_version_v2": v2,
            "covers_through_v1": summary_v1.get("covers_through") if summary_v1 else None,
            "covers_through_v2": summary_v2.get("covers_through") if summary_v2 else None,
            "failure_check": failure_check,
            "backoff_turns_summary_calls": backoff_turns_summary_calls,
            "backoff_cleared_after_c2": thread_id not in chat_context._FAILED_AT_POSITION,
            "recall1_summarised": recall1["details"].get("summarised"),
            "recall2_summarised": recall2["details"].get("summarised"),
            "survival_summary_v1": state["survival_summary_v1"],
            "survival_recall1": recall1_survival,
            "survival_summary_v2": summary_v2_survival,
            "survival_recall2": recall2_survival,
            "final_spend_usd": round(float(final_spend), 6),
        }
        print("\n=== ACCEPTANCE_REPORT_JSON ===")
        print(json.dumps(report, indent=2, ensure_ascii=False))
    finally:
        chat_context.call_ai = orig_summary_call_ai
        await cleanup_acceptance_order(state["order_number"])
        set_broker(None)
        state_path.unlink(missing_ok=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Live acceptance test for compaction, restart, and failure recovery.")
    parser.add_argument("--phase", choices=["part1", "part2"], required=True)
    parser.add_argument("--state", default="/app/evals/.acceptance_state.json")
    parser.add_argument("--budget-usd", type=float, default=0.80)
    args = parser.parse_args()
    budget = Decimal(str(args.budget_usd))
    if args.phase == "part1":
        asyncio.run(run_part1(Path(args.state), budget))
    else:
        asyncio.run(run_part2(Path(args.state), budget))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
