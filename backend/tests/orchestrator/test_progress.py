"""Contract fixtures and bounded-query progress projection."""

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy import event

from app.core.db import get_engine
from app.models import WorkflowRun
from app.orchestrator.progress import order_progress, summarize
from app.schemas.api import OrderProgress, StageSummary

from .test_workflow import make_order

FIXTURES = Path(__file__).parent / "fixtures" / "order_progress"


@pytest.mark.parametrize("path", sorted(FIXTURES.glob("*.json")), ids=lambda path: path.stem)
def test_fixture_shape(path):
    data = json.loads(path.read_text())
    output = OrderProgress.model_validate(data["progress"]).model_dump(mode="json")
    assert output.keys() == data["progress"].keys() | {"design_matches", "design_selection"}
    for actual, expected in zip(output["stages"], data["progress"]["stages"], strict=True):
        assert actual.keys() == expected.keys()
    assert StageSummary.model_validate(data["stage"]).model_dump().keys() == data["stage"].keys()


async def test_projection_queries_are_bounded(db_session):
    orders = []
    counts = []
    for total in (1, 25):
        for _ in range(total - len(orders)):
            order = await make_order(db_session, status="RECHECKING")
            run = WorkflowRun(
                order_id=order.id,
                state="RECHECKING",
                attempts={"task": {"agent": "planning", "action": "lock_plan", "attempt": 1}},
                next_timeout_at=datetime.now(UTC) + timedelta(minutes=2),
            )
            db_session.add(run)
            orders.append(order)
        await db_session.commit()
        seen = []

        def record(*args, seen=seen):
            seen.append(args[2])

        event.listen(get_engine().sync_engine, "before_cursor_execute", record)
        try:
            result = await order_progress(db_session, orders)
        finally:
            event.remove(get_engine().sync_engine, "before_cursor_execute", record)
        counts.append(len(seen))
        assert len(result) == total
        for progress in result.values():
            assert progress.current_stage == "schedule"
            assert progress.task.action == "lock_plan"
            assert next(stage for stage in progress.stages if stage.key == "simulation").state == "not_required"
            assert summarize(progress).state == "active"
    assert counts[0] == counts[1] and max(counts) <= 20, counts


@pytest.mark.parametrize(
    "role,decide,cancel",
    [
        ("admin", True, True),
        ("manager", True, True),
        ("planner", False, False),
        ("sales", False, True),
        ("store", False, False),
    ],
)
async def test_actions_use_current_grants(db_session, users, role, decide, cancel):
    from datetime import date

    from app.models import Approval, PlanOption

    order = await make_order(db_session, status="WAITING_APPROVAL")
    option = PlanOption(
        order_id=order.id, option_type="delay", finish_date=date(2027, 1, 6), is_recommended=True
    )
    row = Approval(order_id=order.id, approver_id=users["manager"].id)
    db_session.add_all([option, row])
    await db_session.flush()
    db_session.add(
        WorkflowRun(
            order_id=order.id,
            state=order.status,
            attempts={"task": None, "approval_id": str(row.id), "option_ids": [str(option.id)]},
        )
    )
    await db_session.commit()
    output = (await order_progress(db_session, [order], users[role]))[order.id]
    codes = {action.code for action in output.actions}
    assert ("approve_plan" in codes) == decide
    assert ("replan" in codes) == decide
    assert ("cancel" in codes) == cancel
    assert "retry" not in codes
    row.escalated_at = datetime.now(UTC)
    users["manager"].backup_approver_id = users["planner"].id
    await db_session.commit()
    if role == "planner":
        output = (await order_progress(db_session, [order], users[role]))[order.id]
        assert "approve_plan" in {action.code for action in output.actions}


async def test_order_api_progress_list_stage_and_timeline(client, auth_headers, db_session):
    from app.models import AuditLog

    order = await make_order(db_session, status="NEEDS_FIELD_CHECK")
    db_session.add(
        AuditLog(
            agent="orchestrator",
            action="state_changed",
            entity="order",
            entity_id=str(order.id),
            before={"state": "RECEIVED"},
            after={"state": "NEEDS_FIELD_CHECK"},
        )
    )
    await db_session.commit()
    detail = await client.get(f"/api/orders/{order.id}", headers=auth_headers("sales"))
    assert detail.status_code == 200, detail.text
    assert detail.json()["progress"]["current_stage"] == "po_review"
    assert "review_fields" in {action["code"] for action in detail.json()["progress"]["actions"]}
    page = await client.get("/api/orders", headers=auth_headers("sales"))
    assert page.status_code == 200, page.text
    assert page.json()["items"][0]["stage"]["state"] == "waiting"
    entries = await client.get(f"/api/orders/{order.id}/timeline", headers=auth_headers("sales"))
    assert entries.status_code == 200 and entries.json()[0]["stage"] == "po_review"


