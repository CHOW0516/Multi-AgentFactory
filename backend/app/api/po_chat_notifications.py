"""A recipient's original notifications projected into their PO conversation."""

from datetime import UTC, date, datetime, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field
from sqlalchemy import String, Uuid, case, cast, func, or_, select, update

from app.api.history import show_notification
from app.core.config import settings
from app.core.permissions import has
from app.models import (
    FINISHING_STATES, Approval, AuditLog, ChatThread, CustomerMessage, Material, Notification, Order, OutboundEmail, ScheduleSlot, WorkflowRun,
)
from app.orchestrator.chat_threads import po_thread, thread_access
from app.orchestrator.design import drawing_issue
from app.orchestrator.progress import order_progress
from app.schemas.api import NotificationOut

UUID_PATTERN = "[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}"
SCHEDULE_NOTICES = {"approval_created", "approval_reminder", "approval_escalated", "schedule_approval"}
REVIEW_ACTIONS = {
    "field_check": "review_fields",
    "fields_need_review": "review_fields",
    "sender_review": "release_intake",
    "reply_drafted": "mark_reply_sent",
    "customer_reply": "handle_customer_reply",
}
ROUTINE_NOTICES = {
    "po_receipt": "po_received", "po_received": "po_received", "po_reviewed": "po_reviewed",
    "dfm_completed": "dfm_completed", "materials_ready": "materials_ready",
    "schedule_approved": "schedule_approved", "schedule_email_sent": "schedule_email_sent",
    "production_started": "production_started", "production_completed": "production_completed",
}
WORKFLOW_ENTRIES = {"po_received": ("po_received", "po_revision"), "dfm_completed": ("dfm_completed",),
                    "previous_design_reused": ("dfm_completed",), "materials_ready": ("materials_ready",)}
APPROVE_DECISIONS = {"approve", "choose_option"}
PRODUCTION_STATES = {"CUSTOMER_REPLIED", "IN_PRODUCTION"}
STATE_EVENTS = {
    "MATERIALS_WAITING": "materials_shortage",
    "SCHEDULE_BLOCKED": "schedule_blocked",
    "IN_PRODUCTION": "production_started",
    "FINAL_CHECK": "production_completed",
    "COMPLETED": "order_completed",
}


class ChatNotice(NotificationOut):
    action_label: str | None = None
    action_path: str | None = None
    workflow_code: str | None = None
    outcome: str | None = None
    timeline_detail: str | None = None
    duplicate: bool = False
    replaces: tuple[str, ...] = ()


class ChatWorkflowUpdate(BaseModel):
    id: UUID
    created_at: datetime
    kind: str
    revision: str | None = None
    reason: str | None = None
    planned_start: date | None = None
    recipient: str | None = None
    shortages: list[dict[str, str]] = Field(default_factory=list)
    replaces: tuple[str, ...] = ()


def notice_order_id():
    from_link = func.substring(Notification.link, rf"^/orders/({UUID_PATTERN})(?:[/?#]|$)")
    # These existing order-scoped keys also cover notices that link to a general page such as Materials.
    from_key = func.substring(
        Notification.dedupe_key, rf"^(?:purchase_drafted|urgent_po|stock-restored|stuck):({UUID_PATTERN})(?::|$)"
    )
    link_id, key_id = cast(from_link, Uuid), cast(from_key, Uuid)
    return case((or_(link_id.is_(None), key_id.is_(None), link_id == key_id), func.coalesce(link_id, key_id)))


def notice_inbox(user):
    order_id = notice_order_id()
    return (
        select(order_id.label("order_id"), func.max(Notification.created_at).label("latest"),
               func.bool_or(Notification.read_at.is_(None)).label("unread"))
        .where(Notification.user_id == user.id, order_id.is_not(None))
        .group_by(order_id)
        .subquery()
    )


