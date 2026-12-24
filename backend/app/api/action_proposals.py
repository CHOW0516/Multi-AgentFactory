"""Manager-only proposals. Chat can draft here. Approval always uses a separate authenticated request."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from fastapi.encoders import jsonable_encoder
from sqlalchemy import func, or_, select, text

from app.agents.material.service import ZERO, balances, material_statuses, not_ordered
from app.agents.monitoring import apply_reading
from app.agents.order.confirmation import confirmation_state
from app.agents.order.events import flush_events
from app.agents.order.extraction import active_duplicates
from app.agents.planning.service import serialize_writes
from app.api.add_part import apply_add_part, preview_add_part
from app.api.approvals import allowed as approval_allowed
from app.api.approvals import decide_approval, options_for
from app.api.materials import lock_material, record_cycle_count
from app.api.order_diagnosis import confirm_blockers
from app.api.orders import (
    REPLY_STATES,
    ReplyApproval,
    confirm_field_review,
    field_revision,
    latest_message,
    locked_run,
    replan_blocked,
    send_reply_by_gmail,
)
from app.core.audit import write_audit
from app.core.config import settings
from app.core.db import get_session
from app.core.permissions import has, require
from app.models import (
    ActionProposal,
    Approval,
    Machine,
    MachineEvent,
    MaintenanceEvent,
    Material,
    Order,
    Part,
    Routing,
    ScheduleSlot,
    User,
)
from app.orchestrator.chat_schedule import apply_schedule, preview_schedule
from app.orchestrator.design import (
    DesignPlan,
    drawing_issue,
    find_reusable_designs,
    order_lines,
    record_design_handoff,
    reusable_plan,
)
from app.orchestrator.no_plan import no_plan_cause
from app.orchestrator.outbox import emit
from app.orchestrator.workflow import find_run
from app.schemas.actions import ACTION_INPUTS, BundleDecision, ProposalDecision, ProposalOut, ScheduleConflict
from app.schemas.api import ApprovalDecisionIn, CycleCountIn
from app.schemas.contracts import MachineRaw

router = APIRouter(tags=["chat proposals"])


async def describe_proposal(session, proposal) -> ProposalOut:
    result = ProposalOut.model_validate(proposal)
    if proposal.kind != "schedule" or proposal.status != "pending":
        return result
    slots = proposal.change["slots"]
    machines = {slot["machine_id"] for slot in slots}
    if not machines:
        return result
    others = await session.scalars(
        select(ActionProposal)
        .where(
            ActionProposal.id != proposal.id, ActionProposal.kind == "schedule", ActionProposal.status == "pending",
            or_(*(ActionProposal.change.contains({"slots": [{"machine_id": machine}]}) for machine in machines)),
        )
        .order_by(ActionProposal.created_at, ActionProposal.id)
    )
    for other in others:
        for candidate in other.change["slots"]:
            start, end = datetime.fromisoformat(candidate["start"]), datetime.fromisoformat(candidate["end"])
            if any(
                slot["machine_id"] == candidate["machine_id"]
                and datetime.fromisoformat(slot["start"]) < end and datetime.fromisoformat(slot["end"]) > start
                for slot in slots
            ):
                result.conflicts.append(ScheduleConflict(
                    proposal_id=other.id, order=other.target_label, machine=candidate["machine"], start=start, end=end,
                ))
    return result


async def by_code(session, model, column, code):
    rows = list(await session.scalars(select(model).where(func.upper(column) == code.upper()).limit(2)))
    if len(rows) != 1:
        raise ValueError(f"Provide a unique existing code or order number. Could not identify {code}.")
    return rows[0]


async def machine_baseline(session, machine):
    latest = await session.scalar(
        select(MachineEvent.id)
        .where(MachineEvent.machine_id == machine.id, MachineEvent.event_type == "status")
        .order_by(MachineEvent.happened_at.desc(), MachineEvent.id)
        .limit(1)
    )
    bookings = (
        await session.execute(
            select(ScheduleSlot.id, Order.order_number, ScheduleSlot.start_at, ScheduleSlot.end_at)
            .join(Order)
            .where(
                ScheduleSlot.machine_id == machine.id,
                ScheduleSlot.status == "locked",
                ScheduleSlot.end_at > datetime.now(UTC),
            )
            .order_by(ScheduleSlot.start_at, ScheduleSlot.id)
        )
    ).all()
    maintenance = (
        await session.execute(
            select(MaintenanceEvent.id, MaintenanceEvent.start_at, MaintenanceEvent.end_at)
            .where(MaintenanceEvent.machine_id == machine.id)
            .order_by(MaintenanceEvent.id)
        )
    ).all()
    return jsonable_encoder(
        {
            "status": machine.status,
            "latest": latest,
            "bookings": [
                {"id": row.id, "order": row.order_number, "start": row.start_at, "end": row.end_at}
                for row in bookings
            ],
            "maintenance": [list(row) for row in maintenance],
        }
    )


async def stock_baseline(session, material):
    current, _ = await balances(session, [material.id], datetime.now(UTC))
    return {
        "stock": str(current.get(material.id, ZERO)),
        "unit": material.unit,
        "last_counted": material.last_counted_at.isoformat() if material.last_counted_at else None,
    }


# Deciding a proposal applies the change, so it needs the capability for that change as well.
KIND_CAPABILITY = {
    "send_email": "email.send",
    "schedule": "schedule.apply",
    "machine_status": "machines.report",
    "breakdown": "machines.report",
    "stock_count": "materials.count",
    "confirm_fields": "orders.review",
    "reuse_design": "orders.review",
    "approve_plan": "approvals.decide",
    "add_part": "master_data.manage",
    "calibrate_routing": "master_data.manage",
    "send_reply": "email.send",
    "replan": "approvals.decide",
}


def check_kind(user, kind) -> None:
    if kind == "reuse_design":
        if not has(user, "assistant.actions") or not has(user, "orders.review", "approvals.decide", "master_data.manage"):
            raise HTTPException(403, "Your department cannot approve DFM reuse")
        return
    if kind == "send_email":
        if not (has(user, "email.send") and has(user, "email.view")):
            raise HTTPException(403, "Your department cannot send email")
        return
    if kind == "send_reply":
        # Same people as the order page's Send by Gmail button.
        if not all(has(user, capability) for capability in (
            "orders.review", "orders.view", "prices.view", "email.view", "email.send"
        )):
            raise HTTPException(403, "Your department cannot send customer replies")
        return
    if not has(user, "assistant.actions") or not has(user, KIND_CAPABILITY[kind]):
        raise HTTPException(403, "Your department cannot make this change")


def can_review(user, kind) -> bool:
    """Who may draft, see, or decide a proposal of this kind."""
    try:
        check_kind(user, kind)
    except HTTPException:
        return False
    return True


async def draft(
    session,
    user,
    kind,
    arguments,
    order_id,
    request_id,
    previous_id=None,
    *,
    bundle_id=None,
    source="chat",
):
    check_kind(user, kind)
    if not settings.can_use_chat_actions:
        raise HTTPException(403, "Chat proposals are disabled in this environment")
    # The request lock deduplicates retries across workers without holding the account row.
    await session.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:request_key, 0))"),
        {"request_key": f"chat.action:{user.id}:{request_id}"},
    )
    existing = await session.scalar(
        select(ActionProposal).where(
            ActionProposal.requester_id == user.id, ActionProposal.request_id == request_id
        )
    )
    if existing:
        return existing
    previous = None
    if arguments.get("revise") and previous_id:
        previous = await session.get(ActionProposal, previous_id, with_for_update=True)
        if (
            not previous
            or previous.requester_id != user.id
            or previous.kind != kind
            or previous.status != "pending"
        ):
            raise ValueError("The previous proposal is unavailable. Ask for a fresh proposal.")
        arguments = previous.change["request"] | arguments
    request = ACTION_INPUTS[kind].model_validate(arguments)
    if kind == "send_email":
        from app.mail.outbound import validate_email
        from app.models.mail import OutboundEmail
        email = await session.get(OutboundEmail, request.outbound_id)
        if not email or email.status != "draft" or email.created_by != user.id:
            raise ValueError("Choose your own unsent email draft")
        await validate_email(session, email)
        target, label = email.id, (await session.get(Order, email.order_id)).order_number
        baseline = {"status": "draft"}
        change = {"outbound_id": str(email.id), "recipient": email.recipient, "subject": email.subject,
                  "body": email.body, "document_ids": email.document_ids,
                  "delivery_policy": "At-most-once automatically. Unknown delivery is reconciled, never automatically resent."}
    elif kind in ("confirm_fields", "approve_plan", "add_part", "reuse_design", "send_reply", "replan"):
        order = (
            await by_code(session, Order, Order.order_number, request.order_number)
            if request.order_number
            else await session.get(Order, order_id)
            if order_id
            else None
        )
        if order is None:
            raise ValueError("Open an order or provide its order number.")
        target, label = order.id, order.order_number
        if kind == "reuse_design":
            if order_id and str(order.id) != str(order_id):
                raise ValueError("Use this PO as the target and specify the previous PO as source_order_number.")
            baseline, change = await preview_reuse(session, order, await find_run(session, order.id), request)
        elif kind == "confirm_fields":
            baseline, change = await preview_confirm_fields(session, order)
        elif kind == "send_reply":
            baseline, change = await preview_send_reply(session, order)
        elif kind == "replan":
            baseline, change = await preview_replan(session, user, order)
        elif kind == "add_part":
            baseline, change = await preview_add_part(session, order, request)
        else:
            baseline, change = await preview_approve_plan(session, user, order, request.option_type)
    elif kind == "schedule":
        order = (
            await by_code(session, Order, Order.order_number, request.order_number)
            if request.order_number
            else await session.get(Order, order_id)
            if order_id
            else None
        )
        if order is None:
            raise ValueError("Open an order or provide its order number.")
        baseline, change = await preview_schedule(session, order, request)
        target, label = order.id, order.order_number
        change["request"]["order_number"] = label
    elif kind == "stock_count":
        material = await by_code(session, Material, Material.code, request.material_code)
        baseline = await stock_baseline(session, material)
        target, label = material.id, material.code
        change = {
            "before": baseline["stock"],
            "after": str(request.quantity),
            "unit": material.unit,
            "adjustment": str(request.quantity - Decimal(baseline["stock"])),
            "note": request.note,
        }
    elif kind == "calibrate_routing":
        part = await by_code(session, Part, Part.part_number, request.part_number)
        machine = await by_code(session, Machine, Machine.code, request.machine_code)
        routing = await session.scalar(
            select(Routing)
            .where(Routing.part_id == part.id, Routing.machine_type == machine.machine_type)
            .order_by(Routing.step_number)
            .limit(1)
        )
        if routing is None:
            raise ValueError(f"Part {part.part_number} has no routing step for {machine.machine_type}.")
        new_cycle = (
            # Two decimals, as stored: the card must show exactly what Apply saves.
            request.cycle_seconds_per_part.quantize(Decimal("0.01"))
            if request.cycle_seconds_per_part is not None
            else routing.cycle_seconds_per_part
        )
        if request.cycle_seconds_per_part is not None and not new_cycle:
            raise ValueError("The cycle time must be at least 0.01 seconds per part.")
        new_setup = request.setup_minutes if request.setup_minutes is not None else routing.setup_minutes
        if new_cycle == routing.cycle_seconds_per_part and new_setup == routing.setup_minutes:
            raise ValueError("Provide a changed cycle_seconds_per_part or setup_minutes to calibrate.")
        target, label = routing.id, f"{part.part_number} ({machine.code})"
        baseline = {
            "routing_id": str(routing.id),
            "cycle_seconds_per_part": str(routing.cycle_seconds_per_part),
            "setup_minutes": routing.setup_minutes,
        }
        change = {
            "part_number": part.part_number,
            "machine_code": machine.code,
            "machine_type": machine.machine_type,
            "step_number": routing.step_number,
            "cycle_before": str(routing.cycle_seconds_per_part),
            "cycle_after": str(new_cycle),
            "setup_before": routing.setup_minutes,
            "setup_after": new_setup,
            "note": request.note,
        }
    else:
        machine = await by_code(session, Machine, Machine.code, request.machine_code)
        baseline = await machine_baseline(session, machine)
        target, label = machine.id, machine.code
        change = {"before": baseline["status"], "bookings": baseline["bookings"]}
        if kind == "breakdown":
            if any(
                ending is None or datetime.fromisoformat(ending) > datetime.now(UTC)
                for _, starting, ending in baseline["maintenance"]
                if datetime.fromisoformat(starting) <= datetime.now(UTC)
            ):
                raise ValueError("This machine already has an active maintenance or breakdown window.")
            change |= {"after": "down", "expected_hours": request.expected_hours, "note": request.note}
        else:
            if baseline["status"] == request.status:
                raise ValueError("The machine already has that status.")
            change["after"] = request.status
    if kind != "schedule":
        change["request"] = request.model_dump(mode="json", exclude_none=True)
    if previous:
        previous.status = "superseded"
    proposal = ActionProposal(
        requester_id=user.id,
        request_id=request_id,
        kind=kind,
        target_id=target,
        target_label=label,
        change=change,
        baseline=baseline,
        bundle_id=bundle_id,
        source=source,
    )
    session.add(proposal)
    await session.flush()
    await write_audit(
        session, user, "draft_action", "action_proposal", proposal.id,
        after={"kind": kind, "change": {"outbound_id": str(target)} if kind == "send_email" else change}
    )
    emit(session, "event.chat.proposal_changed", {"proposal_id": proposal.id, "kind": proposal.kind})
    return proposal


async def preview_reuse(session, order, run, request):
    if order.status != "DESIGNING" or not run or run.state != "DESIGNING":
        raise ValueError("This order is no longer waiting for DFM review.")
    meta = run.attempts or {}
    selected = meta.get("reuse_selection")
    if not selected and (meta.get("design_documents") or meta.get("design_draft")) and not meta.get("reuse_candidates"):
        raise ValueError("A new DFM is in progress. Review the existing draft before replacing it.")
    matches = [selected] if selected else await find_reusable_designs(session, order)
    if not matches:
        raise ValueError(drawing_issue(meta) or "No verified drawing matches this customer, part and revision.")
    choices = [item for item in matches if not request.source_order_number or
               item["source_order_number"].casefold() == request.source_order_number.casefold()]
    if len(choices) != 1:
        options = "\n".join(f"- {m['source_order_number']} · {m['file_name']} · rev {m['revision']}" for m in matches)
        raise ValueError(f"Which drawing should I use? Reply with ‘Reuse from {matches[0]['source_order_number']}’ "
                         f"or another listed order.\n{options}")
    candidate = choices[0]
    resolved = await reusable_plan(session, order, candidate)
    if not resolved:
        raise ValueError("The original drawing or DFM is no longer available. Ask for a fresh review.")
    plan, _, digest = resolved
    lines = await order_lines(session, order.id)
    change = {**candidate, "order_id": str(order.id), "quantity": str(sum(line.quantity for line in lines)),
              "plan": plan.model_dump(mode="json")}
    baseline = {"customer": str(order.customer_id), "digest": digest, "selection": selected,
                "decision": meta.get("reuse_decision"), "draft": meta.get("design_draft"),
                "documents": meta.get("design_documents", [])}
    return baseline, change


async def preview_send_reply(session, order):
    from app.mail.outbound import gmail_ready, reply_recipient

    try:
        message = await latest_message(session, order.id)
    except HTTPException:
        raise ValueError(f"{order.order_number} has no customer reply drafted yet.") from None
    if message.status != "draft":
        raise ValueError(f"The reply for {order.order_number} was already sent.")
    if order.status not in REPLY_STATES:
        raise ValueError(f"{order.order_number} is not waiting for a customer reply (it is {order.status}).")
    if not await gmail_ready(session):
        raise ValueError("The shared Gmail mailbox is not connected. Reconnect it in Settings, Mailbox.")
    inbound, recipient = await reply_recipient(session, order)
    if recipient is None:
        raise ValueError("The customer has no email address. Add one in master data, or send it yourself.")
    subject = ("Re: " + inbound.subject).replace("\r", " ").replace("\n", " ")[:300] if inbound else message.subject
    baseline = {"message_id": str(message.id), "recipient": recipient}
    change = {"po_number": order.po_number, "recipient": recipient, "subject": subject,
              "body": message.draft_text, "on_po_thread": inbound is not None,
              "confirmation": await confirmation_state(session, message)}
    return baseline, change


async def decide_reply(session, proposal, user, decision):
    """Ping's Send customer reply card. Same send as the order page button: at most once, then the order moves on."""
    proposal.decided_at, proposal.decided_by = datetime.now(UTC), user.id
    if decision == "reject":
        proposal.status = "rejected"
    else:
        approval = ReplyApproval(
            message_id=UUID(proposal.baseline["message_id"]), recipient=proposal.baseline["recipient"],
            subject=proposal.change["subject"], draft_text=proposal.change["body"],
        )
        try:
            await send_reply_by_gmail(session, user, proposal.target_id, approval)
        except HTTPException as problem:
            # The send helper may have committed; reload the proposal before changing it.
            proposal = await get_proposal(session, proposal.id, lock=True)
            proposal.decided_at, proposal.decided_by = datetime.now(UTC), user.id
            if problem.status_code == 502:
                proposal.result = {"error": problem.detail}  # Google refused, nothing sent: Send can be pressed again.
            else:
                proposal.status, proposal.result = "stale", {"reason": problem.detail}
            await write_audit(session, user, "decide_action", "action_proposal", proposal.id,
                              after={"decision": decision, "kind": "send_reply", "status": proposal.status})
            emit(session, "event.chat.proposal_changed", {"proposal_id": proposal.id, "kind": "send_reply"})
            await session.commit()
            raise
        proposal = await get_proposal(session, proposal.id, lock=True)
        proposal.decided_at, proposal.decided_by = datetime.now(UTC), user.id
        proposal.status, proposal.result = "applied", {"status": "sent"}
        emit(session, "event.factory_action.applied", {"kind": "send_reply"})
    await write_audit(session, user, "decide_action", "action_proposal", proposal.id,
                      after={"decision": decision, "kind": "send_reply", "status": proposal.status})
    emit(session, "event.chat.proposal_changed", {"proposal_id": proposal.id, "kind": "send_reply"})
    await session.commit()
    return proposal


