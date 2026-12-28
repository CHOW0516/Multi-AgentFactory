"""Order progress, derived from workflow and business facts; never persisted as another workflow."""

from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import NamedTuple

from sqlalchemy import case, func, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import aliased

from app.agents.material.service import APPROVED_STATES, not_ordered
from app.core.config import settings
from app.models import (
    AgentMessage,
    Approval,
    AuditLog,
    CustomerMessage,
    CustomerReply,
    MachineEvent,
    Order,
    OrderLine,
    PlanOption,
    ScheduleSlot,
    StockHold,
    StockMovement,
    WorkflowRun,
)
from app.orchestrator.design import drawing_issue, revision_problem
from app.schemas.api import BlockerOut, MaterialStatusOut, OrderProgress, StageOut, StageSummary, TaskOut

from .read_models import material_statuses

STAGES = ("po_review", "designing", "materials", "schedule", "production")
AGENTS = ("order", "planning", "material", "planning", "plc")
LABELS = dict(zip(STAGES, ("PO review", "Designing (DFM)", "Materials", "Schedule", "Production"), strict=True))
STATE_STAGE = {
    "RECEIVED": "po_review",
    "EXTRACTED": "po_review",
    "SENDER_REVIEW": "po_review",
    "NOT_PO": "po_review",
    "NEEDS_FIELD_CHECK": "po_review",
    "DESIGNING": "designing",
    "VERIFIED": "materials",
    "MATERIALS_WAITING": "materials",
    "MATERIAL_CHECKED": "schedule",
    "PLANNED": "schedule",
    "WAITING_APPROVAL": "schedule",
    "WAITING_CUSTOMER": "schedule",
    "RECHECKING": "schedule",
    "REPLAN_NEEDED": "schedule",
    "SCHEDULE_BLOCKED": "schedule",
    "CONFIRMED": "schedule",
    "REPLY_DRAFTED": "schedule",
    "CUSTOMER_REPLIED": "production",
    "IN_PRODUCTION": "production",
    "FINAL_CHECK": "production",  # old steps, still in the history of some orders
    "READY_TO_DELIVER": "production",
    "COMPLETED": "production",
}
TASK_STAGES = {
    "extract_document": "po_review",
    "check_and_hold": "materials",
    "recheck_holds": "schedule",
    "confirm_holds": "schedule",
    "release_holds": "materials",
    "create_purchase_requests": "schedule",
    "plan_order": "schedule",
    "estimate_finish": "schedule",
    "recheck_plan": "schedule",
    "lock_plan": "schedule",
    "release_plan": "schedule",
    "draft_customer_reply": "schedule",
    "close_order": "production",
}
TASK_STAGES.update(
    {
        "confirm_fields": "po_review",
        "correct": "po_review",
        "release_intake": "po_review",
        "complete_design": "designing",
        "upload_drawing": "designing",
        "reuse_design": "designing",
        "select_design_reuse": "designing",
        "decline_design_reuse": "designing",
        "replan": "schedule",
        "approval_decision": "schedule",
        "approval_question": "schedule",
        "customer_answer": "schedule",
        "customer_reply": "schedule",
        "mark_sent": "schedule",
    }
)
TASK_LABELS = {
    "extract_document": "Reading the purchase order",
    "check_and_hold": "Checking and reserving material",
    "recheck_holds": "Rechecking material holds",
    "confirm_holds": "Confirming material holds",
    "release_holds": "Releasing material holds",
    "create_purchase_requests": "Preparing purchase requests",
    "estimate_finish": "Checking the finish date",
    "plan_order": "Calculating schedule options",
    "recheck_plan": "Rechecking the approved schedule",
    "lock_plan": "Locking the approved schedule",
    "release_plan": "Releasing the old schedule",
    "draft_customer_reply": "Drafting the customer reply",
    "close_order": "Finalizing production",
}
OUTCOMES = {
    "COMPLETED": "completed",
    "CANCELLED": "cancelled",
    "REJECTED": "rejected",
    "DECLINED": "declined",
    "FAILED": "failed",
    "NOT_PO": "not_po",
}


