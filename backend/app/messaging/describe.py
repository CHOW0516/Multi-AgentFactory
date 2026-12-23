"""One plain-English sentence per agent message, and which agent raised each alert.

Display only: nothing here changes what the agents do. No AI calls.
"""

import re
import uuid
from string import Formatter

from sqlalchemy import select

from app.models import Machine, Order

# Which agent an alert comes from, by notification kind or "needs attention" kind.
ALERT_AGENTS = {
    # notifications
    "approval_escalated": "orchestrator",
    "approval_reminder": "orchestrator",
    "behind_schedule": "monitoring",
    "email_skipped": "order",
    "field_check": "order",
    "late_job_absorbed": "planning",
    "machine_unavailable": "maintenance",
    "morning_briefing": "orchestrator",
    "order_cancelled": "orchestrator",
    "qc_incomplete": "quality",
    "reply_drafted": "order",
    "sender_review": "order",
    "po_receipt": "order",
    "purchase_drafted": "material",
    "plc_telemetry": "plc",
    "order_stuck": "orchestrator",
    "plan_refreshing": "planning",
    "workflow_failed": "orchestrator",
    "huddle_done": "orchestrator",
    "customer_reply": "order",
    "final_check": "monitoring",
    "ready_to_deliver": "order",
    "material_use": "material",
    "material_lost": "material",
    # needs attention
    "machine_down": "maintenance",
    "order_at_risk": "planning",
    "approval_waiting": "orchestrator",
    "material_short": "material",
    "purchase_unsent": "material",
    "person_needed": "orchestrator",
    "customer_silent": "order",
    "customer_replied": "order",
    "energy_idle": "monitoring",
    "energy_abnormal": "monitoring",
}


def alert_agent(kind: str | None) -> str | None:
    return ALERT_AGENTS.get(kind or "")


NOTICE_TITLES = (
    "Chat proposal pending for {target}", "Chat proposal needs backup review for {target}",
    "Approval needed for {order}", "Approval pending for {order}", "Backup approval needed for {order}",
    "Workflow failed for {order}", "{order} was cancelled", "Review fields for {order}", "Reply ready for {order}",
    "QC checks pending for {order}", "{order} is behind schedule", "{machine} is unavailable",
    "{order} may miss its date", "{approval} approval for {order} is waiting", "{order} is short of material", "{count} purchase request(s) not sent",
    "{order}: customer replied to the offer",
    "{machine} uses {percent}% more power than normal", "{machine} is switched on {condition}",
    "Customer replied about {order}: {verdict}", "Could not read a PO email from {sender}",
    "PO email from an unknown sender: {sender}", "Agents met: {reason}",
    "Purchase order received for {order}", "Purchase requests drafted for {order}",
    "Final check needed for {order}", "{order} is ready to deliver", "Record material used for {order}",
    "Check material used for {order}", "{order} lost material it needs", "Purchase drafted for low stock",
    "{machine}: telemetry {state}",
    "{order} needs you: {problem}", "New plan coming for {order}", "{order}: {step}", "{machine} is {status}",
)
NOTICE_DETAILS = (
    "Waiting {hours} h.", "{count} material(s) to order from the supplier.",
    "Orders wait for this material. Send the requests to the supplier.",
    "It was {status} on {date} and is not finished.",
    "Planned to finish on {finish}, but {status} on {date}.",
    "Estimated delay is {minutes} minutes. The planner is checking whether any due date is at risk.",
    "Stock was lower than the plan for {materials}. Enter what was really used.",
    "Short: {materials}. Ping drafted the purchase for approval. The new finish date is not known yet.",
    "Short: {materials}. Ping drafted the purchase for approval. Planning expects it to finish on {finish}, later than the agreed {target}.",
    "Short: {materials}. Ping drafted the purchase for approval. Planning expects it to finish on {finish}, still on time.",
    "Short: {materials}.", "Below minimum: {materials}.",
)