async def preview_confirm_fields(session, order):
    if order.status != "NEEDS_FIELD_CHECK":
        raise ValueError(f"{order.order_number} is not waiting for a field check (it is {order.status}).")
    blocking = await confirm_blockers(order.id)
    if blocking:
        raise ValueError("Confirm fields would fail: " + "; ".join(blocking))
    revision = await field_revision(session, order.id)
    return {"status": order.status, "field_revision": revision}, {"status_before": order.status}


async def waiting_approval(session, order_id):
    return await session.scalar(
        select(Approval)
        .where(Approval.order_id == order_id, Approval.status == "waiting")
        .order_by(Approval.created_at.desc())
        .limit(1)
    )


async def preview_approve_plan(session, user, order, option_type):
    approval = await waiting_approval(session, order.id)
    if approval is None:
        raise ValueError(f"{order.order_number} has no plan waiting for approval.")
    if not await approval_allowed(session, user, approval):
        raise HTTPException(403, "Your department cannot decide approvals")
    missing = not_ordered((await material_statuses(session, [order.id]))[order.id].needs)
    if missing:
        codes = ", ".join(need.material_code for need in missing)
        raise ValueError(f"Send the purchase for {codes} to the supplier and enter its arrival date before approving.")
    options = await options_for(session, approval, await find_run(session, order.id))
    if option_type:
        option = next((choice for choice in options if choice.option_type == option_type), None)
    else:
        option = next((choice for choice in options if choice.is_recommended), None)
    if option is None:
        raise ValueError(
            "Choose one of these options: "
            + ", ".join(f"{choice.option_type} (finish {choice.finish_date})" for choice in options)
        )
    baseline = {"approval_id": str(approval.id), "option_id": str(option.id)}
    change = {
        "approval_type": approval.approval_type,
        "option_type": option.option_type,
        "recommended": option.is_recommended,
        "finish_date": option.finish_date.isoformat(),
        "due_date": order.due_date.isoformat() if order.due_date else None,
        "overtime_hours": str(option.overtime_hours),
        "duplicate_orders": [other.order_number for other in await active_duplicates(session, order)],
        "other_options": [
            {"option_type": choice.option_type, "finish_date": choice.finish_date.isoformat()}
            for choice in options
            if choice.id != option.id
        ],
    }
    return baseline, change