def stage_for(*, state=None, action=None, agent=None):
    return (
        TASK_STAGES.get(action)
        or STATE_STAGE.get(state)
        or {
            "order": "po_review",
            "material": "materials",
            "planning": "schedule",
            "monitoring": "production",
            "plc": "production",
        }.get(agent)
    )


def task_stage(state, task):
    stage = STATE_STAGE.get(state)
    if stage in ("materials", "schedule", "production"):
        return stage
    return stage_for(state=state, action=task.get("action"), agent=task.get("agent"))


PLAN_AGREED = ("WAITING_CUSTOMER", "RECHECKING", *APPROVED_STATES, "IN_PRODUCTION")


class StateChange(NamedTuple):
    before: str | None
    after: str | None
    created_at: datetime


@dataclass
class OrderFacts:
    order: Order
    material: MaterialStatusOut
    run: WorkflowRun | None = None
    approval: Approval | None = None
    options: list = field(default_factory=list)
    slots: list = field(default_factory=list)
    history: list = field(default_factory=list)
    sender_unproven: bool = False
    check: dict = field(default_factory=dict)
    checked_at: datetime | None = None
    changes: dict = field(default_factory=dict)
    holds: list = field(default_factory=list)
    replies: list = field(default_factory=list)
    message: CustomerMessage | None = None
    lines: list = field(default_factory=list)  # only loaded while a DFM draft names a drawing revision

    @property
    def meta(self):
        return self.run.attempts or {} if self.run else {}

    @property
    def not_ordered(self):
        """A plan to approve waits for material that is not ordered yet, so its dates are still a guess."""
        return not_ordered(self.material.needs) if self.order.status == "WAITING_APPROVAL" else []

    @property
    def restored(self):
        if self.order.status in PLAN_AGREED:  # the material this plan waited for came in
            return []
        original = {str(item["material_id"]) for item in self.check.get("shortages", [])}
        return [
            need
            for need in self.material.needs
            if str(need.material_id) in original
            and not need.short
            and self.checked_at
            and self.changes.get(need.material_id)
            and self.changes[need.material_id] > self.checked_at
        ]