def template_patterns(keys):
    return [
        (key, re.compile("".join(re.escape(text) + (f"(?P<{name}>.+?)" if name else "")
                                 for text, name, _, _ in Formatter().parse(key))))
        for key in keys
    ]


TITLE_PATTERNS = template_patterns(NOTICE_TITLES)
DETAIL_PATTERNS = template_patterns(NOTICE_DETAILS)


def notice_template(text, *, detail=False):
    if text is None:
        return None
    for key, pattern in DETAIL_PATTERNS if detail else TITLE_PATTERNS:
        match = pattern.fullmatch(text)
        if match:
            return {"key": key, "values": match.groupdict()}
    return {"key": text, "values": {}}


async def lookup_names(session, messages) -> tuple[dict, dict]:
    """Order numbers and machine codes for the orders and machines these messages mention."""
    order_ids, machine_ids = set(), set()
    for message in messages:
        if message.order_id:
            order_ids.add(message.order_id)
        machine_id = (message.payload or {}).get("machine_id")
        if machine_id:
            try:
                machine_ids.add(uuid.UUID(str(machine_id)))
            except ValueError:
                pass
    orders, machines = {}, {}
    if order_ids:
        rows = await session.execute(select(Order.id, Order.order_number).where(Order.id.in_(order_ids)))
        orders = {str(identifier): number for identifier, number in rows.all()}
    if machine_ids:
        rows = await session.execute(select(Machine.id, Machine.code).where(Machine.id.in_(machine_ids)))
        machines = {str(identifier): code for identifier, code in rows.all()}
    return orders, machines


def words(action: str) -> str:
    return action.removeprefix("event.").replace(".", " ").replace("_", " ")


def plural(count: int, word: str) -> str:
    return f"{count} {word}{'' if count == 1 else 's'}"


TASKS = {
    "extract_document": "Reading the PO for {order}",
    "draft_customer_reply": "Drafting the customer reply for {order}",
    "close_order": "Closing {order}",
    "check_and_hold": "Checking stock and holding material for {order}",
    "recheck_holds": "Re-checking held material for {order}",
    "confirm_holds": "Confirming material holds for {order}",
    "release_holds": "Releasing held material for {order}",
    "create_purchase_requests": "Raising purchase requests for {order}",
    "plan_order": "Planning {order}",
    "recheck_plan": "Re-checking the chosen plan for {order}",
    "lock_plan": "Locking the plan for {order}",
    "release_plan": "Releasing the plan for {order}",
    "estimate_finish": "Checking the finish date of {order} after a stock loss",
    "replan_for_machine": "Re-planning work after {machine} stopped",
    "create_qc_plan": "Making the inspection plan for {order}",
    "verify_completion": "Checking inspections are done for {order}",
    "huddle_view": "Sharing its view in the agent huddle",
}


def task_sentence(action, payload, order, machine) -> str:
    if action == "draft_customer_reply" and "plan_option_id" in payload and not payload["plan_option_id"]:
        return f"Drafting a decline reply for {order}"
    if action == "replan_for_machine" and payload.get("late_order_id"):
        return f"Re-planning work behind a late job on {machine}"
    template = TASKS.get(action)
    return (
        template.format(order=order, machine=machine)
        if template
        else f"{words(action).capitalize()} for {order}"
    )


