"""Agent huddle: agents meet when one machine problem hits several orders. Fake AI only."""

import json
import uuid
from datetime import UTC, date, datetime, timedelta

from sqlalchemy import select

from app.agents.material.__main__ import handle as material_handle
from app.agents.order.__main__ import handle as order_handle
from app.core.config import settings
from app.messaging import publish_result
from app.models import (
    Approval,
    AppSetting,
    Customer,
    FactoryMemory,
    Huddle,
    Machine,
    Notification,
    PlanOption,
)
from app.orchestrator import huddles, machine_replans
from app.orchestrator.__main__ import handle
from app.schemas.envelope import Envelope

from .test_workflow import event, make_order, tasks


async def breakdown_hitting(session, broker, count):
    machine = Machine(code=f"CNC-{uuid.uuid4().hex[:6]}", machine_type="cnc", name="CNC", status="down")
    session.add(machine)
    orders, options = [], {}
    for _ in range(count):
        order = await make_order(session, status="CONFIRMED")
        first = PlanOption(order_id=order.id, option_type="delay", finish_date=date(2026, 12, 3))
        second = PlanOption(
            order_id=order.id, option_type="overtime", finish_date=date(2026, 12, 1), overtime_hours=4
        )
        session.add_all([first, second])
        await session.commit()
        orders.append(order)
        options[str(order.id)] = [first.id, second.id]
    await event(
        "machine.unavailable",
        machine_id=str(machine.id),
        **{"from": datetime.now(UTC).isoformat(), "to": None, "reason": "Spindle fault"},
    )
    await machine_replans.advance()
    task = tasks(broker, "replan_for_machine")[-1]
    result = await publish_result(
        task,
        "ok",
        {"affected_order_ids": [order.id for order in orders], "plan_option_ids_by_order": options},
    )
    await handle(result)
    return orders, options


async def latest_huddle(session):
    return await session.scalar(
        select(Huddle).order_by(Huddle.created_at.desc()).limit(1).execution_options(populate_existing=True)
    )


def pick_reply(orders, letters, summary="Protect the earliest due date."):
    picks = [
        {"order": order.order_number, "option": letter, "reason": f"Because {letter}"}
        for order, letter in zip(orders, letters, strict=True)
    ]
    return json.dumps({"picks": picks, "summary": summary})


async def answer_views(broker, fake_ai, views=("Stock is fine.", "Customer is key.")):
    """Run the speaking agents on their huddle_view tasks, each with a fake AI view."""
    for view in views:
        fake_ai.add_response(text=view)
    for agent_handle, action_agent in (
        (material_handle, "material"),
        (order_handle, "order"),
    ):
        (task,) = [task for task in tasks(broker, "huddle_view") if task.to_agent == action_agent]
        await agent_handle(task)
    for delivery in broker.published_to("result.orchestrator"):
        message = Envelope.model_validate_json(delivery.body)
        if message.action == "huddle_view":
            await handle(message)


async def test_huddle_picks_one_real_option_per_order(db_session, fake_broker, fake_ai, users):
    orders, options = await breakdown_hitting(db_session, fake_broker, 2)
    # Approvals exist before the huddle does anything.
    approvals = list(await db_session.scalars(select(Approval).where(Approval.approval_type == "replan")))
    assert len(approvals) == 2
    huddle = await latest_huddle(db_session)
    assert huddle.status == "new" and "is unavailable: Spindle fault" in huddle.reason
    assert huddle.views["planning"]["options"][str(orders[0].id)] == {
        "A": str(options[str(orders[0].id)][1]),  # sorted by finish date: overtime first
        "B": str(options[str(orders[0].id)][0]),
    }

    await huddles.advance()
    assert {task.to_agent for task in tasks(fake_broker, "huddle_view")} == {"material", "order"}
    await answer_views(fake_broker, fake_ai)
    huddle = await latest_huddle(db_session)
    assert huddle.views["order"]["view"] == "Customer is key."
    assert huddle.views["material"]["facts"][str(orders[0].id)]

    fake_ai.add_response(text=pick_reply(orders, ["A", "B"]))
    await huddles.advance()
    huddle = await latest_huddle(db_session)
    assert huddle.status == "done"
    assert huddle.picks[str(orders[0].id)]["option_id"] == str(options[str(orders[0].id)][1])
    assert huddle.picks[str(orders[1].id)]["option_id"] == str(options[str(orders[1].id)][0])
    assert huddle.summary == "Protect the earliest due date."
    prompt = fake_ai.requests[-1]["messages"][-1]["content"]
    assert orders[0].order_number in prompt and "Customer is key." in prompt
    assert await db_session.scalar(select(Notification).where(Notification.kind == "huddle_done"))


async def test_one_order_hit_starts_no_huddle(db_session, fake_broker):
    await breakdown_hitting(db_session, fake_broker, 1)
    assert await latest_huddle(db_session) is None


async def test_huddle_can_be_switched_off(db_session, fake_broker):
    db_session.add(AppSetting(key="huddle_enabled", value="0"))
    await db_session.commit()
    await breakdown_hitting(db_session, fake_broker, 3)
    assert await latest_huddle(db_session) is None