async def load_facts(session, orders, now=None):
    """Fixed query count per page. Correlated count windows are evaluated by PostgreSQL, not Python IO."""
    now = now or datetime.now(UTC)
    ids = [order.id for order in orders]
    if not ids:
        return {}
    materials = await material_statuses(session, ids, now)
    facts = {order.id: OrderFacts(order=order, material=materials[order.id]) for order in orders}
    for run in await session.scalars(select(WorkflowRun).where(WorkflowRun.order_id.in_(ids))):
        facts[run.order_id].run = run
    drafted = [fact.order.id for fact in facts.values() if fact.order.status == "DESIGNING"
               and (fact.meta.get("design_draft") or {}).get("drawing_revision")]
    if drafted:
        for line in await session.scalars(select(OrderLine).where(OrderLine.order_id.in_(drafted))):
            facts[line.order_id].lines.append(line)
    for approval in await session.scalars(
        select(Approval)
        .where(Approval.order_id.in_(ids), Approval.status == "waiting")
        .order_by(Approval.created_at, Approval.id)
    ):
        fact = facts[approval.order_id]
        current = fact.meta.get("approval_id")
        if not current or current == str(approval.id):
            fact.approval = approval
    for option in await session.scalars(
        select(PlanOption)
        .where(PlanOption.order_id.in_(ids), PlanOption.status != "discarded")
        .order_by(PlanOption.created_at, PlanOption.id)
    ):
        fact = facts[option.order_id]
        if "option_ids" not in fact.meta or str(option.id) in fact.meta["option_ids"]:
            fact.options.append(option)
    next_slot = aliased(ScheduleSlot)
    boundary = (
        select(func.min(next_slot.start_at))
        .where(
            next_slot.machine_id == ScheduleSlot.machine_id,
            next_slot.start_at > ScheduleSlot.start_at,
            next_slot.status.in_(("locked", "done")),
        )
        .correlate(ScheduleSlot)
        .scalar_subquery()
    )
    count = (
        select(MachineEvent.value)
        .where(
            MachineEvent.machine_id == ScheduleSlot.machine_id,
            MachineEvent.order_id == ScheduleSlot.order_id,
            MachineEvent.event_type == "count",
            MachineEvent.happened_at >= ScheduleSlot.start_at,
            (boundary.is_(None) | (MachineEvent.happened_at < boundary)),
        )
        .order_by(MachineEvent.happened_at.desc(), MachineEvent.id.desc())
        .limit(1)
        .correlate(ScheduleSlot)
        .scalar_subquery()
    )
    for slot, reported in await session.execute(
        select(ScheduleSlot, count)
        .where(ScheduleSlot.order_id.in_(ids), ScheduleSlot.status.in_(("locked", "done")))
        .order_by(ScheduleSlot.start_at)
    ):
        facts[slot.order_id].slots.append((slot, int(reported) if reported is not None else None))
    by_entity = {str(key): value for key, value in facts.items()}
    # Every order list and background check loads this, so read only the values used, never whole entries.
    for entry in await session.execute(
        select(
            AuditLog.entity_id, AuditLog.action, AuditLog.created_at,
            AuditLog.before["state"].as_string().label("before"),
            AuditLog.after["state"].as_string().label("after"),
            case((AuditLog.agent == "material", AuditLog.after["result"])).label("check"),
            AuditLog.after["sender_unproven"].as_boolean().label("sender_unproven"),
        )
        .where(AuditLog.entity.in_(("order", "orders")), AuditLog.entity_id.in_(by_entity),
               AuditLog.action.in_(("state_changed", "check_and_hold", "receive")))
        .order_by(AuditLog.created_at, AuditLog.id)
    ):
        fact = by_entity[entry.entity_id]
        if entry.action == "state_changed":
            fact.history.append(StateChange(entry.before, entry.after, entry.created_at))
        elif entry.action == "receive":
            fact.sender_unproven = bool(entry.sender_unproven)
        elif entry.check:
            fact.check, fact.checked_at = entry.check, entry.created_at
    for message in await session.scalars(
        select(AgentMessage)
        .where(
            AgentMessage.order_id.in_(ids),
            AgentMessage.action == "check_and_hold",
            AgentMessage.message_type == "result",
            AgentMessage.status.in_(("ok", "partial")),
        )
        .ext(distinct_on(AgentMessage.order_id))
        .order_by(AgentMessage.order_id, AgentMessage.sent_at.desc())
    ):
        fact = facts[message.order_id]
        if fact.checked_at is None or message.sent_at > fact.checked_at:
            fact.check, fact.checked_at = message.payload, message.sent_at
    material_ids = {need.material_id for value in facts.values() for need in value.material.needs}
    changes = dict(
        (
            await session.execute(
                select(StockMovement.material_id, func.max(StockMovement.created_at))
                .where(StockMovement.material_id.in_(material_ids), StockMovement.quantity > 0)
                .group_by(StockMovement.material_id)
            )
        ).all()
    )
    for fact in facts.values():
        fact.changes = changes
    for hold in await session.scalars(select(StockHold).where(StockHold.order_id.in_(ids))):
        facts[hold.order_id].holds.append(hold)
    for reply in await session.scalars(
        select(CustomerReply).where(CustomerReply.order_id.in_(ids), CustomerReply.status == "open")
    ):
        facts[reply.order_id].replies.append(reply)
    for message in await session.scalars(
        select(CustomerMessage)
        .where(CustomerMessage.order_id.in_(ids))
        .order_by(CustomerMessage.created_at, CustomerMessage.id)
    ):
        facts[message.order_id].message = message
    return facts


