"""The "needs attention" list and the morning briefing.

Built from database queries and fixed sentences only. No AI calls.
"""

from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import func, select

from app.agents.material.service import not_ordered
from app.agents.monitoring.energy import energy_alerts
from app.agents.plc import telemetry
from app.agents.plc.modbus import PlcSettings
from app.core.config import settings
from app.core.db import session_scope
from app.core.permissions import alert_users, users_with
from app.models import (
    CLOSED_ORDER_STATES,
    Approval,
    AuditLog,
    CustomerReply,
    Machine,
    MaintenanceEvent,
    Order,
    ScheduleSlot,
    SourceDocument,
)
from app.models.factory import MachineTelemetryHealth

from .outbox import notify, notify_once

BRIEFING_HOUR = 8  # local time
WAITING_CUSTOMER_DAYS = 2
UNSENT_PURCHASE_AFTER = timedelta(days=1)
# Orders in these states are covered by another item (approval, failure) or have no plan yet.
NOT_PLANNED_STATES = (
    "RECEIVED", "EXTRACTED", "NEEDS_FIELD_CHECK", "SENDER_REVIEW", "DESIGNING", "VERIFIED", "MATERIALS_WAITING",
)
# Order states that wait for a person, with the sentence and button for each.
PERSON_STEPS = {
    "NEEDS_FIELD_CHECK": ("Check the fields read from the PO", "Check fields"),
    "SENDER_REVIEW": ("PO came from an unknown sender. Accept or reject it", "Review sender"),
    "FAILED": ("Workflow failed. Retry or cancel the order", "Open order"),
    "REPLY_DRAFTED": ("Customer reply is drafted and not sent yet", "Send reply"),
}


def item(severity, kind, title, detail, link, action):
    return dict(severity=severity, kind=kind, title=title, detail=detail, link=link, action=action)


def local_day(stamp, zone):
    return stamp.astimezone(zone).date()


