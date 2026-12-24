// The real neighbourhood of the factory, drawn like the rest of the campus. Everything still is one mesh per paint; only the trees
// are instances. Map data may hold any shape, so a broken one is left out and never stops the rest.
import {
  BufferAttribute, BufferGeometry, CircleGeometry, CylinderGeometry, Group, IcosahedronGeometry, InstancedMesh, LatheGeometry,
  Mesh, Object3D, PlaneGeometry, ShapeUtils, Vector2, type Material,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { FloorSite, SiteBuilding, SitePoint, SiteRoad } from "../../../api/types";
import type { HallSize } from "./hall";
import type { Paints } from "./parts";
import type { Season } from "./season";
import type { Surroundings } from "./surroundings";

export interface Clearing { left: number; right: number; back: number; front: number }
/** A point on an outline and which way the wall looks there. */
interface Corner { x: number; z: number; nx: number; nz: number }

const REACH = 58; // everything further from the hall is lost in the haze
const MOST_TREES = 230;
const NEAR_TREES = 36; // drawn with more care
const GAP = 1.2; // around the pavement of the hall
const VIEW = { x: Math.sin((35 * Math.PI) / 180), z: Math.cos((35 * Math.PI) / 180), rise: Math.tan((36 * Math.PI) / 180) }; // the usual camera, a little lower
// Each kind of ground lies a little higher than the one before, so that no two fight for the same place.
const LEVEL = { ground: -0.03, green: -0.018, trees: -0.01, parking: -0.002, water: 0.004, link: 0.012, path: 0.018, rail: 0.024, street: 0.032, main: 0.04, mark: 0.047 };
/** Real widths in metres, and what still looks right beside the toy truck. */
const ROADS: Record<SiteRoad["kind"], { metres: number; least: number; most: number }> = {
  main: { metres: 11, least: 0.8, most: 1.7 }, street: { metres: 7, least: 0.52, most: 1.45 },
  path: { metres: 2, least: 0.13, most: 0.4 }, rail: { metres: 3.4, least: 0.36, most: 0.8 },
};

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** Between 0 and 1, and the same on every visit. */
export function chance(x: number, z: number, salt = 0): number {
  const wave = Math.sin(x * 127.1 + z * 311.7 + salt * 74.7) * 43758.5453;
  return wave - Math.floor(wave);
}

/** The pavement of the hall and a strip around it that stays free. */
export const clearing = (hall: HallSize): Clearing => ({
  left: hall.left - 0.75 - GAP, right: hall.right + 0.65 + GAP, back: hall.back - 1.95 - GAP, front: hall.front + 0.55 + GAP,
});

/** Campus units for one metre: the real building covers as much ground as the hall. */
export function siteScale(building: FloorSite["building"], hall: HallSize): number {
  const real = building.width * building.depth;
  const drawn = (hall.right - hall.left + 0.4) * (hall.front - hall.back + 0.3);
  return real > 1 && Number.isFinite(real) ? Math.sqrt(drawn / real) : 0.15;
}

/**
 * From metres around the real building to campus units around the hall. The hall is seldom shaped like the real building, so
 * what stands beside the real one moves outwards until it stands beside the hall. It never moves inwards.
 */
export function placer(site: Pick<FloorSite, "building">, hall: HallSize): (point: SitePoint) => SitePoint {
  const scale = siteScale(site.building, hall);
  const [middleX, middleZ] = [(hall.left + hall.right) / 2, (hall.back + hall.front) / 2];
  const clear = clearing(hall);
  const [halfWide, halfDeep] = [(site.building.width * scale) / 2 || 1, (site.building.depth * scale) / 2 || 1];
  const pushed = (at: number, half: number, before: number, after: number) =>
    at + Math.max(0, (at < 0 ? before : after) - half) * clamp(at / half, -1, 1);
  return ([x, z]) => [
    middleX + pushed(x * scale, halfWide, middleX - clear.left, clear.right - middleX),
    middleZ + pushed(z * scale, halfDeep, middleZ - clear.back, clear.front - middleZ),
  ];
}

// ---------- Outlines ----------

const twiceArea = (points: readonly SitePoint[]) => points.reduce((sum, [x, z], index) => {
  const [nextX, nextZ] = points[(index + 1) % points.length];
  return sum + x * nextZ - nextX * z;
}, 0);

const isPoint = (point: unknown): point is SitePoint => Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1]);

/** Without repeated and needless points and always the same way round, or null when it is no shape to build on. */
export function tidyOutline(points: SitePoint[]): SitePoint[] | null {
  if (!Array.isArray(points) || !points.every(isPoint)) return null;
  let kept = points.filter(([x, z], index) => {
    const [beforeX, beforeZ] = points[(index + points.length - 1) % points.length];
    return Math.hypot(x - beforeX, z - beforeZ) > 0.03;
  });
  kept = kept.filter(([x, z], index) => {
    const [[ax, az], [bx, bz]] = [kept[(index + kept.length - 1) % kept.length], kept[(index + 1) % kept.length]];
    return Math.abs((x - ax) * (bz - az) - (z - az) * (bx - ax)) > 0.004;
  });
  if (kept.length < 3 || kept.length > 400) return null;
  const area = twiceArea(kept);
  if (Math.abs(area) < 0.03) return null;
  return area > 0 ? kept : kept.reverse();
}

/** Triangles of a tidy outline, or null when it crosses itself. */
export function triangles(outline: SitePoint[]): number[][] | null {
  const faces = ShapeUtils.triangulateShape(outline.map(([x, z]) => new Vector2(x, z)), []);
  const covered = faces.reduce((sum, face) => sum + Math.abs(twiceArea(face.map((index) => outline[index]))), 0);
  const area = twiceArea(outline);
  return faces.length && Math.abs(covered - area) < area * 0.03 ? faces : null;
}

/** The outline moved inwards, or null when it has no room for that. */
function inset(outline: SitePoint[], distance: number): SitePoint[] | null {
  const sides = outline.map(([x, z], index) => {
    const [nextX, nextZ] = outline[(index + 1) % outline.length];
    const long = Math.hypot(nextX - x, nextZ - z);
    return { dx: (nextX - x) / long, dz: (nextZ - z) / long };
  });
  const moved = outline.map(([x, z], index): SitePoint => {
    const [before, after] = [sides[(index + sides.length - 1) % sides.length], sides[index]];
    const reach = distance / Math.max(0.3, 1 + before.dx * after.dx + before.dz * after.dz);
    return [x - (before.dz + after.dz) * reach, z + (before.dx + after.dx) * reach];
  });
  const turned = moved.some(([x, z], index) => {
    const [nextX, nextZ] = moved[(index + 1) % moved.length];
    return (nextX - x) * sides[index].dx + (nextZ - z) * sides[index].dz < 0.04;
  });
  return turned ? null : moved;
}

