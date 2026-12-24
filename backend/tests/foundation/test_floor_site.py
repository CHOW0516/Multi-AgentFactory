import asyncio
import json
import logging
import math
import time
from pathlib import Path

import httpx
import pytest
from sqlalchemy import func, select, text

from app import floor_map
from app.core.db import get_engine
from app.models import AuditLog, FloorSite
from app.schemas.floor import AreaBuilding, SiteArea, SiteChoice
from tests.conftest import run_alembic

REAL = json.loads((Path(__file__).parent / "fixtures" / "overpass_shah_alam.json").read_text())
LAT, LON = 3.0555, 101.532
POINT = {"latitude": LAT, "longitude": LON}


@pytest.fixture(autouse=True)
def map_service(monkeypatch):
    """Answers in place of the network. `answer` is JSON, a Response or a function; `requests` keeps what was sent."""

    class Service:
        answer = REAL
        requests: list[httpx.Request] = []

    service = Service()
    service.requests = []

    async def handle(request):
        service.requests.append(request)
        answer = service.answer
        if callable(answer):
            answer = await answer(request)
        return answer if isinstance(answer, httpx.Response) else httpx.Response(200, json=answer)

    monkeypatch.setattr(floor_map, "_client", lambda: httpx.AsyncClient(transport=httpx.MockTransport(handle)))
    monkeypatch.setattr(floor_map, "_next_request", 0.0)
    monkeypatch.setattr(floor_map, "PAUSES", (0, 0))
    floor_map._cache.clear()
    yield service
    floor_map._cache.clear()


def shape(*metres, closed=True):
    points = [*metres, metres[0]] if closed else metres
    return [{"lat": LAT - z / 110576, "lon": LON + x / 111163} for x, z in points]


def way(number, geometry, **tags):
    return {"type": "way", "id": number, "tags": tags, "geometry": geometry}


def square(x, z, half=10):
    return shape((x - half, z - half), (x + half, z - half), (x + half, z + half), (x - half, z + half))


def area_of(*elements):
    return floor_map.build_area(LAT, LON, list(elements))


def choice(building, **changes):
    return POINT | {"label": "Our factory", "building_id": building["id"], "rect": building["rect"], "front": 0} | changes