async def linked_order(session, user, thread):
    if not has(user, "orders.view"):
        return None
    if thread.order_id is not None:
        return await session.get(Order, thread.order_id)
    try:
        order_id = UUID(thread.private_key) if thread.private_key else None
    except ValueError:  # The legacy personal conversation does not belong to a PO.
        return None
    order = await session.get(Order, order_id) if order_id else None
    if order and has(user, "assistant.actions") and await po_thread(session, order):
        return None
    return order


async def missing_notice_orders(session, user, inbox):
    existing = (
        select(ChatThread.id)
        .where(thread_access(user), or_(ChatThread.order_id == Order.id, ChatThread.private_key == cast(Order.id, String)))
        .exists()
    )
    # Before the order agent identifies a PO, its intake record can still turn out to be a non-PO.
    query = (select(Order).join(inbox, inbox.c.order_id == Order.id)
             .where(Order.customer_id.is_not(None), func.length(func.trim(Order.po_number)) > 0,
                    Order.status.not_in(("NOT_PO", "NOT_A_PO")), ~existing)
             .order_by(Order.id))
    return list(await session.scalars(query))


def schedule_notice(row):
    return row.kind in SCHEDULE_NOTICES and "stage=schedule" in (row.link or "")


def workflow_update(row, kind, *, timestamp=None, **details):
    return ChatWorkflowUpdate(id=row.id, created_at=timestamp or row.created_at, kind=kind,
                              replaces=WORKFLOW_ENTRIES.get(kind, ()), **details)