/** The outline with its corners cut softly; the shading makes them round. */
function rounded(outline: SitePoint[], radius: number): Corner[] {
  return outline.flatMap(([x, z], index) => {
    const [before, after] = [outline[(index + outline.length - 1) % outline.length], outline[(index + 1) % outline.length]];
    const [into, out] = [Math.hypot(x - before[0], z - before[1]), Math.hypot(after[0] - x, after[1] - z)];
    const [ax, az, bx, bz] = [(x - before[0]) / into, (z - before[1]) / into, (after[0] - x) / out, (after[1] - z) / out];
    if (ax * bx + az * bz > 0.9) { // part of a curve
      const long = Math.hypot(az + bz, ax + bx);
      return [{ x, z, nx: (az + bz) / long, nz: -(ax + bx) / long }];
    }
    const cut = Math.min(radius, into * 0.35, out * 0.35);
    return [{ x: x - ax * cut, z: z - az * cut, nx: az, nz: -ax }, { x: x + bx * cut, z: z + bz * cut, nx: bz, nz: -bx }];
  });
}

/** The outline with real curves at its corners, for shapes that lie flat. */
function softened(outline: SitePoint[]): SitePoint[] {
  if (outline.length > 40) return outline; // already as detailed as a curve
  return outline.flatMap(([x, z], index) => {
    const [before, after] = [outline[(index + outline.length - 1) % outline.length], outline[(index + 1) % outline.length]];
    const [into, out] = [Math.hypot(x - before[0], z - before[1]), Math.hypot(after[0] - x, after[1] - z)];
    const cut = Math.min(0.7, into * 0.35, out * 0.35);
    return [0, 0.25, 0.5, 0.75, 1].map((share): SitePoint => {
      const [one, two] = [((1 - share) ** 2 * cut) / into, (share ** 2 * cut) / out];
      return [x + (before[0] - x) * one + (after[0] - x) * two, z + (before[1] - z) * one + (after[1] - z) * two];
    });
  });
}

const grown = (corners: Corner[], by: number): Corner[] => corners.map((corner) => ({ ...corner, x: corner.x + corner.nx * by, z: corner.z + corner.nz * by }));
const flatPoints = (corners: Corner[]) => corners.map(({ x, z }): SitePoint => [x, z]);

export function isInside([x, z]: SitePoint, outline: readonly SitePoint[]): boolean {
  let inside = false;
  for (let index = 0, before = outline.length - 1; index < outline.length; before = index++) {
    const [[ax, az], [bx, bz]] = [outline[index], outline[before]];
    if (az > z !== bz > z && x < ((bx - ax) * (z - az)) / (bz - az) + ax) inside = !inside;
  }
  return inside;
}

function nearestOn([x, z]: SitePoint, [ax, az]: SitePoint, [bx, bz]: SitePoint): SitePoint {
  const long = (bx - ax) ** 2 + (bz - az) ** 2;
  const share = long ? clamp(((x - ax) * (bx - ax) + (z - az) * (bz - az)) / long, 0, 1) : 0;
  return [ax + (bx - ax) * share, az + (bz - az) * share];
}
function distanceTo(at: SitePoint, a: SitePoint, b: SitePoint): number {
  const [x, z] = nearestOn(at, a, b);
  return Math.hypot(at[0] - x, at[1] - z);
}

/** The shares of a line from here where it enters and leaves the box, or null when it passes by. Runs thousands of times. */
function meets(from: SitePoint, dx: number, dz: number, box: Clearing): [enters: number, leaves: number] | null {
  const x = from[0];
  const z = from[1];
  let enters = -Infinity;
  let leaves = Infinity;
  if (Math.abs(dx) < 1e-9) {
    if (x <= box.left || x >= box.right) return null;
  } else {
    enters = Math.min((box.left - x) / dx, (box.right - x) / dx);
    leaves = Math.max((box.left - x) / dx, (box.right - x) / dx);
  }
  if (Math.abs(dz) < 1e-9) {
    if (z <= box.back || z >= box.front) return null;
  } else {
    enters = Math.max(enters, Math.min((box.back - z) / dz, (box.front - z) / dz));
    leaves = Math.min(leaves, Math.max((box.back - z) / dz, (box.front - z) / dz));
  }
  return enters < leaves ? [enters, leaves] : null;
}

/** The parts of a line outside the box. */
export function cutLine(line: SitePoint[], box: Clearing): SitePoint[][] {
  const parts: SitePoint[][] = [];
  let part: SitePoint[] = [];
  const end = () => { if (part.length > 1) parts.push(part); part = []; };
  for (let index = 1; index < line.length; index++) {
    const [from, to] = [line[index - 1], line[index]];
    const [dx, dz] = [to[0] - from[0], to[1] - from[1]];
    const at = (share: number): SitePoint => [from[0] + dx * share, from[1] + dz * share];
    const hit = meets(from, dx, dz, box);
    if (!hit || hit[0] >= 1 || hit[1] <= 0) {
      if (!part.length) part.push(from);
      part.push(to);
      continue;
    }
    if (hit[0] > 0) { if (!part.length) part.push(from); part.push(at(hit[0])); }
    end();
    if (hit[1] < 1) part.push(at(hit[1]), to);
  }
  end();
  return parts;
}

/** The parts of a triangle outside the box: beside it, behind it and before it. */
export function cutFace(face: SitePoint[], box: Clearing): SitePoint[][] {
  if (face.every(([x]) => x <= box.left) || face.every(([x]) => x >= box.right) || face.every(([, z]) => z <= box.back) || face.every(([, z]) => z >= box.front)) return [face];
  const keep = (points: SitePoint[], axis: 0 | 1, limit: number, sign: 1 | -1) => points.flatMap((point, index): SitePoint[] => {
    const next = points[(index + 1) % points.length];
    const [here, there] = [(point[axis] - limit) * sign, (next[axis] - limit) * sign];
    const share = here / (here - there);
    const crossing: SitePoint[] = here * there < 0 ? [[point[0] + (next[0] - point[0]) * share, point[1] + (next[1] - point[1]) * share]] : [];
    return here >= 0 ? [point, ...crossing] : crossing;
  });
  const between = keep(keep(face, 0, box.left, 1), 0, box.right, -1);
  return [keep(face, 0, box.left, -1), keep(face, 0, box.right, 1), keep(between, 1, box.back, -1), keep(between, 1, box.front, 1)].filter((part) => part.length > 2);
}

// ---------- What gets drawn ----------

/** All triangles of one paint. */
class Pile {
  private place = new Float32Array(9 * 1024);
  private facing = new Float32Array(9 * 1024);
  private used = 0;

  point(x: number, y: number, z: number, nx: number, ny: number, nz: number) {
    if (this.used + 3 > this.place.length) {
      const [place, facing] = [new Float32Array(this.place.length * 2), new Float32Array(this.place.length * 2)];
      place.set(this.place);
      facing.set(this.facing);
      [this.place, this.facing] = [place, facing];
    }
    this.place[this.used] = x; this.facing[this.used++] = nx;
    this.place[this.used] = y; this.facing[this.used++] = ny;
    this.place[this.used] = z; this.facing[this.used++] = nz;
  }