def failure_reason(error: str | None) -> str | None:
    """A safe, plain reason for a failed step. The raw error is never shown: it can hold secrets or prices."""
    text = (error or "").lower()
    if not text:
        return None
    if any(word in text for word in ("not reachable", "timed out", "timeout", "connection")):
        return "the AI service or an agent could not be reached (connection timed out)."
    if "lost its pending task" in text:
        return "the app lost track of the running step."
    if "failed:" in text:
        return "the agent could not use the data it was given."
    return None


def project(fact, now=None):
    now = now or datetime.now(UTC)
    order, run, meta = fact.order, fact.run, fact.meta
    task = meta.get("task")
    failed = meta.get("failed_task") or {}
    outcome = OUTCOMES.get(order.status)
    current = (
        task_stage(meta.get("failed_from"), failed)
        if outcome == "failed"
        else (
            task_stage(order.status, task)
            or STATE_STAGE.get(order.status)
            or "schedule"
        )
        if task
        else STATE_STAGE.get(order.status)
    )
    if outcome and outcome != "failed":
        current = None
    current = current or ("po_review" if outcome == "failed" else None)
    stages = {
        key: StageOut(key=key, agent=agent, state="pending", summary="Not started", visits=0, updated_at=None)
        for key, agent in zip(STAGES, AGENTS, strict=True)
    }
    previous_stage = None
    for entry in fact.history:
        for state in (entry.before, entry.after):
            key = STATE_STAGE.get(state)
            if key:
                if key != previous_stage:
                    stages[key].visits += 1
                stages[key].updated_at = entry.created_at
                stages[key].state, stages[key].summary = "done", "Completed"
                previous_stage = key
    reached = STAGES.index(current) if current else -1
    for index, key in enumerate(STAGES):
        if index < reached or outcome == "completed":
            stages[key].state, stages[key].summary = "done", "Completed"
            stages[key].visits = max(stages[key].visits, 1)
        if key == current:
            stages[key].state, stages[key].summary = "active", LABELS[key]
            stages[key].visits = max(stages[key].visits, 1)
            stages[key].updated_at = stages[key].updated_at or order.updated_at
    if stages["designing"].state == "done" and not meta.get("approved_design"):
        stages["designing"].state = "not_required"
        stages["designing"].summary = (
            "DFM not needed." if meta.get("dfm_needed") is False else "No DFM record for this order."
        )
    if (meta.get("design_record") or {}).get("method") == "reused_design":
        stages["designing"].state = "not_required"
        stages["designing"].summary = "Existing design reused."
    blockers = []

    def block(code, key, message, owner="person", evidence=None, state="blocked"):
        blockers.append(
            BlockerOut(code=code, stage=key, message=message, owner=owner, evidence=evidence or {})
        )
        stages[key].state, stages[key].summary = state, message

    active = outcome is None
    material_stage = current if current in ("schedule", "production") else "materials"
    check_production_stock = order.status == "CUSTOMER_REPLIED" and (bool(meta.get("approved_design")) or meta.get("dfm_needed") is False)
    material_needs = fact.material.needs if current in ("materials", "schedule") or check_production_stock else []
    if active:
        for need in material_needs:
            if need.short and need.short <= need.on_the_way:
                block(
                    "material_on_the_way",
                    material_stage,
                    f"{need.material_code}: {need.short.normalize():f} {need.unit} on the way, expected {need.arrives:%d %b %Y}.",
                    owner="system",
                    state="waiting",
                )
            elif need.short:
                block(
                    "material_shortage",
                    material_stage,
                    f"{need.material_code}: short {need.short.normalize():f} {need.unit}.",
                    evidence={"material": need.material_code, "short": str(need.short), "unit": need.unit},
                )
                if need.arrives is None:
                    block(
                        "material_arrival_unknown",
                        material_stage,
                        f"{need.material_code}: arrival date unknown.",
                    )
            elif need.held < need.needed:
                block(
                    "reservation_incomplete",
                    material_stage,
                    f"{need.material_code}: stock is sufficient but not fully reserved.",
                    owner="system",
                    evidence={"needed": str(need.needed), "held": str(need.held)},
                )
        active_ids = {
            str(hold.id)
            for hold in fact.holds
            if hold.hold_type == "firm" or hold.expires_at and hold.expires_at > now
        }
        if material_needs and set(map(str, fact.check.get("hold_ids", []))) - active_ids:
            block("hold_expired", material_stage, "Material holds expired or were released.", "system")
        if fact.restored and current == "schedule":
            block(
                "stock_restored_plan_outdated",
                "schedule",
                "Stock was restored after this plan was made. Re-plan to use it.",
                evidence={"materials": [need.material_code for need in fact.restored]},
            )
        if order.status == "SENDER_REVIEW":
            block("sender_review", "po_review",
                  "The sender's address could not be proven. Phone the customer before reading this PO."
                  if fact.sender_unproven else "Check the sender before reading this PO.", state="waiting")
        elif order.status == "NEEDS_FIELD_CHECK":
            block(
                "fields_need_review", "po_review", "Check and confirm the extracted fields.", state="waiting"
            )
        elif order.status == "DESIGNING":
            draft = meta.get("design_draft") or {}
            revision_mismatch = revision_problem(draft.get("drawing_revision"), fact.lines)
            message = "Review the drawings and complete the manufacturing plan and material list."
            if meta.get("reuse_candidates"):
                message = "Review the previous drawings and recorded revisions."
            elif meta.get("reuse_selection"):
                message = "Review the prefilled DFM to continue to Materials."
            elif revision_mismatch:
                message = f"{revision_mismatch}."
            elif issue := drawing_issue(meta):
                message = issue
            elif meta.get("reuse_unverified"):
                message = "The previous drawing could not be verified. Complete a new DFM."
            elif draft.get("missing_information") and not draft.get("missing_resolved"):
                message = "Resolve the missing design information."
            elif draft.get("proposed_changes") and not draft.get("customer_approved"):
                message = "Record customer approval for the proposed design changes."
            block("design_reuse_review" if meta.get("reuse_candidates") else "design_review",
                  "designing", message, state="waiting", evidence={"revision_mismatch": bool(revision_mismatch)})
        if fact.approval and not task:
            if not fact.options:
                block(
                    "no_plan_options",
                    "schedule",
                    "This approval has no plan options, so it cannot be approved.",
                    evidence={"approval_id": str(fact.approval.id)},
                )
            else:
                block(
                    "plan_review_waiting",
                    "schedule",
                    (
                        f"Send the purchase for {', '.join(need.material_code for need in fact.not_ordered)} "
                        "to the supplier and enter its arrival date. Then this plan can be approved."
                        if fact.not_ordered
                        else "A plan needs a decision."
                    ),
                    evidence={"approval_id": str(fact.approval.id), "options": len(fact.options)},
                    state="waiting",
                )
            if fact.restored:
                stages["schedule"].state = "blocked"
        if order.status == "REPLAN_NEEDED":
            block(
                "replanning",
                current or "schedule",
                "Replanning with current material and schedule facts.",
                "system",
                state="active",
            )
        if order.status == "SCHEDULE_BLOCKED":
            block("schedule_prerequisite", "schedule",
                  " ".join(meta.get("schedule_blockers") or ["Review the schedule prerequisites."]))
        if order.status == "WAITING_CUSTOMER":
            block("customer_answer_waiting", "schedule", "Waiting for the customer answer.", state="waiting")
        if fact.replies:
            block(
                "customer_reply_needs_review", "schedule", "A customer reply needs review.", state="waiting"
            )
        if fact.message and fact.message.status == "draft":
            block(
                "reply_draft_unsent",
                "schedule",
                "The customer reply is drafted and not sent yet.",
                state="waiting",
            )
    consistent = not (run and run.state != order.status) and not (order.status == "RECHECKING" and not task)
    if not consistent:
        block("workflow_inconsistent", current or "schedule", "Workflow records need recovery.", "system")
    if outcome == "failed" and fact.restored:
        block(
            "stock_restored_plan_outdated",
            "materials",
            "Stock was restored after the material check. Review current stock before continuing.",
        )
    if outcome == "failed":
        block(
            "workflow_failed",
            current,
            (
                f"{TASK_LABELS.get(failed.get('action'), 'The workflow')} failed"
                + (f" after {failed.get('attempt', 1)} attempts." if failed else ".")
                + (f" Reason: {reason}" if (reason := failure_reason(run.last_error if run else None)) else "")
            ),
            "system",
            evidence={"failed_task": failed.get("action"), "can_retry": bool(failed)},
            state="failed",
        )
    task_out = None
    if task and (not outcome or outcome == "declined" and task.get("action") == "draft_customer_reply"):
        deadline = run.next_timeout_at
        overdue = bool(deadline and deadline <= now)
        task_out = TaskOut(
            agent=task["agent"],
            action=task["action"],
            label=TASK_LABELS.get(task["action"], task["action"]),
            attempt=task.get("attempt", 1),
            max_attempts=settings.task_max_attempts,
            deadline=deadline,
            overdue=overdue,
        )
        block(
            "worker_timeout" if overdue else "background_processing",
            current or stage_for(action=task["action"]) or "schedule",
            f"{task_out.label}. "
            + ("Waiting for a worker retry." if overdue else "Background processing; no decision is needed."),
            "system",
            state="blocked" if overdue else "active",
        )
    production = [(slot, count) for slot, count in fact.slots if slot.status == "done" or count is not None]
    if production and not outcome and not any(item.stage == "production" for item in blockers):
        stages["production"].state = (
            "done"
            if all(
                slot.quantity == 0 or slot.status == "done" or count is not None and count >= slot.quantity
                for slot, count in fact.slots
            )
            else "active"
        )
        stages["production"].summary = "; ".join(
            f"Step {slot.routing_step}: {count if count is not None else slot.quantity} / {slot.quantity}"
            for slot, count in production
        )
        stages["production"].visits = max(stages["production"].visits, 1)
    if order.status == "IN_PRODUCTION" and not production:
        stages["production"].summary = "In production · no counts recorded"
    return OrderProgress(
        current_stage=current,
        outcome=outcome,
        stages=list(stages.values()),
        task=task_out,
        blockers=blockers,
        actions=[],
        history_available=bool(fact.history),
        consistent=consistent,
        data_as_of=now,
        design_matches=meta.get("reuse_candidates", []) if order.status == "DESIGNING" else [],
        design_selection=meta.get("reuse_selection") if order.status == "DESIGNING" else None,
    )


