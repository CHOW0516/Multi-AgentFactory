// The maths of the location map. The map runs in metres from its middle: x to the east, z to the south.
import type { SiteArea, SiteChoice, SitePoint, SiteRect } from "../../api/types";

/** Which way the front looks. Front 0 is the side that faces most to the south; each step is a quarter turn clockwise. */
export function frontSide(angle: number, front: number): { x: number; z: number; shortSide: boolean } {
  const turn = ((angle % 180) + 180) % 180;
  const quarters = (turn <= 45 ? 1 : turn < 135 ? 0 : -1) + front;
  const facing = ((turn + quarters * 90) * Math.PI) / 180;
  return { x: Math.cos(facing), z: Math.sin(facing), shortSide: quarters % 2 === 0 };
}

/** The first guess for the front: the side nearest to a street. */
export function streetSide(area: SiteArea, rect: SiteRect): SiteChoice["front"] {
  const points = area.roads.filter(({ kind }) => kind === "main" || kind === "street").flatMap(({ line }) => line.slice(1).flatMap((to, index) => {
    const from = line[index];
    const steps = Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / 10);
    return Array.from({ length: steps }, (_, step): SitePoint => [from[0] + ((to[0] - from[0]) * step) / steps, from[1] + ((to[1] - from[1]) * step) / steps]);
  }));
  let [best, nearest]: [SiteChoice["front"], number] = [0, Infinity];
  for (const front of [0, 1, 2, 3] as const) {
    const { x: fx, z: fz, shortSide } = frontSide(rect.angle, front);
    const out = (shortSide ? rect.width : rect.depth) / 2;
    for (const [x, z] of points) {
      const away = Math.hypot(x - rect.x - fx * out, z - rect.z - fz * out);
      if (away < nearest - 1) [best, nearest] = [front, away];
    }
  }
  return best;
}

export function rectCorners({ x, z, width, depth, angle }: SiteRect): SitePoint[] {
  const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([across, down]): SitePoint => {
    const [u, v] = [(across * width) / 2, (down * depth) / 2];
    return [x + u * cos - v * sin, z + u * sin + v * cos];
  });
}

/** Where a point of the map lies on the globe. Exact to about a metre within the map. */
export function onGlobe(from: { latitude: number; longitude: number }, x: number, z: number) {
  return {
    latitude: from.latitude - z / 111_132,
    longitude: from.longitude + x / (111_320 * Math.cos((from.latitude * Math.PI) / 180)),
  };
}

/** The box that two dragged corners span. */
export function rectBetween([ax, az]: SitePoint, [bx, bz]: SitePoint): SiteRect {
  return { x: (ax + bx) / 2, z: (az + bz) / 2, width: Math.abs(bx - ax), depth: Math.abs(bz - az), angle: 0 };
}
