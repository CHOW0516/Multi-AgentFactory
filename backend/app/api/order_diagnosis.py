"""Read-only answer to "why is this order stuck?" for the Ping chat assistant."""

from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.order.events import OUTBOX
from app.agents.order.extraction import customer_from_sender, explain_blocking, field_title, reconcile
from app.api.orders import field_rows, review_audit
from app.core.db import get_session_factory
from app.core.permissions import has
from app.orchestrator.design import drawing_issue, order_lines, revision_problem
from app.models import CLOSED_ORDER_STATES, AuditLog, Order, SourceDocument, WorkflowRun

# Confirm works with these left empty. Keep in step with OPTIONAL_FIELDS in the desktop FieldCheck.
OPTIONAL_FIELDS = {"po_revision", "notes", "delivery_address"}
PRICE_FIELDS = ("unit_price",)


async def diagnose_order(session: AsyncSession, order: Order, user) -> dict:
    """Read-only. The Confirm dry run happens in a separate session that is rolled back."""
    now = datetime.now(UTC)
    run = await session.scalar(
        select(WorkflowRun).where(WorkflowRun.order_id == order.id).order_by(WorkflowRun.created_at.desc()).limit(1)
    )
    since = await session.scalar(
        select(AuditLog.created_at)
        .where(AuditLog.action == "state_changed", AuditLog.entity == "order", AuditLog.entity_id == str(order.id))
        .order_by(AuditLog.created_at.desc())
        .limit(1)
    )
    undelivered_events = list(
        await session.scalars(
            select(AuditLog.after).where(
                AuditLog.entity == OUTBOX, AuditLog.action == "pending", AuditLog.entity_id == str(order.id)
            )
        )
    )
    problems: list[str] = []
    result: dict = {
        "order_id": str(order.id),
        "order_number": order.order_number,
        "status": order.status,
        "in_status_since": since.isoformat() if since else None,
    }

    if run is None:
        if order.status not in CLOSED_ORDER_STATES:
            problems.append("No background workflow exists for this order, so the agents will never move it on.")
    else:
        task = (run.attempts or {}).get("task")
        result["workflow_state"] = run.state
        if run.state != order.status:
            problems.append(
                f"The order shows {order.status} but the background workflow is at {run.state}. "
                "Events for this order are ignored until the two agree."
            )
        if task:
            waiting = {"agent": task.get("agent"), "action": task.get("action"), "attempt": task.get("attempt")}
            result["waiting_on_agent"] = waiting
            if run.next_timeout_at and run.next_timeout_at < now:
                problems.append(
                    f"The {waiting['agent']} agent has not answered '{waiting['action']}' since its deadline "
                    f"{run.next_timeout_at.isoformat()}. Check that the agent workers are running."
                )
        if run.last_error:
            result["last_error"] = run.last_error
            if order.status == "FAILED":
                problems.append(f"The workflow failed: {run.last_error}. A manager can retry it on the order page.")
        meta = run.attempts or {}
        if order.status == "DESIGNING":
            draft = meta.get("design_draft") or {}
            revision_mismatch = revision_problem(draft.get("drawing_revision"), await order_lines(session, order.id))
            if meta.get("reuse_candidates"):
                result["previous_designs"] = meta["reuse_candidates"]
                problems.append("Open Previous DFM to review the matching drawings and revisions. No upload is needed.")
            elif meta.get("reuse_selection"):
                problems.append("Review the prefilled DFM and continue to Materials.")
            elif revision_mismatch:
                problems.append(f"Waiting in Designing (DFM): {revision_mismatch}.")
            elif issue := drawing_issue(meta):
                problems.append(issue)
            elif draft.get("missing_information") and not draft.get("missing_resolved"):
                problems.append("Waiting in Designing (DFM): resolve the missing design information.")
            elif draft.get("proposed_changes") and not draft.get("customer_approved"):
                problems.append("Waiting in Designing (DFM): record customer approval for the proposed design changes.")
            else:
                problems.append("Waiting in Designing (DFM): review the drawings and complete the manufacturing plan and material list.")
        elif order.status == "SCHEDULE_BLOCKED":
            blockers = meta.get("schedule_blockers") or ["Review the schedule prerequisites."]
            result["schedule_blockers"] = blockers
            problems.append("Schedule is blocked: " + "; ".join(blockers))
    if undelivered_events:
        problems.append(
            f"{len(undelivered_events)} event(s) for this order were saved but not delivered to the agents "
            "(message broker or orchestrator may be down)."
        )

    if order.status == "NEEDS_FIELD_CHECK":
        rows = await field_rows(session, order.id)
        show_prices = has(user, "prices.view")
        result["flagged_fields"] = [
            {
                "field": field_title(row.field_name),
                **(
                    {"value": row.corrected_value if row.corrected_value is not None else row.value}
                    if show_prices or not row.field_name.endswith(PRICE_FIELDS)
                    else {}
                ),
                "confidence": float(row.confidence),
                "reason": row.check_reason,
                "optional": row.field_name in OPTIONAL_FIELDS,
            }
            for row in rows
            if row.needs_check
        ]
        confirmed = await review_audit(session, order.id)
        if confirmed is not None:
            problems.append(
                f"Fields were already confirmed at {confirmed.created_at.isoformat()}, but the order did not "
                "move on. The orchestrator worker probably missed the event."
            )
            result["confirm_check"] = "already confirmed"
        else:
            blocking = await confirm_blockers(order.id)
            result["confirm_would_fail_because"] = blocking
            result["confirm_check"] = (
                "Confirm fields will fail until these are fixed." if blocking
                else "Confirm fields will work now. Empty optional fields are fine."
            )
            if blocking:
                problems.append("Confirm fields is blocked: " + "; ".join(blocking))

    result["problems"] = problems
    from app.api.guide import guides_for

    guides = await guides_for(session, [order])
    if guides:
        guide = guides[0]
        result["fix"] = {"problem": guide.title, "what_to_do": guide.fix, "show_me_link": guide.link,
                         "steps": [step.text for step in guide.steps]}
    return result


async def confirm_blockers(order_id) -> list[str]:
    """Dry run of the Confirm fields button: what would block it, in plain words."""
    return explain_blocking(await confirm_blocking_entries(order_id))


async def confirm_blocking_entries(order_id) -> list[str]:
    """Dry run of the Confirm fields button: reconcile's raw 'field: reason' entries.
    Runs in its own session and always rolls back, because reconcile writes to the order in memory."""
    async with get_session_factory()() as session:
        try:
            order = await session.get(Order, order_id)
            rows = await field_rows(session, order_id)
            document = await session.get(SourceDocument, order.source_document_id) if order.source_document_id else None
            if document is not None:
                await customer_from_sender(session, document, rows, order.customer_id)  # Confirm adds the customer first
            reconciled = await reconcile(session, order, rows, review=True)
            return list(reconciled.blocking)
        finally:
            await session.rollback()