async def get_area(client, headers):
    response = await client.post("/api/floor/site/area", json=POINT, headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


async def test_only_admin_may_change_or_search(client, auth_headers, map_service):
    body = choice({"id": "w1", "rect": {"x": 0, "z": 0, "width": 20, "depth": 10, "angle": 0}})
    calls = [("POST", "/search", {"query": "Shah Alam"}), ("POST", "/area", POINT), ("PUT", "", body), ("DELETE", "", None)]
    for method, path, json_body in calls:
        assert (await client.request(method, f"/api/floor/site{path}", json=json_body)).status_code == 401
        for role in ("manager", "planner", "sales", "store"):
            response = await client.request(method, f"/api/floor/site{path}", json=json_body, headers=auth_headers(role))
            assert response.status_code == 403
    for role in ("manager", "planner", "sales", "store", "admin"):
        response = await client.get("/api/floor/site", headers=auth_headers(role))
        assert (response.status_code, response.json()) == (200, None)
    assert (await client.get("/api/floor/site", headers=auth_headers("qc"))).status_code == 403
    assert map_service.requests == []


async def test_save_read_replace_and_delete(client, auth_headers, map_service):
    admin = auth_headers("admin")
    area = await get_area(client, admin)
    building = next(b for b in area["buildings"]
                    if math.hypot(b["rect"]["x"], b["rect"]["z"]) < 300 and b["rect"]["depth"] > 8)
    saved = await client.put("/api/floor/site", json=choice(building), headers=admin)
    assert saved.status_code == 200, saved.text
    site = saved.json()
    assert len(map_service.requests) == 1  # the area was remembered
    assert set(site) == {"version", "label", "latitude", "longitude", "building", "buildings", "roads", "grounds"}
    assert set(site["buildings"][0]) == {"outline", "levels", "height", "kind"}
    assert len(site["buildings"]) < len(area["buildings"])
    assert len(site["roads"]) == len(area["roads"]) and len(site["grounds"]) == len(area["grounds"])
    assert (await client.get("/api/floor/site", headers=auth_headers("store"))).json() == site

    again = (await client.put("/api/floor/site", json=choice(building, front=1), headers=admin)).json()
    assert again["version"] != site["version"]
    assert again["building"] == {"width": site["building"]["depth"], "depth": site["building"]["width"]}

    for _ in range(2):  # deleting nothing is fine too
        assert (await client.delete("/api/floor/site", headers=admin)).status_code == 204
    assert (await client.get("/api/floor/site", headers=admin)).json() is None


async def test_audit_keeps_the_choice_but_not_the_shapes(client, auth_headers, db_session):
    admin = auth_headers("admin")
    building = next(b for b in (await get_area(client, admin))["buildings"] if b["rect"]["depth"] > 8
                    and math.hypot(b["rect"]["x"], b["rect"]["z"]) < 300)
    results = await asyncio.gather(*(client.put("/api/floor/site", json=choice(building), headers=admin) for _ in range(2)))
    assert [response.status_code for response in results] == [200, 200]
    await client.delete("/api/floor/site", headers=admin)
    logs = (await db_session.scalars(select(AuditLog).where(AuditLog.entity == "floor_site").order_by(AuditLog.id))).all()
    assert sorted(log.action for log in logs) == ["delete_floor_site", "save_floor_site", "save_floor_site"]
    for log in logs:
        assert "buildings" not in json.dumps([log.before, log.after])
        assert (log.after or log.before)["building_id"] == building["id"]
    assert await db_session.scalar(select(func.count()).select_from(FloorSite)) == 0


async def test_choice_is_checked(client, auth_headers, map_service):
    admin = auth_headers("admin")
    rect = {"x": 0, "z": 0, "width": 40, "depth": 20, "angle": 0}
    good = choice({"id": None, "rect": rect})
    wrong = [good | {"rect": rect | change} for change in
             ({"width": 7}, {"depth": 601}, {"x": 250, "z": 250}, {"x": 301}, {"angle": 1e9}, {"angle": "NaN"}, {"extra": 1})]
    wrong += [good | change for change in ({"front": 4}, {"label": "x" * 201}, {"latitude": 86}, {"longitude": "Infinity"},
                                           {"buildings": []})]
    for body in wrong:
        assert (await client.put("/api/floor/site", json=body, headers=admin)).status_code == 422, body
    assert map_service.requests == []
    missing = await client.put("/api/floor/site", json=good | {"building_id": "w404"}, headers=admin)
    assert missing.status_code == 422 and "Choose it again" in missing.text
    assert (await client.get("/api/floor/site", headers=admin)).json() is None
    assert (await client.put("/api/floor/site", json=good, headers=admin)).status_code == 200


async def test_no_database_connection_is_held_while_the_map_answers(client, auth_headers, map_service, db_session):
    admin = auth_headers("admin")
    await db_session.commit()  # the users fixture shares this session
    assert get_engine().pool.checkedout() == 0
    held = []

    async def answer(request):
        held.append(get_engine().pool.checkedout())
        return REAL

    map_service.answer = answer
    rect = {"x": 0, "z": 0, "width": 40, "depth": 20, "angle": 0}
    saved = await client.put("/api/floor/site", json=choice({"id": None, "rect": rect}), headers=admin)
    assert saved.status_code == 200
    assert held == [0]


async def test_search(client, auth_headers, map_service, caplog):
    admin = auth_headers("admin")

    async def search(query):
        return await client.post("/api/floor/site/search", json={"query": query}, headers=admin)

    for query in ("3.0555, 101.532", " 3.0555 101.532 ", "3.0555;101.532"):
        assert (await search(query)).json() == [{"label": query.strip(), "latitude": 3.0555, "longitude": 101.532}]
    for query in ("95, 10", "10, 181", "x", "x" * 201):
        assert (await search(query)).status_code == 422
    assert map_service.requests == []
    map_service.answer = [
        {"display_name": "S" * 500, "lat": "3.05", "lon": "101.5"},
        {"display_name": "bad", "lat": "nan", "lon": "1"}, {"display_name": "no place"}, "text", None,
        *[{"display_name": "more", "lat": "1", "lon": "1"}] * 20,
    ]
    with caplog.at_level(logging.INFO):
        first = await search("Secret Road")
        assert (await search("secret road")).json() == first.json()
    assert first.json() == [{"label": "S" * 200, "latitude": 3.05, "longitude": 101.5},
                            {"label": "more", "latitude": 1, "longitude": 1}]
    assert len(map_service.requests) == 1
    assert dict(map_service.requests[0].url.params) == {"q": "Secret Road", "format": "jsonv2", "limit": "6"}
    assert "nominatim" not in caplog.text and "ecret" not in caplog.text


@pytest.mark.parametrize(("answer", "status"), [
    (httpx.Response(429, text="slow down"), 503),
    (httpx.Response(302, headers={"location": "http://169.254.169.254/"}), 503),
    (httpx.Response(200, text="<html>busy</html>"), 502),
    (httpx.Response(200, text="[" * 200_000), 502),
    ([], 502),
    ({"elements": "none"}, 502),
    ({"elements": [], "remark": "runtime error: Query timed out"}, 503),
])
async def test_bad_answers_become_a_clear_message(client, auth_headers, map_service, answer, status):
    map_service.answer = answer
    response = await client.post("/api/floor/site/area", json=POINT, headers=auth_headers("admin"))
    assert response.status_code == status
    assert response.json()["detail"].startswith("The map service ")
    busy = isinstance(answer, httpx.Response) and answer.status_code == 429
    assert len(map_service.requests) == (3 if busy else 1)  # a redirect is not followed
    assert not floor_map._cache


async def test_a_busy_map_service_is_asked_again(client, auth_headers, map_service, caplog):
    answers = [httpx.Response(502, text="at capacity"), httpx.ConnectError("no route to 3.0555"), REAL]

    async def busy_then_ready(request):
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    map_service.answer = busy_then_ready
    response = await client.post("/api/floor/site/area", json=POINT, headers=auth_headers("admin"))
    assert response.status_code == 200 and response.json()["buildings"]
    assert len({request.url.host for request in map_service.requests}) == 3  # each time another server
    assert "overpass-api.de failed: 502" in caplog.text and "3.0555" not in caplog.text


async def test_the_screen_may_bring_the_answer_of_the_map_service(client, auth_headers, map_service):
    map_service.answer = httpx.Response(403)  # the server itself is turned away
    admin = auth_headers("admin")
    asked = await client.post("/api/floor/site/question", json=POINT, headers=admin)
    assert all(url.startswith("https://") for url in asked.json()["urls"]) and "around:450,3.055500,101.532000" in asked.json()["query"]
    assert (await client.post("/api/floor/site/question", json=POINT, headers=auth_headers("planner"))).status_code == 403
    for bad, status in (({"elements": "none"}, 502), ({"elements": [], "remark": "runtime error"}, 503), ([], 422)):
        response = await client.post("/api/floor/site/area", json=POINT | {"answer": bad}, headers=admin)
        assert response.status_code == status
    loaded = await client.post("/api/floor/site/area", json=POINT | {"answer": REAL}, headers=admin)
    assert loaded.status_code == 200
    first = loaded.json()["buildings"][0]
    saved = await client.put("/api/floor/site", json=choice(first), headers=admin)
    assert saved.status_code == 200 and map_service.requests == []


async def test_the_screen_may_bring_the_answer_of_the_search(client, auth_headers, map_service):
    map_service.answer = httpx.Response(403)  # the server itself is turned away
    admin = auth_headers("admin")

    async def post(path, body, headers=admin):
        return await client.post(f"/api/floor/site/search{path}", json=body, headers=headers)

    asked = httpx.URL((await post("/question", {"query": "A & B Road"})).json()["url"])
    assert asked.scheme == "https" and dict(asked.params) == {"q": "A & B Road", "format": "jsonv2", "limit": "6"}
    assert (await post("/question", {"query": "3.0555, 101.532"})).json() == {"url": None}
    assert (await post("/question", {"query": "Road"}, auth_headers("planner"))).status_code == 403
    found = [{"display_name": "A & B", "lat": "3.05", "lon": "101.5"}, {"lat": "nan", "lon": "1"}, "text"]
    answer = await post("", {"query": "A & B Road", "answer": found})
    assert answer.json() == [{"label": "A & B", "latitude": 3.05, "longitude": 101.5}]
    assert (await post("", {"query": "Nowhere", "answer": []})).json() == []
    assert (await post("", {"query": "Road", "answer": {}})).status_code == 422
    assert map_service.requests == []


async def test_slow_broken_and_oversized_answers(client, auth_headers, map_service, monkeypatch):
    admin = auth_headers("admin")
    real_ask = floor_map._ask
    monkeypatch.setattr(floor_map, "_ask", lambda seconds, *args, **more: real_ask(0.05, *args, **more))

    async def slow(request):
        await asyncio.sleep(5)

    async def broken(request):
        raise httpx.ConnectError("no route to 3.0555")

    for answer in (slow, broken):
        map_service.answer = answer
        monkeypatch.setattr(floor_map, "_next_request", 0.0)
        response = await client.post("/api/floor/site/area", json=POINT, headers=admin)
        assert (response.status_code, response.json()["detail"]) == (503, floor_map.NO_ANSWER)

    sent = 0

    async def endless():
        nonlocal sent
        while True:
            sent += 1000
            yield b" " * 1000

    async def oversized(request):
        return httpx.Response(200, content=endless())

    map_service.answer = oversized
    monkeypatch.setattr(floor_map, "MAX_BYTES", 10_000)
    monkeypatch.setattr(floor_map, "_next_request", 0.0)
    response = await client.post("/api/floor/site/area", json=POINT, headers=admin)
    assert response.status_code == 502 and "too much" in response.text
    assert sent <= 12_000


async def test_one_request_per_second_and_a_small_memory(map_service):
    map_service.answer = []
    started = time.monotonic()
    await asyncio.gather(floor_map.search_places("one"), floor_map.search_places("two"))
    assert time.monotonic() - started >= 0.95
    for number in range(100):
        floor_map._remember(("search", number), [])
    assert len(floor_map._cache) == floor_map.CACHE_SIZE


def test_real_answer_is_complete_and_inside_the_radius():
    area = floor_map.build_area(LAT, LON, REAL["elements"])
    assert len(area.buildings) > 50 and len(area.roads) > 30 and len(area.grounds) > 5
    assert {b.kind for b in area.buildings} >= {"house", "industrial", "other"}
    assert {r.kind for r in area.roads} == {"street", "path", "rail"}
    for x, z in [p for r in area.roads for p in r.line] + [p for g in area.grounds for p in g.outline]:
        assert math.hypot(x, z) <= area.radius * 1.01
    for building in area.buildings:
        rect = building.rect
        assert rect.width >= rect.depth and 0 <= rect.angle < 180
        cos, sin = math.cos(math.radians(rect.angle)), math.sin(math.radians(rect.angle))
        for x, z in building.outline:
            assert abs((x - rect.x) * cos + (z - rect.z) * sin) <= rect.width / 2 + 0.3
            assert abs((z - rect.z) * cos - (x - rect.x) * sin) <= rect.depth / 2 + 0.3


def test_projection_and_rectangle_angle():
    assert floor_map.to_metres(LAT, LON, [{"lat": LAT - 0.001, "lon": LON + 0.001}])[0] == pytest.approx((111.2, 110.6), abs=0.1)
    assert floor_map.to_metres(0, 179.9995, [{"lat": 0, "lon": -179.9995}])[0] == pytest.approx((111.3, 0), abs=0.1)
    for angle in (0, 30, 90, 135, 179):
        cos, sin = math.cos(math.radians(angle)), math.sin(math.radians(angle))  # clockwise from east, z is south
        corners = [(5 + u * cos - v * sin, 7 + u * sin + v * cos) for u, v in ((-20, -5), (20, -5), (20, 5), (-20, 5))]
        rect = floor_map.smallest_rect(corners)
        assert (rect.x, rect.z, rect.width, rect.depth) == pytest.approx((5, 7, 40, 10), abs=0.11)
        assert rect.angle == pytest.approx(angle, abs=0.1)


def place(angle, front, *corners):
    """Where the hall puts these map points when its rectangle (40 x 10, middle at 100, 50) has this angle."""
    rect = {"x": 100, "z": 50, "width": 40, "depth": 10, "angle": angle}
    marker = AreaBuilding(id="w2", outline=corners, levels=None, height=None, kind="other",
                          rect={"x": 0, "z": 0, "width": 10, "depth": 10, "angle": 0})
    hall = AreaBuilding(id="w1", outline=corners, levels=None, height=None, kind="other", rect=rect)
    area = SiteArea(**POINT, radius=450, buildings=[hall, marker], roads=[], grounds=[])
    shapes = floor_map.place_hall(area, SiteChoice(**choice({"id": None, "rect": rect}, front=front)))
    assert len(shapes.buildings) == 1  # the building standing in the rectangle is gone
    return (shapes.building.width, shapes.building.depth), [tuple(point) for point in shapes.buildings[0].outline]


def test_known_corners_land_where_expected_without_mirroring():
    east, south = (110, 50), (100, 60)  # ten metres from the middle of the hall
    assert place(0, 0, east, south) == ((40, 10), [(10, 0), (0, 10)])
    # One quarter turn clockwise: the west side is the front, so south lies along +x and east behind.
    assert place(0, 1, east, south) == ((10, 40), [(0, -10), (10, 0)])
    assert place(0, 2, east, south) == ((40, 10), [(-10, 0), (0, -10)])
    assert place(0, 3, east, south) == ((10, 40), [(0, 10), (-10, 0)])
    # A long side running north to south: its south end faces most to the south.
    assert place(90, 0, east, south) == ((10, 40), [(10, 0), (0, 10)])
    # Turned 30 degrees clockwise, the front looks 30 degrees west of south.
    size, (e, s) = place(30, 0, east, south)
    assert size == (40, 10) and e == pytest.approx((8.7, -5), abs=0.05) and s == pytest.approx((5, 8.7), abs=0.05)
    for angle in range(0, 180, 5):
        (fx, fz), _ = floor_map.front_side(angle, 0)
        assert fz >= math.sqrt(0.5) - 1e-9
        for front in range(4):
            _, ((ex, ez), (sx, sz)) = place(angle, front, east, south)
            assert ex * sz - ez * sx == pytest.approx(100, abs=2)  # still clockwise: not mirrored


def test_neighbours_inside_the_rectangle_go_and_others_stay():
    area = area_of(way(1, square(0, 0), building="yes"), way(2, square(30, 0, 5), building="yes"), way(3, square(80, 0), building="yes"))
    rect = {"x": 0, "z": 0, "width": 80, "depth": 20, "angle": 0}
    shapes = floor_map.place_hall(area, SiteChoice(**choice({"id": "w1", "rect": rect})))
    assert [building.outline[0][0] > 60 for building in shapes.buildings] == [True]


def test_kinds_heights_and_what_is_skipped():
    area = area_of(
        way(1, square(0, 0), building="warehouse", height="12 m", **{"building:levels": "3.5"}),
        way(2, square(40, 0), building="yes", height="abc", **{"building:levels": "9"}),
        way(3, square(80, 0), building="house", height="9" * 5000, **{"building:levels": "-2"}),
        way(4, square(120, 0), building="no"), way(5, square(160, 0), building="yes", location="underground"),
        way(6, square(200, 0, 1), building="yes"),  # 4 square metres
        way(7, square(440, 200), building="yes"),  # too far
        way(10, shape((0, 50), (90, 50), closed=False), highway="primary"),
        way(11, shape((0, 60), (90, 60), closed=False), highway="residential", tunnel="yes"),
        way(12, shape((0, 70), (90, 70), closed=False), highway="proposed"),
        way(13, shape((0, 80), (90, 80), closed=False), highway="corridor", indoor="yes"),
        way(14, shape((0, 90), (90, 90), closed=False), railway="rail"),
        way(20, square(0, 200), natural="wood"), way(21, square(50, 200, 20), amenity="parking"),
        way(22, square(99, 200), amenity="parking", parking="underground"),
    )
    assert [(b.id, b.kind, b.levels, b.height) for b in area.buildings] == [
        ("w1", "industrial", 3.5, 12), ("w2", "tower", 9, None), ("w3", "house", None, None)]
    assert [road.kind for road in area.roads] == ["main", "rail"]
    assert [ground.kind for ground in area.grounds] == ["parking", "trees"]


def test_relation_outline_is_joined_from_its_pieces():
    outer = shape((-50, -20), (50, -20), (50, 20), (-50, 20))
    members = [{"type": "way", "role": "outer", "geometry": outer[:3]},
               {"type": "way", "role": "outer", "geometry": outer[2:][::-1]},
               {"type": "way", "role": "inner", "geometry": square(0, 0)}]
    relation = {"type": "relation", "id": 45, "tags": {"building": "industrial"}, "members": members}
    [building] = area_of(relation).buildings
    assert building.id == "r45"
    assert sorted(building.outline) == [(-50, -20), (-50, 20), (50, -20), (50, 20)]
    assert area_of(relation | {"members": members[:1]}).buildings == []  # does not close


def test_large_things_are_cut_at_the_radius():
    area = area_of(way(1, square(0, 0, 40_000), landuse="forest"),
                   way(2, shape((-90_000, 10), (90_000, 10), closed=False), highway="motorway"),
                   way(3, shape((-600, 0), (0, 0), (0, 600), (10, 600), (10, 0), closed=False), highway="service"),
                   way(4, square(0, 0, 2000), building="yes"))
    [forest] = area.grounds
    assert all(440 < math.hypot(*point) < 460 for point in forest.outline)
    assert area.buildings == []
    assert len(area.roads) == 3  # the bent road leaves the circle and comes back
    assert all(math.hypot(*point) < 450.2 for road in area.roads for point in road.line)


def test_hostile_map_data_is_dropped_without_failing():
    big = [(100 + 90 * math.cos(i / 50_000 * math.tau), (i % 2) * 5 + 90 * math.sin(i / 50_000 * math.tau)) for i in range(50_000)]
    started = time.monotonic()
    area = area_of(
        None, "way", 7, {}, {"type": "way"}, {"type": "way", "id": 1, "tags": "x"}, {"type": "node", "id": 1, "tags": {"building": "yes"}},
        way(1, None, building="yes"), way(2, [], building="yes"), way(3, "text", highway="primary"), way(4, [None] * 9, building="yes"),
        way(5, [{"lat": 10**400, "lon": 1}] * 5, building="yes"), way(6, [{"lat": float("nan"), "lon": LON}] * 5, building="yes"),
        way(7, [{"lat": 1e308, "lon": -1e308}] * 5, landuse="forest"), way(8, [{"lat": "x", "lon": []}] * 5, building="yes"),
        way(9, shape((0, 0), (0, 0), (0, 0)), building="yes"), way(10, shape((0, 0), (50, 50), (100, 100)), building="yes"),
        way(11, square(0, 0), building=5), way(12, shape((5, 5), (5, 5), closed=False), highway="primary"),
        way(13, shape((0, 0), (40, 40), (40, 0), (0, 40)), building="yes"),  # crosses itself, no area
        way(14, shape((0, 0), (60, 40), (60, 0), (0, 20)), building="yes"),  # crosses itself
        {"type": "relation", "id": 1, "tags": {"building": "yes"}, "members": [None, 3, {"role": "outer"}, {"role": "outer", "geometry": 5}]},
        {"type": "relation", "id": 2, "tags": {"building": "yes"}, "members": "x"},
        {"type": "way", "id": "9" * 500, "tags": {"building": "yes"}, "geometry": square(0, 0)},
        way(20, shape(*big), building="yes"), way(21, shape(*big), landuse="forest"), way(22, shape(*big), highway="primary"),
        way(23, shape(*big[::30]), building="yes"), way(23, shape(*big[::30]), building="yes"), way(24, shape(*big[::30]), highway="primary"),
        {"type": "relation", "id": 3, "tags": {"landuse": "forest"}, "members": [
            {"role": "outer", "geometry": shape(*big)[start:start + 2000]} for start in range(0, 50_000, 1999)]},
    )
    assert time.monotonic() - started < 15
    assert {b.id for b in area.buildings} <= {"w14", "w23"} and "w23" in {b.id for b in area.buildings}
    assert len(area.grounds) == 1 and len(area.roads) == 1
    shapes = [b.outline for b in area.buildings] + [g.outline for g in area.grounds] + [r.line for r in area.roads]
    assert all(2 <= len(points) <= floor_map.MAX_POINTS for points in shapes)
    json.dumps(area.model_dump(), allow_nan=False)


def test_counts_are_capped_nearest_first():
    elements = [way(i, square(-400 + i % 40 * 20, -300 + i // 40 * 20, 5), building="yes") for i in range(900)]
    elements += [way(1000 + i, shape((i % 200, 10), (i % 200, 90), closed=False), highway="footway") for i in range(500)]
    elements += [way(2000, shape((300, 10), (300, 90), closed=False), highway="residential")]
    elements += [way(3000 + i, square(i, 0), leisure="park") for i in range(200)]
    area = area_of(*elements)
    assert (len(area.buildings), len(area.roads), len(area.grounds)) == (600, 400, 150)
    away = [math.hypot(b.rect.x, b.rect.z) for b in area.buildings]
    assert away == sorted(away)
    assert area.roads[0].kind == "street"  # footpaths go first


async def test_migration_down_and_up_only_touches_its_own_table(db_session, client, auth_headers):
    async def tables():
        found = await db_session.scalars(text("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"))
        names = set(found)
        await db_session.commit()
        return names

    before = await tables()
    run_alembic("downgrade", "0021")
    assert before - await tables() == {"floor_site"}
    run_alembic("upgrade", "head")
    assert await tables() == before
    await get_engine().dispose()
    assert (await client.get("/api/floor/site", headers=auth_headers("admin"))).json() is None