  /** Walls between two outlines with as many corners. `soft` turns the light from the wall to the roof. */
  sides(low: Corner[], bottom: number, high: Corner[], top: number, soft = false) {
    const [side, up] = soft ? [0, 1] : [1, 0];
    for (let index = 0; index < low.length; index++) {
      const next = (index + 1) % low.length;
      const [a, b, c, d] = [low[index], low[next], high[next], high[index]];
      this.point(a.x, bottom, a.z, a.nx, 0, a.nz);
      this.point(d.x, top, d.z, d.nx * side, up, d.nz * side);
      this.point(c.x, top, c.z, c.nx * side, up, c.nz * side);
      this.point(a.x, bottom, a.z, a.nx, 0, a.nz);
      this.point(c.x, top, c.z, c.nx * side, up, c.nz * side);
      this.point(b.x, bottom, b.z, b.nx, 0, b.nz);
    }
  }

  /** A flat piece looking up, whichever way round its points come. */
  flat(points: readonly SitePoint[], y: number) {
    for (let index = 2; index < points.length; index++) {
      const a = points[0];
      const b = points[index - 1];
      const c = points[index];
      const turned = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]) > 0;
      const [second, third] = turned ? [c, b] : [b, c];
      this.point(a[0], y, a[1], 0, 1, 0);
      this.point(second[0], y, second[1], 0, 1, 0);
      this.point(third[0], y, third[1], 0, 1, 0);
    }
  }

  lid(corners: Corner[], faces: number[][], y: number) {
    for (const face of faces) this.flat(face.map((index): SitePoint => [corners[index].x, corners[index].z]), y);
  }

  /** A leaning flat piece, lit by the way it leans. */
  leaning(points: [number, number, number][]) {
    const [[ax, ay, az], [bx, by, bz], [cx, cy, cz]] = points;
    const normal = [(by - ay) * (cz - az) - (bz - az) * (cy - ay), (bz - az) * (cx - ax) - (bx - ax) * (cz - az), (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)];
    const long = (Math.hypot(...normal) || 1) * (normal[1] < 0 ? -1 : 1);
    const [nx, ny, nz] = normal.map((part) => part / long);
    for (let index = 2; index < points.length; index++) {
      const face = long < 0 ? [points[0], points[index], points[index - 1]] : [points[0], points[index - 1], points[index]];
      for (const [x, y, z] of face) this.point(x, y, z, nx, ny, nz);
    }
  }

  mesh(material: Material): Mesh | null {
    if (!this.used) return null;
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(this.place.slice(0, this.used), 3));
    geometry.setAttribute("normal", new BufferAttribute(this.facing.slice(0, this.used), 3));
    return new Mesh(geometry, material);
  }
}

type Piles = (material: Material) => Pile;

/** Which ground is taken, in squares of half a unit. Asking it is much faster than asking every outline. */
class Taken {
  private readonly across = REACH * 4;
  private readonly cells = new Uint8Array(this.across * this.across);

  mark(points: readonly SitePoint[], margin: number) {
    let [back, front] = [Infinity, -Infinity];
    for (const [, z] of points) { back = Math.min(back, z); front = Math.max(front, z); }
    for (let row = this.cell(back); row <= this.cell(front); row++) {
      const z = (row + 0.5) / 2 - REACH;
      const crossings: number[] = [];
      for (let index = 0, before = points.length - 1; index < points.length; before = index++) {
        const [a, b] = [points[index], points[before]];
        if (a[1] > z !== b[1] > z) crossings.push(((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]);
      }
      crossings.sort((one, two) => one - two);
      for (let pair = 1; pair < crossings.length; pair += 2) {
        if (crossings[pair] < -REACH || crossings[pair - 1] > REACH) continue;
        this.cells.fill(1, row * this.across + this.cell(crossings[pair - 1]), row * this.across + this.cell(crossings[pair]) + 1);
      }
    }
    points.forEach((point, index) => this.markLine(point, points[(index + 1) % points.length], margin));
  }

  markLine(from: SitePoint, to: SitePoint, half: number) {
    const steps = Math.max(1, Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) * 2));
    for (let step = 0; step <= steps; step++) {
      const [x, z] = [from[0] + ((to[0] - from[0]) * step) / steps, from[1] + ((to[1] - from[1]) * step) / steps];
      if (Math.max(Math.abs(x), Math.abs(z)) > REACH + 2) continue;
      const [left, right] = [this.cell(x - half), this.cell(x + half) + 1];
      for (let row = this.cell(z - half); row <= this.cell(z + half); row++) this.cells.fill(1, row * this.across + left, row * this.across + right);
    }
  }

  has(x: number, z: number, around = 0): boolean {
    const [left, right, last] = [this.cell(x - around), this.cell(x + around), this.cell(z + around)];
    for (let row = this.cell(z - around); row <= last; row++) {
      for (let column = left; column <= right; column++) if (this.cells[row * this.across + column]) return true;
    }
    return false;
  }

  private cell(at: number) { return clamp(Math.floor((at + REACH) * 2), 0, this.across - 1); }
}

const DISC = Array.from({ length: 16 }, (_, index): SitePoint => [Math.cos((index * Math.PI) / 8), Math.sin((index * Math.PI) / 8)]);

/** Straight pieces with their joins filled, so that no bend shows a gap. */
function ribbon(pile: Pile, line: SitePoint[], width: number, y: number, roundEnds = true) {
  const half = width / 2;
  const disc = ([x, z]: SitePoint) => pile.flat(DISC.map(([dx, dz]): SitePoint => [x + dx * half, z + dz * half]), y);
  let before: SitePoint | null = null;
  for (let index = 1; index < line.length; index++) {
    const [[ax, az], [bx, bz]] = [line[index - 1], line[index]];
    const long = Math.hypot(bx - ax, bz - az);
    if (long < 1e-4) continue;
    const [dx, dz] = [(bx - ax) / long, (bz - az) / long];
    const [sideX, sideZ] = [dz * half, -dx * half];
    if (before ? before[0] * dx + before[1] * dz < 0.9999 : roundEnds) disc([ax, az]);
    pile.flat([[ax + sideX, az + sideZ], [bx + sideX, bz + sideZ], [bx - sideX, bz - sideZ], [ax - sideX, az - sideZ]], y);
    before = [dx, dz];
  }
  if (roundEnds && before) disc(line[line.length - 1]);
}

/** Every so many units along a line: where, and which way it runs. */
function along(line: SitePoint[], every: number, start: number, visit: (x: number, z: number, dx: number, dz: number, index: number) => void) {
  let [next, count] = [start, 0];
  for (let index = 1; index < line.length; index++) {
    const [[ax, az], [bx, bz]] = [line[index - 1], line[index]];
    const long = Math.hypot(bx - ax, bz - az);
    if (long < 1e-6) continue;
    for (; next < long; next += every) visit(ax + ((bx - ax) * next) / long, az + ((bz - az) * next) / long, (bx - ax) / long, (bz - az) / long, count++);
    next -= long;
  }
}