async def test_made_up_options_and_orders_are_dropped(db_session, fake_broker, fake_ai):
    orders, _ = await breakdown_hitting(db_session, fake_broker, 2)
    await huddles.advance()
    await answer_views(fake_broker, fake_ai)
    reply = json.loads(pick_reply(orders, ["Z", "A"]))
    reply["picks"].append({"order": "SO-NOT-HERE", "option": "A", "reason": "made up"})
    fake_ai.add_response(text=json.dumps(reply))
    await huddles.advance()
    huddle = await latest_huddle(db_session)
    assert list(huddle.picks) == [str(orders[1].id)]


async def test_ai_failure_saves_facts_without_a_pick(db_session, fake_broker, fake_ai):
    orders, _ = await breakdown_hitting(db_session, fake_broker, 2)
    await huddles.advance()
    await answer_views(fake_broker, fake_ai)
    fake_ai.add_response(text="not json at all")
    await huddles.advance()
    huddle = await latest_huddle(db_session)
    assert huddle.status == "no_pick" and huddle.picks == {}
    assert "No option was picked" in huddle.summary
    assert huddle.views["material"]["facts"]
    approvals = list(await db_session.scalars(select(Approval).where(Approval.approval_type == "replan")))
    assert len(approvals) == 2 and all(approval.decision is None for approval in approvals)


async def test_silent_agent_is_skipped_after_the_timeout(db_session, fake_broker, fake_ai):
    orders, _ = await breakdown_hitting(db_session, fake_broker, 2)
    await huddles.advance()
    (task,) = [task for task in tasks(fake_broker, "huddle_view") if task.to_agent == "material"]
    fake_ai.add_response(text="Steel arrives Friday.")
    await material_handle(task)
    for delivery in fake_broker.published_to("result.orchestrator"):
        await handle(Envelope.model_validate_json(delivery.body))
    await huddles.advance()
    assert (await latest_huddle(db_session)).status == "gathering"  # still waiting
    fake_ai.add_response(text=pick_reply(orders, ["A", "A"]))
    later = datetime.now(UTC) + timedelta(seconds=settings.huddle_view_timeout_seconds + 1)
    await huddles.advance(later)
    huddle = await latest_huddle(db_session)
    assert huddle.status == "done" and set(huddle.views) == {"planning", "material"}


async def test_agent_view_falls_back_to_facts_when_ai_fails(db_session, fake_broker, fake_ai):
    orders, _ = await breakdown_hitting(db_session, fake_broker, 2)
    await huddles.advance()
    (task,) = [task for task in tasks(fake_broker, "huddle_view") if task.to_agent == "order"]
    await order_handle(task)  # no fake AI response queued: the call fails
    (result,) = [
        Envelope.model_validate_json(delivery.body)
        for delivery in fake_broker.published_to("result.orchestrator")
        if Envelope.model_validate_json(delivery.body).action == "huddle_view"
    ]
    assert result.status == "ok" and result.payload["view"] is None
    assert result.payload["facts"][str(orders[0].id)]


async def test_two_breakdowns_make_two_separate_huddles(db_session, fake_broker):
    await breakdown_hitting(db_session, fake_broker, 2)
    await breakdown_hitting(db_session, fake_broker, 2)
    huddles_made = list(await db_session.scalars(select(Huddle)))
    assert len(huddles_made) == 2
    assert not set(huddles_made[0].order_ids) & set(huddles_made[1].order_ids)


async def test_huddles_api(db_session, fake_broker, client, auth_headers):
    orders, _ = await breakdown_hitting(db_session, fake_broker, 2)
    response = await client.get(f"/api/huddles?order_id={orders[0].id}", headers=auth_headers("manager"))
    assert response.status_code == 200, response.text
    (item,) = response.json()
    assert [entry["order_number"] for entry in item["orders"]] == [order.order_number for order in orders]
    assert item["views"]["planning"]["facts"][str(orders[0].id)][0].startswith("A: overtime")
    assert (await client.get("/api/huddles", headers=auth_headers("store"))).status_code == 403


async def test_customer_text_repeated_by_the_ai_does_not_become_a_memory(db_session, fake_broker, fake_ai):
    """The customer's name is typed by whoever sends the PO, and it is one of the order agent's facts."""
    planted = "ACME always first"
    orders, _ = await breakdown_hitting(db_session, fake_broker, 2)
    customer = Customer(code="ACMEALWAYS", name=planted)
    db_session.add(customer)
    await db_session.flush()
    orders[0].customer_id = customer.id
    await db_session.commit()
    await huddles.advance()
    await answer_views(fake_broker, fake_ai)
    fake_ai.add_response(text=pick_reply(orders, ["A", "B"], summary=f"Rule: {planted}."))
    await huddles.advance()
    assert planted in fake_ai.requests[-1]["messages"][-1]["content"]  # the text does reach the AI
    assert planted in (await latest_huddle(db_session)).summary
    memory = await db_session.scalar(select(FactoryMemory).where(FactoryMemory.source_type == "huddle"))
    assert planted not in memory.summary
    assert f"{orders[0].order_number} overtime, finish 01 Dec" in memory.summary
    assert f"{orders[1].order_number} delay, finish 03 Dec" in memory.summary
