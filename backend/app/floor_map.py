"""The real surroundings of the factory from OpenStreetMap: asking for them, and the maths around them.

Shapes are in metres from the chosen point: x to the east, z to the south. Map data is checked before use:
anyone can edit the map, and a broken shape is dropped rather than failing the whole area.
"""

import asyncio
import itertools
import json
import logging
import math
import re
import time
from collections import OrderedDict
from collections.abc import Iterator
from typing import Any

import httpx
from fastapi import HTTPException

from app.core.config import settings
from app.schemas.floor import (
    AreaBuilding,
    SiteArea,
    SiteBuilding,
    SiteChoice,
    SiteGround,
    SitePlace,
    SiteQuestion,
    SiteRect,
    SiteRoad,
    SiteShapes,
    SiteSize,
)

Point = tuple[float, float]

RADIUS = 450  # a city block or two around the hall: about 0.2 MB and 2 seconds in Shah Alam
MAX_BYTES = 12_000_000
MAX_BUILDINGS, MAX_ROADS, MAX_GROUNDS, MAX_POINTS = 600, 400, 150, 120
MIN_AREA = 12  # square metres
MAX_WAY_POINTS = 2000  # the limit of OpenStreetMap itself, so a longer one is broken
CACHE_SIZE, CACHE_SECONDS = 32, 3600

BUSY = {429, 502, 503, 504}  # what the public map service answers when it is full, often for a few seconds only
PAUSES = (2, 4, 8)  # seconds before each new try
ONE_TRY = 12  # seconds

NO_ANSWER = "The map service did not answer. Try again in a minute."
BAD_ANSWER = "The map service sent an answer we cannot read. Try again in a minute."

ROAD_KINDS = {
    kind: group
    for group, kinds in {
        "main": "motorway motorway_link trunk trunk_link primary primary_link secondary secondary_link",
        "street": "tertiary tertiary_link unclassified residential living_street service road busway",
        "path": "footway path cycleway pedestrian steps track bridleway",
    }.items()
    for kind in kinds.split()
}
RAILWAYS = {"rail", "light_rail", "subway", "tram", "monorail", "narrow_gauge"}
GROUND_KINDS = {
    "landuse": {
        "grass": "green", "meadow": "green", "recreation_ground": "green", "village_green": "green",
        "cemetery": "green", "greenfield": "green", "orchard": "green", "farmland": "green",
        "forest": "trees", "reservoir": "water", "basin": "water",
    },
    "leisure": {"park": "green", "garden": "green", "pitch": "green", "golf_course": "green", "playground": "green"},
    "natural": {
        "grassland": "green", "heath": "green", "scrub": "green", "wetland": "green",
        "wood": "trees", "water": "water",
    },
    "amenity": {"parking": "parking"},
}  # fmt: skip
INDUSTRIAL = {"industrial", "warehouse", "factory", "manufacture", "hangar", "depot"}
HOUSES = {"house", "detached", "semidetached_house", "terrace", "bungalow", "residential", "cabin", "hut"}

logger = logging.getLogger(__name__)
_cache: OrderedDict[tuple, tuple[float, Any]] = OrderedDict()
_turn = asyncio.Lock()
_next_request = 0.0


def _hide_places(record: logging.LogRecord) -> bool:
    """httpx logs each address it opens, and a search address holds the place somebody looked for."""
    return not (isinstance(record.args, tuple) and len(record.args) > 1
                and str(record.args[1]).startswith(settings.map_search_url))


logging.getLogger("httpx").addFilter(_hide_places)


# ---------- Asking the map services ----------


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(follow_redirects=False, headers={"User-Agent": settings.map_user_agent})