// ---------- Buildings ----------

/** How tall a building may be so that the usual camera still sees the hall behind it. */
export function tallest(outline: SitePoint[], hall: HallSize): number {
  const box = { left: hall.left - 0.6, right: hall.right + 0.6, back: hall.back - 0.6, front: hall.front + 0.5 };
  let limit = Infinity;
  outline.forEach(([x, z], index) => {
    const [nextX, nextZ] = outline[(index + 1) % outline.length];
    for (const share of [0, 0.25, 0.5, 0.75]) {
      const at: SitePoint = [x + (nextX - x) * share, z + (nextZ - z) * share];
      const hit = meets(at, -VIEW.x, -VIEW.z, box);
      if (hit && hit[0] > 0) limit = Math.min(limit, hit[0] * VIEW.rise);
      const away = Math.hypot(Math.max(box.left - at[0], 0, at[0] - box.right), Math.max(box.back - at[1], 0, at[1] - box.front));
      limit = Math.min(limit, 1.6 + away * 0.8); // seen from other sides
    }
  });
  return limit;
}

/** What the map says, or a believable guess that stays the same. */
export function metresTall({ height, levels, kind }: Pick<SiteBuilding, "height" | "levels" | "kind">, area: number, luck: number): number {
  if (height && height > 0) return clamp(height, 2.5, 300);
  if (levels && levels > 0) return clamp(levels, 1, 90) * (kind === "industrial" ? 4.5 : 3.2) + 1;
  if (kind === "tower") return 26 + luck * 24;
  if (kind === "house") return 5.6 + luck * 1.8;
  if (kind === "industrial") return (area < 400 ? 6 : 8.5) + luck * 3;
  return (area < 250 ? 5 : area < 2000 ? 7.5 : 10) + luck * 3.5;
}

const middleOf = (points: readonly SitePoint[]): SitePoint => {
  const [xs, zs] = [points.map(([x]) => x), points.map(([, z]) => z)];
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...zs) + Math.max(...zs)) / 2];
};

/** The rectangle around an outline along its longest side: its middle, direction and size. */
function boxAround(outline: SitePoint[]) {
  let [dx, dz, longest] = [1, 0, 0];
  outline.forEach(([x, z], index) => {
    const [nextX, nextZ] = outline[(index + 1) % outline.length];
    const long = Math.hypot(nextX - x, nextZ - z);
    if (long > longest) [dx, dz, longest] = [(nextX - x) / long, (nextZ - z) / long, long];
  });
  const [us, vs] = [outline.map(([x, z]) => x * dx + z * dz), outline.map(([x, z]) => z * dx - x * dz)];
  const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
  if (u1 - u0 < v1 - v0) return { dx: -dz, dz: dx, u: (v0 + v1) / 2, v: -(u0 + u1) / 2, long: v1 - v0, wide: u1 - u0 };
  return { dx, dz, u: (u0 + u1) / 2, v: (v0 + v1) / 2, long: u1 - u0, wide: v1 - v0 };
}

function drawBuilding(piles: Piles, paints: Paints, outline: SitePoint[], tall: number, kind: SiteBuilding["kind"], luck: number, storey: number, season: Season): boolean {
  const frame = boxAround(outline);
  const small = Math.min(frame.long, frame.wide);
  const corners = rounded(outline, clamp(small * 0.12, 0.03, 0.24));
  const faces = triangles(flatPoints(corners));
  if (!faces) return false;
  const wall = piles(paints.wall);
  const at = (u: number, v: number): SitePoint => [(frame.u + u) * frame.dx - (frame.v + v) * frame.dz, (frame.u + u) * frame.dz + (frame.v + v) * frame.dx];
  const crate = (u: number, v: number, long: number, wide: number, bottom: number, high: number, material: Material, corner = 0.2) => {
    const sides = rounded([at(u - long / 2, v - wide / 2), at(u + long / 2, v - wide / 2), at(u + long / 2, v + wide / 2), at(u - long / 2, v + wide / 2)], Math.min(long, wide) * corner);
    const pile = piles(material);
    pile.sides(sides, bottom, sides, bottom + high);
    pile.flat(flatPoints(sides), bottom + high);
  };

  const foot = grown(corners, clamp(small * 0.05, 0.04, 0.18));
  wall.sides(foot, LEVEL.ground, foot, 0.055);
  wall.lid(foot, faces, 0.055);

  const full = Math.abs(twiceArea(outline)) / 2 / (frame.long * frame.wide);
  if (kind === "house" && full > 0.8) {
    const eaves = tall * 0.62;
    wall.sides(corners, 0.055, corners, eaves + 0.02);
    const glass = grown(corners, 0.01);
    piles(paints.windows).sides(glass, eaves * 0.42, glass, eaves * 0.72);
    const over = clamp(small * 0.06, 0.03, 0.14);
    const [u, v] = [frame.long / 2 + over, frame.wide / 2 + over];
    const ridge = Math.max(0, u - v * (luck < 0.5 && frame.long < frame.wide * 2.5 ? 1 : 0.15)); // some roofs lean in on all sides
    const tiles = piles(season === "winter" ? paints.snow : luck < 0.3 && small < 5 ? paints.orange : luck < 0.62 ? paints.shutter : paints.roof);
    const point = (across: number, deep: number, y: number): [number, number, number] => { const [x, z] = at(across, deep); return [x, y, z]; };
    const edge = rounded([at(-u, -v), at(u, -v), at(u, v), at(-u, v)], 0.02);
    const trim = clamp(tall * 0.05, 0.02, 0.07);
    tiles.sides(edge, eaves, edge, eaves + trim);
    const [left, right] = [point(-ridge, 0, tall), point(ridge, 0, tall)];
    const [a, b, c, d] = [point(-u, -v, eaves + trim), point(u, -v, eaves + trim), point(u, v, eaves + trim), point(-u, v, eaves + trim)];
    tiles.leaning([a, b, right, left]);
    tiles.leaning([c, d, left, right]);
    tiles.leaning([b, c, right]);
    tiles.leaning([d, a, left]);
    return true;
  }

  const bevel = Math.min(0.06, small * 0.05, tall * 0.1);
  const top = grown(corners, -bevel);
  if (kind === "tower" || tall > Math.max(2.6, small * 0.9)) {
    const cap = Math.min(0.36, tall * 0.14);
    const floors = clamp(Math.round((tall - cap) / clamp(storey, 0.42, 0.75)), 1, 14);
    const step = (tall - cap - 0.055) / floors;
    const glass = grown(corners, -Math.min(0.05, bevel));
    for (let floor = 0; floor < floors; floor++) {
      const bottom = 0.055 + floor * step;
      piles(floor % 3 === 2 ? paints.paleWindows : paints.windows).sides(glass, bottom, glass, bottom + step);
      if (!floor) continue;
      wall.sides(corners, bottom - step * 0.09, corners, bottom + step * 0.09);
      wall.sides(corners, bottom + step * 0.09, glass, bottom + step * 0.09 + 0.001, true); // the upper side of the sill
    }
    wall.sides(corners, tall - cap, corners, tall - bevel);
  } else {
    wall.sides(corners, 0.055, corners, tall - bevel);
    const band = grown(corners, 0.012);
    piles(kind === "industrial" ? (luck < 0.72 ? paints.band : paints.greenBand) : luck < 0.5 ? paints.windows : paints.paleWindows)
      .sides(band, tall * 0.42, band, tall * 0.68);
  }
  wall.sides(corners, tall - bevel, top, tall, true);
  wall.lid(top, faces, tall);

  const inner = small > 0.7 ? inset(outline, clamp(small * 0.09, 0.09, 0.24)) : null;
  const panel = inner && rounded(inner, clamp(small * 0.08, 0.03, 0.18));
  const panelFaces = panel && triangles(flatPoints(panel));
  if (!panel || !panelFaces) return true;
  const roofTop = tall + 0.04;
  const roof = piles(paints.roof);
  roof.sides(panel, tall, panel, roofTop);
  roof.lid(panel, panelFaces, roofTop);

  // Machines and solar panels, only where a whole rectangle of roof is there to carry them
  if (full < 0.86 || small < 1.5) return true;
  if (luck < 0.34 && frame.long > 2.6) {
    const [columns, rows] = [clamp(Math.floor((frame.long * 0.62) / 0.52), 3, 9), clamp(Math.floor((frame.wide * 0.56) / 0.6), 2, 5)];
    for (let column = 0; column < columns; column++) for (let row = 0; row < rows; row++) {
      crate((column - (columns - 1) / 2) * 0.5, (row - (rows - 1) / 2) * 0.58, 0.44, 0.48, roofTop, 0.05, paints.solar, 0.05);
    }
  } else if (luck < 0.78 || small > 3) {
    const size = Math.min(1, small / 3);
    const [u, v] = [-frame.long * 0.2, -frame.wide * 0.1];
    crate(u, v, 1.5 * size, 0.95 * size, roofTop, 0.15 * size, paints.wall);
    crate(u - 0.3 * size, v, 0.3 * size, 0.3 * size, roofTop + 0.15 * size, 0.18 * size, paints.orange);
    crate(u + 0.2 * size, v, 0.3 * size, 0.3 * size, roofTop + 0.15 * size, 0.18 * size, paints.mint);
    if (frame.long > 3.2) crate(frame.long * 0.22, frame.wide * 0.08, frame.long * 0.24, frame.wide * 0.4, roofTop, 0.06, paints.wall);
  }
  return true;
}

