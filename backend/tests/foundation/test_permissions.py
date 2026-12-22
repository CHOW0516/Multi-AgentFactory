"""Department permissions: admin parity, server enforcement, admin-only management, live changes."""

import importlib.util
import uuid
from pathlib import Path
from types import SimpleNamespace

from sqlalchemy import func, select

from app.api.ws import project_event
from app.core.permissions import ADMIN_ONLY, CAPABILITIES, DEFAULT_GRANTS
from app.models import AuditLog, DepartmentPermission, Notification
from app.orchestrator.outbox import OUTBOX, notify_once
from app.orchestrator.workflow import RETIRED_TASKS

MIGRATION = Path(__file__).parents[2] / "migrations" / "versions" / "0009_department_permissions.py"


def test_seed_is_frozen_copy_of_defaults_and_never_grants_admin_only():
    def load(path):
        spec = importlib.util.spec_from_file_location("migration", path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    seeded = {role: set(caps) for role, caps in load(MIGRATION).SEED.items()}
    for role, capability in load(MIGRATION.with_name("0020_order_fulfilment.py")).GRANTS:
        seeded[role].add(capability)
    assert seeded == {
        role: set(caps) for role, caps in DEFAULT_GRANTS.items()
    }
    for caps in DEFAULT_GRANTS.values():
        assert set(caps) <= set(CAPABILITIES)
        assert not set(caps) & ADMIN_ONLY
    assert "qc" not in DEFAULT_GRANTS


async def test_admin_passes_every_formerly_exact_role_guard(client, auth_headers):
    missing = uuid.uuid4()
    # Sales-only PO review: admin reaches the handler (404 for an unknown order), planner is refused.
    for role, expected in (("admin", 404), ("sales", 404), ("planner", 403), ("store", 403)):
        response = await client.post(f"/api/orders/{missing}/fields/confirm", headers=auth_headers(role))
        assert response.status_code == expected, (role, response.text)
    # Store-only inventory writes: an invalid body is a 422 once the guard lets the caller through.
    for role, expected in (("admin", 422), ("store", 422), ("sales", 403), ("manager", 403)):
        response = await client.post("/api/stock-movements", json={}, headers=auth_headers(role))
        assert response.status_code == expected, (role, response.text)
    # Sales can review email-send proposals; approval policy remains manager-only.
    for path in ("/api/action-proposals", "/api/approval-policy"):
        assert (await client.get(path, headers=auth_headers("admin"))).status_code == 200, path
        expected = 200 if path == "/api/action-proposals" else 403
        assert (await client.get(path, headers=auth_headers("sales"))).status_code == expected, path


async def test_reads_follow_department_access(client, auth_headers):
    assert (await client.get("/api/materials", headers=auth_headers("sales"))).status_code == 403
    assert (await client.get("/api/materials", headers=auth_headers("store"))).status_code == 200
    # Store keeps the order list and price-free order detail it reaches from material holds.
    assert (await client.get("/api/orders", headers=auth_headers("store"))).status_code == 200
    assert (await client.get(f"/api/orders/{uuid.uuid4()}", headers=auth_headers("store"))).status_code == 404
    assert (await client.get(f"/api/orders/{uuid.uuid4()}", headers=auth_headers("qc"))).status_code == 403
    assert (await client.get("/api/history", headers=auth_headers("planner"))).status_code == 403
    assert (await client.get("/api/history", headers=auth_headers("admin"))).status_code == 200
    # The retired QC department cannot use anything.
    assert (await client.get("/api/orders", headers=auth_headers("qc"))).status_code == 403
    assert (await client.post("/api/qc/records", json={}, headers=auth_headers("qc"))).status_code in (404, 405)


async def test_me_returns_capabilities(client, auth_headers):
    sales = (await client.get("/api/auth/me", headers=auth_headers("sales"))).json()
    assert set(sales["capabilities"]) == set(DEFAULT_GRANTS["sales"])
    admin = (await client.get("/api/auth/me", headers=auth_headers("admin"))).json()
    assert set(admin["capabilities"]) == set(CAPABILITIES)


async def test_admin_grant_applies_at_next_request_and_is_audited(client, auth_headers, db_session):
    assert (await client.get("/api/materials", headers=auth_headers("sales"))).status_code == 403
    granted = [*DEFAULT_GRANTS["sales"], "materials.view"]
    response = await client.put(
        "/api/admin/permissions/sales", json={"capabilities": granted}, headers=auth_headers("admin")
    )
    assert response.status_code == 200, response.text
    assert "materials.view" in response.json()["grants"]["sales"]
    assert (await client.get("/api/materials", headers=auth_headers("sales"))).status_code == 200

    audit = await db_session.scalar(select(AuditLog).where(AuditLog.action == "update_permissions"))
    assert audit.entity_id == "sales" and audit.after["added"] == ["materials.view"]
    event = await db_session.scalar(
        select(AuditLog).where(AuditLog.entity == OUTBOX, AuditLog.action == "event.permissions.changed")
    )
    assert event is not None

    # Saving the same set again changes nothing and writes no second audit entry.
    await client.put("/api/admin/permissions/sales", json={"capabilities": granted}, headers=auth_headers("admin"))
    count = await db_session.scalar(
        select(func.count()).select_from(AuditLog).where(AuditLog.action == "update_permissions")
    )
    assert count == 1


async def test_permission_management_is_admin_only_and_cannot_escalate(client, auth_headers, users, db_session):
    for role in ("manager", "sales", "planner", "store"):
        assert (await client.get("/api/admin/permissions", headers=auth_headers(role))).status_code == 403
        response = await client.put(
            f"/api/admin/permissions/{role}",
            json={"capabilities": list(CAPABILITIES)},
            headers=auth_headers(role),
        )
        assert response.status_code == 403
    for fixed in ADMIN_ONLY:
        response = await client.put(
            "/api/admin/permissions/manager", json={"capabilities": [fixed]}, headers=auth_headers("admin")
        )
        assert response.status_code == 422, fixed
    assert (
        await client.put("/api/admin/permissions/admin", json={"capabilities": []}, headers=auth_headers("admin"))
    ).status_code == 404
    rows = await db_session.scalars(select(DepartmentPermission.capability).where(DepartmentPermission.role == "manager"))
    assert set(rows) == set(DEFAULT_GRANTS["manager"])

    # Users cannot change their own role, and nobody can assign the retired QC department.
    admin = users["admin"]
    response = await client.patch(f"/api/users/{admin.id}", json={"role": "manager"}, headers=auth_headers("admin"))
    assert response.status_code == 422
    response = await client.patch(
        f"/api/users/{users['sales'].id}", json={"role": "qc"}, headers=auth_headers("admin")
    )
    assert response.status_code == 422
    response = await client.patch(
        f"/api/users/{users['sales'].id}", json={"role": "admin"}, headers=auth_headers("sales")
    )
    assert response.status_code == 403


def test_live_events_follow_capabilities():
    manager, store = uuid.uuid4(), uuid.uuid4()
    approval = {"payload": {"order_id": str(uuid.uuid4())}}
    assert project_event("event.approval.created", approval, store, "store") is None
    assert project_event("event.approval.created", approval, manager, "manager") is not None
    # A department granted approvals.view at runtime starts receiving them.
    assert project_event("event.approval.created", approval, store, "store", frozenset({"approvals.view"}))
    assert project_event("event.permissions.changed", {"payload": {"role": "sales"}}, store, "store")["type"] == (
        "permissions_changed"
    )


async def test_notify_once_deduplicates_repeated_delivery(db_session, users, fake_broker):
    for _ in range(3):
        await notify_once(
            db_session, [users["sales"]], "po_received", "PO 123 received", dedupe_key="po:acme:123", actionable=True
        )
    await db_session.commit()
    rows = list(await db_session.scalars(select(Notification).where(Notification.dedupe_key == "po:acme:123")))
    assert len(rows) == 1 and rows[0].actionable
    announced = await db_session.scalar(
        select(func.count()).select_from(AuditLog).where(AuditLog.entity == OUTBOX, AuditLog.action == "event.notification")
    )
    assert announced == 1
    # The staged event passes the event.notification contract when published.
    from app.orchestrator.outbox import drain_events

    await drain_events()
    published = fake_broker.published_to("event.notification")
    assert len(published) == 1


def test_runs_waiting_on_retired_qc_continue():
    def run_with(action):
        return SimpleNamespace(
            order_id=uuid.uuid4(),
            attempts={"task": {"agent": "quality", "action": action}, "selected_option": "opt-1"},
            pending_message_id=uuid.uuid4(),
            next_timeout_at=None,
        )

    plan = run_with("create_qc_plan")
    RETIRED_TASKS["create_qc_plan"](plan)
    assert plan.attempts["task"]["agent"] == "order"
    assert plan.attempts["task"]["action"] == "draft_customer_reply"
    assert plan.attempts["task"]["payload"]["plan_option_id"] == "opt-1"
    assert plan.pending_message_id is None

    verify = run_with("verify_completion")
    RETIRED_TASKS["verify_completion"](verify)
    assert verify.attempts["task"]["action"] == "close_order"


async def test_demo_wipe_keeps_department_permissions(db_session):
    from app.simulator.seed import wipe_all_tables

    await wipe_all_tables(db_session)
    await db_session.commit()
    count = await db_session.scalar(select(func.count()).select_from(DepartmentPermission))
    assert count == sum(len(caps) for caps in DEFAULT_GRANTS.values())


async def test_commercial_endpoints_also_need_prices(client, auth_headers):
    missing = uuid.uuid4()
    granted = [*DEFAULT_GRANTS["store"], "orders.view"]  # orders without prices
    await client.put("/api/admin/permissions/store", json={"capabilities": granted}, headers=auth_headers("admin"))
    for path in (f"/api/orders/{missing}/fields", f"/api/orders/{missing}/document", f"/api/orders/{missing}/plan-options"):
        assert (await client.get(path, headers=auth_headers("store"))).status_code == 403, path
        assert (await client.get(path, headers=auth_headers("sales"))).status_code != 403, path


def test_agent_message_copies_follow_capabilities():
    viewer = uuid.uuid4()
    copy = {"action": "event.approval.created", "payload": {"order_id": "x"}, "cost_usd": 0.5, "notes": "n"}
    assert project_event("event.agent_message", copy, viewer, "sales") is None
    chat_copy = {"action": "event.chat.thread_changed", "payload": {"owner_id": None}}
    assert project_event("event.agent_message", chat_copy, viewer, "manager") is None
    work = {"action": "check_and_hold", "payload": {"secret": 1}, "cost_usd": 0.5, "notes": "n", "message_id": "m"}
    redacted = project_event("event.agent_message", work, viewer, "sales")["data"]  # no agent map
    assert redacted["payload"] == {} and redacted["cost_usd"] == 0 and redacted["notes"] is None
    full = project_event("event.agent_message", work, viewer, "manager")["data"]
    assert full["payload"] == {"secret": 1}
