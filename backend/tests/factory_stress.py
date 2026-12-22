"""Opt-in demo stress rehearsal. Run as python -m tests.factory_stress STAGE in an isolated container."""

import asyncio
import sys
from collections import Counter
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import uuid4, uuid5
from zoneinfo import ZoneInfo

from sqlalchemy import func, select, text

from app.agents import monitoring
from app.agents.material import service as stock
from app.agents.order import customer
from app.agents.planning import service as planner
from app.api import materials
from app.core.config import settings
from app.core.db import session_scope
from app.mail import reply_status
from app.models import (
    CustomerMessage,
    Delivery,
    DeliveryLine,
    FinalCheck,
    Machine,
    MachineEvent,
    MaintenanceEvent,
    Material,
    Order,
    OrderLine,
    Part,
    PurchaseRequest,
    ScheduleSlot,
    StockHold,
    User,
)
from app.orchestrator import cleanup, fulfilment, workflow
from app.schemas.api import PurchaseReceiveIn, PurchaseSendIn, StockMovementIn
from app.schemas.contracts import MachineRaw, ReplanForMachinePayload
from app.simulator import scenarios as demo

ZONE = ZoneInfo(settings.app_timezone)
DAY = timedelta(days=1)
PARTS = ("BRISK-1007", "BRISK-1077", "BRISK-1147", "DELTA-1021", "DELTA-1161")
DELAYED = {7, 14, 21, 28}
URGENT = {51, 52, 53, 54, 55}
PREFIX = "SO-2032-T"
START = datetime(2032, 3, 1, 6, tzinfo=ZONE).astimezone(UTC)


class Clock(datetime):
    instant = START

    @classmethod
    def now(cls, tz=None):
        return cls.instant.astimezone(tz) if tz else cls.instant.replace(tzinfo=None)


def advance(ctx, instant):
    Clock.instant = ctx.now = instant


def number(order):
    return int(order.order_number[-3:])


async def orders(s):
    return list(
        await s.scalars(
            select(Order).where(Order.order_number.like(PREFIX + "%")).order_by(Order.order_number)
        )
    )


async def release(ctx, order, run):
    s = ctx.session
    await demo._approve_and_reply(ctx, order, run)
    await s.flush()
    msg = await s.scalar(select(CustomerMessage).where(CustomerMessage.order_id == order.id))
    await reply_status.record_reply_sent(s, order, msg, ctx.users["sales"], "sent_by_sales")
    assert order.status == "CUSTOMER_REPLIED"
    await s.commit()


async def intake(ctx):
    s = ctx.session
    assert not await s.scalar(select(Order.id).where(Order.status != "COMPLETED").limit(1))
    parts = {p.part_number: p for p in await s.scalars(select(Part))}
    for m in await s.scalars(select(Material)):
        target = 0 if m.code == "POM-RD-25" else 5000
        await demo._set_stock(ctx, m, Decimal(target), "Stress test opening balance")
    await s.commit()
    for i in range(1, 61):
        key = "BRISK-1217" if i in DELAYED else PARTS[i % len(PARTS)]
        qty = 8 if i in URGENT else 16 + 4 * (i % 5)
        due = ctx.working_day(3 if i in URGENT else 18)
        order, run = await demo._receive(ctx, parts[key], qty, due)
        order.priority = 1 if i in URGENT else 5
        await s.commit()
    print("intake", len(await orders(s)), flush=True)


async def plan(ctx):
    s = ctx.session
    for order in await orders(s):
        if order.status != "RECEIVED":
            continue
        i = number(order)
        run = await workflow.find_run(s, order.id)
        if i in DELAYED:
            await workflow.transition(s, order, run, "VERIFIED")
            report = await stock.check_and_hold(s, order.id)
            assert report.shortages
            await stock.create_purchase_requests(s, order.id)
            await workflow.transition(s, order, run, "MATERIALS_WAITING")
            await s.flush()
            req = await s.scalar(select(PurchaseRequest).where(PurchaseRequest.order_id == order.id))
            for days in (1, 3):
                await materials.send_purchase_request(
                    req.id, PurchaseSendIn(expected_on=ctx.working_day(days)), s, ctx.users["store"]
                )
            assert req.expected_on == ctx.working_day(3)
        elif i == 5:
            await demo._wait_for_approval(ctx, order, run)
            await workflow.cancel(s, order, run, "Customer cancelled before approval")
        else:
            await release(ctx, order, run)
            if i in (9, 24):
                await workflow.cancel(s, order, run, "Customer cancelled after confirmation")
        await s.commit()
        if i % 5 == 0 or i in URGENT:
            print("plan", i, order.status, order.due_date, order.promised_date, flush=True)