async def preview_replan(session, user, order):
    run = await find_run(session, order.id)
    if order.status == "SCHEDULE_BLOCKED":
        reason = " ".join((run.attempts or {}).get("schedule_blockers") or []) if run else ""
        return {"status": order.status, "approval_id": None}, {"reason": reason or "The schedule is blocked."}
    approval = await waiting_approval(session, order.id)
    if order.status != "WAITING_APPROVAL" or approval is None:
        raise ValueError(f"{order.order_number} has no blocked or waiting plan to make again (it is {order.status}).")
    if not await approval_allowed(session, user, approval):
        raise HTTPException(403, "Your department cannot decide approvals")
    reason = "Replaces the plan that is waiting for approval."
    if not any(option.status == "proposed" for option in await options_for(session, approval, run)):
        cause = await no_plan_cause(session, order)
        if not cause.replan_helps:
            raise ValueError(f"Re-plan would fail again. {cause.reason} {cause.fix}")
        reason = cause.reason
    return {"status": order.status, "approval_id": str(approval.id)}, {"reason": reason}


async def apply_proposal(session, proposal, user):
    if proposal.kind == "reuse_design":
        order, run = await locked_run(session, proposal.target_id)
        request = ACTION_INPUTS["reuse_design"].model_validate(proposal.change["request"])
        baseline, change = await preview_reuse(session, order, run, request)
        if baseline != proposal.baseline or change != {k: v for k, v in proposal.change.items() if k != "request"}:
            raise ValueError("The order, drawing or DFM changed. Ask Ping for a fresh review.")
        await record_design_handoff(session, order, run, user, DesignPlan.model_validate(change["plan"]),
                                    method="reused_design", digest=baseline["digest"],
                                    source_order_id=change["source_order_id"])
        return {"order_id": str(order.id), "source_order_number": change["source_order_number"]}
    if proposal.kind == "schedule":
        return await apply_schedule(session, proposal, user)
    if proposal.kind == "confirm_fields":
        order = await session.get(Order, proposal.target_id, with_for_update={"key_share": True}, populate_existing=True)
        if order is None or order.status != proposal.baseline["status"]:
            raise ValueError("The order changed after the preview.")
        if proposal.baseline.get("field_revision") != await field_revision(session, order.id):
            raise ValueError("Fields changed after the preview. Ask Ping for a fresh review.")
        await confirm_field_review(session, order.id, user)
        return {"order_id": str(order.id)}
    if proposal.kind == "replan":
        order = await session.get(Order, proposal.target_id, populate_existing=True)
        if order is None or order.status != proposal.baseline["status"]:
            raise ValueError("The order changed after the preview.")
        if proposal.baseline["approval_id"] is None:
            await replan_blocked(session, order.id, user)
            return {"order_id": str(order.id)}
        approval = await waiting_approval(session, order.id)
        if approval is None or str(approval.id) != proposal.baseline["approval_id"]:
            raise ValueError("The plan approval changed after the preview.")
        return jsonable_encoder(await decide_approval(
            session, approval.id,
            ApprovalDecisionIn(decision="reject", reject_reason="replan", comment=proposal.change["reason"]), user,
        ))
    if proposal.kind == "add_part":
        return await apply_add_part(session, proposal, user)
    if proposal.kind == "calibrate_routing":
        routing = await session.get(Routing, proposal.target_id, with_for_update=True)
        if (
            routing is None
            or Decimal(str(routing.cycle_seconds_per_part)) != Decimal(str(proposal.baseline["cycle_seconds_per_part"]))
            or int(routing.setup_minutes) != int(proposal.baseline["setup_minutes"])
        ):
            raise ValueError("The routing changed after the calibration preview.")
        before = {
            "cycle_seconds_per_part": str(routing.cycle_seconds_per_part),
            "setup_minutes": routing.setup_minutes,
        }
        routing.cycle_seconds_per_part = Decimal(proposal.change["cycle_after"])
        routing.setup_minutes = int(proposal.change["setup_after"])
        await write_audit(
            session,
            user,
            "calibrate_routing",
            "routing",
            routing.id,
            before,
            {
                "cycle_seconds_per_part": str(routing.cycle_seconds_per_part),
                "setup_minutes": routing.setup_minutes,
                "note": proposal.change.get("note"),
            },
        )
        return {
            "routing_id": str(routing.id),
            "cycle_seconds_per_part": str(routing.cycle_seconds_per_part),
            "setup_minutes": routing.setup_minutes,
        }
    if proposal.kind == "approve_plan":
        approval = await waiting_approval(session, proposal.target_id)
        if approval is None or str(approval.id) != proposal.baseline["approval_id"]:
            raise ValueError("The plan approval changed after the preview.")
        return jsonable_encoder(await decide_approval(
            session, approval.id,
            ApprovalDecisionIn(decision="approve", chosen_option_id=UUID(proposal.baseline["option_id"])), user,
        ))
    change = proposal.change
    if proposal.kind == "stock_count":
        material = await lock_material(session, proposal.target_id)
        if (
            material.code != proposal.target_label
            or await stock_baseline(session, material) != proposal.baseline
        ):
            raise ValueError("The material or its stock balance changed after the preview.")
        movement = await record_cycle_count(
            session,
            user,
            CycleCountIn(
                material_id=material.id, counted_quantity=Decimal(change["after"]), note=change["note"]
            ),
        )
        return {"movement_id": str(movement.id)}
    await serialize_writes(session)
    machine = await session.get(Machine, proposal.target_id, with_for_update=True, populate_existing=True)
    if (
        machine is None
        or machine.code != proposal.target_label
        or await machine_baseline(session, machine) != proposal.baseline
    ):
        raise ValueError("The machine, its bookings or its maintenance changed after the preview.")
    now = datetime.now(UTC)
    result = {"machine_id": str(machine.id)}
    if proposal.kind == "breakdown":
        hours = change["expected_hours"]
        event = MaintenanceEvent(
            machine_id=machine.id,
            maintenance_type="breakdown",
            note=change["note"],
            start_at=now,
            end_at=now + timedelta(hours=hours) if hours is not None else None,
        )
        session.add(event)
        await session.flush()
        result["maintenance_event_id"] = str(event.id)
    await apply_reading(
        session, MachineRaw(machine_id=machine.id, kind="status", value=change["after"], at=now), proposal.id
    )
    if machine.status != change["after"]:
        raise ValueError("A newer machine reading superseded the proposed status.")
    return result


