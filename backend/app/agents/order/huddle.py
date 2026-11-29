"""The order agent's side of a huddle: who the customer is and what the order is worth. Rules only."""

from sqlalchemy import func, select

from app.models import CLOSED_ORDER_STATES, Approval, Customer, Order, OrderLine


async def huddle_facts(session, order_ids) -> dict[str, list[str]]:
    facts = {}
    for order_id in order_ids:
        order = await session.get(Order, order_id)
        if order is None:
            continue
        lines = []
        customer = await session.get(Customer, order.customer_id) if order.customer_id else None
        if customer:
            open_orders = await session.scalar(
                select(func.count()).where(
                    Order.customer_id == customer.id, Order.status.not_in(CLOSED_ORDER_STATES)
                )
            )
            lines.append(f"customer {customer.name} ({open_orders} open orders)")
        target = order.promised_date or order.due_date
        if target:
            lines.append(f"{'promised' if order.promised_date else 'due'} {target:%d %b}")
        value = await session.scalar(
            select(func.sum(OrderLine.quantity * OrderLine.unit_price)).where(OrderLine.order_id == order_id)
        )
        if value:
            lines.append(f"order value {value:,.0f}")
        if order.priority and order.priority <= 2:
            lines.append(f"high priority ({order.priority})")
        moved = await session.scalar(
            select(func.count()).where(Approval.order_id == order_id, Approval.approval_type == "replan")
        )
        if moved and moved > 1:
            lines.append(f"already re-planned {moved - 1} time(s) before")
        facts[str(order_id)] = lines
    return facts
