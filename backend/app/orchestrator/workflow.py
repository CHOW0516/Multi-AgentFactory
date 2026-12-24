"""State transitions are persisted before the worker dispatches the next task."""

import logging
import uuid
from datetime import UTC, date, datetime, timedelta

from fastapi.encoders import jsonable_encoder
from sqlalchemy import func, select

from app.agents.monitoring import reported_output
from app.api.settings import effective_settings
from app.core.audit import write_audit
from app.core.config import settings
from app.core.db import session_scope
from app.core.permissions import alert_users, users_with
from app.messaging import publish_task
from app.models import (
    CLOSED_ORDER_STATES,
    RETIRED_STATES,
    AgentMessage,
    Approval,
    AuditLog,
    Order,
    PurchaseRequest,
    ScheduleSlot,
    User,
    WorkflowRun,
)
from app.schemas.contracts import ACTIONS, EVENTS

from . import stock_watch
from .cleanup import release_order_resources
from .finish import finish_order
from .outbox import emit, notify, notify_once

logger = logging.getLogger(__name__)

# Orders that are being made or are finished. A revised or duplicate PO never releases these
# automatically; sales and the manager decide.
PRODUCTION_STATES = ("IN_PRODUCTION", "COMPLETED")

# How long each task may take before the orchestrator gives up and sends it again.
# A retry while the first attempt still runs wastes AI calls, so these are generous.
TASK_TIMEOUT_SECONDS = {
    "extract_document": 300,
    "plan_order": 240,
    "replan_for_machine": 600,
    "draft_customer_reply": 180,
}


def task_timeout(action):
    return max(TASK_TIMEOUT_SECONDS.get(action, 0), settings.task_default_timeout_seconds)


async def roles(session, *names):
    return list(
        await session.scalars(select(User).where(User.role.in_(names), User.is_active).order_by(User.id))
    )


async def lock_order(session, order_id):
    return await session.scalar(select(Order).where(Order.id == order_id).with_for_update())


async def find_run(session, order_id):
    return await session.scalar(select(WorkflowRun).where(WorkflowRun.order_id == order_id))


async def transition(session, order, run, state, *, details=None):
    previous = run.state
    if previous == state:
        return
    order.status = run.state = state
    audit = await write_audit(
        session, "orchestrator", "state_changed", "order", order.id, {"state": previous},
        {"state": state, **jsonable_encoder(details or {})},
    )
    audit.created_at = datetime.now(UTC)
    emit(session, "event.order.state_changed", dict(order_id=order.id, from_state=previous, to_state=state))
    if state in CLOSED_ORDER_STATES:
        await release_order_resources(session, order.id, state)


def update(run, **values):
    run.attempts = (run.attempts or {}) | jsonable_encoder(values)


def schedule(run, agent, action, **payload):
    update(run, task=dict(agent=agent, action=action, payload=payload, attempt=1, key=uuid.uuid4()))
    run.pending_message_id = None
    run.next_timeout_at = None


def clear(run):
    update(run, task=None)
    run.pending_message_id = None
    run.next_timeout_at = None


def order_task(run, agent, action, **payload):
    schedule(run, agent, action, order_id=run.order_id, **payload)


async def start(session, order, document_id):
    if await find_run(session, order.id) or not document_id:
        return
    run = WorkflowRun(order_id=order.id, state="RECEIVED", attempts={})
    session.add(run)
    order.status = "RECEIVED"
    audit = await write_audit(
        session, "orchestrator", "state_changed", "order", order.id, after={"state": "RECEIVED"}
    )
    audit.created_at = datetime.now(UTC)
    emit(session, "event.order.state_changed", dict(order_id=order.id, from_state=None, to_state="RECEIVED"))
    schedule(run, "order", "extract_document", document_id=document_id)


async def check_material(session, order, run, state="VERIFIED"):
    await transition(session, order, run, state)
    order_task(run, "material", "check_and_hold")


async def advance_po_review(session, order, run, *, review_complete=False):
    if review_complete:
        update(run, po_review_complete=True)
    meta = run.attempts or {}
    if not meta.get("po_review_complete") or run.state not in ("EXTRACTED", "NEEDS_FIELD_CHECK"):
        return
    candidates = await refresh_design_matches(session, order, run)
    await transition(session, order, run, "DESIGNING", details={"previous_design_found": bool(candidates)})


