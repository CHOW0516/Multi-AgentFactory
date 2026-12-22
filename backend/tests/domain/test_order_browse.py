from sqlalchemy import text

from app.models import Order


async def test_ten_thousand_orders_stay_stable_during_intake(client, db_session, auth_headers):
    await db_session.execute(text("""
        INSERT INTO orders(id, order_number, status, priority, created_at, updated_at)
        SELECT gen_random_uuid(), 'SO-BENCH-' || n, 'RECEIVED', 5,
               now() - n * interval '1 second', now()
        FROM generate_series(1, 10000) AS n
    """))
    await db_session.commit()
    sales = auth_headers("sales")
    first = await client.get("/api/orders?page_size=200", headers=sales)
    assert first.status_code == 200, first.text
    data = first.json()
    assert data["total"] == 10000 and len(data["items"]) == 200
    db_session.add(Order(order_number="SO-NEW"))
    await db_session.commit()
    anchor = data["items"][0]["id"]
    second = await client.get(f"/api/orders?page_size=200&page=2&through_id={anchor}", headers=sales)
    assert second.json()["total"] == 10000
    assert second.json()["items"][0]["order_number"] == "SO-BENCH-201"
    oldest = await client.get("/api/orders?search=bench-10000", headers=sales)
    assert oldest.json()["total"] == 1
    assert oldest.json()["items"][0]["order_number"] == "SO-BENCH-10000"
