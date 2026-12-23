// A real neighbourhood for the demo, read only when somebody opens it. Map data © OpenStreetMap contributors.
import type { FloorSite, SiteArea, SiteChoice, SitePlace, SitePoint } from "../../api/types";
import { frontSide } from "../settings/site-map";
import sample from "./demo-area.json";

export const demoArea = sample as unknown as SiteArea;
export const demoPlaces: SitePlace[] = [
  { label: "Seksyen 15, Shah Alam, Selangor, Malaysia", latitude: demoArea.latitude, longitude: demoArea.longitude },
];

/** What the server does when a building is chosen: the area seen from the hall, without the building itself. */
export function demoFloorSite(choice: SiteChoice, version: string, area = demoArea): FloorSite {
  const { rect } = choice;
  const { x: fx, z: fz, shortSide } = frontSide(rect.angle, choice.front);
  const turn = (rect.angle * Math.PI) / 180;
  const moved = (points: SitePoint[]) => points.map(([x, z]): SitePoint =>
    [(x - rect.x) * fz - (z - rect.z) * fx, (x - rect.x) * fx + (z - rect.z) * fz]);
  const inTheWay = ({ id, rect: { x, z } }: SiteArea["buildings"][number]) => {
    const [dx, dz] = [x - rect.x, z - rect.z];
    return id === choice.building_id || (Math.abs(dx * Math.cos(turn) + dz * Math.sin(turn)) <= rect.width / 2
      && Math.abs(dz * Math.cos(turn) - dx * Math.sin(turn)) <= rect.depth / 2);
  };
  return {
    version, label: choice.label, latitude: choice.latitude, longitude: choice.longitude,
    building: shortSide ? { width: rect.depth, depth: rect.width } : { width: rect.width, depth: rect.depth },
    buildings: area.buildings.filter((building) => !inTheWay(building)).map(({ outline, levels, height, kind }) => ({ outline: moved(outline), levels, height, kind })),
    roads: area.roads.map(({ line, kind }) => ({ line: moved(line), kind })),
    grounds: area.grounds.map(({ outline, kind }) => ({ outline: moved(outline), kind })),
  };
}
