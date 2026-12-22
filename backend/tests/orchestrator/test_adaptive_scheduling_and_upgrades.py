"""Tests for adaptive PLC scheduling, delay watchdog, Tier-1 auto-ripple, verified 2-round huddles,
proposal bundles, W10 lock-free claims + WS progress ACL, factory memory, and AI impact metrics."""

from __future__ import annotations

import json
import uuid
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from types import SimpleNamespace

from sqlalchemy import func, select

from app.agents.monitoring import apply_reading, jobs_for, slot_for
from app.agents.monitoring.performance import load_profiles, machine_performance_summary
from app.agents.monitoring.watchdog import scan_silent_delays
from app.agents.planning import service as planning_service
from app.agents.planning.options import Scenario, propose
from app.agents.planning.solver import Job
from app.api import chat
from app.api.ws import project_event
from app.main import create_app
from app.messaging.core import validate_event_data
from app.messaging.describe import message_template
from app.models import (
    ActionProposal,
    Approval,
    AuditLog,
    BomLine,
    Customer,
    FactoryMemory,
    Huddle,
    Machine,
    MachineEvent,
    MachinePerformanceProfile,
    Material,
    Notification,
    Order,
    OrderLine,
    Part,
    PlanOption,
    Routing,
    ScheduleSlot,
    Shift,
    StockMovement,
)
from app.orchestrator import huddles
from app.orchestrator.outbox import drain_events
from app.schemas.contracts import MachineRaw, ReplanForMachinePayload


async def _seed_basic_factory(session, *, machine_count: int = 2, cycle_sec: int = 60, setup_min: int = 10):
    customer = Customer(code="ACME", name="Acme Corp")
    material = Material(code="MAT-01", name="Steel Bar", unit="kg", min_stock=Decimal("10"))
    session.add_all([customer, material])
    await session.flush()
    part = Part(part_number="PART-100", revision="A", description="Shaft", customer_id=customer.id)
    session.add(part)
    await session.flush()
    routing = Routing(
        part_id=part.id,
        step_number=1,
        machine_type="cnc_lathe",
        setup_minutes=setup_min,
        cycle_seconds_per_part=Decimal(str(cycle_sec)),
    )
    bom = BomLine(part_id=part.id, material_id=material.id, quantity_per_part=Decimal("1"), scrap_rate=Decimal("0"))
    stock = StockMovement(material_id=material.id, movement_type="receive", quantity=Decimal("5000"), reference="INIT")
    machines = [
        Machine(code=f"LATHE-0{i + 1}", name=f"Lathe {i + 1}", machine_type="cnc_lathe", status="idle", data_source="plc")
        for i in range(machine_count)
    ]
    shifts = [
        Shift(name="Day", weekday=day, start_time=time(8, 0), end_time=time(17, 0))
        for day in range(7)
    ]
    session.add_all([routing, bom, stock, *machines, *shifts])
    await session.flush()
    return customer, material, part, routing, machines


async def test_slot_for_and_jobs_for_preserve_late_running_job_ownership(db_session):
    customer, _, part, _, machines = await _seed_basic_factory(db_session, machine_count=1)
    machine = machines[0]
    now = datetime.now(UTC).replace(minute=5, second=0, microsecond=0)
    order_a = Order(order_number="SO-LATE-A", customer_id=customer.id, status="IN_PRODUCTION")
    order_b = Order(order_number="SO-NEXT-B", customer_id=customer.id, status="CONFIRMED")
    db_session.add_all([order_a, order_b])
    await db_session.flush()
    slot_a = ScheduleSlot(
        order_id=order_a.id, machine_id=machine.id, routing_step=1, quantity=Decimal("100"),
        start_at=now - timedelta(hours=2, minutes=5), end_at=now - timedelta(minutes=5), status="locked",
    )
    slot_b = ScheduleSlot(
        order_id=order_b.id, machine_id=machine.id, routing_step=1, quantity=Decimal("50"),
        start_at=now - timedelta(minutes=5), end_at=now + timedelta(hours=2), status="locked",
    )
    db_session.add_all([slot_a, slot_b])
    # Job A recorded 70/100 parts before planned end and is still running; Job B has 0 parts.
    db_session.add(
        MachineEvent(
            machine_id=machine.id, event_type="count", value="70",
            order_id=order_a.id, happened_at=now - timedelta(minutes=7),
        )
    )
    await db_session.commit()

    chosen_single = await slot_for(db_session, machine.id, now)
    chosen_batch = await jobs_for(db_session, [machine.id], now)
    assert chosen_single is not None and chosen_single.id == slot_a.id
    assert machine.id in chosen_batch and chosen_batch[machine.id][0].id == slot_a.id
    assert int(chosen_batch[machine.id][1]) == 70


