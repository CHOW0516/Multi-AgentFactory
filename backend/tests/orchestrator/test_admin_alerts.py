"""Admins get every department's alerts unless they turn "All department alerts" off; purchase drafts alert once."""

from sqlalchemy import select

from app.core.permissions import alert_users
from app.models import Notification, User
from app.orchestrator.outbox import drain_events
from tests.orchestrator.test_workflow import answer, extraction, make_order, receive


async def kinds_for(session, user):
    return {row.kind for row in await session.scalars(select(Notification).where(Notification.user_id == user.id))}


async def test_admin_gets_field_check_alert_by_default(db_session, fake_broker, users):
    order = await make_order(db_session)
    await receive(order)
    await answer(fake_broker, "extract_document", extraction(order, ["due_date"]))
    assert "field_check" in await kinds_for(db_session, users["admin"])
    assert "field_check" in await kinds_for(db_session, users["sales"])
    await drain_events()
    live = [message for message in fake_broker.published_to("event.notification")]
    assert live  # the desktop gets a live pop-up event


async def test_admin_can_turn_department_alerts_off(db_session, users):
    admin = await db_session.get(User, users["admin"].id)
    assert admin in await alert_users(db_session, "orders.review")
    admin.preferences = {"all_alerts": False}
    await db_session.commit()
    recipients = await alert_users(db_session, "orders.review")
    assert admin not in recipients and any(user.role == "sales" for user in recipients)


async def test_purchase_drafts_alert_once(db_session, fake_broker, users):
    from app.orchestrator import workflow
    order = await make_order(db_session)
    run = workflow.WorkflowRun(order_id=order.id, state="MATERIALS_WAITING", attempts={})
    db_session.add(run)
    await db_session.commit()
    for _ in range(3):  # the step repeats while materials wait
        await workflow.apply_result(
            db_session, order, run, "create_purchase_requests",
            {"purchase_request_ids": ["00000000-0000-0000-0000-000000000001"]},
        )
        await db_session.commit()
    rows = list(await db_session.scalars(select(Notification).where(Notification.kind == "purchase_drafted")))
    store_rows = [row for row in rows if row.user_id == users["store"].id]
    assert len(store_rows) == 1 and store_rows[0].actionable and store_rows[0].link == "/materials?tab=shortages"
    assert any(row.user_id == users["admin"].id for row in rows)