async def refresh_design_matches(session, order, run):
    from .design import find_reusable_designs

    missing = []
    candidates = await find_reusable_designs(session, order, unavailable=missing)
    update(run, design_lookup_complete=True, drawing_recovery_checked=True, reuse_candidate=None,
           reuse_candidates=candidates, missing_design_file=missing[0] if missing and not candidates else None)
    run.next_timeout_at = datetime.now(UTC) + timedelta(seconds=30) if candidates else None
    return candidates


async def verify_reuse_candidates(session, order, run, now):
    from .design import reusable_plan

    meta = run.attempts or {}
    candidates = meta.get("reuse_candidates", [])
    if not meta.get("drawing_recovery_checked"):
        update(run, drawing_recovery_checked=True)
        if not any(meta.get(key) for key in ("reuse_selection", "reuse_decision", "design_draft", "approved_design")):
            remaining = await refresh_design_matches(session, order, run)
            if remaining != candidates:
                emit(session, "event.order.state_changed", dict(order_id=order.id, from_state=run.state, to_state=run.state))
            return
    missing = []
    remaining = [item for item in candidates if await reusable_plan(session, order, item, unavailable=missing)]
    run.next_timeout_at = now + timedelta(seconds=30) if remaining else None
    if remaining != candidates:
        update(run, reuse_candidates=remaining, missing_design_file=missing[0] if missing and not remaining else None)
        emit(session, "event.order.state_changed", dict(order_id=order.id, from_state=run.state, to_state=run.state))


async def plan_schedule(session, order, run, ready_date):
    from .chat_threads import record_po_update

    waits = bool((run.attempts or {}).get("material_incoming"))
    update(run, schedule_blockers=[], planned_twice=False)
    await transition(session, order, run,
                     "MATERIAL_CHECKED" if run.state in ("VERIFIED", "MATERIALS_WAITING") else "REPLAN_NEEDED",
                     details={"waits_for_material": True} if waits else None)
    if not waits:
        await record_po_update(session, order, "materials_ready")
    order_task(run, "planning", "plan_order", material_ready_date=ready_date)


async def block_schedule(session, order, run, changes):
    await cancel_approval(session, order.id)
    update(run, schedule_blockers=changes)
    await transition(session, order, run, "SCHEDULE_BLOCKED", details={"reason": " ".join(changes)})


AUTO_REPLANS = 2


async def replan_or_block(session, order, run, changes):
    """An approved plan went stale (holds expired, a slot was taken): make a new plan for approval by itself.
    After AUTO_REPLANS tries in a row it stops and waits for a manager's Re-plan, so it can never loop."""
    tries = (run.attempts or {}).get("auto_replans", 0)
    if tries >= AUTO_REPLANS:
        await block_schedule(session, order, run, changes)
        return
    update(run, auto_replans=tries + 1, changes=changes, schedule_blockers=[])
    await release(session, order, run, "replan")
    notify(
        session,
        await alert_users(session, "approvals.decide"),
        "plan_refreshing",
        f"New plan coming for {order.order_number}",
        " ".join(changes) + " A new plan is being made; you will be asked to approve it.",
        link=f"/orders/{order.id}?stage=schedule",
    )


async def cancel_approval(session, order_id):
    rows = await session.scalars(
        select(Approval).where(Approval.order_id == order_id, Approval.status == "waiting")
    )
    for row in rows:
        row.status = "cancelled"


async def create_approval(session, order, run, option_ids, approval_type="order", changes=None):
    await cancel_approval(session, order.id)
    managers = await users_with(session, "approvals.decide", include_admins=False) or await users_with(
        session, "approvals.decide"
    )
    row = Approval(
        order_id=order.id,
        approval_type=approval_type,
        what_changed=changes,
        approver_id=managers[0].id if managers else None,
    )
    session.add(row)
    await session.flush()
    update(run, approval_id=row.id, option_ids=option_ids, recheck_changes=[])
    await transition(session, order, run, "WAITING_APPROVAL")
    emit(
        session,
        "event.approval.created",
        dict(approval_id=row.id, order_id=order.id, approval_type=approval_type),
    )
    notify(
        session, managers, "approval_created", f"Approval needed for {order.order_number}", link=f"/orders/{order.id}?stage=schedule"
    )