async def _ask(seconds: float, method: str, urls: str, **request: Any) -> Any:
    """Asks again while the service is busy, each time the next of its servers, for `seconds` in all."""
    servers = itertools.cycle(urls.split())
    url = ""
    try:
        async with asyncio.timeout(seconds):
            for pause in (*PAUSES, None):
                url = next(servers)
                try:
                    return await _ask_once(method, url, **request)
                except httpx.HTTPError as error:
                    # The address may hold the place somebody looked for, so only the host is logged.
                    reason = getattr(getattr(error, "response", None), "status_code", type(error).__name__)
                    logger.warning("map service %s failed: %s", httpx.URL(url).host, reason)
                    if pause is None or (isinstance(reason, int) and reason not in BUSY):
                        break
                await asyncio.sleep(pause)
    except TimeoutError:
        logger.warning("map service %s failed: no answer in %s seconds", httpx.URL(url).host, seconds)
    except (ValueError, RecursionError):
        raise HTTPException(502, BAD_ANSWER) from None
    raise HTTPException(503, NO_ANSWER)


async def _ask_once(method: str, url: str, **request: Any) -> Any:
    global _next_request
    async with _turn:  # the map services allow one request per second
        await asyncio.sleep(max(0.0, _next_request - time.monotonic()))
        _next_request = time.monotonic() + 1
    body = bytearray()
    async with _client() as client, client.stream(method, url, timeout=ONE_TRY, **request) as response:
        if response.status_code != 200:
            raise httpx.HTTPStatusError("refused", request=response.request, response=response)
        async for chunk in response.aiter_bytes():
            body += chunk
            if len(body) > MAX_BYTES:
                raise HTTPException(502, "There is too much on the map around this place. Try a point nearby.")
    return await asyncio.to_thread(json.loads, body)


def _remembered(key: tuple) -> Any:
    kept = _cache.get(key)
    if kept is None or kept[0] < time.monotonic():
        return None
    _cache.move_to_end(key)
    return kept[1]


def _remember(key: tuple, value: Any) -> None:
    _cache[key] = (time.monotonic() + CACHE_SECONDS, value)
    _cache.move_to_end(key)
    while len(_cache) > CACHE_SIZE:
        _cache.popitem(last=False)


def _coordinates(query: str) -> re.Match | None:
    return re.fullmatch(r"([-+]?\d{1,3}(?:\.\d+)?)(?:\s*[,;]\s*|\s+)([-+]?\d{1,3}(?:\.\d+)?)", query, re.ASCII)


def _search_params(query: str) -> dict[str, str]:
    return {"q": query, "format": "jsonv2", "limit": "6"}


def search_question(query: str) -> str | None:
    return None if _coordinates(query) else str(httpx.URL(settings.map_search_url, params=_search_params(query)))


async def search_places(query: str, answer: list | None = None) -> list[SitePlace]:
    """`answer` is what the search service told the screen. It is checked like one the server fetched itself."""
    numbers = _coordinates(query)
    if numbers:
        latitude, longitude = float(numbers[1]), float(numbers[2])
        if not (abs(latitude) <= 85 and abs(longitude) <= 180):
            raise HTTPException(422, "Latitude must be from -85 to 85 and longitude from -180 to 180.")
        return [SitePlace(label=query, latitude=latitude, longitude=longitude)]
    key = ("search", query.casefold())
    places = _remembered(key) if answer is None else None
    if places is None:
        found = answer
        if found is None:
            found = await _ask(12, "GET", settings.map_search_url, params=_search_params(query))
        if not isinstance(found, list):
            raise HTTPException(502, BAD_ANSWER)
        places = []
        for item in found[:6]:
            if not isinstance(item, dict):
                continue
            latitude, longitude = _number(item.get("lat"), 85), _number(item.get("lon"), 180)
            if latitude is not None and longitude is not None:
                label = str(item.get("display_name") or query)[:200]
                places.append(SitePlace(label=label, latitude=latitude, longitude=longitude))
        _remember(key, places)
    return places


