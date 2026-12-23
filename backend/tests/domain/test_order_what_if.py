"""What if? checks on a plan waiting for approval. Shifts are Monday to Friday, 08:00 to 12:00."""

from datetime import UTC, date, datetime, time
from decimal import Decimal

import pytest
from sqlalchemy import func, select

from app.agents.planning import service
from app.models import AppSetting, AuditLog, Machine, Part, PlanOption, Routing, ScheduleSlot, StockHold

MONDAY, TUESDAY, WEDNESDAY, THURSDAY = (date(2027, 1, day) for day in (4, 5, 6, 7))


@pytest.fixture
def check(client, auth_headers):
    async def send(order, body, role="manager"):
        return await client.post(f"/api/orders/{order.id}/what-if", headers=auth_headers(role), json=body)

    return send


@pytest.fixture
async def waiting_order(make_order, db_session, monkeypatch):
    monkeypatch.setattr(service.settings, "plan_approval_lead_minutes", 0)

    async def create(quantity=4, due_date=TUESDAY):
        order = await make_order(quantity=quantity, due_date=due_date)
        await service.plan_order(db_session, order.id, MONDAY)
        order.status = "WAITING_APPROVAL"
        await db_session.commit()
        return order

    return create


async def counts(session):
    return [
        await session.scalar(select(func.count()).select_from(table))
        for table in (PlanOption, ScheduleSlot, StockHold, AuditLog)
    ]


async def test_machine_stop_moves_the_finish_and_saves_nothing(capacity, waiting_order, check, db_session):
    machine = await capacity()
    order = await waiting_order()
    before = await counts(db_session)
    one_day = await check(order, {"kind": "machine_stop", "machine_id": str(machine.id), "days": 1})
    assert one_day.status_code == 200, one_day.text
    assert one_day.json()["plan_finish_date"] == MONDAY.isoformat()
    assert one_day.json()["new_finish_date"] == TUESDAY.isoformat()
    three_days = await check(order, {"kind": "machine_stop", "machine_id": str(machine.id), "days": 3})
    assert three_days.json()["new_finish_date"] == THURSDAY.isoformat()
    assert three_days.json()["due_date"] == TUESDAY.isoformat()
    assert await counts(db_session) == before


async def test_machine_stop_uses_a_spare_machine(capacity, waiting_order, check, db_session):
    machine = await capacity()
    db_session.add(Machine(code="MILL-02", name="Mill 2", machine_type="milling"))
    order = await waiting_order()
    (slot,) = await service.option_slots(
        db_session,
        await db_session.scalar(select(PlanOption.id).where(PlanOption.is_recommended.is_(True))),
    )
    result = await check(order, {"kind": "machine_stop", "machine_id": str(slot.machine_id), "days": 3})
    assert result.json()["new_finish_date"] == MONDAY.isoformat()
    other = {row.id for row in await db_session.scalars(select(Machine))} - {slot.machine_id}
    unused = await check(order, {"kind": "machine_stop", "machine_id": str(other.pop()), "days": 3})
    assert unused.status_code == 422 and machine is not None


async def test_rush_order_goes_first(capacity, waiting_order, check, catalog):
    await capacity()
    order = await waiting_order()
    body = {"kind": "rush_order", "part_id": str(catalog.part.id)}
    assert (await check(order, body | {"quantity": 4})).json()["new_finish_date"] == TUESDAY.isoformat()
    assert (await check(order, body | {"quantity": 8})).json()["new_finish_date"] == WEDNESDAY.isoformat()


async def test_rush_order_goes_ahead_of_this_orders_own_bookings(capacity, waiting_order, check, catalog, db_session):
    """An order planned again still holds its old machine times. The rush order must not queue behind them."""
    machine = await capacity()
    order = await waiting_order()
    db_session.add(ScheduleSlot(
        order_id=order.id, machine_id=machine.id, routing_step=1, quantity=4, status="locked",
        start_at=datetime.combine(MONDAY, time(8), tzinfo=UTC), end_at=datetime.combine(MONDAY, time(12), tzinfo=UTC),
    ))
    await db_session.commit()
    result = await check(order, {"kind": "rush_order", "part_id": str(catalog.part.id), "quantity": 4})
    assert result.json()["new_finish_date"] == TUESDAY.isoformat()


async def test_overtime_finishes_sooner_with_its_cost(capacity, waiting_order, check, db_session):
    await capacity()
    order = await waiting_order(quantity=8)  # two mornings in normal shifts
    result = (await check(order, {"kind": "overtime", "days_sooner": 1})).json()
    assert (result["plan_finish_date"], result["new_finish_date"]) == (TUESDAY.isoformat(), MONDAY.isoformat())
    assert Decimal(result["overtime_hours"]) == 4 and Decimal(result["overtime_cost"]) == 240

    rate = await db_session.scalar(select(AppSetting).where(AppSetting.key == "overtime_rate_per_hour"))
    rate.value = "0"
    await db_session.commit()
    assert (await check(order, {"kind": "overtime", "days_sooner": 1})).json()["overtime_cost"] is None

    impossible = (await check(order, {"kind": "overtime", "days_sooner": 5})).json()
    assert impossible["new_finish_date"] is None and not impossible["out_of_time"]


async def test_an_overtime_plan_is_compared_with_overtime(capacity, waiting_order, check, catalog):
    """The plan waiting uses overtime, so the check may use it too instead of falling back to normal shifts."""
    await capacity(cycle_seconds=1800)
    order = await waiting_order(quantity=10, due_date=MONDAY)  # five hours of work in a four hour shift
    rush = {"kind": "rush_order", "part_id": str(catalog.part.id)}
    small = (await check(order, rush | {"quantity": 2})).json()
    assert small["plan_finish_date"] == small["new_finish_date"] == MONDAY.isoformat()
    assert Decimal(small["overtime_hours"]) == 2
    # The rush order fills the whole shift, so all five hours are overtime.
    large = (await check(order, rush | {"quantity": 40})).json()
    assert large["new_finish_date"] == MONDAY.isoformat() and Decimal(large["overtime_hours"]) == 5


async def test_who_can_check_and_when(capacity, make_order, waiting_order, check, db_session, catalog):
    machine = await capacity()
    order = await waiting_order()
    stop = {"kind": "machine_stop", "machine_id": str(machine.id), "days": 1}
    assert (await check(order, stop, "sales")).status_code == 403
    assert (await check(order, stop | {"days": 0})).status_code == 422
    assert (await check(await make_order(), stop)).status_code == 409
    no_route = Part(part_number="PX-15", revision="A", customer_id=catalog.customer.id)
    db_session.add(no_route)
    await db_session.flush()
    assert not await db_session.scalar(select(Routing).where(Routing.part_id == no_route.id))
    await db_session.commit()
    rush = await check(order, {"kind": "rush_order", "part_id": str(no_route.id), "quantity": 1})
    assert rush.status_code == 422 and "rush order" in rush.json()["detail"]