async def release(session, order, run, purpose):
    await cancel_approval(session, order.id)
    await transition(session, order, run, "DECLINED" if purpose == "decline" else "REPLAN_NEEDED")
    update(run, release_purpose=purpose)
    if purpose == "replan":
        order_task(run, "planning", "release_plan")
    else:
        order_task(run, "material", "release_holds")


async def fail(session, order, run, error):
    if (run.attempts or {}).get("lost_material"):
        # A side check on a confirmed order. Report what is known; the order itself did not fail.
        logger.warning("Lost material check for %s stopped: %s", order.order_number, error)
        clear(run)
        await stock_watch.announce(session, order, run, None)
        return
    # Keep the failed task so a manager can retry it. Holds and slots stay until a retry or cancel.
    update(run, failed_task=run.attempts.get("task"), failed_from=run.state)
    clear(run)
    run.last_error = error
    await transition(session, order, run, "FAILED", details={"reason": error})
    notify(
        session,
        await users_with(session, "orders.manage"),
        "workflow_failed",
        f"Workflow failed for {order.order_number}",
        error,
        f"/orders/{order.id}",
    )


async def cancel(session, order, run, reason):
    """Stop the order and free its holds, machine time and draft purchase requests."""
    await cancel_approval(session, order.id)
    clear(run)
    update(run, cancel_reason=reason)
    await transition(session, order, run, "CANCELLED")
    purchases = list(await session.scalars(
        select(PurchaseRequest).where(
            PurchaseRequest.order_id == order.id,
            PurchaseRequest.status.in_(("sent", "received")),
        )
    ))
    if purchases:
        notify(
            session, await alert_users(session, "materials.manage"), "purchase_review_required",
            f"Review purchases for cancelled order {order.order_number}",
            f"{len(purchases)} purchase(s) already sent or received. Check supplier commitments and unused stock.",
            "/materials", actionable=True,
        )
    notify(
        session,
        await alert_users(session, "orders.view"),
        "order_cancelled",
        f"{order.order_number} was cancelled",
        reason,
        f"/orders/{order.id}",
    )


async def retry_failed(session, order, run):
    """Send the task that failed again, from the state the order was in."""
    task = (run.attempts or {}).get("failed_task")
    if run.state != "FAILED" or not task:
        raise ValueError("Only a failed order with a recorded task can be retried")
    run.last_error = None
    await transition(session, order, run, run.attempts.get("failed_from") or "RECEIVED")
    update(run, failed_task=None, failed_from=None)
    schedule(run, task["agent"], task["action"], **task["payload"])


async def customer_answer(session, order, run, accepted, comment=None):
    """The customer answered a counter-offer. Accepted: confirm the offered plan. Rejected: cancel."""
    if run.state != "WAITING_CUSTOMER":
        raise ValueError("This order is not waiting for a customer answer")
    update(run, counter_offer=False)
    if accepted:
        # The customer agreed to this plan, so the next reply confirms it (draft_customer_reply).
        update(run, customer_accepted=run.attempts.get("selected_option"))
        await transition(session, order, run, "RECHECKING")
        order_task(run, "material", "recheck_holds")
    else:
        await cancel(session, order, run, comment or "The customer rejected the counter-offer.")


async def apply_decision(session, order, run, approval):
    if approval.decision in ('approve', 'choose_option') or approval.reject_reason == 'counter_offer':
        from fastapi import HTTPException

        from app.agents.material.service import load_materials
        from app.models import BomLine, OrderLine

        from .progress import load_facts
        # Serialize freshness with receipts/counts, keeping the established order -> material lock order.
        material_ids = await session.scalars(select(BomLine.material_id).join(OrderLine, OrderLine.part_id == BomLine.part_id)
                                             .where(OrderLine.order_id == order.id))
        await load_materials(session, set(material_ids), lock=True)
        fact = (await load_facts(session, [order]))[order.id]
        if fact.restored:
            raise HTTPException(409, 'Stock was restored after the material check. Re-plan with current stock before approving.')
        if fact.not_ordered:
            codes = ", ".join(need.material_code for need in fact.not_ordered)
            raise HTTPException(409, f"Send the purchase for {codes} to the supplier and enter its arrival date before approving.")
    update(
        run,
        selected_option=approval.chosen_option_id,
        recheck_changes=[],
        recheck_invalid=False,
        approval_type=approval.approval_type,
    )
    if approval.decision in ("approve", "choose_option"):
        await transition(session, order, run, "RECHECKING")
        order_task(run, "material", "recheck_holds")
    elif approval.reject_reason == "counter_offer":
        # The plan is locked only after the customer accepts the new date (customer_answer).
        update(run, counter_offer=True)
        order_task(run, "order", "draft_customer_reply", plan_option_id=approval.chosen_option_id)
    else:
        update(run, changes=[approval.comment or "Manager requested a new plan."])
        await release(session, order, run, approval.reject_reason)