def area_question(latitude: float, longitude: float) -> SiteQuestion:
    near = f"(around:{RADIUS},{latitude:.6f},{longitude:.6f})"
    grounds = [f'["{tag}"~"^({"|".join(kinds)})$"]' for tag, kinds in GROUND_KINDS.items()]
    ways = ['["building"]', f'["highway"~"^({"|".join(ROAD_KINDS)})$"]',
            f'["railway"~"^({"|".join(sorted(RAILWAYS))})$"]', *grounds]
    # Overpass leaves out the member shapes of a relation unless it is asked for its whole body.
    query = (f"[out:json][timeout:18];({''.join(f'way{tags}{near};' for tags in ways)});out tags geom;("
             + "".join(f'relation["type"="multipolygon"]{tags}{near};' for tags in ['["building"]', *grounds])
             + ");out body geom;")
    return SiteQuestion(urls=settings.map_area_url.split(), query=query)


async def load_area(latitude: float, longitude: float, answer: Any = None) -> SiteArea:
    """`answer` is what the map service told the screen. It is checked like one the server fetched itself."""
    latitude, longitude = round(latitude, 6), round(longitude, 6)
    key = ("area", latitude, longitude)
    area = None if answer else _remembered(key)
    if area is None:
        if not answer:
            question = area_question(latitude, longitude)
            answer = await _ask(45, "POST", settings.map_area_url, data={"data": question.query})
        if not isinstance(answer, dict) or not isinstance(answer.get("elements"), list):
            raise HTTPException(502, BAD_ANSWER)
        if "error" in str(answer.get("remark", "")):  # it ran out of time and sent only a part
            raise HTTPException(503, NO_ANSWER)
        area = await asyncio.to_thread(build_area, latitude, longitude, answer["elements"])
        _remember(key, area)
    return area


# ---------- From map data to shapes ----------


def _number(value: Any, limit: float) -> float | None:
    """A number from map data, or None when it is no number or is out of range."""
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return number if abs(number) <= limit else None  # also refuses nan


def _metres(value: Any, limit: float) -> float | None:
    """A size as people write it on the map: "12", "3.5", "12 m", "40 ft"."""
    match = re.match(r"\s*(\d{1,6}(?:\.\d{1,6})?)\s*(ft|feet|')?", str(value)[:40], re.ASCII)
    size = float(match[1]) * (0.3048 if match[2] else 1) if match else 0
    return round(size, 1) if 0.5 <= size <= limit else None


def to_metres(latitude: float, longitude: float, geometry: Any) -> list[Point]:
    """Flat projection around the point; under 0.1 m off within the radius."""
    phi = math.radians(latitude)
    north = 111132.954 - 559.822 * math.cos(2 * phi) + 1.175 * math.cos(4 * phi)
    east = 111412.84 * math.cos(phi) - 93.5 * math.cos(3 * phi) + 0.118 * math.cos(5 * phi)
    points = []
    if not isinstance(geometry, list) or len(geometry) > MAX_WAY_POINTS:
        return points
    for item in geometry:
        lat = _number(item.get("lat"), 90) if isinstance(item, dict) else None
        lon = _number(item.get("lon"), 180) if isinstance(item, dict) else None
        if lat is None or lon is None:
            return []  # joining the points around a missing one would invent a wall
        points.append((((lon - longitude + 180) % 360 - 180) * east, (latitude - lat) * north))
    return points


def _simplify(points: list[Point], tolerance: float) -> list[Point]:
    """Douglas-Peucker. The depth limit keeps a hostile shape from taking quadratic time."""
    keep = {0, len(points) - 1}
    todo = [(0, len(points) - 1, 0)]
    while todo:
        first, last, depth = todo.pop()
        (ax, az), (bx, bz) = points[first], points[last]
        dx, dz = bx - ax, bz - az
        length = dx * dx + dz * dz
        worst, at = tolerance * tolerance, 0
        for index in range(first + 1, last):
            px, pz = points[index][0] - ax, points[index][1] - az
            along = min(1.0, max(0.0, (px * dx + pz * dz) / length)) if length else 0.0
            off = (px - along * dx) ** 2 + (pz - along * dz) ** 2
            if off > worst:
                worst, at = off, index
        if at:
            keep.add(at)
            if depth < 24:
                todo += [(first, at, depth + 1), (at, last, depth + 1)]
    return [points[index] for index in sorted(keep)]