@pytest.mark.parametrize("path", sorted(FIXTURES.glob("*.json")), ids=lambda path: path.stem)
async def test_produced_progress_matches_fixture_scenario_and_shape(path, db_session, users):
    from datetime import date
    from decimal import Decimal
    from uuid import UUID

    from app.models import Approval, AuditLog, Order, PlanOption, ScheduleSlot
    from app.orchestrator.progress import OrderFacts, actions_for, project
    from app.schemas.api import MaterialNeed, MaterialStatusOut

    source = json.loads(path.read_text())
    expected = source["progress"]
    now = datetime(2026, 12, 2, 5, 13, 40, tzinfo=UTC)
    state = {
        "cancelled_no_history": "CANCELLED",
        "completed": "COMPLETED",
        "in_production": "IN_PRODUCTION",
        "plan_review_waiting": "WAITING_APPROVAL",
        "rechecking_background": "RECHECKING",
        "stock_restored_no_options": "WAITING_APPROVAL",
        "worker_timeout": "FAILED",
    }[path.stem]
    order = Order(
        id=UUID(source["order_id"]), order_number="SO-CONTRACT", status=state, created_at=now, updated_at=now
    )
    fact = OrderFacts(
        order,
        MaterialStatusOut(material_ready_date=now.date(), hold_expires_at=None, needs=[], data_warnings=[]),
    )
    meta = {"task": None}
    fact.run = WorkflowRun(order_id=order.id, state=state, attempts=meta, updated_at=now)
    if expected["history_available"]:
        fact.audits = [
            AuditLog(
                action="state_changed",
                agent="orchestrator",
                created_at=now,
                before={"state": "VERIFIED"},
                after={"state": state},
            )
        ]
    if expected["task"]:
        meta["task"] = {"agent": "planning", "action": "lock_plan", "attempt": 1}
        meta["selected_option"] = str(UUID(int=3))
        fact.run.next_timeout_at = now + timedelta(minutes=2)
    if state == "WAITING_APPROVAL":
        fact.approval = Approval(id=UUID(int=2), order_id=order.id, status="waiting")
        meta["approval_id"] = str(fact.approval.id)
        if path.stem == "plan_review_waiting":
            fact.options = [
                PlanOption(
                    id=UUID(int=10 + index),
                    order_id=order.id,
                    option_type="delay",
                    status="proposed",
                    finish_date=date(2026, 12, 18),
                    is_recommended=index == 0,
                )
                for index in range(3)
            ]
    if path.stem == "stock_restored_no_options":
        material_id = UUID(int=4)
        fact.material.needs = [
            MaterialNeed(
                material_id=material_id,
                material_code="AL-01",
                material_name="Aluminium",
                unit="kg",
                needed=Decimal(2),
                available=Decimal(2),
                held=Decimal(2),
                short=Decimal(0),
                arrives=None,
                last_counted_at=now,
            )
        ]
        fact.check = {"shortages": [{"material_id": str(material_id), "short_qty": "2", "arrives": None}]}
        fact.checked_at = now - timedelta(hours=1)
        fact.changes = {material_id: now}
    if state == "FAILED":
        meta.update(
            failed_task={"agent": "material", "action": "recheck_holds", "attempt": 3},
            failed_from="RECHECKING",
        )
        fact.run.last_error = "recheck_holds timed out"
    if state == "IN_PRODUCTION":
        fact.slots = [(ScheduleSlot(routing_step=1, quantity=1200, status="locked"), 640)]
    progress = project(fact, now)
    progress.actions = await actions_for(db_session, fact, users["manager"], progress)
    actual = progress.model_dump(mode="json")
    assert actual.keys() == expected.keys() | {"design_matches", "design_selection"}
    assert actual["current_stage"] == expected["current_stage"] and actual["outcome"] == expected["outcome"]
    assert actual["history_available"] == expected["history_available"]
    assert actual["consistent"] == expected["consistent"]
    assert [item["key"] for item in actual["stages"]] == [item["key"] for item in expected["stages"]]
    for item in actual["stages"]:
        assert item.keys() == expected["stages"][0].keys()
    if actual["current_stage"]:
        key = actual["current_stage"]
        assert (
            next(item for item in actual["stages"] if item["key"] == key)["state"]
            == next(item for item in expected["stages"] if item["key"] == key)["state"]
        )
    assert {item["code"] for item in expected["blockers"]} <= {item["code"] for item in actual["blockers"]}
    for item in actual["blockers"]:
        assert set(item) == {"code", "stage", "message", "owner", "evidence"}
    for item in actual["actions"]:
        assert set(item) == {
            "code",
            "stage",
            "label",
            "method",
            "path",
            "link",
            "body",
            "needs_reason",
            "approval_id",
        }
    if actual["task"]:
        assert actual["task"].keys() == expected["task"].keys()
    assert summarize(progress).model_dump().keys() == source["stage"].keys()
    if path.stem == "stock_restored_no_options":
        assert "approve_plan" not in {item["code"] for item in actual["actions"]}