// ---------- The way of the truck ----------

const WAITING = 6; // seconds between two trips
const SPEED = 1.7;

/** The road past the hall, followed straight on at each crossing for as long as it goes. */
export function wayPast(roads: SitePoint[][], hall: HallSize): SitePoint[] | null {
  const key = ([x, z]: SitePoint) => `${Math.round(x * 20)},${Math.round(z * 20)}`;
  const places = new Map<string, { at: SitePoint; next: Set<string> }>();
  const place = (at: SitePoint) => {
    const known = places.get(key(at)) ?? { at, next: new Set<string>() };
    places.set(key(at), known);
    return known;
  };
  for (const road of roads) for (let index = 1; index < road.length; index++) {
    const [from, to] = [key(road[index - 1]), key(road[index])];
    if (from === to) continue;
    place(road[index - 1]).next.add(to);
    place(road[index]).next.add(from);
  }
  const door: SitePoint = [(hall.left + hall.right) / 2, hall.front];
  const starts = [...places].flatMap(([from, { at, next }]) => [...next].filter((to) => from < to)
    .map((to) => ({ from, to, away: distanceTo(door, at, places.get(to)!.at) }))).sort((a, b) => a.away - b.away).slice(0, 40);

  const outward = ([x, z]: SitePoint) => Math.hypot(x - door[0], z - door[1]);
  let best: { way: SitePoint[]; score: number } | null = null;
  for (const { from, to, away } of starts) {
    const seen = new Set([from, to]);
    const follow = (before: string, here: string) => {
      const way: SitePoint[] = [];
      for (let step = 0; step < 600; step++) {
        const [a, b] = [places.get(before)!.at, places.get(here)!];
        const [dx, dz] = [b.at[0] - a[0], b.at[1] - a[1]];
        let [chosen, straightest] = ["", 0.35];
        for (const option of b.next) {
          if (seen.has(option)) continue;
          const [ox, oz] = [places.get(option)!.at[0] - b.at[0], places.get(option)!.at[1] - b.at[1]];
          const straight = (dx * ox + dz * oz) / (Math.hypot(dx, dz) * Math.hypot(ox, oz) || 1);
          if (straight > straightest) [chosen, straightest] = [option, straight];
        }
        if (!chosen || outward(b.at) > REACH) break;
        seen.add(chosen);
        way.push(places.get(chosen)!.at);
        [before, here] = [here, chosen];
      }
      return way;
    };
    const way = [...follow(to, from).reverse(), places.get(from)!.at, places.get(to)!.at, ...follow(from, to)];
    const ends = Math.min(outward(way[0]), outward(way[way.length - 1]));
    const score = Math.min(ends, 30) - away * 1.5;
    if (ends > 12 && (!best || score > best.score)) best = { way, score };
  }
  return best && best.way;
}

/** Corners made round, so that the truck turns instead of jumping round. */
function smooth(way: SitePoint[]): SitePoint[] {
  let line: SitePoint[] = [way[0]];
  along(way, 0.4, 0.4, (x, z) => line.push([x, z]));
  for (let round = 0; round < 7; round++) {
    line = line.map(([x, z], index): SitePoint => {
      if (index === 0 || index === line.length - 1) return [x, z];
      const [before, after] = [line[index - 1], line[index + 1]];
      return [(before[0] + 2 * x + after[0]) / 4, (before[1] + 2 * z + after[1]) / 4];
    });
  }
  return line;
}

function driver(way: SitePoint[] | null, keepLeft: number, size: number): Surroundings["drive"] {
  if (!way) return (truck) => { truck.visible = false; };
  const line = smooth(way);
  const reached = [0];
  for (let index = 1; index < line.length; index++) reached.push(reached[index - 1] + Math.hypot(line[index][0] - line[index - 1][0], line[index][1] - line[index - 1][1]));
  const whole = reached[reached.length - 1];
  const at = (distance: number): SitePoint => {
    let [low, high] = [0, reached.length - 1];
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (reached[middle] <= distance) low = middle; else high = middle;
    }
    const share = (distance - reached[low]) / (reached[high] - reached[low] || 1);
    return [line[low][0] + (line[high][0] - line[low][0]) * share, line[low][1] + (line[high][1] - line[low][1]) * share];
  };
  return (truck, seconds) => {
    const distance = ((seconds + 9) * SPEED + whole * 0.4) % (whole + WAITING * SPEED);
    truck.visible = distance < whole;
    if (!truck.visible) return;
    const [back, front] = [at(Math.max(0, distance - 0.7 * size)), at(Math.min(whole, distance + 0.7 * size))];
    const [dx, dz] = [front[0] - back[0], front[1] - back[1]];
    const long = Math.hypot(dx, dz) || 1;
    truck.position.set((back[0] + front[0]) / 2 + (dz / long) * keepLeft, 0.045, (back[1] + front[1]) / 2 - (dx / long) * keepLeft);
    truck.rotation.y = Math.atan2(-dz, dx);
    truck.scale.setScalar(size * clamp(Math.min(distance, whole - distance) / 1.5, 0.001, 1)); // in case the road ends in sight
  };
}