@router.get("/action-proposals", response_model=list[ProposalOut])
async def list_proposals(session=Depends(get_session), user: User = Depends(require("assistant.actions", "email.send"))):
    return list(
        await session.scalars(
            select(ActionProposal)
            .where(ActionProposal.kind.in_([kind for kind in KIND_CAPABILITY if can_review(user, kind)]))
            .order_by(
                (ActionProposal.status == "pending").desc(),
                ActionProposal.created_at.desc(),
                ActionProposal.id,
            )
            .limit(100)
        )
    )


async def get_proposal(session, identifier, *, lock=False):
    row = await session.get(ActionProposal, identifier, with_for_update=lock, populate_existing=lock)
    if row is None:
        raise HTTPException(404, "Proposal not found")
    return row


@router.get("/action-proposals/{proposal_id}", response_model=ProposalOut)
async def read_proposal(proposal_id: UUID, session=Depends(get_session), user: User = Depends(require("assistant.actions", "email.send"))):
    proposal = await get_proposal(session, proposal_id)
    check_kind(user, proposal.kind)
    if proposal.kind == "send_email" and not has(user, "email.view"):
        raise HTTPException(403, "Your department cannot read email")
    return await describe_proposal(session, proposal)


async def _apply_decision_on_locked_proposal(session, proposal, decision: str, user) -> bool:
    """Apply approve/reject to an already locked pending proposal. Returns True if confirm_fields applied."""
    if proposal.status != "pending":
        return False
    if decision == "reject":
        proposal.status = "rejected"
    else:
        if not settings.can_use_chat_actions:
            raise HTTPException(403, "Chat proposals are disabled in this environment")
        try:
            async with session.begin_nested():
                proposal.result = await apply_proposal(session, proposal, user)
        except (ValueError, HTTPException) as error:
            await session.refresh(proposal)
            proposal.status = "stale"
            proposal.result = {
                "reason": str(error.detail) if isinstance(error, HTTPException) else str(error)
            }
        else:
            proposal.status = "applied"
            emit(session, "event.factory_action.applied", {"kind": proposal.kind})
    proposal.decided_at, proposal.decided_by = datetime.now(UTC), user.id
    await write_audit(
        session,
        user,
        "decide_action",
        "action_proposal",
        proposal.id,
        after={"decision": decision, "status": proposal.status, "result": proposal.result},
    )
    emit(session, "event.chat.proposal_changed", {"proposal_id": proposal.id, "kind": proposal.kind})
    return proposal.kind == "confirm_fields" and proposal.status == "applied"


