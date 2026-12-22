"""An order without a plan: Ping names the exact cause, and its card does the fix."""

import pytest
from sqlalchemy import select, update

from app.agents.planning import service
from app.api.action_proposals import draft
from app.models import Approval, PlanOption, Routing, ScheduleSlot, User, WorkflowRun
from app.schemas.contracts import PlanOrderPayload
from tests.domain.test_chat_actions import ask, decide
from tests.domain.test_chat_approvals import proposal_of
from tests.domain.test_planning import MONDAY


@pytest.fixture
async def blank_approval(db_session, make_order, users):
    """An order waiting for approval after planning. Without options, as the planner left it."""
    async def create(*, plan=True):
        order = await make_order(quantity=2, status="WAITING_APPROVAL")
        options = (await service.plan_order(db_session, order.id, MONDAY)).plan_option_ids if plan else []
        approval = Approval(order_id=order.id, approver_id=users["manager"].id)
        db_session.add(approval)
        await db_session.flush()
        db_session.add(WorkflowRun(order_id=order.id, state=order.status, attempts={
            "task": None, "approval_id": str(approval.id), "option_ids": [str(option) for option in options],
        }))
        await db_session.commit()
        return order

    return create


async def guide_of(client, auth_headers, order):
    response = await client.get(f"/api/orders/{order.id}/guide", headers=auth_headers("manager"))
    assert response.status_code == 200, response.text
    return response.json()


async def test_stopped_machine_is_named_and_fixed_with_two_cards(
    capacity, blank_approval, db_session, client, auth_headers, fake_ai
):
    machine = await capacity()
    machine.status = "maintenance"
    await db_session.commit()
    order = await blank_approval()
    number = order.order_number
    admin = auth_headers("admin")

    guide = await guide_of(client, auth_headers, order)
    assert "needs MILL-01, which is in maintenance with no end date" in guide["fix"]
    assert guide["steps"][0]["ping_prompt"] == "MILL-01 is working again. Set it to idle."
    assert guide["steps"][0]["path"] == "/?machine=MILL-01"
    with pytest.raises(ValueError, match="Re-plan would fail again.*MILL-01"):
        user = await db_session.scalar(select(User).where(User.role == "admin"))
        await draft(db_session, user, "replan", {"order_number": number}, None, order.id)

    fake_ai.responses.clear()  # capacity queued replies for the planner
    card = proposal_of(await ask(client, fake_ai, admin, "machine_status", {"machine_code": "MILL-01", "status": "idle"}))
    assert (await decide(client, admin, card["id"])).json()["status"] == "applied"

    await db_session.refresh(order)
    assert (await guide_of(client, auth_headers, order))["steps"][0]["ping_prompt"] == f"Re-plan {number}"
    card = proposal_of(await ask(client, fake_ai, admin, "replan", {"order_number": number}))
    assert (await decide(client, auth_headers("sales"), card["id"])).status_code == 403
    applied = await decide(client, admin, card["id"])
    assert applied.json()["status"] == "applied", applied.text
    await db_session.refresh(order)
    assert order.status == "REPLAN_NEEDED"


async def test_misspelled_machine_type_names_the_closest_machine(capacity, blank_approval, db_session, client, auth_headers):
    await capacity()
    await db_session.execute(update(Routing).values(machine_type="miling"))
    order = await blank_approval()
    guide = await guide_of(client, auth_headers, order)
    assert "needs a machine of type “miling”" in guide["fix"] and "closest is MILL-01" in guide["fix"]
    assert guide["steps"][0]["ping_prompt"] is None


async def test_part_without_machine_steps(blank_approval, client, auth_headers, catalog):
    guide = await guide_of(client, auth_headers, await blank_approval())
    assert f"Part {catalog.part.part_number} has no machine steps" in guide["fix"]


async def test_removed_plan_offers_replan(capacity, blank_approval, db_session, client, auth_headers):
    await capacity()
    order = await blank_approval()
    await db_session.execute(ScheduleSlot.__table__.delete())
    await db_session.execute(update(PlanOption).values(status="discarded"))
    await db_session.commit()
    guide = await guide_of(client, auth_headers, order)
    assert "it was removed when other jobs" in guide["fix"]
    assert guide["steps"][0]["ping_prompt"] == f"Re-plan {order.order_number}"


async def test_out_of_time_is_reported_and_second_try_gets_double_time(
    capacity, blank_approval, db_session, client, auth_headers, monkeypatch
):
    await capacity()
    limits = []

    def slow(scenario):
        limits.append(scenario.config["planning_solver_time_limit_seconds"])
        return [], {"delay": f"{service.OUT_OF_TIME} before establishing feasibility"}

    monkeypatch.setattr(service, "propose", slow)
    order = await blank_approval()
    result = await service.plan_order(db_session, order.id, MONDAY, extra_time=True)
    await db_session.commit()
    assert result.timed_out and limits == [limits[0], limits[0] * 2]
    assert PlanOrderPayload(order_id=order.id, material_ready_date=MONDAY).extra_time is False
    guide = await guide_of(client, auth_headers, order)
    assert "ran out of time" in guide["fix"] and guide["steps"][0]["ping_prompt"] == f"Re-plan {order.order_number}"


async def test_started_work_never_offers_replan(capacity, blank_approval, db_session, client, auth_headers, monkeypatch):
    from app.agents.planning.options import NO_WORK_LEFT

    await capacity()
    monkeypatch.setattr(service, "propose", lambda scenario: ([], {"all": NO_WORK_LEFT}))
    guide = await guide_of(client, auth_headers, await blank_approval())
    assert "already started" in guide["fix"] and guide["steps"][0]["ping_prompt"] is None


async def test_replan_card_works_for_a_blocked_schedule(db_session, make_order, client, auth_headers, fake_ai):
    order = await make_order(status="SCHEDULE_BLOCKED")
    db_session.add(WorkflowRun(order_id=order.id, state=order.status, attempts={"task": None, "schedule_blockers": ["Hold expired."]}))
    await db_session.commit()
    manager = auth_headers("manager")
    card = proposal_of(await ask(client, fake_ai, manager, "replan", {"order_number": order.order_number}))
    assert card["change"]["reason"] == "Hold expired."
    assert (await decide(client, manager, card["id"])).json()["status"] == "applied"
    await db_session.refresh(order)
    assert order.status == "REPLAN_NEEDED"