async def apply_result(session, order, run, action, data):
    meta = run.attempts
    selected = meta.get("selected_option")
    if action == "extract_document":
        if data["order_id"] != str(order.id):
            raise ValueError("Extraction result references a different order")
        await transition(session, order, run, "EXTRACTED")
        from app.agents.order.extraction import no_po_found

        if await no_po_found(session, order):
            # An email that is not a purchase order: no PO review, no alerts. Sales can bring it back.
            await transition(session, order, run, "NOT_PO")
        elif data["fields_needing_check"] or data["quotation_mismatches"]:
            await transition(session, order, run, "NEEDS_FIELD_CHECK")
            notify(
                session,
                await alert_users(session, "orders.review"),
                "field_check",
                f"Review fields for {order.order_number}",
                link=f"/orders/{order.id}",
            )
        else:
            await advance_po_review(session, order, run, review_complete=True)
    elif action == "check_and_hold":
        # Set while the plan is made for material that is still on its way: the day it should arrive.
        update(run, material_incoming=data["material_ready_date"] if data["shortages"] else None)
        if data["shortages"] and data["material_ready_date"]:
            update(run, material_ready_date=date.fromisoformat(data["material_ready_date"]) + timedelta(days=1))
            if run.state != "REPLAN_NEEDED":
                await transition(session, order, run, "MATERIALS_WAITING", details={"shortages": data["shortages"]})
            order_task(run, "material", "create_purchase_requests")
        elif data["shortages"] or not data["material_ready_date"]:
            if run.state == "REPLAN_NEEDED":
                await block_schedule(session, order, run, ["Required materials are no longer fully available."])
            else:
                await transition(session, order, run, "MATERIALS_WAITING", details={"shortages": data["shortages"]})
                order_task(run, "material", "create_purchase_requests")
        else:
            update(run, material_ready_date=data["material_ready_date"])
            order_task(run, "material", "confirm_holds")
    elif action == "plan_order" and data["timed_out"] and not meta.get("planned_twice"):
        update(run, planned_twice=True)
        order_task(run, "planning", "plan_order", material_ready_date=meta["material_ready_date"], extra_time=True)
    elif action == "plan_order":
        await transition(session, order, run, "PLANNED")
        await create_approval(
            session,
            order,
            run,
            data["plan_option_ids"],
            meta.get("approval_type", "order"),
            meta.get("changes"),
        )
    elif action in ("recheck_holds", "recheck_plan"):
        changes = meta.get("recheck_changes", []) + data["changes"]
        invalid = meta.get("recheck_invalid", False) or not data["valid"]
        if action == "recheck_holds":
            update(run, recheck_changes=changes, recheck_invalid=invalid)
            if selected:
                order_task(run, "planning", "recheck_plan", plan_option_id=selected)
            else:
                await replan_or_block(session, order, run, changes + ["The selected plan is missing."])
        elif invalid:
            await replan_or_block(session, order, run, changes or ["The material hold or schedule is no longer valid."])
        else:
            order_task(run, "material", "confirm_holds")
    elif action == "confirm_holds":
        if run.state in ("VERIFIED", "MATERIALS_WAITING", "REPLAN_NEEDED"):
            await plan_schedule(session, order, run, meta["material_ready_date"])
        else:
            order_task(run, "planning", "lock_plan", plan_option_id=selected)
    elif action == "lock_plan" and data.get("changes"):
        await replan_or_block(session, order, run, data["changes"])
    elif action == "lock_plan":
        update(run, auto_replans=0)
        if meta.get("approved_design") or meta.get("dfm_needed") is False:
            await transition(session, order, run, "CONFIRMED")
            order_task(run, "order", "draft_customer_reply", plan_option_id=selected)
        else:
            # Finish the existing procurement handoff for orders already on legacy plans.
            order_task(run, "material", "create_purchase_requests")
    elif action == "create_purchase_requests" and meta.get("lost_material"):
        await stock_watch.purchases_made(session, order, run)
    elif action == "estimate_finish":
        await stock_watch.announce(session, order, run, date.fromisoformat(data["finish_date"])
                                   if data["finish_date"] else None)
    elif action == "create_purchase_requests":
        if data["purchase_request_ids"]:
            # Retries reuse the same IDs. A short delivery can generate a new batch.
            batch = uuid.uuid5(order.id, ",".join(sorted(map(str, data["purchase_request_ids"]))))
            await notify_once(
                session,
                await alert_users(session, "materials.view"),
                "purchase_drafted",
                f"Purchase requests drafted for {order.order_number}",
                f"{len(data['purchase_request_ids'])} material(s) to order from the supplier.",
                "/materials?tab=shortages",
                dedupe_key=f"purchase_drafted:{order.id}:{batch}",
                actionable=True,
            )
        if run.state in ("MATERIALS_WAITING", "REPLAN_NEEDED") and meta.get("material_incoming"):
            order_task(run, "material", "confirm_holds")
        elif run.state == "MATERIALS_WAITING":
            run.next_timeout_at = datetime.now(UTC) + timedelta(seconds=15)
        else:
            await transition(session, order, run, "CONFIRMED")
            order_task(run, "order", "draft_customer_reply", plan_option_id=selected)
    elif action == "draft_customer_reply":
        if meta.get("counter_offer"):
            await transition(session, order, run, "WAITING_CUSTOMER")
        elif run.state != "DECLINED":
            await transition(session, order, run, "REPLY_DRAFTED")
        notify(
            session,
            await alert_users(session, "orders.review"),
            "reply_drafted",
            f"Reply ready for {order.order_number}",
            link=f"/orders/{order.id}",
        )
    elif action == "release_holds":
        order_task(run, "planning", "release_plan")
    elif action == "release_plan":
        purpose = meta["release_purpose"]
        if purpose == "replan":
            # Revisions retain their allocation and remain in Schedule.
            order_task(run, "material", "check_and_hold")
        elif purpose == "decline":
            order_task(run, "order", "draft_customer_reply", plan_option_id=None)
        else:
            await transition(session, order, run, "REJECTED")
            replacement = await lock_order(session, uuid.UUID(meta["replacement_order_id"]))
            if replacement:
                await start(session, replacement, replacement.source_document_id)
    elif action in RETIRED_TASKS:
        # A quality result that was already in flight when QC was retired continues the order.
        RETIRED_TASKS[action](run)
    elif action == "close_order":
        order.completed_at = order.completed_at or datetime.now(UTC)
        await transition(session, order, run, "COMPLETED")