async def attention_items(session, now=None) -> list[dict]:
    now = now or datetime.now(UTC)
    zone = ZoneInfo(settings.app_timezone)
    today = local_day(now, zone)
    items = []

    down_machines = list(
        await session.scalars(
            select(Machine).where(Machine.status.in_(("down", "maintenance"))).order_by(Machine.code)
        )
    )
    breakdown_notes: dict = {}
    if down_machines:
        down_ids = [machine.id for machine in down_machines]
        for row in await session.scalars(
            select(MaintenanceEvent)
            .where(
                MaintenanceEvent.machine_id.in_(down_ids),
                MaintenanceEvent.maintenance_type == "breakdown",
                MaintenanceEvent.end_at.is_(None),
            )
            .order_by(MaintenanceEvent.start_at.desc())
        ):
            breakdown_notes.setdefault(row.machine_id, row.note)
    for machine in down_machines:
        reason = breakdown_notes.get(machine.id)
        detail = (
            f"{reason}. Jobs on this machine are being replanned. Check the replan approvals."
            if reason and reason != "Machine reported down"
            else "Jobs on this machine are being replanned. Check the replan approvals."
        )
        items.append(
            item(
                "high",
                "machine_down",
                f"{machine.code} is {machine.status}",
                detail,
                f"/?machine={machine.code}",
                "Open floor",
            )
        )

    last_slot_end = (
        select(ScheduleSlot.order_id, func.max(ScheduleSlot.end_at).label("end_at"))
        .where(ScheduleSlot.status.in_(("locked", "done")))
        .group_by(ScheduleSlot.order_id)
        .subquery()
    )
    open_orders = await session.execute(
        select(Order, last_slot_end.c.end_at)
        .outerjoin(last_slot_end, last_slot_end.c.order_id == Order.id)
        .where(
            Order.status.not_in((*CLOSED_ORDER_STATES, *NOT_PLANNED_STATES, "FAILED")),
            func.coalesce(Order.promised_date, Order.due_date).is_not(None),
        )
        .order_by(Order.order_number)
    )
    for order, end_at in open_orders:
        target = order.promised_date or order.due_date
        word = "promised" if order.promised_date else "due"
        if target < today:
            detail = f"It was {word} on {target:%d %b} and is not finished."
        elif end_at is not None and local_day(end_at, zone) > target:
            detail = f"Planned to finish on {local_day(end_at, zone):%d %b}, but {word} on {target:%d %b}."
        else:
            continue
        items.append(
            item(
                "high",
                "order_at_risk",
                f"{order.order_number} may miss its date",
                detail,
                f"/orders/{order.id}",
                "Open order",
            )
        )

    for approval, order in await session.execute(
        select(Approval, Order)
        .join(Order, Approval.order_id == Order.id)
        .where(Approval.status == "waiting")
        .order_by(Approval.created_at)
    ):
        hours = max(0, int((now - approval.created_at).total_seconds() // 3600))
        kind = "Replan" if approval.approval_type == "replan" else "Order"
        items.append(
            item(
                "high" if approval.approval_type == "replan" else "medium",
                "approval_waiting",
                f"{kind} approval for {order.order_number} is waiting",
                f"Waiting {hours} h.",
                f"/orders/{order.id}?stage=schedule",
                "Decide",
            )
        )

    from .progress import load_facts
    material_orders = list(await session.scalars(select(Order).where(
        Order.status.not_in((*CLOSED_ORDER_STATES, 'FAILED'))).order_by(Order.order_number)))
    facts = await load_facts(session, material_orders, now)
    for order in material_orders:
        short = not_ordered(facts[order.id].material.needs)
        if short:
            numbers = "; ".join(f"{need.material_code} needs {need.needed.normalize():f} {need.unit}, "
                                f"has {(need.needed - need.short).normalize():f}" for need in short)
            items.append(item('medium', 'material_short', f'{order.order_number} is short of material',
                f'Short: {numbers}.', f'/orders/{order.id}?stage=materials', 'Open order'))
        if facts[order.id].restored:
            items.append(item('medium', 'stock_restored_plan_outdated', f'Stock restored for {order.order_number}',
                'The plan may be outdated. Re-plan with current stock.', f'/orders/{order.id}?stage=schedule', 'Re-plan'))

    # Drafted purchase requests do nothing until someone sends them to the supplier.
    from app.models import PurchaseRequest

    unsent = await session.scalar(select(func.count()).select_from(PurchaseRequest).where(
        PurchaseRequest.status == "draft", PurchaseRequest.created_at <= now - UNSENT_PURCHASE_AFTER))
    if unsent:
        items.append(item("medium", "purchase_unsent", f"{unsent} purchase request(s) not sent",
                          "Orders wait for this material. Send the requests to the supplier.", "/materials",
                          "Open materials"))

    for order, sender in await session.execute(
        select(Order, SourceDocument.email_from)
        .outerjoin(SourceDocument, SourceDocument.id == Order.source_document_id)
        .where(Order.status.in_(PERSON_STEPS))
        .order_by(Order.order_number)
        .execution_options(populate_existing=True)  # the order may have moved on since it was loaded above
    ):
        sentence, action = PERSON_STEPS[order.status]
        items.append(
            item(
                "medium",
                "person_needed",
                f"{order.order_number}: {sentence}",
                f"From {sender}" if sender and order.status == "SENDER_REVIEW" else None,
                f"/orders/{order.id}",
                action,
            )
        )

    replied = select(CustomerReply.order_id).where(CustomerReply.status == "open")
    for order in await session.scalars(
        select(Order)
        .where(Order.status == "WAITING_CUSTOMER", Order.id.in_(replied))
        .order_by(Order.order_number)
    ):
        items.append(
            item(
                "medium",
                "customer_replied",
                f"{order.order_number}: customer replied to the offer",
                "The order agent read the reply. Confirm or ignore it.",
                f"/orders/{order.id}",
                "Open order",
            )
        )

    quiet_since = now - timedelta(days=WAITING_CUSTOMER_DAYS)
    for order in await session.scalars(
        select(Order)
        .where(
            Order.status == "WAITING_CUSTOMER",
            Order.updated_at < quiet_since,
            Order.id.not_in(replied),
        )
        .order_by(Order.order_number)
    ):
        days = (now - order.updated_at).days
        items.append(
            item(
                "medium",
                "customer_silent",
                f"{order.order_number}: customer has not answered",
                f"No answer for {days} days. Consider a follow-up.",
                f"/orders/{order.id}",
                "Open order",
            )
        )

    plc_machines = list(
        await session.scalars(
            select(Machine).where(Machine.data_source == "plc").order_by(Machine.code)
        )
    )
    if plc_machines:
        plc_ids = [machine.id for machine in plc_machines]
        health_map = {
            row.machine_id: row
            for row in await session.scalars(
                select(MachineTelemetryHealth).where(MachineTelemetryHealth.machine_id.in_(plc_ids))
            )
        }
        stale_seconds = PlcSettings().heartbeat_seconds
        for machine in plc_machines:
            health = health_map.get(machine.id)
            state = telemetry(health, machine.data_source, now, stale_seconds)["state"]
            if state == "disconnected":
                detail = "PLC connection lost; displayed status is the last known value, not a breakdown."
                if health and health.last_error:
                    detail += f" Last error: {health.last_error}."
                items.append(
                    item(
                        "high",
                        "plc_telemetry",
                        f"{machine.code}: telemetry disconnected",
                        detail,
                        f"/?machine={machine.code}&guide=1",
                        "Open floor",
                    )
                )
            elif state == "stale":
                items.append(
                    item(
                        "medium",
                        "plc_telemetry",
                        f"{machine.code}: telemetry stale",
                        "PLC heartbeat stopped updating; displayed status may be out of date (not a breakdown).",
                        f"/?machine={machine.code}&guide=1",
                        "Open floor",
                    )
                )

    items.extend(await energy_alerts(session, now))

    items.sort(key=lambda entry: entry["severity"] != "high")
    return items


def briefing_text(items) -> str:
    counts = {}
    for entry in items:
        counts[entry["kind"]] = counts.get(entry["kind"], 0) + 1
    labels = [
        ("order_at_risk", "order(s) at risk"),
        ("machine_down", "machine(s) down"),
        ("plc_telemetry", "machine(s) with PLC telemetry issues"),
        ("approval_waiting", "approval(s) waiting"),
        ("material_short", "order(s) short of material"),
        ("purchase_unsent", "reminder(s) to send purchase requests"),
        ("person_needed", "order(s) waiting for a person"),
        ("customer_silent", "customer(s) not answering"),
        ("energy_idle", "machine(s) switched on with no job"),
        ("energy_abnormal", "machine(s) using more power than normal"),
    ]
    parts = [f"{counts[kind]} {label}" for kind, label in labels if counts.get(kind)]
    return ", ".join(parts) + "." if parts else "Nothing needs attention. All orders are on track."


async def send_morning_briefing(now=None):
    """Once a day, from BRIEFING_HOUR local time, tell managers and planners what needs attention."""
    now = now or datetime.now(UTC)
    zone = ZoneInfo(settings.app_timezone)
    local_now = now.astimezone(zone)
    if local_now.time() < time(BRIEFING_HOUR):
        return
    day = local_now.date().isoformat()
    async with session_scope() as session:
        sent = await session.scalar(
            select(AuditLog.id)
            .where(AuditLog.entity == "morning_briefing", AuditLog.entity_id == day)
            .with_for_update()
        )
        if sent:
            return
        items = await attention_items(session, now)
        session.add(
            AuditLog(
                agent="orchestrator",
                action="sent",
                entity="morning_briefing",
                entity_id=day,
                after={"items": len(items)},
            )
        )
        notify(
            session,
            await alert_users(session, "dashboards.view"),
            "morning_briefing",
            "Morning briefing",
            briefing_text(items),
            "/dashboards",
        )
        from app.mail.digest import digest_notification_body, summarize_inbox

        digest = await summarize_inbox(session, hours=24, now=now)
        if digest["total_emails"] > 0:
            email_users = await users_with(session, "email.view")
            if email_users:
                await notify_once(
                    session,
                    email_users,
                    "email_digest",
                    "Morning email summary",
                    digest_notification_body(digest),
                    "/agent-chat?action=summarize-emails",
                    dedupe_key=f"email_digest:{day}",
                    severity="warning" if digest["urgent"] else "info",
                    actionable=bool(digest["urgent"]),
                )
