import json
from datetime import datetime, timedelta
from decimal import Decimal
from uuid import UUID
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import func, select

from app.agents.material.service import check_and_hold
from app.core.config import settings
from app.models import (
    ActionProposal,
    Machine,
    MachineEvent,
    MaintenanceEvent,
    ScheduleSlot,
    StockMovement,
    WorkflowRun,
)
from app.orchestrator import workflow


async def ask(client, fake_ai, headers, kind, inputs, **body):
    fake_ai.add_response(
        tool_uses=[{"id": "draft", "name": f"propose_{kind}", "input": inputs}], stop_reason="tool_use"
    )
    fake_ai.add_response(text="Review the proposal.")
    response = await client.post(
        "/api/chat",
        headers=headers | {"Accept": "application/x-ndjson"},
        json={
            "message": "Prepare a change.",
            **body,
        },
    )
    assert response.status_code == 200, response.text
    return [json.loads(line) for line in response.text.splitlines()]


async def decide(client, headers, proposal_id, decision="approve"):
    return await client.post(
        f"/api/action-proposals/{proposal_id}/decision", headers=headers, json={"decision": decision}
    )


@pytest.mark.parametrize(
    "language,message",
    [
        ("en", "Counted 15 kg of AL-01"),
        ("zh-Hans", "AL-01 实际盘点为 15 公斤"),
        ("ms", "Kiraan fizikal AL-01 ialah 15 kg"),
    ],
)
async def test_count_uses_explicit_approval_once(
    db_session, client, auth_headers, catalog, make_stock, fake_ai, language, message
):
    await make_stock(10)
    manager = auth_headers("manager")
    frames = await ask(
        client,
        fake_ai,
        manager,
        "stock_count",
        {"material_code": catalog.material.code, "quantity": 15},
        message=message,
        reply_language=language,
    )
    proposal = next(frame["data"] for frame in frames if frame["type"] == "proposal")
    assert Decimal(proposal["change"]["adjustment"]) == 5
    assert await db_session.scalar(select(func.sum(StockMovement.quantity))) == 10
    assert (await decide(client, auth_headers("planner"), proposal["id"])).status_code == 403
    assert (await decide(client, manager, proposal["id"])).json()["status"] == "applied"
    assert (await decide(client, manager, proposal["id"])).json()["status"] == "applied"
    assert await db_session.scalar(select(func.count(StockMovement.id))) == 2
    assert await db_session.scalar(select(func.sum(StockMovement.quantity))) == 15


async def test_machine_and_breakdown_proposals_are_isolated(db_session, client, auth_headers, fake_ai):
    machine = Machine(code="QC-04", name="Inspection 4", machine_type="qc_station", status="idle")
    db_session.add(machine)
    await db_session.commit()
    manager = auth_headers("manager")
    frames = await ask(
        client, fake_ai, manager, "machine_status", {"machine_code": machine.code, "status": "setup"}
    )
    pending = next(frame["data"] for frame in frames if frame["type"] == "proposal")
    assert (await decide(client, manager, pending["id"], "reject")).json()["status"] == "rejected"
    assert await db_session.scalar(select(func.count(MachineEvent.id))) == 0
    frames = await ask(
        client, fake_ai, manager, "breakdown", {"machine_code": machine.code, "expected_hours": 2}
    )
    proposal = next(frame["data"] for frame in frames if frame["type"] == "proposal")
    assert (await decide(client, manager, proposal["id"])).json()["status"] == "applied"
    await db_session.refresh(machine)
    assert machine.status == "down"
    event = await db_session.scalar(select(MaintenanceEvent))
    assert event.end_at - event.start_at == timedelta(hours=2)
    assert await db_session.scalar(select(func.count(MachineEvent.id))) == 1