def retry(run):
    task = run.attempts["task"]
    if task["attempt"] >= settings.task_max_attempts:
        return False
    update(run, task=task | {"attempt": task["attempt"] + 1, "key": uuid.uuid4()})
    run.pending_message_id = run.next_timeout_at = None
    return True


# Steps owned by the retired quality agent, and the step each one led to.
RETIRED_TASKS = {
    "create_qc_plan": lambda run: order_task(
        run, "order", "draft_customer_reply", plan_option_id=run.attempts.get("selected_option")
    ),
    "verify_completion": lambda run: order_task(run, "order", "close_order"),
}


async def dispatch(session, order, run, now):
    task = run.attempts.get("task")
    if task and task["agent"] == "quality" and task["action"] in RETIRED_TASKS:
        # Runs that were waiting on QC when it was retired continue as if the QC step finished.
        RETIRED_TASKS[task["action"]](run)
    if run.next_timeout_at and run.next_timeout_at <= now:
        if not retry(run):
            await fail(session, order, run, f"{run.attempts['task']['action']} timed out")
            return
    task = run.attempts.get("task")
    if not task or run.pending_message_id:
        return
    key = uuid.UUID(task["key"])
    # The shared publisher writes its message log before sending. Recover that identity if
    # the broker accepted the task but the workflow did not commit the pending ID.
    previous = await session.scalar(
        select(AgentMessage).where(AgentMessage.correlation_id == key, AgentMessage.message_type == "task")
    )
    if previous:
        run.pending_message_id = previous.message_id
        run.next_timeout_at = previous.sent_at + timedelta(seconds=task_timeout(task["action"]))
        return
    sent = await publish_task(
        task["agent"],
        task["action"],
        order.id,
        task["payload"],
        key,
        attempt=task["attempt"],
        timeout_seconds=task_timeout(task["action"]),
    )
    run.pending_message_id, run.next_timeout_at = sent.message_id, sent.reply_by


