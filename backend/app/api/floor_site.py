"""The real surroundings of the factory: find a place, pick the building, keep what stands around it.

Routes that ask a map service commit first, so no database connection is held while waiting for the network.
"""

import math
import uuid

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select, text

from app.core.audit import write_audit
from app.core.db import get_session
from app.core.permissions import require
from app.floor_map import area_question, load_area, place_hall, search_places, search_question
from app.models import FloorSite
from app.schemas.floor import (
    FloorSiteOut,
    SiteArea,
    SiteAreaIn,
    SiteChoice,
    SitePlace,
    SitePointIn,
    SiteQuestion,
    SiteSearch,
    SiteSearchIn,
    SiteSearchQuestion,
)

router = APIRouter(tags=["floor"])


def _summary(site: FloorSite) -> dict:
    return site.choice | {"version": str(site.version)}


@router.get("/floor/site", response_model=FloorSiteOut | None)
async def get_site(session=Depends(get_session), user=Depends(require("floor.view"))):
    site = await session.scalar(select(FloorSite))
    return site and FloorSiteOut(version=str(site.version), label=site.label, latitude=site.latitude,
                                 longitude=site.longitude, **site.shapes)


@router.post("/floor/site/search/question", response_model=SiteSearchQuestion)
async def get_search_question(body: SiteSearch, user=Depends(require("layout.edit"))):
    return SiteSearchQuestion(url=search_question(body.query))


@router.post("/floor/site/search", response_model=list[SitePlace])
async def search_site(body: SiteSearchIn, session=Depends(get_session), user=Depends(require("layout.edit"))):
    await session.commit()
    return await search_places(body.query, body.answer)


@router.post("/floor/site/question", response_model=SiteQuestion)
async def get_question(body: SitePointIn, user=Depends(require("layout.edit"))):
    """What the screen asks the map service itself: the service often turns away the shared address of a host."""
    return area_question(body.latitude, body.longitude)


@router.post("/floor/site/area", response_model=SiteArea)
async def get_area(body: SiteAreaIn, session=Depends(get_session), user=Depends(require("layout.edit"))):
    await session.commit()
    return await load_area(body.latitude, body.longitude, body.answer)


@router.put("/floor/site", response_model=FloorSiteOut)
async def save_site(body: SiteChoice, session=Depends(get_session), user=Depends(require("layout.edit"))):
    if math.hypot(body.rect.x, body.rect.z) > 300:
        raise HTTPException(422, "Choose a building within 300 metres of the point.")
    await session.commit()
    area = await load_area(body.latitude, body.longitude)
    if body.building_id is not None and all(b.id != body.building_id for b in area.buildings):
        raise HTTPException(422, "This building is not on the map here any more. Choose it again.")
    shapes = place_hall(area, body)
    # Two first saves at once would both insert the single row.
    await session.execute(text("SELECT pg_advisory_xact_lock(78301421)"))
    site = await session.scalar(select(FloorSite))
    before = _summary(site) if site else None
    if site is None:
        site = FloorSite()
        session.add(site)
    site.version = uuid.uuid4()
    site.label, site.latitude, site.longitude = body.label, area.latitude, area.longitude
    site.choice, site.shapes = body.model_dump(mode="json"), shapes.model_dump(mode="json")
    await session.flush()
    await write_audit(session, user, "save_floor_site", "floor_site", site.id, before=before, after=_summary(site))
    result = FloorSiteOut(version=str(site.version), label=site.label, latitude=site.latitude,
                          longitude=site.longitude, **site.shapes)
    await session.commit()
    return result


@router.delete("/floor/site", status_code=204)
async def delete_site(session=Depends(get_session), user=Depends(require("layout.edit"))):
    await session.execute(text("SELECT pg_advisory_xact_lock(78301421)"))
    site = await session.scalar(select(FloorSite))
    if site:
        await write_audit(session, user, "delete_floor_site", "floor_site", site.id, before=_summary(site))
        await session.delete(site)
        await session.commit()