@router.post("/action-proposals/bundles/{bundle_id}/decision", response_model=list[ProposalOut])
async def decide_bundle(
    bundle_id: UUID,
    body: BundleDecision,
    session=Depends(get_session),
    user: User = Depends(require("assistant.actions", "email.send")),
):
    """Approve or reject all (or selected) pending proposals in an Incident Action Plan bundle."""
    query = (
        select(ActionProposal)
        .where(ActionProposal.bundle_id == bundle_id)
        .order_by(ActionProposal.created_at, ActionProposal.id)
        .with_for_update()
    )
    if body.proposal_ids:
        query = query.where(ActionProposal.id.in_(body.proposal_ids))
    proposals = list(await session.scalars(query))
    if not proposals:
        raise HTTPException(404, "Proposal bundle not found")
    if len(proposals) > 1 and any(p.kind == "send_email" and p.status == "pending" for p in proposals):
        raise HTTPException(409, "Review each email separately before deciding the remaining actions.")
    for proposal in proposals:
        check_kind(user, proposal.kind)
        if proposal.kind == "send_email" and not has(user, "email.view"):
            raise HTTPException(403, "Your department cannot review email content")
    flushed_orders: list[UUID] = []
    for proposal in proposals:
        # Deciding a reply commits, which drops the row locks: lock and re-read each proposal before using it.
        await get_proposal(session, proposal.id, lock=True)
        if proposal.status != "pending":
            continue
        if proposal.kind == "send_email":
            from app.mail.outbound import decide_email

            await decide_email(session, proposal, user, body.decision)
        elif proposal.kind == "send_reply":
            try:
                await decide_reply(session, proposal, user, body.decision)
            except HTTPException:
                pass  # The card shows the reason; the other proposals still get decided.
        else:
            if await _apply_decision_on_locked_proposal(session, proposal, body.decision, user):
                flushed_orders.append(proposal.target_id)
    await session.commit()
    for oid in flushed_orders:
        await flush_events(oid, retry=True)
    return [await describe_proposal(session, proposal) for proposal in proposals]