async def recorded_updates(session, user, order, audits, approvals):
    updates = {}
    shortages = []
    all_material_ids = {
        entry["material_id"]
        for row in audits
        for entry in ((row.after or {}).get("shortages") or ((row.after or {}).get("result") or {}).get("shortages") or [])
        if entry.get("material_id")
    }
    materials = {
        str(material.id): material for material in await session.scalars(
            select(Material).where(cast(Material.id, String).in_(all_material_ids))
        )
    } if all_material_ids else {}
    found = any(row.action in {"select_design_reuse", "decline_design_reuse", "reuse_design"} for row in audits)
    run_meta = {}
    if order.status in {"DESIGNING", "SCHEDULE_BLOCKED"}:
        run = await session.scalar(select(WorkflowRun).where(WorkflowRun.order_id == order.id))
        run_meta = (run.attempts or {}) if run else {}
    found = found or bool(run_meta.get("reuse_candidates"))
    last_schedule_block = next((row.id for row in reversed(audits) if row.action == "state_changed"
                                and (row.after or {}).get("state") == "SCHEDULE_BLOCKED"), None)

    for row in audits:
        after = row.after or {}
        state = after.get("state")
        previous = (row.before or {}).get("state")
        if row.action == "state_changed":
            if state == "DESIGNING" or state == "VERIFIED" and previous in {"EXTRACTED", "NEEDS_FIELD_CHECK"}:
                updates.setdefault("po_reviewed", workflow_update(row, "po_reviewed"))
            if state == "DESIGNING":
                if found or (order.status != "DESIGNING" and after.get("previous_design_found")):
                    updates.setdefault("previous_design_found", workflow_update(row, "previous_design_found"))
                elif after.get("previous_design_found") is False and not run_meta.get("design_documents"):
                    updates.setdefault("dfm_drawing_needed", workflow_update(
                        row, "dfm_drawing_needed", reason=drawing_issue(run_meta)
                    ))
            if state == "MATERIAL_CHECKED":
                updates.setdefault("materials_ready", workflow_update(row, "materials_ready"))
                shortages = []
            if state in STATE_EVENTS and state != previous:
                kind = STATE_EVENTS[state]
                if kind == "order_completed" and previous not in FINISHING_STATES:
                    kind = "production_completed"  # Closed before the final check and delivery steps existed.
                details = {}
                if kind == "materials_shortage":
                    known = after.get("shortages", shortages) or []
                    if not known:
                        kind = "materials_pending"
                    details["shortages"] = [
                        {"quantity": str(entry["short_qty"]), "unit": material.unit, "material": material.code}
                        for entry in known
                        if (material := materials.get(entry.get("material_id"))) is not None
                        and entry.get("short_qty") is not None
                    ]
                elif kind == "schedule_blocked":
                    details["reason"] = after.get("reason")
                    if not details["reason"] and row.id == last_schedule_block and order.status == "SCHEDULE_BLOCKED":
                        details["reason"] = " ".join(run_meta.get("schedule_blockers") or []) or None
                updates[row.id] = workflow_update(row, kind, **details)
            elif state == "FAILED" and previous in PRODUCTION_STATES:
                reason = after.get("reason") if has(user, "orders.manage") else None
                updates[row.id] = workflow_update(row, "production_blocked", reason=reason)
        elif row.action == "check_and_hold":
            shortages = (after.get("result") or {}).get("shortages", [])
        elif row.action in {"complete_design", "reuse_design"}:
            kind = "previous_design_reused" if row.action == "reuse_design" else "dfm_completed"
            updates.setdefault("design_handoff", workflow_update(row, kind, revision=after.get("revision")))

    if order.completed_at and not any(item.kind == "production_completed" for item in updates.values()):
        updates["production_completed"] = workflow_update(order, "production_completed", timestamp=order.completed_at)
    approved = [approval for approval in approvals if approval.decided_at and approval.decision in APPROVE_DECISIONS]
    plan_ids = {row.chosen_option_id for row in approved if row.chosen_option_id}
    starts = dict((await session.execute(
        select(ScheduleSlot.plan_option_id, func.min(ScheduleSlot.start_at))
        .where(ScheduleSlot.order_id == order.id, ScheduleSlot.plan_option_id.in_(plan_ids))
        .group_by(ScheduleSlot.plan_option_id)
    )).all()) if plan_ids else {}
    for approval in approved:
        start = starts.get(approval.chosen_option_id)
        planned_start = start.astimezone(ZoneInfo(settings.app_timezone)).date() if start else None
        updates[approval.id] = workflow_update(approval, "schedule_approved",
                                               timestamp=approval.decided_at, planned_start=planned_start)

    # The app also marks counter-offers and declines as sent. Only a confirmation
    # that advanced the order to Production is a schedule email in this timeline.
    sent = await session.scalars(
        select(CustomerMessage)
        .join(AuditLog, AuditLog.entity_id == cast(CustomerMessage.id, String))
        .where(CustomerMessage.order_id == order.id, CustomerMessage.sent_at.is_not(None),
               AuditLog.entity == "customer_messages", AuditLog.action == "mark_sent",
               AuditLog.after["order_status"].as_string() == "CUSTOMER_REPLIED")
    )
    sent = list(sent)
    recipients = {}
    if any(message.status == "sent_by_gmail" for message in sent) and has(user, "email.view"):
        recipients = dict((await session.execute(
            select(AuditLog.after["customer_message_id"].as_string(), OutboundEmail.recipient)
            .join(OutboundEmail, AuditLog.entity_id == cast(OutboundEmail.id, String))
            .where(AuditLog.entity == "outbound_email", AuditLog.action == "send_customer_reply",
                   OutboundEmail.order_id == order.id, OutboundEmail.status == "sent")
        )).all())
    for message in sent:
        updates[message.id] = workflow_update(message, "schedule_email_sent", timestamp=message.sent_at,
                                              recipient=recipients.get(str(message.id)))
    return list(updates.values())