async def handle_order_message(message):
    if message.type == "event":
        schema = EVENTS.get(message.action)
        if schema is None:
            return
        data = schema.model_validate(message.payload)
        order_id = data.order_id
    else:
        order_id = message.order_id
    async with session_scope() as session:
        if message.action == "event.order.revised" and message.type == "event":
            previous = await lock_order(session, data.previous_order_id)
            if previous and previous.status not in PRODUCTION_STATES + CLOSED_ORDER_STATES:
                run = await find_run(session, previous.id)
                if run is None:
                    run = WorkflowRun(order_id=previous.id, state=previous.status, attempts={})
                    session.add(run)
                if (run.attempts or {}).get("replacement_order_id") != str(order_id):
                    update(run, replacement_order_id=order_id)
                    await release(session, previous, run, "revision")
                return
        order = await lock_order(session, order_id)
        if order is None:
            return
        run = await find_run(session, order.id)
        if message.action == "event.order.received":
            if order.previous_order_id:
                previous_run = await find_run(session, order.previous_order_id)
                if previous_run is None or previous_run.state != "REJECTED":
                    return
            await start(session, order, data.document_id)
        elif run is None:
            return
        elif message.action == "event.order.fields_corrected" and run.state == "NEEDS_FIELD_CHECK":
            # Do not keep offering the existing field review once Sales confirmed it.
            await transition(session, order, run, "EXTRACTED")
            await advance_po_review(session, order, run, review_complete=True)
        elif message.action == "event.order.behind_schedule":
            if (run.attempts or {}).get("last_delay_event") != str(message.message_id):
                update(run, last_delay_event=message.message_id)
                notify(
                    session,
                    await alert_users(session, "schedule.view"),
                    "behind_schedule",
                    f"{order.order_number} is behind schedule",
                    f"Estimated delay is {data.minutes_behind} minutes. "
                    "The planner is checking whether any due date is at risk.",
                    f"/orders/{order.id}",
                )
                # Imported here because machine_replans imports this module.
                from .machine_replans import queue_late_order

                await queue_late_order(session, order, data, message.message_id)
        elif message.type == "result":
            task = (run.attempts or {}).get("task")
            if not task or not message.in_reply_to:
                return
            if (task["agent"], task["action"], task["key"]) != (
                message.from_agent,
                message.action,
                str(message.correlation_id),
            ):
                return
            if message.in_reply_to != run.pending_message_id:
                if run.pending_message_id is not None:
                    return
                recorded = await session.scalar(
                    select(AgentMessage.id).where(
                        AgentMessage.message_id == message.in_reply_to,
                        AgentMessage.correlation_id == message.correlation_id,
                        AgentMessage.message_type == "task",
                    )
                )
                if recorded is None:
                    return
            if message.status == "failed":
                if (message.payload or {}).get("retryable") is False:
                    # The agent already knows a retry cannot succeed (bad data, not a network error).
                    error = message.payload.get("error") or "permanent error"
                    await fail(session, order, run, f"{message.action} failed: {error}")
                elif not retry(run):
                    await fail(
                        session, order, run, f"{message.action} failed after {task['attempt']} attempts"
                    )
                return
            result = ACTIONS[task["agent"], task["action"]][1].model_validate(message.payload)
            clear(run)
            await apply_result(session, order, run, message.action, result.model_dump(mode="json"))


async def reminders(session, approval, order, now):
    thresholds = await effective_settings(session)
    elapsed = now - approval.created_at
    primary = await session.get(User, approval.approver_id) if approval.approver_id else None
    if not approval.reminded_at and elapsed >= timedelta(hours=thresholds["approval_reminder_hours"]):
        approval.reminded_at = now
        recipients = (
            [primary] if primary and primary.is_active else await alert_users(session, "approvals.decide")
        )
        notify(
            session,
            recipients,
            "approval_reminder",
            f"Approval pending for {order.order_number}",
            link=f"/orders/{order.id}?stage=schedule",
        )
    if not approval.escalated_at and elapsed >= timedelta(hours=thresholds["approval_escalation_hours"]):
        backup = (
            await session.get(User, primary.backup_approver_id)
            if primary and primary.backup_approver_id
            else None
        )
        if backup and backup.is_active and backup.id != primary.id:
            approval.escalated_at = now
            notify(
                session,
                [backup],
                "approval_escalated",
                f"Backup approval needed for {order.order_number}",
                link=f"/orders/{order.id}?stage=schedule",
            )


