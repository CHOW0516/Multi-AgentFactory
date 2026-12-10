"""Plain-English agent message sentences and alert agents (display only, no AI)."""

import json
import uuid
from datetime import UTC, datetime

from app.messaging import publish_task
from app.messaging.describe import ALERT_AGENTS, TASKS, alert_agent, describe
from app.models import AgentMessage, Machine, Notification, Order
from app.schemas.contracts import ACTIONS


def test_every_contract_action_has_a_task_sentence():
    assert {action for _, action in ACTIONS} <= set(TASKS)


def test_sentences_use_payload_details():
    assert describe("task", "extract_document", None, {}, "SO-1") == "Reading the PO for SO-1"
    assert describe("task", "draft_customer_reply", None, {"plan_option_id": None}, "SO-1") == (
        "Drafting a decline reply for SO-1"
    )
    assert describe("task", "replan_for_machine", None, {"late_order_id": "x"}, None, "CNC-02") == (
        "Re-planning work behind a late job on CNC-02"
    )
    assert (
        describe(
            "result",
            "extract_document",
            "ok",
            {"fields_needing_check": ["due"], "quotation_mismatches": []},
            "SO-1",
        )
        == "Read the PO for SO-1: 1 field need a check"
    )
    assert describe(
        "result", "plan_order", "ok", {"plan_option_ids": [1, 2], "can_meet_due_date": False}, "SO-1"
    ) == ("Made 2 plan options for SO-1: due date cannot be met")
    assert describe("result", "check_and_hold", "ok", {"shortages": []}, "SO-1") == "Material held for SO-1"
    assert describe(
        "result", "verify_completion", "ok", {"complete": False, "missing": ["a", "b"]}, "SO-1"
    ) == ("2 inspections still open for SO-1")
    assert describe("result", "plan_order", "failed", {}, "SO-1") == "Could not finish: plan order for SO-1"
    assert describe("event", "event.machine.status_changed", None, {"status": "down"}, None, "CNC-02") == (
        "CNC-02 is now down"
    )
    assert describe("event", "event.order.state_changed", None, {"to_state": "WAITING_APPROVAL"}, "SO-1") == (
        "SO-1 moved to waiting approval"
    )


def test_missing_details_and_unknown_actions_still_read_well():
    assert describe("task", "plan_order", None, {}) == "Planning an order"
    assert describe("task", "new_thing", None, {}) == "New thing for an order"
    assert describe("result", "new_thing", "ok", {}, "SO-1") == "Finished: new thing for SO-1"
    assert describe("result", "extract_document", "ok", {}, "SO-1") == "Read the PO for SO-1"
    assert describe("event", "event.machine.unavailable", None, {}) == "a machine is unavailable"
    assert describe("event", "event.something.new", None, None) == "Something new for an order"


def test_alert_agents():
    assert alert_agent("machine_unavailable") == "maintenance"
    assert alert_agent("plc_telemetry") == "plc"
    assert alert_agent("unknown_kind") is None
    assert alert_agent(None) is None
    assert set(ALERT_AGENTS.values()) <= {
        "orchestrator",
        "order",
        "material",
        "planning",
        "quality",
        "plc",
        "monitoring",
        "maintenance",
    }


async def test_messages_api_and_live_copy_carry_the_summary(db_session, client, auth_headers, fake_broker):
    order = Order(order_number="SO-DESC-1", status="RECEIVED")
    machine = Machine(code="CNC-77", name="CNC", machine_type="cnc")
    db_session.add_all([order, machine])
    await db_session.commit()
    await publish_task(
        "planning", "plan_order", order.id, {"order_id": order.id, "material_ready_date": None}
    )
    db_session.add(
        AgentMessage(
            message_id=uuid.uuid4(),
            message_type="event",
            from_agent="monitoring",
            action="event.machine.status_changed",
            payload={"machine_id": str(machine.id), "status": "down"},
            sent_at=datetime.now(UTC),
        )
    )
    await db_session.commit()

    live = fake_broker.published_to("event.agent_message")
    assert json.loads(live[-1].body)["summary"] == "Planning SO-DESC-1"

    response = await client.get("/api/agents/planning/messages", headers=auth_headers("manager"))
    assert response.status_code == 200, response.text
    assert response.json()["items"][0]["summary"] == "Planning SO-DESC-1"

    # Agent activity follows agent_map.view; store has no agent map.
    response = await client.get("/api/agents/monitoring/messages", headers=auth_headers("store"))
    assert response.status_code == 403

    response = await client.get(f"/api/orders/{order.id}/timeline", headers=auth_headers("manager"))
    assert "Planning SO-DESC-1" in [entry["title"] for entry in response.json()]


async def test_notifications_name_their_agent(db_session, client, auth_headers, users):
    db_session.add_all(
        [
            Notification(
                user_id=users["planner"].id, kind="machine_unavailable", title="CNC-77 is unavailable"
            ),
            Notification(user_id=users["planner"].id, kind="something_else", title="Other"),
        ]
    )
    await db_session.commit()
    response = await client.get("/api/notifications", headers=auth_headers("planner"))
    agents = {entry["title"]: entry["agent"] for entry in response.json()}
    assert agents["CNC-77 is unavailable"] == "maintenance"
    assert agents["Other"] is None