def result_sentence(action, payload, order, machine) -> str:
    if action == "extract_document":
        fields = len(payload.get("fields_needing_check") or []) + len(
            payload.get("quotation_mismatches") or []
        )
        if "fields_needing_check" not in payload:
            return f"Read the PO for {order}"
        return f"Read the PO for {order}: " + (
            f"{plural(fields, 'field')} need a check" if fields else "all fields look fine"
        )
    if action == "check_and_hold":
        short = len(payload.get("shortages") or [])
        return f"{plural(short, 'material')} short for {order}" if short else f"Material held for {order}"
    if action in ("recheck_holds", "recheck_plan"):
        thing = "Held material" if action == "recheck_holds" else "The chosen plan"
        if "valid" not in payload:
            return f"{thing} re-checked for {order}"
        return f"{thing} {'still fits' if payload['valid'] else 'changed'} for {order}"
    if action == "create_purchase_requests":
        count = len(payload.get("purchase_request_ids") or [])
        return (
            f"Raised {plural(count, 'purchase request')} for {order}"
            if count
            else f"No purchase needed for {order}"
        )
    if action == "plan_order":
        count = len(payload.get("plan_option_ids") or [])
        sentence = f"Made {plural(count, 'plan option')} for {order}"
        if "can_meet_due_date" in payload:
            sentence += (
                ": due date can be met" if payload["can_meet_due_date"] else ": due date cannot be met"
            )
        return sentence
    if action == "estimate_finish":
        if "plan_holds" not in payload:
            return f"Finish date checked for {order}"
        return f"The plan for {order} still holds" if payload["plan_holds"] else f"New finish date estimated for {order}"
    if action == "lock_plan" and payload.get("changes"):
        return f"Plan for {order} is out of date"
    if action == "replan_for_machine":
        count = len(payload.get("affected_order_ids") or [])
        return (
            f"{plural(count, 'order')} affected by {machine}" if count else "No orders affected by the stop"
        )
    if action == "verify_completion":
        if "complete" not in payload:
            return f"Checked inspections for {order}"
        missing = len(payload.get("missing") or [])
        return (
            f"All inspections passed for {order}"
            if payload["complete"]
            else (f"{plural(missing, 'inspection')} still open for {order}")
        )
    if action == "huddle_view":
        return "Gave its view in the agent huddle" if payload.get("view") else "Shared its facts in the agent huddle"
    done = {
        "draft_customer_reply": "Customer reply ready for {order}",
        "close_order": "Closed {order}",
        "confirm_holds": "Material holds confirmed for {order}",
        "release_holds": "Held material released for {order}",
        "lock_plan": "Plan locked for {order}",
        "release_plan": "Plan released for {order}",
        "create_qc_plan": "Inspection plan ready for {order}",
    }.get(action)
    return done.format(order=order) if done else f"Finished: {words(action)} for {order}"


def event_sentence(action, payload, order, machine) -> str:
    if action == "event.machine.raw":
        kind, value = payload.get("kind"), payload.get("value")
        if kind == "status":
            return f"{machine} reports {value}"
        if kind == "count":
            return f"{machine} count is {value}"
        if kind == "power":
            return f"{machine} uses {value} kW"
        return f"New reading from {machine}"
    if action == "event.machine.status_changed":
        status = payload.get("status")
        return f"{machine} is now {status}" if status else f"{machine} status changed"
    if action == "event.machine.unavailable":
        reason = payload.get("reason")
        return f"{machine} is unavailable" + (f": {reason}" if reason else "")
    if action == "event.order.behind_schedule":
        minutes = payload.get("minutes_behind")
        return (
            f"{order} is {minutes} min behind schedule"
            if minutes is not None
            else f"{order} is behind schedule"
        )
    if action == "event.order.state_changed":
        state = payload.get("to_state")
        return f"{order} moved to {words(state).lower()}" if state else f"{order} changed state"
    if action == "event.notification":
        return payload.get("title") or "Sent a notification"
    sentence = {
        "event.order.received": "New PO received for {order}",
        "event.order.fields_corrected": "Fields corrected for {order}",
        "event.order.revised": "Revised PO received for {order}",
        "event.approval.created": "Approval needed for {order}",
    }.get(action)
    return sentence.format(order=order) if sentence else f"{words(action).capitalize()} for {order}"


def describe(message_type, action, status, payload, order_number=None, machine_code=None) -> str:
    """A short sentence for one agent message. Missing payload fields only make it less specific."""
    payload = payload or {}
    order = order_number or "an order"
    machine = machine_code or "a machine"
    if message_type == "task":
        return task_sentence(action, payload, order, machine)
    if message_type == "result":
        if status == "failed":
            return f"Could not finish: {words(action)} for {order}"
        return result_sentence(action, payload, order, machine)
    return event_sentence(action, payload, order, machine)