async def production_progress(session, order, run, now):
    if order.status == "CUSTOMER_REPLIED" and run.state == "REPLY_DRAFTED":
        await transition(session, order, run, "CUSTOMER_REPLIED")
    meta = run.attempts or {}
    if run.state == "REPLY_DRAFTED":
        return
    if meta.get("approved_design") or meta.get("dfm_needed") is False:
        if run.state == "CUSTOMER_REPLIED":
            from app.agents.material.service import material_status

            stock = await material_status(session, order.id)
            if any(row.short or row.held < row.needed for row in stock.needs):
                return
    slots = list(
        await session.scalars(
            select(ScheduleSlot)
            .where(ScheduleSlot.order_id == order.id, ScheduleSlot.status.in_(("locked", "done")))
            .order_by(ScheduleSlot.start_at)
        )
    )
    started = order.status == "IN_PRODUCTION"
    finished = any(slot.quantity > 0 for slot in slots)
    for slot in slots:
        if slot.quantity == 0:  # Setup or a cycle interrupted before its first finished piece.
            continue
        if slot.status == "done":
            started = True
            continue
        reported = await reported_output(session, slot)
        started |= reported is not None and reported > 0
        finished &= reported is not None and reported >= slot.quantity
    if started:
        if meta.get("material_incoming"):  # the material is here: a later re-plan must not wait for it
            update(run, material_incoming=None)
        await transition(session, order, run, "IN_PRODUCTION")
    # Quality checks and delivery happen outside the app: reaching the quantity completes the order.
    if finished:
        await finish_order(session, order, run)


RECHECK_STEPS = {
    'recheck_holds': 'material',
    'recheck_plan': 'planning',
    'confirm_holds': 'material',
    'lock_plan': 'planning',
    'create_purchase_requests': 'material',
}
RECHECK_NEXT = {
    'recheck_holds': 'recheck_plan',
    'recheck_plan': 'confirm_holds',
    'confirm_holds': 'lock_plan',
    'lock_plan': 'create_purchase_requests',
    'create_purchase_requests': 'create_purchase_requests',
}


async def lost_recheck_step(session, order, run):
    """Recover only this recheck cycle; replay idempotent steps when completion is uncertain."""
    from app.models import PlanOption

    meta = run.attempts or {}
    selected = meta.get('selected_option')
    try:
        option_id = uuid.UUID(str(selected)) if selected else None
    except ValueError:
        option_id = None
        update(run, selected_option=None)
    option = await session.get(PlanOption, option_id) if option_id else None
    if option and option.order_id != order.id:
        option = option_id = None
        update(run, selected_option=None)
    payload = {'order_id': order.id}
    if option and option.status == 'chosen':
        # Chat schedules enter rechecking after locking, without a worker journal for that step.
        return 'material', 'create_purchase_requests', payload
    action = (meta.get('failed_task') or {}).get('action')
    if action not in RECHECK_STEPS:
        entered = await session.scalar(select(func.max(AuditLog.created_at)).where(
            AuditLog.entity.in_(('order', 'orders')), AuditLog.entity_id == str(order.id),
            AuditLog.action == 'state_changed', AuditLog.after['state'].as_string() == 'RECHECKING'))
        task = None
        if entered is not None:
            task = await session.scalar(select(AgentMessage).where(AgentMessage.order_id == order.id,
                AgentMessage.message_type == 'task', AgentMessage.action.in_(RECHECK_STEPS),
                AgentMessage.sent_at >= entered).order_by(AgentMessage.sent_at.desc(), AgentMessage.id.desc()).limit(1))
        action = task.action if task else 'recheck_holds'
        if task:
            result = await session.scalar(select(AgentMessage).where(AgentMessage.in_reply_to == task.message_id,
                AgentMessage.correlation_id == task.correlation_id, AgentMessage.from_agent == task.to_agent,
                AgentMessage.action == task.action, AgentMessage.message_type == 'result',
                AgentMessage.status.in_(('ok', 'partial'))).order_by(AgentMessage.sent_at.desc()).limit(1))
            if result:
                action = RECHECK_NEXT[action] if result.payload.get('valid', True) else 'recheck_holds'
    if not option_id or meta.get('recheck_invalid'):
        action = 'recheck_holds'
    if action in ('recheck_plan', 'lock_plan'):
        payload['plan_option_id'] = str(option_id)
    return RECHECK_STEPS[action], action, payload