async def test_chat_can_revise_a_future_slot_and_recheck_machine(
    db_session,
    client,
    auth_headers,
    make_order,
    capacity,
    fake_ai,
    monkeypatch,
    planning_clock,
):
    from app.orchestrator import chat_schedule

    monkeypatch.setattr(
        chat_schedule,
        "datetime",
        type(
            "FixedDateTime",
            (datetime,),
            {
                "now": classmethod(
                    lambda cls, tz=None: (
                        planning_clock.astimezone(tz) if tz else planning_clock.replace(tzinfo=None)
                    )
                )
            },
        ),
    )
    machine = await capacity(cycle_seconds=60)
    order = await make_order(
        quantity=10, status="WAITING_APPROVAL", due_date=planning_clock.date() + timedelta(days=7)
    )
    await check_and_hold(db_session, order.id)
    run = WorkflowRun(order_id=order.id, state=order.status, attempts={})
    db_session.add(run)
    await workflow.create_approval(db_session, order, run, [])
    await db_session.commit()
    fake_ai.responses.clear()
    manager = auth_headers("manager")
    day = planning_clock.astimezone(ZoneInfo(settings.app_timezone)).date() + timedelta(days=1)
    frames = await ask(client, fake_ai, manager, "schedule", {"not_before": str(day)}, order_id=str(order.id))
    proposal = next(frame["data"] for frame in frames if frame["type"] == "proposal")
    assert proposal["change"]["slots"][0]["start"].startswith(str(day))
    assert await db_session.scalar(select(func.count(ScheduleSlot.id))) == 0
    frames = await ask(
        client,
        fake_ai,
        manager,
        "schedule",
        {"revise": True, "not_before": str(day + timedelta(days=1))},
        previous_proposal_id=proposal["id"],
    )
    revised = next(frame["data"] for frame in frames if frame["type"] == "proposal")
    prior = await db_session.get(ActionProposal, UUID(proposal["id"]))
    assert prior.status == "superseded"
    assert revised["change"]["slots"][0]["start"].startswith(str(day + timedelta(days=1)))
    machine.status = "down"
    await db_session.commit()
    assert (await decide(client, manager, revised["id"])).json()["status"] == "stale"
    assert await db_session.scalar(select(func.count(ScheduleSlot.id))) == 0
    machine.status = "idle"
    await db_session.commit()
    frames = await ask(
        client,
        fake_ai,
        manager,
        "schedule",
        {"not_before": str(day + timedelta(days=1))},
        order_id=str(order.id),
    )
    fresh = next(frame["data"] for frame in frames if frame["type"] == "proposal")
    assert (await decide(client, manager, fresh["id"])).json()["status"] == "applied"
    slot = await db_session.scalar(select(ScheduleSlot))
    assert slot.status == "locked"
    assert slot.start_at.isoformat() == fresh["change"]["slots"][0]["start"]
    old_slot = slot.id

    await db_session.refresh(order)
    await db_session.refresh(run)
    order.status = run.state = "CUSTOMER_REPLIED"
    workflow.clear(run)
    await db_session.commit()
    frames = await ask(
        client, fake_ai, manager, "schedule", {"not_before": str(day + timedelta(days=2))}, order_id=str(order.id)
    )
    replan = next(frame["data"] for frame in frames if frame["type"] == "proposal")
    assert replan["change"]["current"][0]["id"] == str(old_slot)
    assert (await decide(client, manager, replan["id"])).json()["status"] == "applied"
    booked = list(await db_session.scalars(select(ScheduleSlot)))
    assert len(booked) == 1
    assert booked[0].id != old_slot and booked[0].status == "locked"
    assert booked[0].start_at.isoformat() == replan["change"]["slots"][0]["start"]


async def test_preferences_and_team_policy_are_role_scoped(client, auth_headers):
    planner, manager = auth_headers("planner"), auth_headers("manager")
    prefs = await client.patch(
        "/api/me/preferences", headers=planner, json={"language": "ms", "popups": False}
    )
    assert prefs.status_code == 200, prefs.text
    assert (await client.get("/api/me/preferences", headers=manager)).json()["language"] == "en"
    assert (await client.get("/api/me/preferences", headers=planner)).json()["popups"] is False
    policy = {"reminder_hours": 2, "escalation_hours": 6, "backup_approver_id": None}
    assert (await client.patch("/api/approval-policy", headers=planner, json=policy)).status_code == 403
    assert (await client.patch("/api/approval-policy", headers=manager, json=policy)).json()[
        "reminder_hours"
    ] == 2
    assert (
        await client.patch("/api/settings", headers=manager, json={"values": {"energy_enabled": 1}})
    ).status_code == 403


async def test_pending_proposal_notifies_its_manager_once(db_session, client, auth_headers, catalog, fake_ai):
    from app.models import Notification
    from app.orchestrator.action_reminders import advance

    manager = auth_headers("manager")
    await client.patch("/api/approval-policy", headers=manager, json={
        "reminder_hours": 0, "escalation_hours": 2, "backup_approver_id": None,
    })
    frames = await ask(client, fake_ai, manager, "stock_count", {"material_code": catalog.material.code, "quantity": 5})
    proposal = next(frame["data"] for frame in frames if frame["type"] == "proposal")
    await advance()
    await advance()
    notices = list(await db_session.scalars(select(Notification).where(Notification.kind == "approval_reminder")))
    assert len(notices) == 1
    assert notices[0].link == f"/approvals?proposal={proposal['id']}"