def workflow_notice_code(row, audits):
    if code := ROUTINE_NOTICES.get(row.kind):
        return code
    stuck = (row.dedupe_key or "").split(":") if row.kind == "order_stuck" else []
    problem = stuck[3] if len(stuck) == 4 else row.kind
    if schedule_notice(row) or problem == "plan_review_waiting":
        return "schedule_review"
    if problem in {"schedule_blocked", "schedule_prerequisite", "no_plan_options"}:
        return "schedule_blocked"
    if problem in {"field_check", "fields_need_review"}:
        return "po_fields_review"
    if problem == "production_blocked" or (len(stuck) == 4 and stuck[2] in PRODUCTION_STATES) or (
        "stage=production" in (row.link or "") and problem in {"workflow_failed", "machine_unavailable", "order_stuck"}
    ):
        return "production_blocked"
    if problem in {"material_shortage", "material_short"}:
        return "materials_shortage"
    if problem in {"drawing_needed", "dfm_drawing_needed"} or (
        problem == "design_review" and not any(
            audit.action in {"upload_drawing", "select_design_reuse"} and audit.created_at <= row.created_at for audit in audits
        )
    ):
        return "dfm_drawing_needed"
    if row.kind == "workflow_failed":
        failure = next((audit for audit in reversed(audits)
                        if audit.created_at <= row.created_at + timedelta(seconds=1) and audit.action == "state_changed"
                        and (audit.after or {}).get("state") == "FAILED"), None)
        if failure and (failure.before or {}).get("state") in PRODUCTION_STATES:
            return "production_blocked"
    return None