def describe_message(message, orders: dict, machines: dict, payload=None) -> str:
    """`message` is an AgentMessage row or an Envelope. Pass `payload={}` to hide payload details."""
    message_type = getattr(message, "message_type", None) or getattr(message, "type", None)
    payload = message.payload if payload is None else payload
    machine_id = (message.payload or {}).get("machine_id")
    return describe(
        message_type,
        message.action,
        message.status,
        payload,
        orders.get(str(message.order_id)) if message.order_id else None,
        machines.get(str(machine_id)) if machine_id else None,
    )


def message_template(message, orders, machines, *, redact=False):
    """Build a translation key with the same role-specific evidence as the activity feed."""
    kind = getattr(message, "message_type", None) or getattr(message, "type", None)
    action = message.action
    raw = message.payload or {}
    payload = {} if redact else raw
    values = {
        "order": orders.get(str(message.order_id), "an order"),
        "machine": machines.get(str(raw.get("machine_id")), "a machine"),
        "action": words(action).capitalize(),
    }
    if kind == "task":
        key = TASKS.get(action, "{action} for {order}")
        if action == "draft_customer_reply" and "plan_option_id" in payload and not payload["plan_option_id"]:
            key = "Drafting a decline reply for {order}"
        elif action == "replan_for_machine" and payload.get("late_order_id"):
            key = "Re-planning work behind a late job on {machine}"
    elif kind == "result":
        key = "Finished: {action} for {order}"
        if message.status == "failed":
            key = "Could not finish: {action} for {order}"
        elif action == "check_and_hold":
            key = "Material availability checked for {order}"
            if "shortages" in payload:
                values["count"] = len(payload["shortages"] or [])
                key = "Material held for {order}" if not values["count"] else "{count} material shortages for {order}"
        elif action == "plan_order" and "plan_option_ids" in payload:
            values["count"] = len(payload["plan_option_ids"] or [])
            key = "Made {count} plan options for {order}"
        elif action == "estimate_finish" and "plan_holds" in payload:
            key = "The plan for {order} still holds" if payload["plan_holds"] else "New finish date estimated for {order}"
        elif action == "verify_completion" and "complete" in payload:
            key = "All inspections passed for {order}" if payload["complete"] else "Inspections still open for {order}"
    else:
        key = {
            "event.order.received": "New PO received for {order}",
            "event.order.fields_corrected": "Fields corrected for {order}",
            "event.order.revised": "Revised PO received for {order}",
            "event.approval.created": "Approval needed for {order}",
            "event.machine.unavailable": "{machine} is unavailable",
            "event.notification": "Sent a notification",
            "event.factory_action.applied": "Applied a manager-approved change",
        }.get(action, "Event: {action}")
        if action == "event.factory_action.applied" and raw.get("kind") == "auto_ripple_shift":
            key = "Moved later jobs to absorb a delay"
        elif action == "event.machine.status_changed":
            key = "{machine} status changed"
            if payload.get("status"):
                key = "{machine} is now {status}"
                values["status"] = str(payload["status"]).capitalize()
        elif action == "event.machine.raw":
            key = "New reading from {machine}"
            if "value" in payload:
                values["value"] = str(payload["value"])
                key = {"power": "{machine} uses {value} kW", "count": "{machine} count is {value}"}.get(
                    payload.get("kind"), key
                )
        elif action == "event.order.behind_schedule":
            key = "{order} is behind schedule"
            if "minutes_behind" in payload:
                key = "{order} is {minutes} min behind schedule"
                values["minutes"] = payload["minutes_behind"]
        elif action == "event.order.state_changed":
            key = "{order} changed state"
            if payload.get("to_state"):
                key = "{order} moved to {status}"
                values["status"] = words(payload["to_state"]).capitalize()
    return {"key": key, "values": values}