OUTCOME_LABELS = {
    "completed": "Completed", "cancelled": "Cancelled", "rejected": "Rejected", "declined": "Declined", "failed": "Failed",
    "not_po": "Not a purchase order",
}


def summarize(progress):
    stage = next((item for item in progress.stages if item.key == progress.current_stage), None)
    label = stage.summary if stage else OUTCOME_LABELS.get(progress.outcome, "History unavailable")
    # The list shows one blocker: the current stage's own, and never a repeat of the label.
    blockers = [item for item in progress.blockers if item.stage == progress.current_stage] or progress.blockers
    blocker = next((item.message for item in blockers if item.message != label), None)
    return StageSummary(
        current_stage=progress.current_stage,
        state=stage.state if stage else "done" if progress.outcome else "pending",
        label=label,
        blocker=blocker,
    )


async def order_progress(session, orders, user=None, now=None):
    now = now or datetime.now(UTC)
    facts = await load_facts(session, orders, now)
    result = {identifier: project(fact, now) for identifier, fact in facts.items()}
    if user is not None:
        from app.models import User

        # Keep primaries in the identity map so approvals.allowed's session.get never becomes per-order IO.
        _primaries = list(
            await session.scalars(
                select(User).where(
                    User.id.in_(
                        {
                            fact.approval.approver_id
                            for fact in facts.values()
                            if fact.approval and fact.approval.approver_id
                        }
                    )
                )
            )
        )
        for identifier, fact in facts.items():
            result[identifier].actions = await actions_for(session, fact, user, result[identifier])
    return result


