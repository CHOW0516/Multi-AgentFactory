"""An order short of material: planned for the arrival date, approved once the purchase is sent, then followed."""

from datetime import UTC, datetime, time, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import select

from app.agents.material import service as material
from app.agents.planning import service as planning
from app.api.action_proposals import preview_approve_plan
from app.api.materials import local_today
from app.core.config import settings
from app.models import (
    Approval,
    BomLine,
    Customer,
    Machine,
    MachineEvent,
    Material,
    Notification,
    Order,
    OrderLine,
    Part,
    PlanOption,
    PurchaseRequest,
    Routing,
    ScheduleSlot,
    Shift,
    StockHold,
    StockMovement,
    Supplier,
    SupplierItem,
    WorkflowRun,
)
from app.orchestrator import stock_watch, workflow
from app.schemas.contracts import ACTIONS

TODAY = local_today()


def day(count):
    return TODAY + timedelta(days=count)


async def short_order(session, number, *, stock=4, lead=7, item=None, status="VERIFIED"):
    """Needs 10 kg, has `stock`. Without a lead time the arrival date is unknown."""
    if item is None:
        item = Material(code=f"AL-{number}", name="Aluminium", unit="kg", unit_cost=Decimal(3))
        supplier = Supplier(name=f"Metal {number}")
        session.add_all([item, supplier])
        await session.flush()
        if lead is not None:
            session.add(SupplierItem(supplier_id=supplier.id, material_id=item.id, lead_time_days=lead, unit_price=4))
        session.add(Machine(code=f"M-{number}", name="Mill", machine_type="cnc_mill"))
        if stock:
            session.add(StockMovement(material_id=item.id, quantity=stock, movement_type="receive"))
        session.add_all([Shift(name="Day", weekday=weekday, start_time=time(8), end_time=time(20)) for weekday in range(7)])
    customer = Customer(code=f"C-{number}", name="Acme")
    session.add(customer)
    await session.flush()
    part = Part(part_number=f"P-{number}", revision="A", customer_id=customer.id)
    order = Order(order_number=number, customer_id=customer.id, status=status, due_date=day(40))
    session.add_all([part, order])
    await session.flush()
    session.add_all([
        BomLine(part_id=part.id, material_id=item.id, quantity_per_part=1, scrap_rate=0),
        Routing(part_id=part.id, step_number=1, machine_type="cnc_mill", setup_minutes=10, cycle_seconds_per_part=60),
        OrderLine(order_id=order.id, line_number=1, part_id=part.id, quantity=10, unit_price=5),
        WorkflowRun(order_id=order.id, state=status, attempts={"dfm_needed": False}),
    ])
    await session.commit()
    return order, item


async def run_for(session, order):
    await session.refresh(order)
    return await session.scalar(select(WorkflowRun).where(WorkflowRun.order_id == order.id)
                                .execution_options(populate_existing=True))


WORKERS = {
    "check_and_hold": lambda s, p: material.check_and_hold(s, p.order_id),
    "create_purchase_requests": lambda s, p: material.create_purchase_requests(s, p.order_id),
    "recheck_holds": lambda s, p: material.recheck_holds(s, p.order_id),
    "confirm_holds": lambda s, p: material.confirm_holds(s, p.order_id),
    "plan_order": lambda s, p: planning.plan_order(s, p.order_id, p.material_ready_date),
    "recheck_plan": lambda s, p: planning.recheck_plan(s, p.order_id, p.plan_option_id),
    "lock_plan": lambda s, p: planning.lock_plan(s, p.order_id, p.plan_option_id),
    "release_plan": lambda s, p: planning.release_plan(s, p.order_id),
    "estimate_finish": lambda s, p: planning.estimate_finish(s, p.order_id, p.material_ready_date),
}


async def work(session, order):
    """Do every task the order asks for with the real agents, until it waits for a person."""
    for _ in range(20):
        run = await run_for(session, order)
        task = (run.attempts or {}).get("task")
        if not task or task["action"] not in WORKERS:
            return run
        payload, result = ACTIONS[task["agent"], task["action"]]
        done = await WORKERS[task["action"]](session, payload.model_validate(task["payload"]))
        workflow.clear(run)
        await workflow.apply_result(session, order, run, task["action"],
                                    (done or result()).model_dump(mode="json"))
        await session.commit()
    raise AssertionError("the order never stopped")