// ---------- Trees ----------

interface Tree { x: number; z: number; size: number; pine: boolean; turn: number }

/** Many copies of one shape. */
function copies(shape: BufferGeometry, material: Material, trees: Tree[]): InstancedMesh {
  const mesh = new InstancedMesh(shape, material, trees.length);
  const spot = new Object3D();
  trees.forEach(({ x, z, size, turn }, index) => {
    spot.position.set(x, 0, z);
    spot.rotation.y = turn * Math.PI * 2;
    spot.scale.setScalar(size);
    spot.updateMatrix();
    mesh.setMatrixAt(index, spot.matrix);
  });
  mesh.receiveShadow = true;
  return mesh;
}

/** The trees of the drawn campus with fewer triangles, since a real place has many more of them. */
function plantTrees(object: Group, trees: Tree[], paints: Paints, season: Season, near: boolean) {
  const round = (detail: number, radius: number, x: number, y: number, z: number) => {
    const ball = new IcosahedronGeometry(radius, detail);
    return ball.translate(x, 0.05 + y, z);
  };
  const cone = (profile: number[][], up: number) => new LatheGeometry(profile.map(([x, y]) => new Vector2(x, y)), near ? 12 : 7).translate(0, 0.05 + up, 0);
  const add = (shape: BufferGeometry, material: Material, some: Tree[], casts = true) => {
    const mesh = copies(shape, material, some);
    mesh.castShadow = casts;
    object.add(mesh);
  };
  const pines = trees.filter((tree) => tree.pine);
  const leafy = trees.filter((tree) => !tree.pine);
  if (trees.length) add(new CylinderGeometry(0.075, 0.075, 0.9, near ? 8 : 4, 1, true).translate(0, 0.45, 0), paints.trunk, trees);
  if (leafy.length) {
    add(mergeGeometries(near ? [round(2, 0.5, 0, 1.2, 0), round(2, 0.36, 0.34, 1.05, 0.12), round(2, 0.36, 0.02, 1.08, -0.34)]
      : [round(1, 0.56, 0.08, 1.14, -0.05)]), paints.crown, leafy);
    add(mergeGeometries(near ? [round(2, 0.37, -0.33, 1.08, 0.1), round(2, 0.34, 0.05, 1.02, 0.36), round(2, 0.34, 0.1, 1.55, 0.04)]
      : [round(1, 0.46, -0.2, 1.34, 0.16)]), paints.paleCrown, leafy);
    if (near && season !== "winter") { // what has dropped around them
      const dropped = Array.from({ length: 16 }, (_, piece) => {
        const away = Math.sqrt((piece + 1) / 16) * 1.05;
        return new CircleGeometry(0.05 + (piece % 3) * 0.012, 5).rotateX(-Math.PI / 2).translate(Math.cos(piece * 2.4) * away, 0.05, Math.sin(piece * 2.4) * away);
      });
      add(mergeGeometries(dropped), paints.litter, leafy, false);
    }
  }
  if (!pines.length) return;
  const layers: [number, number, number, Material][] = [[0.52, 0.8, 0.7, paints.lowLeaf], [0.42, 0.72, 1.12, paints.middleLeaf], [0.3, 0.7, 1.52, paints.topLeaf]];
  for (const [radius, height, middle, leaf] of layers) {
    add(cone(near ? [[0, -height / 2], [radius * 0.8, -height / 2], [radius, -height / 2 + 0.09], [radius * 0.55, -height * 0.05], [0.04, height / 2], [0, height / 2]]
      : [[radius * 0.8, -height / 2], [radius, -height / 2 + 0.09], [0, height / 2]], middle), leaf, pines);
  }
  if (season !== "winter") return;
  add(mergeGeometries(layers.map(([radius, height, middle]) =>
    cone([[radius * 0.64, -height * 0.02], [radius * 0.52, height * 0.07], [0, height / 2 + 0.05]], middle))), paints.snow, pines, false);
}

// ---------- The whole site ----------