async def test_silent_delay_watchdog_detects_zero_count_stall_and_steps_escalation(db_session, fake_broker):
    customer, _, _, _, machines = await _seed_basic_factory(db_session, machine_count=1)
    machine = machines[0]
    start = datetime.now(UTC) - timedelta(minutes=45)
    order = Order(order_number="SO-STALL-1", customer_id=customer.id, status="IN_PRODUCTION")
    db_session.add(order)
    await db_session.flush()
    db_session.add(
        ScheduleSlot(
            order_id=order.id, machine_id=machine.id, routing_step=1, quantity=Decimal("100"),
            start_at=start, end_at=start + timedelta(hours=2), status="locked",
        )
    )
    await db_session.commit()

    emitted_1 = await scan_silent_delays(now=start + timedelta(minutes=45), force=True)
    await drain_events()
    assert emitted_1 == 1
    assert len(fake_broker.published_to("event.order.behind_schedule")) == 1

    # Same 30-min bucket does not spam duplicate events.
    emitted_dup = await scan_silent_delays(now=start + timedelta(minutes=55), force=True)
    assert emitted_dup == 0

    # Worsening into the next 30-min bucket (75 min behind) escalates cleanly.
    emitted_2 = await scan_silent_delays(now=start + timedelta(minutes=75), force=True)
    await drain_events()
    assert emitted_2 == 1
    assert len(fake_broker.published_to("event.order.behind_schedule")) == 2