async def start(session, order):
    await workflow.check_material(session, order, await run_for(session, order))
    await session.commit()
    return await work(session, order)


async def purchase_of(session, order):
    return await session.scalar(select(PurchaseRequest).where(PurchaseRequest.order_id == order.id)
                                .order_by(PurchaseRequest.created_at.desc()).execution_options(populate_existing=True))


async def send(client, headers, purchase, expected):
    reply = await client.post(f"/api/purchase-requests/{purchase.id}/send", headers=headers("store"),
                              json={"expected_on": expected.isoformat()})
    assert reply.status_code == 200, reply.text


async def approve(client, headers, run):
    return await client.post(f"/api/approvals/{run.attempts['approval_id']}/decision", headers=headers("manager"),
                             json={"decision": "approve"})


async def first_start(session, order, status="tentative"):
    starts = list(await session.scalars(select(ScheduleSlot.start_at).where(
        ScheduleSlot.order_id == order.id, ScheduleSlot.status == status)))
    return min(starts).astimezone(ZoneInfo(settings.app_timezone)).date()


async def booked(session, client, headers, number, expected=7):
    order, item = await short_order(session, number)
    await start(session, order)
    await send(client, headers, await purchase_of(session, order), day(expected))
    await stock_watch.advance()
    run = await work(session, order)
    reply = await approve(client, headers, run)
    assert reply.status_code == 200, reply.text
    run = await work(session, order)
    assert run.state == "CONFIRMED" and run.attempts["task"]["action"] == "draft_customer_reply"
    workflow.clear(run)
    await workflow.transition(session, order, run, "REPLY_DRAFTED")
    await session.commit()
    return order, item


async def test_a_short_order_is_planned_but_approved_only_after_the_purchase_is_sent(
    db_session, users, client, auth_headers
):
    order, item = await short_order(db_session, "SO-WAIT")
    run = await start(db_session, order)
    assert run.state == "WAITING_APPROVAL"
    assert await first_start(db_session, order) >= day(8)  # the day after the usual lead time
    hold = await db_session.scalar(select(StockHold).where(StockHold.order_id == order.id))
    assert hold.quantity == 4 and hold.hold_type == "firm"

    page = (await client.get(f"/api/orders/{order.id}", headers=auth_headers("manager"))).json()["progress"]
    assert "approve_plan" not in {action["code"] for action in page["actions"]}
    assert "material_shortage" in {blocker["code"] for blocker in page["blockers"]}
    refused = await approve(client, auth_headers, run)
    assert refused.status_code == 409 and "Send the purchase for AL-SO-WAIT" in refused.json()["detail"]
    with pytest.raises(ValueError, match="Send the purchase for AL-SO-WAIT"):  # Ping offers no card either
        await preview_approve_plan(db_session, users["manager"], order, None)

    await send(client, auth_headers, await purchase_of(db_session, order), day(7))
    await stock_watch.advance()
    run = await run_for(db_session, order)
    assert run.state == "WAITING_APPROVAL"  # same date: the plan stays
    page = (await client.get(f"/api/orders/{order.id}", headers=auth_headers("manager"))).json()["progress"]
    assert "approve_plan" in {action["code"] for action in page["actions"]}
    waiting = next(blocker for blocker in page["blockers"] if blocker["code"] == "material_on_the_way")
    assert waiting["message"] == f"AL-SO-WAIT: 6 kg on the way, expected {day(7):%d %b %Y}."
    assert (await approve(client, auth_headers, run)).status_code == 200
    run = await work(db_session, order)
    assert run.state == "CONFIRMED" and await first_start(db_session, order, "locked") >= day(8)


async def test_a_new_supplier_date_before_approval_makes_a_new_plan(db_session, users, client, auth_headers):
    order, _ = await short_order(db_session, "SO-MOVE")
    old = (await start(db_session, order)).attempts["approval_id"]
    await stock_watch.advance()
    assert (await run_for(db_session, order)).attempts["approval_id"] == old  # not sent: nothing to follow
    await send(client, auth_headers, await purchase_of(db_session, order), day(15))
    await stock_watch.advance()
    run = await work(db_session, order)
    assert run.state == "WAITING_APPROVAL" and run.attempts["approval_id"] != old
    assert await first_start(db_session, order) >= day(16)
    row = await db_session.get(Approval, run.attempts["approval_id"])
    assert f"now expected on {day(15):%d %b %Y}" in row.what_changed[0]