async def po_chat_activity(session, user, order):
    rows = list(await session.scalars(
        select(Notification).where(Notification.user_id == user.id, notice_order_id() == order.id)
        .order_by(Notification.created_at, Notification.id)
    ))
    audits = list(await session.scalars(
        select(AuditLog).where(AuditLog.entity_id == str(order.id), AuditLog.entity.in_(("order", "orders")),
                               AuditLog.action.in_(("state_changed", "complete_design", "reuse_design", "check_and_hold",
                                                    "upload_drawing", "select_design_reuse", "decline_design_reuse")))
        .order_by(AuditLog.created_at, AuditLog.id)
    ))
    approvals = list(await session.scalars(select(Approval).where(Approval.order_id == order.id)
                                           .order_by(Approval.created_at.desc(), Approval.id.desc())))
    updates = await recorded_updates(session, user, order, audits, approvals)
    reused_design = any(update.kind == "previous_design_reused" for update in updates)
    activities = [(row, workflow_notice_code(row, audits)) for row in rows]
    current_approval = None
    pending_actions = set()
    blockers = []
    if any(code in {"po_fields_review", "schedule_review", "dfm_drawing_needed", "materials_shortage", "production_blocked"}
           or row.kind in REVIEW_ACTIONS for row, code in activities):
        progress = (await order_progress(session, [order], user=user))[order.id]
        pending_actions = {action.code for action in progress.actions}
        blockers = progress.blockers
        current_approval = next((action.approval_id for action in progress.actions
                                 if action.code == "open_plan_review"), None)

    base = f"/orders/{order.id}"
    terminal = {"CANCELLED": "Cancelled", "REJECTED": "Rejected", "DECLINED": "Declined"}.get(order.status)
    notices = []
    seen = set()
    for row, code in activities:
        label = path = outcome = detail = episode = None
        later = {update.kind for update in updates if update.created_at >= row.created_at}
        if code == "schedule_review":
            # Old notices carry the order link rather than an approval ID. A later
            # re-plan must not make an earlier approval notice actionable again.
            original = next((approval for approval in approvals if approval.created_at <= row.created_at), None)
            episode = original.id if original else row.id
            if original and original.status == "decided":
                outcome = "Approved" if original.decision in APPROVE_DECISIONS else "Rejected" if original.decision == "reject" else "Reviewed"
            elif original and original.status == "cancelled":
                outcome = "Cancelled"
            elif original and original.id == current_approval:
                label, path = "Review Schedule", base + "?stage=schedule"
            elif not original:
                outcome = terminal or "No longer pending"
        elif code == "po_fields_review":
            if "po_reviewed" in later:
                outcome = "Approved"
            elif "review_fields" in pending_actions:
                label, path = "Review PO", base + "?stage=po_review"
            else:
                outcome = terminal
        elif code == "dfm_drawing_needed":
            if order.status == "DESIGNING" and any(item.kind == "previous_design_found" for item in updates):
                continue
            if later & {"dfm_completed", "previous_design_reused"} or any(
                audit.action == "upload_drawing" and audit.created_at >= row.created_at for audit in audits
            ):
                outcome = "Resolved"
            elif any(blocker.code == "design_review" for blocker in blockers):
                label, path = "Open DFM", base + "?stage=designing"
            else:
                outcome = terminal
        elif code == "materials_shortage":
            detail = (row.body or "").partition(" A draft purchase request was made.")[0].strip() or None
            if "materials_ready" in later:
                outcome = "Resolved"
            elif any(blocker.code == "material_shortage" for blocker in blockers):
                label, path = "View Materials", base + "?stage=materials"
            else:
                outcome = terminal or "Resolved"
            episode = next((audit.id for audit in reversed(audits) if audit.created_at <= row.created_at
                            and audit.action == "state_changed"
                            and (audit.after or {}).get("state") in {"MATERIALS_WAITING", "SCHEDULE_BLOCKED"}), None)
        elif code in {"production_blocked", "schedule_blocked"}:
            detail = (row.body or "").partition(" Press Retry.")[0].strip() or None
            if code == "schedule_blocked":
                if row.kind == "no_plan_options" or (row.dedupe_key or "").endswith(":no_plan_options"):
                    detail = "no schedule options are available"
                elif detail:
                    detail = detail.partition(" Fix that, then press Re-plan.")[0]
            if "production_completed" in later:
                outcome = "Resolved"
            elif any(blocker.stage == "production" for blocker in blockers) or order.status == "FAILED":
                label, path = "View Production", base + "?stage=production"
            else:
                outcome = terminal or "Resolved"
            episode = row.dedupe_key or row.id
        elif row.kind in REVIEW_ACTIONS:
            pending = REVIEW_ACTIONS[row.kind] in pending_actions or (row.kind == "reply_drafted" and "send_reply" in pending_actions)
            label = "Review" if pending else "View order"
        elif row.kind == "purchase_drafted":
            label = "View Materials"
        key = (code, episode)
        matching = max((item for item in updates if (item.kind == code
                        or code == "materials_shortage" and item.kind == "materials_pending")
                        and item.created_at <= row.created_at + timedelta(seconds=1)),
                       default=None, key=lambda item: item.created_at)
        if matching and code in {"materials_shortage", "schedule_blocked", "production_blocked", "dfm_drawing_needed"}:
            # Status transitions carry the durable identity. A later reminder or a delivery
            # retry may fill in the original detail, but must not add another chat message.
            if not matching.reason:
                matching.reason = detail
            if matching.kind == "materials_pending":
                matching.kind = "materials_shortage"
            duplicate = True
        else:
            duplicate = code is not None and (key in seen or (code == "dfm_completed" and reused_design))
        if code is not None:
            seen.add(key)
        notices.append(ChatNotice(**show_notification(row).model_dump(), action_label=label, action_path=path,
                                  workflow_code=code, outcome=outcome, timeline_detail=detail, duplicate=duplicate,
                                  replaces=WORKFLOW_ENTRIES.get(code, ())))
    routine_notices = {notice.workflow_code for notice in notices if not notice.duplicate}
    return notices, [update for update in updates if update.kind not in routine_notices]


async def mark_notices_read(session, user, order, notification_ids):
    await session.execute(
        update(Notification)
        .where(Notification.user_id == user.id, notice_order_id() == order.id,
               Notification.id.in_(notification_ids), Notification.read_at.is_(None))
        .values(read_at=datetime.now(UTC))
    )