def _tidy(points: list[Point], closed: bool) -> list[Point]:
    """Simplified, rounded to 0.1 m, without repeated points and within the point limit."""
    if closed:  # start at a corner that must stay, so the ring has two fixed ends
        far = max(range(len(points)), key=lambda index: math.dist(points[0], points[index]))
        points = points[far:] + points[: far + 1]
    tolerance = 0.5
    while True:
        points = _simplify(points, tolerance)
        rounded = [(round(x, 1) + 0.0, round(z, 1) + 0.0) for x, z in points]
        tidy = [point for index, point in enumerate(rounded) if index == 0 or point != rounded[index - 1]]
        if closed and len(tidy) > 1 and tidy[0] == tidy[-1]:
            tidy.pop()
        if len(tidy) <= MAX_POINTS:
            return tidy
        tolerance *= 2


def _size(ring: list[Point]) -> float:
    pairs = zip(ring, ring[1:] + ring[:1], strict=True)
    return abs(sum(ax * bz - bx * az for (ax, az), (bx, bz) in pairs)) / 2


def _clip_ring(ring: list[Point]) -> list[Point]:
    """The part of a shape inside the radius, cut along 24 straight sides (Sutherland-Hodgman)."""
    if all(math.hypot(*point) <= RADIUS * 0.99 for point in ring):
        return ring
    for side in range(24):
        nx, nz = math.cos(math.tau * side / 24), math.sin(math.tau * side / 24)
        clipped: list[Point] = []
        for index, (bx, bz) in enumerate(ring):
            ax, az = ring[index - 1]
            a, b = ax * nx + az * nz - RADIUS, bx * nx + bz * nz - RADIUS
            if (a <= 0) != (b <= 0):
                part = a / (a - b)
                clipped.append((ax + (bx - ax) * part, az + (bz - az) * part))
            if b <= 0:
                clipped.append((bx, bz))
        ring = clipped
    return ring


def _clip_line(line: list[Point]) -> Iterator[list[Point]]:
    """The pieces of a road inside the radius."""
    piece: list[Point] = []
    for (ax, az), (bx, bz) in zip(line, line[1:], strict=False):
        dx, dz = bx - ax, bz - az
        length = dx * dx + dz * dz
        if not length:
            continue
        middle = -(ax * dx + az * dz) / length
        root = middle * middle - (ax * ax + az * az - RADIUS * RADIUS) / length
        start, end = (max(0.0, middle - math.sqrt(root)), min(1.0, middle + math.sqrt(root))) if root > 0 else (1, 0)
        if start >= end:
            continue
        if start > 0 or not piece:
            if piece:
                yield piece
            piece = [(ax + dx * start, az + dz * start)]
        piece.append((ax + dx * end, az + dz * end))
        if end < 1:
            yield piece
            piece = []
    if piece:
        yield piece


def _rings(latitude: float, longitude: float, element: dict) -> Iterator[list[Point]]:
    """The closed outlines of a way, or the outer ones of a multipolygon joined from its pieces."""
    if element.get("type") == "way":
        points = to_metres(latitude, longitude, element.get("geometry"))
        if len(points) > 3 and points[0] == points[-1]:
            yield points[:-1]
        return
    members = element.get("members")
    pieces = [to_metres(latitude, longitude, member.get("geometry"))
              for member in (members if isinstance(members, list) else [])
              if isinstance(member, dict) and member.get("role") in ("outer", "")]
    pieces = [piece for piece in pieces if len(piece) > 1]
    ends: dict[Point, list[int]] = {}
    for number, piece in enumerate(pieces):
        for end in (piece[0], piece[-1]):
            ends.setdefault(end, []).append(number)
    used: set[int] = set()
    for number, piece in enumerate(pieces):
        if number in used:
            continue
        used.add(number)
        ring = list(piece)
        while ring[0] != ring[-1]:
            following = next((other for other in ends[ring[-1]] if other not in used), None)
            if following is None:
                break
            used.add(following)
            other = pieces[following]
            ring += other[1:] if other[0] == ring[-1] else other[-2::-1]
        if len(ring) > 3 and ring[0] == ring[-1]:
            yield ring[:-1]