async def verify_slots(s):
    assert not await s.scalar(
        text("""
        select 1 from schedule_slots a join schedule_slots b on a.machine_id=b.machine_id
        where a.id<b.id and a.status in ('locked','done') and b.status in ('locked','done')
        and a.start_at<b.end_at and b.start_at<a.end_at and a.start_at >= '2032-02-28' limit 1
    """)
    ), "Machine overlap"
    assert not await s.scalar(
        text("""
        select 1 from schedule_slots a join maintenance_events b on a.machine_id=b.machine_id
        where a.status='locked' and a.start_at<b.end_at and b.start_at<a.end_at limit 1
    """)
    ), "Reservation during repair"
    bad = (
        await s.execute(
            text("""
        select o.order_number,s.routing_step,sum(s.quantity),l.quantity
        from schedule_slots s join orders o on o.id=s.order_id join order_lines l on l.order_id=o.id
        where o.order_number like 'SO-2032-T%' and s.status in ('locked','done') and o.status!='CANCELLED'
        group by o.order_number,s.routing_step,l.quantity having sum(s.quantity)!=l.quantity
    """)
        )
    ).all()
    assert not bad, bad


async def outages(ctx):
    s = ctx.session
    advance(ctx, START + timedelta(minutes=30))
    end = ctx.now + timedelta(hours=8)
    machines = [ctx.machines[k] for k in ("LATHE-01", "LASER-01")]
    for machine in machines:
        s.add(
            MaintenanceEvent(
                machine_id=machine.id,
                maintenance_type="breakdown",
                start_at=ctx.now,
                end_at=end,
                note="Stress rehearsal",
            )
        )
        await s.flush()
        await monitoring.apply_reading(
            s, MachineRaw(machine_id=machine.id, kind="status", value="down", at=ctx.now), uuid4()
        )
    await s.commit()

    async def reschedule(mid):
        async with session_scope() as db:
            return await planner.replan_for_machine(
                db, ReplanForMachinePayload(machine_id=mid, unavailable_from=ctx.now, unavailable_to=end)
            )

    results = await asyncio.gather(*(reschedule(m.id) for m in machines))
    affected = list(dict.fromkeys(oid for r in results for oid in r.affected_order_ids))
    print("simultaneous outages", [len(r.affected_order_ids) for r in results], flush=True)
    assert all(r.affected_order_ids for r in results)
    retries = 0
    for oid in affected:
        order = await s.get(Order, oid)
        option = await demo._recommended_option(s, order)
        check = await planner.recheck_plan(s, oid, option.id)
        if not check.valid:
            print("stale plan blocked", number(order), check.changes, flush=True)
            retries += 1
            result = await planner.plan_order(s, oid, ctx.now.astimezone(ZONE).date())
            assert result.recommended_option_id
            await s.flush()
            option = await demo._recommended_option(s, order)
        await planner.lock_plan(s, oid, option.id)
        await s.commit()
    print("replanned", len(affected), "retries", retries)
    assert retries == 0, "Concurrent outages proposed conflicting replacements"
    await verify_slots(s)


async def issue(ctx, order):
    s = ctx.session
    holds = list(await s.scalars(select(StockHold).where(StockHold.order_id == order.id)))
    for h in holds:
        assert h.hold_type == "firm"
        await materials.add_movement(
            StockMovementIn(
                material_id=h.material_id, order_id=order.id, quantity=h.quantity, movement_type="issue"
            ),
            s,
            ctx.users["store"],
        )
    assert not any(n.needed for n in (await stock.material_status(s, order.id)).needs)