async def test_plc_performance_profiler_learns_speed_setup_drift_and_proactive_calibration(
    db_session, client, auth_headers, users
):
    customer, _, part, routing, machines = await _seed_basic_factory(
        db_session, machine_count=1, cycle_sec=60, setup_min=10
    )
    machine = machines[0]
    base = datetime.now(UTC) - timedelta(hours=10)

    # Simulate 3 completed jobs running 50% slower (90s/part instead of 60s) + 20m extra setup delay.
    for idx in range(3):
        slot_start = base + timedelta(hours=idx * 3)
        order = Order(order_number=f"SO-PERF-{idx}", customer_id=customer.id, status="IN_PRODUCTION")
        db_session.add(order)
        await db_session.flush()
        db_session.add(OrderLine(order_id=order.id, line_number=1, part_id=part.id, quantity=Decimal("10")))
        db_session.add(
            ScheduleSlot(
                order_id=order.id, machine_id=machine.id, routing_step=1, quantity=Decimal("10"),
                start_at=slot_start, end_at=slot_start + timedelta(minutes=20), status="locked",
            )
        )
        await db_session.commit()

        # First count arrives 30m after start (setup_min=10 -> +20m overrun), then 90s per part.
        first_at = slot_start + timedelta(minutes=30)
        for c, offset_s in ((1, 0), (5, 360), (10, 810)):
            await apply_reading(
                db_session,
                MachineRaw(machine_id=machine.id, kind="count", value=str(c), at=first_at + timedelta(seconds=offset_s)),
                uuid.uuid4(),
                sender="plc",
            )
        await db_session.commit()

    perf = await machine_performance_summary(db_session, machine.id)
    assert perf.sample_count == 3
    assert perf.speed_ratio > 1.15
    assert perf.setup_overrun_minutes > 5.0
    assert perf.drift_alert is True

    # Drift should have written a cited FactoryMemory and a proactive calibrate_routing proposal.
    mem = await db_session.scalar(
        select(FactoryMemory).where(FactoryMemory.source_type == "plc_drift", FactoryMemory.scope_key == machine.code)
    )
    assert mem is not None
    proposal = await db_session.scalar(
        select(ActionProposal).where(ActionProposal.kind == "calibrate_routing", ActionProposal.source == "proactive")
    )
    assert proposal is not None and proposal.status == "pending"

    # Approving the proactive calibration card updates the master Routing.
    resp = await client.post(
        f"/api/action-proposals/{proposal.id}/decision",
        headers=auth_headers("admin"),
        json={"decision": "approve"},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["status"] == "applied", resp.json()
    await db_session.refresh(routing)
    assert float(routing.cycle_seconds_per_part) > 60.0


async def test_adaptive_cpsat_prefers_faster_machine_from_plc_profile(db_session):
    _, _, part, routing, machines = await _seed_basic_factory(db_session, machine_count=2, cycle_sec=60, setup_min=10)
    slow_m, fast_m = machines[0], machines[1]
    # LATHE-01 learned to be 1.6x slower + 20m setup overrun; LATHE-02 runs nominal (1.0x).
    db_session.add_all([
        MachinePerformanceProfile(
            machine_id=slow_m.id, part_id=None, speed_ratio=Decimal("1.6000"),
            setup_overrun_minutes=Decimal("20.00"), setup_p80_minutes=Decimal("28.00"),
            micro_stop_rate=Decimal("0.0500"), sample_count=10, observed_running_seconds=36000,
        ),
        MachinePerformanceProfile(
            machine_id=fast_m.id, part_id=None, speed_ratio=Decimal("1.0000"),
            setup_overrun_minutes=Decimal("0.00"), setup_p80_minutes=Decimal("0.00"),
            micro_stop_rate=Decimal("0.0000"), sample_count=10, observed_running_seconds=36000,
        ),
    ])
    await db_session.commit()

    profiles = await load_profiles(db_session, [slow_m.id, fast_m.id], {part.id})
    now = datetime(2027, 1, 5, 0, 0, tzinfo=UTC)  # 08:00 MYT
    shifts = list(await db_session.scalars(select(Shift)))
    scenario = Scenario(
        zone=UTC, now=now, due_date=date(2027, 1, 10), ready_date=date(2027, 1, 5),
        machines=[slow_m, fast_m], shifts=shifts, holidays=set(), maintenance={}, locked=[],
        jobs=[Job(Decimal("60"), [routing], part_id=part.id)],
        config={
            "qc_buffer_hours": 0, "shipping_buffer_days": 0, "overtime_rate_per_hour": 0,
            "planning_solver_time_limit_seconds": 10, "adaptive_scheduling_enabled": 1, "human_buffer_enabled": 1,
        },
        orders={}, replaces=[], performance_profiles=profiles,
    )
    options, _ = propose(scenario, what_if=True)
    assert options and options[0].placements[0].machine_id == fast_m.id


async def test_tier1_auto_ripple_shifts_downstream_slot_without_approval(db_session, users, monkeypatch):
    customer, _, part, _, machines = await _seed_basic_factory(db_session, machine_count=1, cycle_sec=60, setup_min=0)
    machine = machines[0]
    day = date(2027, 1, 5)
    fixed_now = datetime.combine(day, time(1, 30), tzinfo=UTC)  # 09:30 MYT (mid-shift)

    class FixedDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return fixed_now.astimezone(tz) if tz else fixed_now.replace(tzinfo=None)

    monkeypatch.setattr(planning_service, "datetime", FixedDateTime)
    start_a = datetime.combine(day, time(1, 0), tzinfo=UTC)  # 09:00 MYT (currently running)
    end_a = start_a + timedelta(hours=1)                      # 10:00 MYT
    start_b = end_a                                           # 10:00 MYT (next queued job)
    end_b = start_b + timedelta(hours=1)                      # 11:00 MYT

    order_a = Order(order_number="SO-RIP-A", customer_id=customer.id, status="IN_PRODUCTION", due_date=day + timedelta(days=5))
    order_b = Order(order_number="SO-RIP-B", customer_id=customer.id, status="CONFIRMED", due_date=day + timedelta(days=5))
    db_session.add_all([order_a, order_b])
    await db_session.flush()
    db_session.add_all([
        OrderLine(order_id=order_a.id, line_number=1, part_id=part.id, quantity=Decimal("60")),
        OrderLine(order_id=order_b.id, line_number=1, part_id=part.id, quantity=Decimal("60")),
        ScheduleSlot(
            order_id=order_a.id, machine_id=machine.id, routing_step=1, quantity=Decimal("60"),
            start_at=start_a, end_at=end_a, status="locked",
        ),
        ScheduleSlot(
            order_id=order_b.id, machine_id=machine.id, routing_step=1, quantity=Decimal("60"),
            start_at=start_b, end_at=end_b, status="locked",
        ),
    ])
    await db_session.commit()

    # Job A overruns by 60 min into Job B's window; Job B has plenty of slack before due_date.
    payload = ReplanForMachinePayload(
        machine_id=machine.id,
        unavailable_from=end_a,
        unavailable_to=end_a + timedelta(hours=1),
        late_order_id=order_a.id,
    )
    result = await planning_service.replan_for_machine(db_session, payload)
    await db_session.commit()

    # Tier-1 absorbed automatically: zero manager approvals required, and Job B's locked slot actually moved!
    assert result.affected_order_ids == []
    assert await db_session.scalar(select(func.count()).select_from(Approval)) == 0
    new_slot_b = await db_session.scalar(
        select(ScheduleSlot).where(ScheduleSlot.order_id == order_b.id, ScheduleSlot.status == "locked")
    )
    assert new_slot_b is not None and new_slot_b.start_at >= end_a + timedelta(hours=1)
    audit = await db_session.scalar(select(AuditLog).where(AuditLog.action == "auto_ripple_shift"))
    assert audit is not None and "SO-RIP-B" in audit.after["orders"]

    # Open screens refresh only if the live event is accepted and sent, not set aside.
    event = await db_session.scalar(select(AuditLog).where(AuditLog.action == "event.factory_action.applied"))
    assert validate_event_data(event.action, event.after)["kind"] == "auto_ripple_shift"


async def test_verified_huddle_detects_slot_conflict_and_resolves_in_round_2(db_session, fake_broker, fake_ai, users):
    customer, _, _, _, machines = await _seed_basic_factory(db_session, machine_count=2)
    down_m, backup_m = machines[0], machines[1]
    down_m.status = "down"
    o1 = Order(order_number="SO-HUD-1", customer_id=customer.id, status="CONFIRMED", due_date=date(2027, 1, 10))
    o2 = Order(order_number="SO-HUD-2", customer_id=customer.id, status="CONFIRMED", due_date=date(2027, 1, 11))
    db_session.add_all([o1, o2])
    await db_session.flush()

    opt1_a = PlanOption(order_id=o1.id, option_type="overtime", finish_date=date(2027, 1, 8))
    opt1_b = PlanOption(order_id=o1.id, option_type="delay", finish_date=date(2027, 1, 9))
    opt2_a = PlanOption(order_id=o2.id, option_type="overtime", finish_date=date(2027, 1, 8))
    opt2_b = PlanOption(order_id=o2.id, option_type="delay", finish_date=date(2027, 1, 9))
    db_session.add_all([opt1_a, opt1_b, opt2_a, opt2_b])
    await db_session.flush()

    t0 = datetime(2027, 1, 6, 9, 0, tzinfo=UTC)
    # Option A for BOTH orders collide on backup_m [09:00-11:00]; Option B for o2 runs later [12:00-14:00].
    db_session.add_all([
        ScheduleSlot(order_id=o1.id, plan_option_id=opt1_a.id, machine_id=backup_m.id, routing_step=1, quantity=Decimal("10"), start_at=t0, end_at=t0 + timedelta(hours=2), status="tentative"),
        ScheduleSlot(order_id=o2.id, plan_option_id=opt2_a.id, machine_id=backup_m.id, routing_step=1, quantity=Decimal("10"), start_at=t0 + timedelta(minutes=30), end_at=t0 + timedelta(hours=2, minutes=30), status="tentative"),
        ScheduleSlot(order_id=o2.id, plan_option_id=opt2_b.id, machine_id=backup_m.id, routing_step=1, quantity=Decimal("10"), start_at=t0 + timedelta(hours=3), end_at=t0 + timedelta(hours=5), status="tentative"),
    ])
    huddle = Huddle(
        trigger_id=uuid.uuid4(),
        reason=f"{down_m.code} is unavailable: Spindle fault",
        machine_id=down_m.id,
        order_ids=[str(o1.id), str(o2.id)],
        status="gathering",
        asked_at=datetime.now(UTC),
        views={
            "planning": {
                "facts": {str(o1.id): ["A: overtime", "B: delay"], str(o2.id): ["A: overtime", "B: delay"]},
                "view": None,
                "options": {
                    str(o1.id): {"A": str(opt1_a.id), "B": str(opt1_b.id)},
                    str(o2.id): {"A": str(opt2_a.id), "B": str(opt2_b.id)},
                },
            },
            "material": {"facts": {str(o1.id): ["Stock OK"], str(o2.id): ["Stock OK"]}, "view": "Stock ready."},
            "order": {"facts": {str(o1.id): ["VIP"], str(o2.id): ["Standard"]}, "view": "Protect SO-HUD-1."},
        },
        picks={},
    )
    db_session.add(huddle)
    await db_session.commit()

    # Round 1 picks colliding (A, A); Round 2 resolves conflict with (A, B).
    fake_ai.add_response(text=json.dumps({
        "picks": [
            {"order": "SO-HUD-1", "option": "A", "reason": "Fastest"},
            {"order": "SO-HUD-2", "option": "A", "reason": "Also fastest"},
        ],
        "summary": "Round 1 picks both on backup lathe.",
    }))
    fake_ai.add_response(text=json.dumps({
        "picks": [
            {"order": "SO-HUD-1", "option": "A", "reason": "Priority order takes morning slot"},
            {"order": "SO-HUD-2", "option": "B", "reason": "Shifted afternoon to avoid LATHE-02 overlap"},
        ],
        "summary": "Resolved LATHE-02 conflict: SO-HUD-1 morning, SO-HUD-2 afternoon.",
    }))

    await huddles.advance()
    updated = await db_session.get(Huddle, huddle.id, populate_existing=True)
    assert updated.status == "done"
    assert len(updated.rounds) == 2
    assert updated.rounds[0]["verified"] is False and len(updated.rounds[0]["conflicts"]) == 1
    assert updated.rounds[1]["verified"] is True and updated.rounds[1]["conflicts"] == []
    assert updated.picks[str(o2.id)]["option_id"] == str(opt2_b.id)
    assert "ROUND 2 — CP-SAT JOINT FEASIBILITY CONFLICT" in fake_ai.requests[1]["messages"][-1]["content"]


async def test_ping_multi_action_proposal_bundle_and_bundle_decision(db_session, client, auth_headers, fake_ai, users):
    _, material, _, _, machines = await _seed_basic_factory(db_session, machine_count=1)
    machine = machines[0]
    await db_session.commit()

    headers = auth_headers("manager")
    thread = (await client.post("/api/chat/threads", headers=headers, json={})).json()["id"]
    req_id = str(uuid.uuid4())
    await client.post(
        "/api/chat",
        headers=headers,
        json={"thread_id": thread, "request_id": req_id, "message": "Log breakdown on LATHE-01 and update MAT-01 stock to 4500"},
    )
    fake_ai.add_response(tool_uses=[
        {"id": "c1", "name": "propose_breakdown", "input": {"machine_code": machine.code, "expected_hours": 2, "note": "Coolant leak"}},
        {"id": "c2", "name": "propose_stock_count", "input": {"material_code": material.code, "quantity": 4500, "note": "Verified count"}},
    ])
    fake_ai.add_response(text="I prepared a 2-step action bundle for you to review.")

    assert await chat.process_chat_turn(create_app(), uuid.UUID(thread))
    msgs = (await client.get(f"/api/chat/threads/{thread}/messages", headers=headers)).json()["entries"]
    entry = msgs[-1]
    assert len(entry["proposals"]) == 2
    bundle_id = entry["details"]["bundle_id"]
    assert bundle_id == req_id

    # Approve the entire bundle in one API call.
    decided = await client.post(
        f"/api/action-proposals/bundles/{bundle_id}/decision",
        headers=headers,
        json={"decision": "approve"},
    )
    assert decided.status_code == 200, decided.text
    assert all(item["status"] == "applied" for item in decided.json())


async def test_ws_chat_progress_acl_and_ai_impact_and_mark_all_read(db_session, client, auth_headers, users):
    owner_id = users["manager"].id
    other_id = users["planner"].id
    envelope = {
        "payload": {
            "thread_id": str(uuid.uuid4()),
            "entry_id": str(uuid.uuid4()),
            "owner_id": str(owner_id),
            "owner_role": "manager",
            "phase": "tool_start",
            "tool": "list_machines",
            "label": "Checking shop-floor machines",
        }
    }
    allowed = project_event("event.chat.progress", envelope, owner_id, "manager")
    denied = project_event("event.chat.progress", envelope, other_id, "planner")
    assert allowed is not None and allowed["type"] == "chat_progress"
    assert "owner_id" not in allowed["data"]
    assert denied is None

    # Notifications mark-all-read
    db_session.add_all([
        Notification(user_id=owner_id, kind="info", title="N1"),
        Notification(user_id=owner_id, kind="info", title="N2"),
    ])
    db_session.add(
        FactoryMemory(scope_type="customer", scope_key="ACME", summary="Avoid weekend OT", source_type="user_note")
    )
    await db_session.commit()

    res_read = await client.post("/api/notifications/read-all", headers=auth_headers("manager"))
    assert res_read.status_code == 200 and res_read.json()["marked_read"] == 2

    mems = await client.get("/api/memories?q=weekend", headers=auth_headers("manager"))
    assert mems.status_code == 200 and len(mems.json()) == 1

    impact_mgr = await client.get("/api/dashboard/ai-impact", headers=auth_headers("manager"))
    assert impact_mgr.status_code == 200
    assert impact_mgr.json()["factory_memories_count"] == 1
    assert impact_mgr.json()["total_cost_usd"] is not None


def test_automatic_shift_is_not_described_as_manager_approved():
    def text_for(kind):
        message = SimpleNamespace(message_type="event", action="event.factory_action.applied", status=None,
                                  payload={"kind": kind}, order_id=None)
        return str(message_template(message, {}, {}))

    assert "absorb a delay" in text_for("auto_ripple_shift")
    assert "manager-approved" in text_for("schedule")