async def actions_for(session, fact, user, progress):
    from app.api.approvals import allowed
    from app.core.permissions import has
    from app.models import CLOSED_ORDER_STATES
    from app.schemas.api import ActionOut

    order, run = fact.order, fact.run
    actions = []
    stage = progress.current_stage or "schedule"

    def add(
        code, label, path, *, key=stage, method="POST", body=None, reason=False, approval=None, link=None
    ):
        actions.append(
            ActionOut(
                code=code,
                stage=key,
                label=label,
                method=method,
                path=path,
                link=link,
                body=body,
                needs_reason=reason,
                approval_id=approval,
            )
        )

    base = f"/orders/{order.id}"
    if order.status == "NOT_PO" and has(user, "orders.review"):
        add("treat_as_po", "This is a PO, read it", base + "/treat-as-po", key="po_review")
    if order.status not in CLOSED_ORDER_STATES:
        if order.status == "SENDER_REVIEW" and has(user, "orders.review"):
            add("release_intake", "Sender checked, read this PO", base + "/release-intake", key="po_review")
        if (
            order.status == "NEEDS_FIELD_CHECK"
            and has(user, "orders.review")
            and has(user, "orders.view")
            and has(user, "prices.view")
        ):
            add(
                "review_fields",
                "Check PO fields",
                base + "/fields",
                key="po_review",
                method="GET",
                link=base + "?stage=po_review",
            )
        row = fact.approval
        if order.status == "SCHEDULE_BLOCKED" and has(user, "approvals.decide"):
            add("replan", "Re-plan", base + "/schedule-replan", key="schedule")
        if (
            row
            and run
            and run.state == "WAITING_APPROVAL"
            and not fact.meta.get("task")
            and fact.meta.get("approval_id") == str(row.id)
        ):
            path = f"/approvals/{row.id}"
            if has(user, "prices.view") and await allowed(session, user, row, read=True):
                add(
                    "open_plan_review",
                    "Review plan",
                    path,
                    key="schedule",
                    method="GET",
                    approval=row.id,
                    link=base + "?stage=schedule",
                )
            if await allowed(session, user, row):
                recommended = next(
                    (
                        option
                        for option in fact.options
                        if option.is_recommended and option.status == "proposed"
                    ),
                    None,
                )
                if recommended and not fact.restored and not fact.not_ordered:
                    add(
                        "approve_plan",
                        "Approve recommended plan",
                        path + "/decision",
                        key="schedule",
                        approval=row.id,
                        body={"decision": "approve"},
                    )
                add(
                    "replan",
                    "Re-plan with current stock" if fact.restored else "Re-plan",
                    path + "/decision",
                    key="schedule",
                    approval=row.id,
                    body={"decision": "reject", "reject_reason": "replan"},
                    reason=True,
                )
                later = next(
                    (
                        option
                        for option in fact.options
                        if option.status == "proposed"
                        and (order.due_date is None or option.finish_date > order.due_date)
                    ),
                    None,
                )
                if later and not fact.restored and not fact.not_ordered:
                    add(
                        "counter_offer",
                        "Offer the later date",
                        path + "/decision",
                        key="schedule",
                        approval=row.id,
                        body={
                            "decision": "reject",
                            "reject_reason": "counter_offer",
                            "chosen_option_id": str(later.id),
                        },
                    )
                add(
                    "decline",
                    "Decline order",
                    path + "/decision",
                    key="schedule",
                    approval=row.id,
                    body={"decision": "reject", "reject_reason": "decline"},
                    reason=True,
                )
                add(
                    "ask_question",
                    "Ask a question",
                    path + "/decision",
                    key="schedule",
                    approval=row.id,
                    body={"decision": "question"},
                    reason=True,
                )
        if (
            order.status == "WAITING_CUSTOMER"
            and run
            and run.state == "WAITING_CUSTOMER"
            and has(user, "orders.review")
        ):
            add(
                "customer_accepted",
                "Customer accepted",
                base + "/customer-answer",
                key="schedule",
                body={"accepted": True},
            )
            add(
                "customer_rejected",
                "Customer rejected",
                base + "/customer-answer",
                key="schedule",
                body={"accepted": False},
            )
        if (
            fact.replies
            and has(user, "orders.review")
            and has(user, "orders.view")
            and has(user, "prices.view")
        ):
            add(
                "handle_customer_reply",
                "Review customer reply",
                base + "/customer-replies",
                key="schedule",
                method="GET",
                link=base + "?stage=schedule",
            )
        if (
            order.status == "FAILED"
            and run
            and run.state == "FAILED"
            and fact.meta.get("failed_task")
            and has(user, "orders.manage")
        ):
            add("retry", "Retry the failed step", base + "/retry")
        if has(user, "orders.manage") or has(user, "orders.cancel") and order.status != "IN_PRODUCTION":
            add("cancel", "Cancel order", base + "/cancel", reason=True)
    if fact.message and fact.message.status == "draft" and has(user, "orders.review"):
        from app.mail.outbound import gmail_ready

        if settings.mail_source == "gmail":
            if has(user, "email.send") and await gmail_ready(session):
                add("send_reply", "Approve and send by Gmail", base + "/customer-message/send", key="schedule")
        else:
            add("mark_reply_sent", "Mark reply sent", base + "/customer-message/sent", key="schedule")
    return actions