export function buildRealSite(hall: HallSize, paints: Paints, season: Season, site: FloorSite): Surroundings {
  const object = new Group();
  const heaps = new Map<Material, Pile>();
  const pileOf: Piles = (material) => {
    const known = heaps.get(material) ?? new Pile();
    heaps.set(material, known);
    return known;
  };
  const ground = new Map<Material, Pile>(); // lies flat and throws no shadow
  const groundOf: Piles = (material) => {
    const known = ground.get(material) ?? new Pile();
    ground.set(material, known);
    return known;
  };
  paints.water.color.set(season === "winter" ? "#cfe0ee" : "#8fc4e6");

  const [scale, place, clear] = [siteScale(site.building, hall), placer(site, hall), clearing(hall)];
  const upward = Math.sqrt(scale * 0.2); // the hall is drawn taller than it is, and so is everything near it
  const middle: SitePoint = [(hall.left + hall.right) / 2, (hall.back + hall.front) / 2];
  const away = ([x, z]: SitePoint) => Math.hypot(x - middle[0], z - middle[1]);
  const taken = new Taken();
  taken.mark([[clear.left, clear.back], [clear.right, clear.back], [clear.right, clear.front], [clear.left, clear.front]], 0);

  // Buildings
  const standing: SitePoint[][] = [];
  for (const building of site.buildings) {
    if (!Array.isArray(building.outline) || !building.outline.every(isPoint) || building.outline.length < 3) continue;
    const real = middleOf(building.outline);
    const here = place(real);
    if (away(here) > REACH) continue;
    const outline = tidyOutline(building.outline.map(([x, z]): SitePoint => [here[0] + (x - real[0]) * scale, here[1] + (z - real[1]) * scale]));
    if (!outline || outline.some((point, index) => {
      const next = outline[(index + 1) % outline.length];
      const hit = meets(point, next[0] - point[0], next[1] - point[1], clear);
      return hit && hit[0] < 1 && hit[1] > 0;
    }) || isInside(middle, outline)) continue;
    const luck = chance(Math.round(real[0]), Math.round(real[1]));
    const area = twiceArea(outline) / 2 / scale ** 2;
    const natural = metresTall(building, area, luck) * upward;
    const eased = natural > 3 ? 3 + (natural - 3) ** 0.75 : natural; // towers stay toys
    const tall = Math.max(0.28, Math.min(eased, 11, away(here) > 45 ? Infinity : tallest(outline, hall)));
    if (!drawBuilding(pileOf, paints, outline, tall, building.kind, luck, 3.4 * upward, season)) continue;
    standing.push(outline);
    taken.mark(outline, 0.45);
  }

  // Roads. Where the map ends they run on into the haze.
  const sound = site.roads.filter(({ line, kind }) => Array.isArray(line) && line.length > 1 && line.every(isPoint) && ROADS[kind]);
  const extent = sound.reduce((most, road) => road.line.reduce((far, [x, z]) => Math.max(far, Math.hypot(x, z)), most), 0);
  const roads = sound.flatMap((road) => {
    const line: SitePoint[] = [];
    road.line.forEach((to, index) => {
      const from = road.line[index - 1];
      // Short pieces, because the ground is stretched beside the hall
      const steps = from ? clamp(Math.ceil((Math.hypot(to[0] - from[0], to[1] - from[1]) * scale) / 3), 1, 60) : 1;
      for (let step = 1; step <= steps; step++) line.push(place(from ? [from[0] + ((to[0] - from[0]) * step) / steps, from[1] + ((to[1] - from[1]) * step) / steps] : to));
    });
    if (road.kind !== "path") {
      const onwards = (end: SitePoint, before: SitePoint, last: SitePoint): SitePoint | null => {
        const [dx, dz] = [last[0] - before[0], last[1] - before[1]];
        const long = Math.hypot(dx, dz);
        const room = REACH + 14 - away(last);
        return Math.hypot(...end) > extent * 0.93 && room > 1 && long > 0.01 ? [last[0] + (dx / long) * room, last[1] + (dz / long) * room] : null;
      };
      const [before, after] = [onwards(road.line[0], line[1], line[0]), onwards(road.line[road.line.length - 1], line[line.length - 2], line[line.length - 1])];
      if (before) line.unshift(before);
      if (after) line.push(after);
    }
    const { metres, least, most } = ROADS[road.kind];
    return line.some((point) => away(point) < REACH + 10) ? [{ kind: road.kind, line, width: clamp(metres * scale, least, most) }] : [];
  });
  const drivable: { line: SitePoint[]; width: number }[] = [];
  for (const { kind, line, width } of roads) {
    const box = { left: clear.left + width / 2 - 0.4, right: clear.right - width / 2 + 0.4, back: clear.back + width / 2 - 0.4, front: clear.front - width / 2 + 0.4 };
    for (const part of cutLine(line, box)) {
      const pave = groundOf(kind === "path" ? paints.floor : paints.road);
      ribbon(pave, part, width, LEVEL[kind]);
      if (kind !== "path" || away(part[0]) < 30) for (let index = 1; index < part.length; index++) taken.markLine(part[index - 1], part[index], width / 2 + 0.1);
      if (kind === "rail") {
        along(part, 0.34, 0.1, (x, z, dx, dz) => {
          if (away([x, z]) < 40) ribbon(groundOf(paints.wall), [[x - dz * width * 0.36, z + dx * width * 0.36], [x + dz * width * 0.36, z - dx * width * 0.36]], 0.08, LEVEL.rail + 0.005, false);
        });
        for (const side of [-1, 1]) {
          const beside = part.map(([x, z], index): SitePoint => {
            const [[ax, az], [bx, bz]] = [part[Math.max(0, index - 1)], part[Math.min(part.length - 1, index + 1)]];
            const long = Math.hypot(bx - ax, bz - az) || 1;
            return [x + ((bz - az) / long) * side * width * 0.24, z - ((bx - ax) / long) * side * width * 0.24];
          });
          ribbon(groundOf(paints.rubber), beside, 0.035, LEVEL.rail + 0.012, false);
        }
      }
      if (kind === "main" || kind === "street") drivable.push({ line: part, width });
    }
  }

  // Dashes in the middle of the wider roads, but not where another one crosses
  const nearby = drivable.flatMap(({ line, width }) => line.slice(1).map((to, index) => ({ line, width, from: line[index], to })))
    .filter(({ from, to }) => Math.min(away(from), away(to)) < 38);
  for (const { line, width } of drivable) {
    if (width < 0.75) continue;
    along(line, 1.2, 0.6, (x, z, dx, dz) => {
      if (away([x, z]) > 36) return;
      const crossed = nearby.some((other) => other.line !== line && Math.abs(x - other.from[0]) < 5 && Math.abs(z - other.from[1]) < 5
        && Math.abs((other.to[0] - other.from[0]) * dz - (other.to[1] - other.from[1]) * dx) > 0.3 * Math.hypot(other.to[0] - other.from[0], other.to[1] - other.from[1])
        && distanceTo([x, z], other.from, other.to) < other.width / 2 + 0.3);
      if (!crossed) ribbon(groundOf(paints.wall), [[x - dx * 0.27, z - dz * 0.27], [x + dx * 0.27, z + dz * 0.27]], 0.05, LEVEL.mark, false);
    });
  }

  // From the hall to its road
  let gate: { from: SitePoint; to: SitePoint; long: number } | null = null;
  const pavement = { left: hall.left - 0.7, right: hall.right + 0.6, back: hall.back - 1.9, front: hall.front + 0.5 };
  for (const { line } of drivable) for (let index = 1; index < line.length; index++) {
    for (const door of [[middle[0], pavement.front], [middle[0] + 3, pavement.front], [middle[0] - 3, pavement.front], [pavement.right, middle[1]], [pavement.left, middle[1]], [middle[0], pavement.back]] as SitePoint[]) {
      const to = nearestOn(door, line[index - 1], line[index]);
      const long = Math.hypot(to[0] - door[0], to[1] - door[1]);
      const outwards = Math.min(...[0.3, 0.6].map((share) => Number(!meets([door[0] + (to[0] - door[0]) * share, door[1] + (to[1] - door[1]) * share], 1e-12, 1e-12, pavement))));
      if (long > 14 || !outwards || (gate && gate.long <= long)) continue;
      const free = [0.2, 0.4, 0.6, 0.8, 1].every((share) => !standing.some((outline) => isInside([door[0] + (to[0] - door[0]) * share, door[1] + (to[1] - door[1]) * share], outline)));
      if (free) gate = { from: door, to, long };
    }
  }
  if (gate) {
    const { from, to, long } = gate;
    const start: SitePoint = [from[0] - ((to[0] - from[0]) / (long || 1)) * 0.3, from[1] - ((to[1] - from[1]) / (long || 1)) * 0.3];
    ribbon(groundOf(paints.road), [start, to], 1.3, LEVEL.link, false);
    taken.markLine(from, to, 0.8);
  }

  // Grass, water and car parks
  const planted: { outline: SitePoint[]; dense: boolean }[] = [];
  for (const { outline: real, kind } of site.grounds) {
    if (!Array.isArray(real) || !real.every(isPoint)) continue;
    const tidy = tidyOutline(real.map(place));
    const outline = tidy && softened(tidy);
    const faces = outline && triangles(outline);
    if (!outline || !faces) continue;
    const pile = groundOf(kind === "water" ? paints.water : kind === "parking" ? paints.road : paints.lawn);
    const level = kind === "green" ? LEVEL.green : LEVEL[kind];
    if (kind === "parking" && twiceArea(outline) > 700) continue; // more likely a mistake than a car park
    for (const face of faces) for (const part of cutFace(face.map((index) => outline[index]), clear)) pile.flat(part, level);
    if (kind === "water" || kind === "parking") taken.mark(outline, 0.2);
    else planted.push({ outline, dense: kind === "trees" });
    if (kind !== "parking") continue;
    const { dx, dz, u, v, long, wide } = boxAround(outline);
    for (let row = -wide / 2 + 0.5; row < wide / 2; row += 1.5) for (let bay = -long / 2 + 0.3; bay < long / 2; bay += 0.5) {
      const ends = [row - 0.35, row + 0.35].map((deep): SitePoint => [(u + bay) * dx - (v + deep) * dz, (u + bay) * dz + (v + deep) * dx]);
      if (ends.every((end) => isInside(end, outline) && !meets(end, 1e-12, 1e-12, clear))) ribbon(groundOf(paints.wall), ends, 0.035, level + 0.005, false);
    }
  }

  // Trees: in the green, along streets, and in quiet groups where the map knows nothing
  const wishes: (Tree & { rank: number; patch?: SitePoint[] })[] = [];
  const plant = (x: number, z: number, size: number, rank: number, room = 0.35, patch?: SitePoint[]) => {
    const far = away([x, z]);
    if (far > REACH || taken.has(x, z, room)) return;
    if (far < 14 && 1.9 * size > tallest([[x - 0.4, z - 0.4], [x + 0.4, z - 0.4], [x, z + 0.4]], hall)) return;
    wishes.push({ x, z, size, pine: chance(x, z, 5) < 0.36, turn: chance(x, z, 6), rank: rank * (1 + far / 26), patch });
    taken.markLine([x, z], [x, z], 0.3 * size);
  };
  for (const { outline, dense } of planted) {
    const step = dense ? 1.15 : 1.9;
    const [xs, zs] = [outline.map(([x]) => x), outline.map(([, z]) => z)];
    const [x0, x1, z0, z1] = [Math.max(Math.min(...xs), -REACH), Math.min(Math.max(...xs), REACH), Math.max(Math.min(...zs), -REACH), Math.min(Math.max(...zs), REACH)];
    for (let x = Math.ceil(x0 / step) * step; x < x1; x += step) for (let z = Math.ceil(z0 / step) * step; z < z1; z += step) {
      const spot: SitePoint = [x + (chance(x, z, 1) - 0.5) * step * 0.8, z + (chance(x, z, 2) - 0.5) * step * 0.8];
      if (chance(x, z, 3) < (dense ? 0.9 : 0.42) && isInside(spot, outline)) plant(spot[0], spot[1], 0.62 + chance(x, z, 4) * 0.5, chance(x, z, 7));
    }
  }
  for (const { line, width } of drivable) {
    along(line, 2.6, 1.3, (x, z, dx, dz, index) => {
      const side = index % 2 ? 1 : -1;
      if (away([x, z]) < 34 && chance(x, z, 1) < 0.42) plant(x + dz * side * (width / 2 + 0.75), z - dx * side * (width / 2 + 0.75), 0.5 + chance(x, z, 2) * 0.22, 0.2 + chance(x, z, 3) * 0.5, 0.1);
    });
  }
  for (const [step, least, share] of [[5, 1.5, 0.62], [2.5, 0.7, 0.8]]) { // large groups first, small ones into what is left
    for (let x = -REACH; x < REACH; x += step) for (let z = -REACH; z < REACH; z += step) {
      const [cx, cz] = [x + chance(x, z, 11) * step * 0.7, z + chance(x, z, 12) * step * 0.7];
      if (away([cx, cz]) > REACH || chance(x, z, 13) > share || taken.has(cx, cz, least * 1.15)) continue;
      const size = least * (1 + chance(x, z, 14) * 0.6);
      const lean = chance(x, z, 19) * Math.PI;
      const patch = Array.from({ length: 24 }, (_, index): SitePoint => {
        const angle = (index / 24) * Math.PI * 2;
        const out = size * (1 + 0.14 * Math.sin(angle * 2 + x) + 0.06 * Math.sin(angle * 3 + z));
        const [u, v] = [Math.cos(angle) * out, Math.sin(angle) * out * 0.8];
        return [cx + u * Math.cos(lean) - v * Math.sin(lean), cz + u * Math.sin(lean) + v * Math.cos(lean)];
      });
      const count = least > 1 ? 3 + Math.floor(chance(x, z, 15) * 3) : 1 + Math.floor(chance(x, z, 15) * 2);
      for (let tree = 0; tree < count; tree++) {
        const [angle, out] = [tree * 2.4 + chance(x, z, 16) * 6, size * 0.75 * Math.sqrt((tree + 0.4) / 5)];
        plant(cx + Math.cos(angle) * out, cz + Math.sin(angle) * out, 0.6 + chance(x + tree, z, 17) * 0.55, 0.15 + chance(x, z + tree, 18) * 0.6, 0, patch);
      }
      taken.markLine([cx, cz], [cx, cz], size);
    }
  }
  const trees = wishes.sort((a, b) => a.rank - b.rank).slice(0, MOST_TREES).sort((a, b) => away([a.x, a.z]) - away([b.x, b.z]));
  for (const patch of new Set(trees.map((tree) => tree.patch))) if (patch) groundOf(paints.lawn).flat(patch, LEVEL.trees + 0.004);
  plantTrees(object, trees.slice(0, NEAR_TREES), paints, season, true);
  plantTrees(object, trees.slice(NEAR_TREES), paints, season, false);

  for (const [material, pile] of heaps) {
    const mesh = pile.mesh(material);
    if (!mesh) continue;
    mesh.castShadow = mesh.receiveShadow = true;
    object.add(mesh);
  }
  for (const [material, pile] of ground) {
    const mesh = pile.mesh(material);
    if (!mesh) continue;
    mesh.receiveShadow = true;
    object.add(mesh);
  }
  const plain = new Mesh(new PlaneGeometry(200, 200), paints.ground);
  plain.rotation.x = -Math.PI / 2;
  plain.position.y = LEVEL.ground;
  plain.receiveShadow = true;
  object.add(plain);

  const way = wayPast(drivable.map(({ line }) => line), hall);
  const width = drivable.length ? clamp(ROADS.street.metres * scale, ROADS.street.least, ROADS.street.most) : 1;
  return { object, rotors: [], roads: { lines: drivable }, drive: driver(way, width * 0.22, clamp((11 * scale) / 1.93, 0.55, 1)) };
}