def smallest_rect(ring: list[Point]) -> SiteRect:
    """The smallest rectangle around a shape. One of its sides always lies along a side of the hull."""
    points = sorted(set(ring))
    hull: list[Point] = []
    for path in (points, points[::-1]):
        start = len(hull)
        for x, z in path:
            while len(hull) >= start + 2 and (
                (hull[-1][0] - hull[-2][0]) * (z - hull[-2][1]) <= (hull[-1][1] - hull[-2][1]) * (x - hull[-2][0])
            ):
                hull.pop()
            hull.append((x, z))
        hull.pop()
    best = None
    for (ax, az), (bx, bz) in zip(hull, hull[1:] + hull[:1], strict=True):
        length = math.hypot(bx - ax, bz - az)
        ux, uz = (bx - ax) / length, (bz - az) / length
        along = [x * ux + z * uz for x, z in hull]
        across = [z * ux - x * uz for x, z in hull]
        width, depth = max(along) - min(along), max(across) - min(across)
        if best is None or width * depth < best[0]:
            u, v = (max(along) + min(along)) / 2, (max(across) + min(across)) / 2
            best = (width * depth, u * ux - v * uz, u * uz + v * ux, width, depth, math.degrees(math.atan2(uz, ux)))
    _, x, z, width, depth, angle = best
    if depth > width:
        width, depth, angle = depth, width, angle + 90
    return SiteRect(x=round(x, 1) + 0.0, z=round(z, 1) + 0.0, width=round(width, 1), depth=round(depth, 1),
                    angle=round(angle % 180, 2) % 180)


def _building_kind(tag: str, levels: float | None, height: float | None) -> str:
    if tag in INDUSTRIAL:
        return "industrial"
    if tag == "apartments" or (levels or 0) >= 8 or (height or 0) >= 25:
        return "tower"
    return "house" if tag in HOUSES else "other"