async def notify_restored_stock(session, material_id):
    """Notify only; stock recovery never changes a workflow or its approval decision."""
    from app.core.permissions import users_with
    from app.models import CLOSED_ORDER_STATES, BomLine, User

    from .outbox import notify_once

    orders = list(
        await session.scalars(
            select(Order)
            .join(OrderLine, OrderLine.order_id == Order.id)
            .join(BomLine, BomLine.part_id == OrderLine.part_id)
            .where(BomLine.material_id == material_id, Order.status.not_in(CLOSED_ORDER_STATES))
            .distinct()
        )
    )
    facts = await load_facts(session, orders)
    recipients = await users_with(session, "approvals.decide") if facts else []
    for fact in facts.values():
        # A plan that waits for this material is made again by itself (stock_watch.py).
        if (not fact.restored or fact.order.status in ("VERIFIED", "MATERIALS_WAITING")
                or fact.meta.get("material_incoming")):
            continue
        approvers = list(recipients)
        if fact.approval and fact.approval.escalated_at and fact.approval.approver_id:
            primary = await session.get(User, fact.approval.approver_id)
            backup = (
                await session.get(User, primary.backup_approver_id)
                if primary and primary.backup_approver_id
                else None
            )
            if backup and backup.is_active:
                approvers.append(backup)
        identity = (
            str(fact.approval.id)
            if fact.approval
            else fact.meta.get("approval_id") or fact.checked_at.isoformat()
        )
        await notify_once(
            session,
            approvers,
            "stock_restored_plan_outdated",
            f"Stock restored for {fact.order.order_number}",
            "Stock is now sufficient for a recorded shortage. Re-plan using current stock.",
            f"/orders/{fact.order.id}?stage=schedule",
            dedupe_key=f"stock-restored:{fact.order.id}:{identity}",
            actionable=True,
        )
