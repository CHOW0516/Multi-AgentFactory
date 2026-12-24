"""The editable layout contains no live production state."""

import uuid
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class Placement(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    id: uuid.UUID
    x: int = Field(ge=0, le=10000, strict=True)
    y: int = Field(ge=0, le=10000, strict=True)
    rotation: Literal[0, 90, 180, 270] = 0


class LayoutMachine(Placement):
    code: str = Field(min_length=1, max_length=30)
    name: str = Field(min_length=1, max_length=120)
    machine_type: str = Field(min_length=1, max_length=40)


class Decor(Placement):
    kind: str
    name: str = Field(min_length=1, max_length=120)
    width: int = Field(ge=1, le=10000, strict=True)
    height: int = Field(ge=1, le=10000, strict=True)


class LayoutIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    revision: int = Field(ge=0, strict=True)
    origin_x: int = Field(strict=True)
    origin_y: int = Field(strict=True)
    columns: int = Field(ge=1, le=10000, strict=True)
    rows: int = Field(ge=1, le=10000, strict=True)
    machines: list[LayoutMachine] = Field(max_length=2000)
    decor: list[Decor] = Field(max_length=2000)


class CatalogItem(BaseModel):
    kind: str
    label: str
    category: Literal["Machines", "Structure", "Furniture", "Markings"]
    width: int
    height: int
    solid: bool = True
    resizable: bool = False


class LayoutOut(LayoutIn):
    catalog: list[CatalogItem]


# The real surroundings of the factory. Field names match SitePoint and the types below it in desktop/src/api/types.ts.
SitePoint = tuple[float, float]
Latitude = Annotated[float, Field(ge=-85, le=85, allow_inf_nan=False)]
Longitude = Annotated[float, Field(ge=-180, le=180, allow_inf_nan=False)]


class SiteBuilding(BaseModel):
    outline: list[SitePoint]
    levels: float | None
    height: float | None
    kind: Literal["industrial", "house", "tower", "other"]


class SiteRoad(BaseModel):
    line: list[SitePoint]
    kind: Literal["main", "street", "path", "rail"]


class SiteGround(BaseModel):
    outline: list[SitePoint]
    kind: Literal["green", "trees", "water", "parking"]


class SiteRect(BaseModel):
    x: float
    z: float
    width: float
    depth: float
    angle: float


class AreaBuilding(SiteBuilding):
    id: str
    rect: SiteRect


class SitePointIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    latitude: Latitude
    longitude: Longitude


class SiteAreaIn(SitePointIn):
    answer: dict[str, Any] | None = None  # what the map service told the screen; without it the server asks itself


class SiteQuestion(BaseModel):
    urls: list[str]  # servers with the same map: any of them will do
    query: str


class SiteArea(BaseModel):
    latitude: float
    longitude: float
    radius: float
    buildings: list[AreaBuilding]
    roads: list[SiteRoad]
    grounds: list[SiteGround]


class SiteSearch(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    query: str = Field(min_length=2, max_length=200)


class SiteSearchIn(SiteSearch):
    answer: list[Any] | None = None  # as in SiteAreaIn


class SiteSearchQuestion(BaseModel):
    url: str | None  # none for coordinates: the server reads those itself


class SitePlace(BaseModel):
    label: str
    latitude: float
    longitude: float


class ChosenRect(SiteRect):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    x: float = Field(ge=-300, le=300)
    z: float = Field(ge=-300, le=300)
    width: float = Field(ge=8, le=600)
    depth: float = Field(ge=8, le=600)
    angle: float = Field(ge=-360, le=360)


class SiteChoice(SitePointIn):
    model_config = ConfigDict(str_strip_whitespace=True)

    label: str = Field(max_length=200)
    building_id: str | None = Field(max_length=40)
    rect: ChosenRect
    front: Literal[0, 1, 2, 3]


class SiteSize(BaseModel):
    width: float
    depth: float


class SiteShapes(BaseModel):
    building: SiteSize
    buildings: list[SiteBuilding]
    roads: list[SiteRoad]
    grounds: list[SiteGround]


class FloorSiteOut(SiteShapes):
    version: str
    label: str
    latitude: float
    longitude: float