def build_area(latitude: float, longitude: float, elements: list) -> SiteArea:
    buildings: list[tuple[float, AreaBuilding]] = []
    roads: list[tuple[bool, float, SiteRoad]] = []
    grounds: list[tuple[float, SiteGround]] = []
    seen: set[str] = set()
    for element in elements:
        if not isinstance(element, dict) or element.get("type") not in ("way", "relation"):
            continue
        tags = element.get("tags")
        if not isinstance(tags, dict):
            continue
        tags = {key: value for key, value in tags.items() if isinstance(value, str)}
        if tags.get("location") == "underground" or tags.get("indoor", "no") != "no":
            continue
        name = f"{element['type'][0]}{element.get('id')}"
        if tags.get("building", "no") != "no":
            levels, height = _metres(tags.get("building:levels"), 200), _metres(tags.get("height"), 1000)
            for number, ring in enumerate(_rings(latitude, longitude, element)):
                outline = _tidy(ring, closed=True)
                if len(outline) < 3 or _size(outline) < MIN_AREA:
                    continue
                rect = smallest_rect(outline)
                away = math.hypot(rect.x, rect.z)
                building_id = f"{name}.{number}" if number else name
                if (away > RADIUS or building_id in seen or len(building_id) > 40
                        or any(math.hypot(*point) > 2 * RADIUS for point in outline)):
                    continue
                seen.add(building_id)
                buildings.append((away, AreaBuilding(
                    id=building_id, rect=rect, outline=outline, levels=levels, height=height,
                    kind=_building_kind(tags["building"], levels, height))))
            continue
        road = "rail" if tags.get("railway") in RAILWAYS else ROAD_KINDS.get(tags.get("highway", ""))
        if road:
            if element["type"] == "way" and tags.get("tunnel", "no") == "no" and tags.get("area") != "yes":
                for piece in _clip_line(to_metres(latitude, longitude, element.get("geometry"))):
                    line = _tidy(piece, closed=False)
                    if len(line) > 1:
                        near = min(math.hypot(*point) for point in line)
                        roads.append((road == "path", near, SiteRoad(line=line, kind=road)))
            continue
        ground = next((kinds[tags[tag]] for tag, kinds in GROUND_KINDS.items() if tags.get(tag) in kinds), None)
        if ground and tags.get("parking") not in ("underground", "multi-storey", "rooftop"):
            for ring in _rings(latitude, longitude, element):
                clipped = _clip_ring(ring)
                outline = _tidy(clipped, closed=True) if len(clipped) > 2 else []
                if len(outline) > 2 and _size(outline) >= MIN_AREA:
                    grounds.append((_size(outline), SiteGround(outline=outline, kind=ground)))
    buildings.sort(key=lambda item: item[0])
    roads.sort(key=lambda item: item[:2])  # footpaths are the first to go when there are too many
    grounds.sort(key=lambda item: -item[0])  # large first, so a pond drawn later lies on top of its park
    return SiteArea(
        latitude=latitude, longitude=longitude, radius=RADIUS,
        buildings=[item[1] for item in buildings[:MAX_BUILDINGS]],
        roads=[item[2] for item in roads[:MAX_ROADS]],
        grounds=[item[1] for item in grounds[:MAX_GROUNDS]],
    )


# ---------- Around the chosen hall ----------


def front_side(angle: float, front: int) -> tuple[Point, bool]:
    """Which way the front faces, and whether that is a short side (an end of the rectangle's width).

    Front 0 is the side that faces most to the south; each step is a quarter turn clockwise from above.
    """
    turn = angle % 180
    quarters = (1 if turn <= 45 else 0 if turn < 135 else -1) + front  # from the direction of the width
    facing = math.radians(turn + quarters * 90)
    return (math.cos(facing), math.sin(facing)), quarters % 2 == 0


def place_hall(area: SiteArea, choice: SiteChoice) -> SiteShapes:
    """The area without the chosen building, seen from the hall: x along it, z towards its front."""
    rect = choice.rect
    (fx, fz), short_side = front_side(rect.angle, choice.front)
    ux, uz = math.cos(math.radians(rect.angle)), math.sin(math.radians(rect.angle))

    def moved(points: list[Point]) -> list[Point]:
        return [(round((x - rect.x) * fz - (z - rect.z) * fx, 1) + 0.0,
                 round((x - rect.x) * fx + (z - rect.z) * fz, 1) + 0.0) for x, z in points]

    def in_the_way(building: AreaBuilding) -> bool:
        dx, dz = building.rect.x - rect.x, building.rect.z - rect.z
        return building.id == choice.building_id or (
            abs(dx * ux + dz * uz) <= rect.width / 2 and abs(dz * ux - dx * uz) <= rect.depth / 2)

    width, depth = (rect.depth, rect.width) if short_side else (rect.width, rect.depth)
    return SiteShapes(
        building=SiteSize(width=width, depth=depth),
        buildings=[SiteBuilding(outline=moved(b.outline), levels=b.levels, height=b.height, kind=b.kind)
                   for b in area.buildings if not in_the_way(b)],
        roads=[SiteRoad(line=moved(road.line), kind=road.kind) for road in area.roads],
        grounds=[SiteGround(outline=moved(ground.outline), kind=ground.kind) for ground in area.grounds],
    )