async def test_material_that_arrives_after_approval_is_held_for_the_order(db_session, users, client, auth_headers):
    order, item = await booked(db_session, client, auth_headers, "SO-ARRIVE")
    purchase = await purchase_of(db_session, order)
    reply = await client.post(f"/api/purchase-requests/{purchase.id}/receive", headers=auth_headers("store"), json={})
    assert reply.status_code == 200, reply.text
    held = list(await db_session.scalars(select(StockHold.quantity).where(
        StockHold.order_id == order.id, StockHold.hold_type == "firm")))
    assert sum(held) == 10
    other, _ = await short_order(db_session, "SO-OTHER", item=item)
    assert [need.short for need in (await material.material_status(db_session, other.id)).needs] == [10]
    await stock_watch.advance()
    run = await run_for(db_session, order)
    assert run.state == "REPLY_DRAFTED" and not run.attempts.get("task")
    page = (await client.get(f"/api/orders/{order.id}", headers=auth_headers("manager"))).json()["progress"]
    assert not {"stock_restored_plan_outdated", "material_shortage"} & {row["code"] for row in page["blockers"]}
    assert not await db_session.scalar(select(Notification).where(Notification.kind == "stock_restored_plan_outdated"))


async def test_late_material_after_approval_needs_a_new_approval_and_keeps_the_booking(
    db_session, users, client, auth_headers
):
    order, _ = await booked(db_session, client, auth_headers, "SO-LATE")
    await stock_watch.advance()
    assert (await run_for(db_session, order)).state == "REPLY_DRAFTED"  # on time: nothing happens
    promised = order.promised_date
    await send(client, auth_headers, await purchase_of(db_session, order), day(20))
    await stock_watch.advance()
    run = await work(db_session, order)
    assert run.state == "WAITING_APPROVAL" and order.promised_date == promised
    assert await first_start(db_session, order, "locked") < day(20)  # old booking stays until a person decides
    assert await first_start(db_session, order) >= day(21)
    assert (await approve(client, auth_headers, run)).status_code == 200
    await work(db_session, order)
    assert await first_start(db_session, order, "locked") >= day(21)


async def test_only_a_part_arrives(db_session, users, client, auth_headers):
    order, _ = await booked(db_session, client, auth_headers, "SO-PART")
    first = await purchase_of(db_session, order)
    reply = await client.post(f"/api/purchase-requests/{first.id}/receive", headers=auth_headers("store"),
                              json={"quantity": "2"})
    assert reply.status_code == 200, reply.text
    await stock_watch.advance()
    run = await work(db_session, order)
    second = await purchase_of(db_session, order)
    assert second.id != first.id and second.status == "draft" and second.quantity == 4
    assert run.state == "REPLY_DRAFTED"
    assert await db_session.scalar(select(Notification).where(Notification.kind == "material_lost"))


@pytest.mark.parametrize("approved", [False, True])
async def test_a_cancelled_purchase_is_never_silent(approved, db_session, users, client, auth_headers):
    if approved:
        order, _ = await booked(db_session, client, auth_headers, "SO-STOP")
    else:
        order, _ = await short_order(db_session, "SO-STOP")
        await start(db_session, order)
    purchase = await purchase_of(db_session, order)
    assert (await client.post(f"/api/purchase-requests/{purchase.id}/cancel",
                              headers=auth_headers("store"))).status_code == 200
    await stock_watch.advance()
    await stock_watch.advance()
    run = await run_for(db_session, order)
    assert not run.attempts.get("task")
    if not approved:
        assert (await approve(client, auth_headers, run)).status_code == 409
        return
    notes = list(await db_session.scalars(select(Notification).where(Notification.kind == "material_lost")))
    assert notes and len({note.user_id for note in notes}) == len(notes)  # told once
    assert "The purchase was cancelled, but this order still needs AL-SO-STOP (6 kg)" in notes[0].body


async def test_one_purchase_does_not_count_for_two_orders(db_session, users, client, auth_headers):
    first, item = await short_order(db_session, "SO-ONE")
    await start(db_session, first)
    second, _ = await short_order(db_session, "SO-TWO", item=item)
    run = await start(db_session, second)
    await send(client, auth_headers, await purchase_of(db_session, first), day(7))
    assert (await purchase_of(db_session, second)).quantity == 10
    assert (await approve(client, auth_headers, run)).status_code == 409
    assert (await approve(client, auth_headers, await run_for(db_session, first))).status_code == 200