async def check_and_deliver(s, order, run, at):
    """What people do after the machines: check every part, record the material and deliver."""
    order.material_recorded_at = at
    delivery = Delivery(order_id=order.id, delivery_number=f"{order.order_number}-D1", delivered_on=at.date())
    s.add(delivery)
    await s.flush()
    for line in await s.scalars(select(OrderLine).where(OrderLine.order_id == order.id)):
        s.add(FinalCheck(order_id=order.id, order_line_id=line.id, good_quantity=line.quantity, rejected_quantity=0))
        s.add(DeliveryLine(delivery_id=delivery.id, order_line_id=line.id, quantity=line.quantity))
    await fulfilment.advance(s, order, run)
    assert order.status == "COMPLETED"
    order.completed_at = at


async def replay(ctx, until=None, pause=False):
    s = ctx.session
    jobs = {o.id: o for o in await orders(s)}
    slots = await s.scalars(
        select(ScheduleSlot).where(ScheduleSlot.status == "locked", ScheduleSlot.order_id.in_(jobs))
    )
    events = []
    for slot in slots:
        if slot.quantity <= 0:
            continue
        if slot.quantity >= 2:
            events.append((slot.start_at + (slot.end_at - slot.start_at) / 2, slot, int(slot.quantity / 2)))
        events.append((slot.end_at - timedelta(microseconds=1), slot, int(slot.quantity)))
    day = None
    for at, slot, qty in sorted(events, key=lambda e: e[0]):
        if until and at >= until:
            break
        order = jobs[slot.order_id]
        if order.status == "CANCELLED":
            continue
        assert order.status in ("CUSTOMER_REPLIED", "IN_PRODUCTION"), order.order_number
        msg_id = uuid5(slot.id, str(qty))
        if await s.get(MachineEvent, msg_id):
            continue
        advance(ctx, at)
        if day != at.astimezone(ZONE).date():
            day = at.astimezone(ZONE).date()
            print(day, Counter(o.status for o in jobs.values()), flush=True)
        if order.status == "CUSTOMER_REPLIED":
            await issue(ctx, order)
        reading = MachineRaw(machine_id=slot.machine_id, kind="count", value=str(qty), at=at)
        await monitoring.apply_reading(s, reading, msg_id)
        await s.flush()
        event = await s.get(MachineEvent, msg_id)
        assert event.order_id == order.id, (number(order), slot.id, event.order_id, at)
        run = await workflow.find_run(s, order.id)
        await workflow.production_progress(s, order, run, at)
        assert order.status in ("IN_PRODUCTION", "FINAL_CHECK")
        if number(order) == 1:
            await workflow.cancel(s, order, run, "Customer stopped an active run")
        elif order.status == "FINAL_CHECK":
            assert qty == slot.quantity
            await check_and_deliver(s, order, run, at)
        await s.commit()
        if pause and order.status == "IN_PRODUCTION" and qty < slot.quantity:
            print("restart checkpoint", order.order_number, qty, slot.quantity, msg_id)
            return
    assert not pause


async def produce(ctx):
    await verify_slots(ctx.session)
    await replay(ctx, pause=True)


async def resume(ctx):
    s = ctx.session
    (active,) = [o for o in await orders(s) if o.status == "IN_PRODUCTION"]
    event = await s.scalar(
        select(MachineEvent)
        .where(MachineEvent.order_id == active.id, MachineEvent.event_type == "count")
        .order_by(MachineEvent.happened_at.desc())
    )
    assert event and int(event.value) > 0
    await monitoring.apply_reading(
        s,
        MachineRaw(machine_id=event.machine_id, kind="count", value=event.value, at=event.happened_at),
        event.id,
    )
    await s.commit()
    repaired = START + timedelta(hours=8, minutes=30)
    await replay(ctx, until=repaired)
    advance(ctx, repaired)
    for code in ("LATHE-01", "LASER-01"):
        await monitoring.apply_reading(
            s, MachineRaw(machine_id=ctx.machines[code].id, kind="status", value="idle", at=repaired), uuid4()
        )
    await s.commit()
    delivery = START + 3 * DAY
    await replay(ctx, until=delivery)
    advance(ctx, delivery)
    delayed = [o for o in await orders(s) if o.status == "MATERIALS_WAITING"]
    assert {number(o) for o in delayed} == DELAYED
    for order in delayed:
        assert not await s.scalar(select(ScheduleSlot.id).where(ScheduleSlot.order_id == order.id))
        req = await s.scalar(select(PurchaseRequest).where(PurchaseRequest.order_id == order.id))
        assert req.status == "sent" and req.expected_on == delivery.astimezone(ZONE).date()
        await materials.receive_purchase_request(req.id, PurchaseReceiveIn(), s, ctx.users["store"])
        await release(ctx, order, await workflow.find_run(s, order.id))
    await verify_slots(s)
    await replay(ctx)
    await verify_slots(s)