async def draft_proactive(session, kind: str, arguments: dict, dedupe_seed: str, *, bundle_id=None) -> ActionProposal | None:
    """Stage a proactive pending proposal attributed to an authorized manager/admin. Never auto-applies."""
    from uuid import NAMESPACE_URL, uuid5

    from app.core.permissions import load_capabilities, users_with

    if not settings.can_use_chat_actions:
        return None
    cap = KIND_CAPABILITY.get(kind)
    if not cap:
        return None
    candidates = await users_with(session, cap)
    actor = next((u for u in candidates if u.is_active), None)
    if actor is None:
        return None
    await load_capabilities(session, actor)
    if not can_review(actor, kind):
        return None
    req_id = uuid5(NAMESPACE_URL, f"proactive:{kind}:{dedupe_seed}")
    try:
        return await draft(session, actor, kind, arguments, None, req_id, bundle_id=bundle_id, source="proactive")
    except (ValueError, HTTPException):
        return None


@router.post("/action-proposals/{proposal_id}/decision", response_model=ProposalOut)
async def decide(
    proposal_id: UUID,
    body: ProposalDecision,
    session=Depends(get_session),
    user: User = Depends(require("assistant.actions", "email.send")),
):
    proposal = await get_proposal(session, proposal_id, lock=True)
    check_kind(user, proposal.kind)
    if proposal.kind == "send_email" and not has(user, "email.view"):
        raise HTTPException(403, "Your department cannot review email content")
    if proposal.status != "pending":
        return proposal
    if proposal.kind == "send_reply":
        return await decide_reply(session, proposal, user, body.decision)
    if proposal.kind == "send_email":
        from app.mail.outbound import decide_email
        try:
            return await decide_email(session, proposal, user, body.decision)
        except (ValueError, OSError) as error:
            reason = str(error) if isinstance(error, ValueError) else "Email attachment is unavailable"
            proposal.status, proposal.result = "stale", {"reason": reason}
            proposal.decided_by, proposal.decided_at = user.id, datetime.now(UTC)
            await write_audit(session, user, "decide_action", "action_proposal", proposal.id,
                              after={"decision": body.decision, "kind": "send_email", "status": "stale"})
            emit(session, "event.chat.proposal_changed", {"proposal_id": proposal.id, "kind": "send_email"})
            await session.commit()
            raise HTTPException(409, reason) from None
    confirmed = await _apply_decision_on_locked_proposal(session, proposal, body.decision, user)
    await session.commit()
    if confirmed:
        await flush_events(proposal.target_id, retry=True)
    return proposal