@pytest.mark.parametrize(
    "state,action,stage,outcome",
    [
        ("RECEIVED", "extract_document", "po_review", None),
        ("EXTRACTED", None, "po_review", None),
        ("SENDER_REVIEW", None, "po_review", None),
        ("NEEDS_FIELD_CHECK", None, "po_review", None),
        ("DESIGNING", None, "designing", None),
        ("VERIFIED", "check_and_hold", "materials", None),
        ("VERIFIED", "confirm_holds", "materials", None),
        ("MATERIALS_WAITING", "create_purchase_requests", "materials", None),
        ("MATERIAL_CHECKED", "plan_order", "schedule", None),
        ("PLANNED", None, "schedule", None),
        ("RECHECKING", "recheck_holds", "schedule", None),
        ("RECHECKING", "confirm_holds", "schedule", None),
        ("RECHECKING", "create_purchase_requests", "schedule", None),
        ("RECHECKING", "recheck_plan", "schedule", None),
        ("REPLAN_NEEDED", "release_plan", "schedule", None),
        ("REPLAN_NEEDED", "check_and_hold", "schedule", None),
        ("SCHEDULE_BLOCKED", None, "schedule", None),
        ("WAITING_CUSTOMER", None, "schedule", None),
        ("CONFIRMED", "draft_customer_reply", "schedule", None),
        ("REPLY_DRAFTED", None, "schedule", None),
        ("CUSTOMER_REPLIED", None, "production", None),
        ("IN_PRODUCTION", None, "production", None),
        ("COMPLETED", None, None, "completed"),
        ("CANCELLED", None, None, "cancelled"),
        ("REJECTED", None, None, "rejected"),
        ("DECLINED", None, None, "declined"),
    ],
)
def test_stage_mapping_normal_revisits_customer_and_terminal(state, action, stage, outcome):
    from uuid import uuid4

    from app.models import Order
    from app.orchestrator.progress import OrderFacts, project
    from app.schemas.api import MaterialStatusOut

    now = datetime.now(UTC)
    order = Order(id=uuid4(), order_number="SO-MAPPING", status=state, created_at=now, updated_at=now)
    fact = OrderFacts(
        order, MaterialStatusOut(material_ready_date=None, hold_expires_at=None, needs=[], data_warnings=[])
    )
    if action:
        fact.run = WorkflowRun(
            state=state,
            attempts={
                "task": {
                    "action": action,
                    "agent": "material" if stage == "materials" else "planning",
                    "attempt": 1,
                }
            },
            next_timeout_at=now + timedelta(minutes=1),
        )
    progress = project(fact, now)
    assert progress.current_stage == stage and progress.outcome == outcome
    assert next(stage for stage in progress.stages if stage.key == "simulation").state == "not_required"
    assert not progress.history_available