async def reserve(ctx):
    """Race orders against the same limited stock, then release all test holds before planning."""
    s = ctx.session
    batch = await orders(s)
    assert len(batch) == 60 and all(o.status == "RECEIVED" for o in batch)
    metal = await s.scalar(select(Material).where(Material.code == "AL6061-RD-20"))
    await demo._set_stock(ctx, metal, Decimal("10.000"), "Competing orders")
    await s.commit()

    async def hold(oid):
        async with session_scope() as db:
            return await stock.check_and_hold(db, oid)

    reports = await asyncio.gather(*(hold(o.id) for o in batch))
    reserved = await s.scalar(select(func.sum(StockHold.quantity)).where(StockHold.material_id == metal.id))
    assert reserved == Decimal("10.000"), reserved
    print("reservation requests", len(reports), "reserved", reserved, "of 10")
    for order in batch:
        await stock.release_holds(s, order.id)
    await demo._set_stock(ctx, metal, Decimal(5000), "Restore rehearsal opening balance")
    await s.flush()
    assert not await s.scalar(select(StockHold.id))


async def audit(ctx):
    s = ctx.session
    batch = await orders(s)
    assert len(batch) == 60
    assert {number(o) for o in batch if o.status == "CANCELLED"} == {1, 5, 9, 24}
    finished = [o for o in batch if o.status == "COMPLETED"]
    assert len(finished) == 56
    for order in finished:
        day = order.completed_at.astimezone(ZONE).date()
        assert day <= order.promised_date and day <= order.due_date
        if number(order) in URGENT:
            assert day == START.astimezone(ZONE).date()
    await verify_slots(s)
    ids = [o.id for o in batch]
    assert not await s.scalar(select(StockHold.id).where(StockHold.order_id.in_(ids)))
    assert not await s.scalar(
        select(ScheduleSlot.id).where(ScheduleSlot.order_id.in_(ids), ScheduleSlot.status != "done")
    )
    receipts = list(await s.scalars(select(PurchaseRequest).where(PurchaseRequest.order_id.in_(ids))))
    assert len(receipts) == 4 and all(
        r.status == "received" and r.received_quantity == r.quantity for r in receipts
    )
    assert not await s.scalar(
        text("""
        select 1 from orders o join order_lines l on o.id=l.order_id
        join routings r on r.part_id=l.part_id
        left join schedule_slots s on s.order_id=o.id and s.routing_step=r.step_number and s.status='done'
        where o.order_number like 'SO-2032-T%' and o.status='COMPLETED'
        group by o.id,r.step_number,l.quantity having coalesce(sum(s.quantity),0) != l.quantity
    """)
    )
    assert not await s.scalar(
        text("""
        select 1 from stock_movements group by material_id having sum(quantity)<0
    """)
    )
    print("completed per day", Counter(o.completed_at.astimezone(ZONE).date() for o in finished))


async def main(stage):
    if (
        not __debug__
        or settings.app_mode != "demo"
        or not settings.database_url.endswith(("/factory_stress_test", "/rerun_factory_stress_test"))
    ):
        raise RuntimeError("Requires an isolated factory_stress_test demo database and enabled assertions")
    for module in (planner, stock, workflow, cleanup, materials, customer, reply_status, monitoring):
        module.datetime = Clock
    async with session_scope() as s:
        ctx = demo.Context(
            s,
            START,
            ZONE,
            {m.code: m for m in await s.scalars(select(Machine))},
            {u.email.split("@")[0]: u for u in await s.scalars(select(User))},
        )
        await STAGES[stage](ctx)
        await s.flush()
        print(stage, Counter(o.status for o in await orders(s)), flush=True)


STAGES = {
    "audit": audit,
    "reserve": reserve,
    "resume": resume,
    "produce": produce,
    "outages": outages,
    "intake": intake,
    "plan": plan,
}
if __name__ == "__main__":
    asyncio.run(main(sys.argv[1]))