async def test_an_unknown_arrival_date_waits_and_goes_on_when_the_date_is_known(
    db_session, users, client, auth_headers
):
    order, _ = await short_order(db_session, "SO-UNKNOWN", lead=None)
    run = await start(db_session, order)
    assert run.state == "MATERIALS_WAITING"
    await workflow.tick(datetime.now(UTC) + timedelta(minutes=1))
    assert (await run_for(db_session, order)).state == "MATERIALS_WAITING"
    purchase = await purchase_of(db_session, order)
    supplier = await db_session.scalar(select(Supplier))
    purchase.supplier_id = supplier.id
    await db_session.commit()
    await send(client, auth_headers, purchase, day(9))
    await db_session.refresh(purchase)
    await workflow.tick(datetime.now(UTC) + timedelta(minutes=2))
    run = await work(db_session, order)
    assert run.state == "WAITING_APPROVAL" and await first_start(db_session, order) >= day(10)


async def test_an_order_with_enough_stock_is_unchanged(db_session, users, client, auth_headers):
    order, _ = await short_order(db_session, "SO-FULL", stock=10)
    run = await start(db_session, order)
    assert run.state == "WAITING_APPROVAL" and run.attempts["material_incoming"] is None
    assert await purchase_of(db_session, order) is None
    assert await db_session.scalar(select(PlanOption).where(PlanOption.order_id == order.id))
    assert (await approve(client, auth_headers, run)).status_code == 200
    assert (await work(db_session, order)).state == "CONFIRMED"


async def test_stock_lost_while_a_plan_waits_for_approval(db_session, users, client, auth_headers):
    order, item = await short_order(db_session, "SO-GONE", stock=10)
    old = await start(db_session, order)
    db_session.add(StockMovement(material_id=item.id, quantity=-10, movement_type="scrap"))
    await db_session.commit()
    assert (await approve(client, auth_headers, old)).status_code == 409
    await stock_watch.advance()
    run = await work(db_session, order)
    assert run.state == "WAITING_APPROVAL" and run.attempts["material_incoming"] == day(7).isoformat()
    assert (await purchase_of(db_session, order)).quantity == 10
    assert await first_start(db_session, order) >= day(8)


async def test_an_arrived_delivery_no_longer_counts_as_on_its_way(db_session, users, client, auth_headers):
    order, _ = await booked(db_session, client, auth_headers, "SO-CLEAR")
    assert (await run_for(db_session, order)).attempts["material_incoming"]
    purchase = await purchase_of(db_session, order)
    reply = await client.post(f"/api/purchase-requests/{purchase.id}/receive", headers=auth_headers("store"), json={})
    assert reply.status_code == 200, reply.text
    await stock_watch.advance()
    assert (await run_for(db_session, order)).attempts["material_incoming"] is None


async def test_a_breakdown_plan_is_kept_for_a_started_order(db_session, users, client, auth_headers):
    order, _ = await booked(db_session, client, auth_headers, "SO-BREAK")
    purchase = await purchase_of(db_session, order)
    await client.post(f"/api/purchase-requests/{purchase.id}/receive", headers=auth_headers("store"), json={})
    run = await run_for(db_session, order)
    for slot in await db_session.scalars(select(ScheduleSlot).where(
            ScheduleSlot.order_id == order.id, ScheduleSlot.status == "locked", ScheduleSlot.quantity > 0)):
        db_session.add(MachineEvent(machine_id=slot.machine_id, event_type="count", value="5", order_id=order.id,
                                    happened_at=slot.start_at + timedelta(minutes=1)))
    await workflow.transition(db_session, order, run, "CUSTOMER_REPLIED")
    await workflow.production_progress(db_session, order, run, datetime.now(UTC))
    assert order.status == "IN_PRODUCTION"
    options = await planning.plan_order(db_session, order.id, TODAY)
    await workflow.transition(db_session, order, run, "REPLAN_NEEDED")
    await workflow.create_approval(db_session, order, run, options.plan_option_ids, "replan", ["spindle"])
    await db_session.commit()
    approval_id = run.attempts["approval_id"]

    await stock_watch.advance()
    run = await run_for(db_session, order)
    assert run.state == "WAITING_APPROVAL" and run.attempts["approval_id"] == approval_id
    assert (await db_session.get(Approval, approval_id)).what_changed == ["spindle"]