async def test_real_count_window_and_history_revisits(db_session):
    from app.models import AuditLog, Machine, MachineEvent, ScheduleSlot

    order = await make_order(db_session, status="IN_PRODUCTION")
    other = await make_order(db_session, status="CONFIRMED")
    now = datetime.now(UTC)
    machine = Machine(code="COUNT-WINDOW", name="Mill", machine_type="milling", status="running")
    db_session.add(machine)
    await db_session.flush()
    start = now - timedelta(hours=2)
    boundary = now - timedelta(hours=1)
    db_session.add_all(
        [
            ScheduleSlot(
                order_id=order.id,
                machine_id=machine.id,
                routing_step=1,
                quantity=10,
                start_at=start,
                end_at=boundary,
                status="locked",
            ),
            ScheduleSlot(
                order_id=other.id,
                machine_id=machine.id,
                routing_step=1,
                quantity=10,
                start_at=boundary,
                end_at=now,
                status="locked",
            ),
        ]
    )
    for count, at in [
        ("99", start - timedelta(seconds=1)),
        ("3", start + timedelta(minutes=1)),
        ("7", start + timedelta(minutes=5)),
        ("100", boundary + timedelta(seconds=1)),
    ]:
        db_session.add(
            MachineEvent(
                machine_id=machine.id, order_id=order.id, event_type="count", value=count, happened_at=at
            )
        )
    sequence = [
        "RECEIVED",
        "VERIFIED",
        "MATERIAL_CHECKED",
        "WAITING_APPROVAL",
        "RECHECKING",
        "REPLAN_NEEDED",
        "MATERIAL_CHECKED",
        "WAITING_APPROVAL",
        "IN_PRODUCTION",
    ]
    for index, (before, after) in enumerate(zip(sequence, sequence[1:], strict=False)):
        db_session.add(
            AuditLog(
                agent="orchestrator",
                action="state_changed",
                entity="order",
                entity_id=str(order.id),
                before={"state": before},
                after={"state": after},
                created_at=start + timedelta(seconds=index),
            )
        )
    await db_session.commit()
    progress = (await order_progress(db_session, [order]))[order.id]
    stages = {stage.key: stage for stage in progress.stages}
    assert stages["production"].state == "active" and "7 / 10" in stages["production"].summary
    assert stages["materials"].visits == 1 and stages["schedule"].visits == 1 and progress.history_available
    # Machine state/connectivity is not queried as production evidence.
    other_progress = (await order_progress(db_session, [other]))[other.id]
    assert next(stage for stage in other_progress.stages if stage.key == "production").state == "pending"


async def test_overdue_and_inconsistent_runs_are_explicit(db_session, client, auth_headers):
    now = datetime.now(UTC)
    order = await make_order(db_session, status="RECHECKING")
    run = WorkflowRun(
        order_id=order.id,
        state="RECHECKING",
        attempts={"task": {"agent": "material", "action": "recheck_holds", "attempt": 2}},
        next_timeout_at=now - timedelta(seconds=1),
    )
    db_session.add(run)
    await db_session.commit()
    response = await client.get(f"/api/orders/{order.id}", headers=auth_headers("manager"))
    progress = response.json()["progress"]
    assert progress["task"]["overdue"] and progress["task"]["attempt"] == 2
    assert "worker_timeout" in {block["code"] for block in progress["blockers"]}
    run.state = "CONFIRMED"
    await db_session.commit()
    response = await client.get(f"/api/orders/{order.id}", headers=auth_headers("manager"))
    assert not response.json()["progress"]["consistent"]
    assert "workflow_inconsistent" in {block["code"] for block in response.json()["progress"]["blockers"]}
    run.state = "RECHECKING"
    run.attempts = {"task": None}
    run.pending_message_id = run.next_timeout_at = None
    await db_session.commit()
    response = await client.get(f"/api/orders/{order.id}", headers=auth_headers("manager"))
    assert not response.json()["progress"]["consistent"]
    assert "retry" not in {action["code"] for action in response.json()["progress"]["actions"]}


def test_openapi_requires_non_null_stage_summary():
    from app.main import app

    schema = app.openapi()["components"]["schemas"]["OrderSummary"]
    assert "stage" in schema["required"]
    assert schema["properties"]["stage"] == {"$ref": "#/components/schemas/StageSummary"}


def test_list_summary_shows_current_stage_blocker_once():
    def load(name):
        return OrderProgress.model_validate(json.loads((FIXTURES / f"{name}.json").read_text())["progress"])

    restored = summarize(load("stock_restored_no_options"))
    assert restored.blocker == "Stock was restored after this plan was made. Re-plan to use it."
    waiting = load("plan_review_waiting")
    next(stage for stage in waiting.stages if stage.key == "schedule").summary = waiting.blockers[0].message
    assert summarize(waiting).blocker is None
    assert summarize(load("completed")).label == "Completed"