async def recover_orphan(session, order, run, now):
    if (order.status != 'RECHECKING' or run.state != 'RECHECKING' or (run.attempts or {}).get('task')
            or run.pending_message_id or run.next_timeout_at
            or now - run.updated_at < timedelta(seconds=task_timeout('recheck_holds'))):
        return
    agent, action, payload = await lost_recheck_step(session, order, run)
    schedule(run, agent, action, **payload)
    await fail(session, order, run, 'Rechecking lost its pending task. Retry the recorded step to continue.')


def watched_runs(now):
    """Runs that tick() may have to move on."""
    return (
        WorkflowRun.attempts["task"].as_string().is_not(None)
        | WorkflowRun.state.in_(
            ("MATERIALS_WAITING", "WAITING_APPROVAL", "REPLY_DRAFTED", "CUSTOMER_REPLIED",
             "IN_PRODUCTION", "RECHECKING", *RETIRED_STATES)
        )
        | ((WorkflowRun.state == "EXTRACTED")
           & WorkflowRun.attempts["po_review_complete"].as_boolean().is_(True))
        | ((WorkflowRun.state == "DESIGNING")
           & ((WorkflowRun.next_timeout_at <= now)
              | WorkflowRun.attempts["drawing_recovery_checked"].as_boolean().is_(None)))
    )


async def tick(now=None, order_ids=None):
    """Move active orders on: every one, or only `order_ids`."""
    now = now or datetime.now(UTC)
    if order_ids is None:
        async with session_scope() as session:
            order_ids = list(await session.scalars(select(WorkflowRun.order_id).where(watched_runs(now))))
    for order_id in order_ids:
        async with session_scope() as session:
            order = await lock_order(session, order_id)
            if order is None:
                continue
            run = await find_run(session, order_id)
            if run is None:
                continue
            if (run.attempts or {}).get("task"):
                await dispatch(session, order, run, now)
            elif run.state == "RECHECKING":
                await recover_orphan(session, order, run, now)
            elif run.state == "EXTRACTED":
                await advance_po_review(session, order, run)
            elif run.state == "DESIGNING":
                await verify_reuse_candidates(session, order, run, now)
            elif run.state == "MATERIALS_WAITING" and (run.next_timeout_at is None or run.next_timeout_at <= now):
                from app.agents.material.service import material_status

                stock = await material_status(session, order.id)
                short = {row.material_id for row in stock.needs if row.short}
                if not short:
                    await check_material(session, order, run)
                else:
                    # A short delivery closes its request, but the outstanding balance still needs review.
                    purchases = await session.execute(
                        select(PurchaseRequest.material_id, PurchaseRequest.status)
                        .where(PurchaseRequest.order_id == order.id, PurchaseRequest.material_id.in_(short))
                        .order_by(PurchaseRequest.created_at, PurchaseRequest.id)
                    )
                    latest = {material_id: status for material_id, status in purchases}
                    # Once the arrival date is known, the plan can be made. A cancelled purchase waits for a person.
                    planable = stock.material_ready_date and "cancelled" not in latest.values()
                    if "received" in latest.values() or planable:
                        await check_material(session, order, run)
                    else:
                        run.next_timeout_at = now + timedelta(seconds=15)
            elif run.state == "WAITING_APPROVAL":
                identifier = (run.attempts or {}).get("approval_id")
                approval = await session.get(Approval, uuid.UUID(identifier)) if identifier else None
                if approval and approval.status == "waiting":
                    await reminders(session, approval, order, now)
            elif run.state in ("REPLY_DRAFTED", "CUSTOMER_REPLIED", "IN_PRODUCTION"):
                await production_progress(session, order, run, now)
            elif run.state in RETIRED_STATES:
                await finish_order(session, order, run)
