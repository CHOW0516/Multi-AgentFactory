import { InstancedMesh, Mesh, Object3D, Vector3 } from "three";
import { expect, it } from "vitest";
import type { FloorSite, SitePoint } from "../../src/api/types";
import { hallSize } from "../../src/pages/factory-floor/campus/hall";
import { createPaints } from "../../src/pages/factory-floor/campus/parts";
import { buildRealSite, clearing, cutLine, metresTall, placer, siteScale, tallest, tidyOutline, triangles } from "../../src/pages/factory-floor/campus/real-site";
import { buildSettled } from "../../src/pages/factory-floor/campus/settled";
import { demoArea, demoFloorSite } from "../../src/pages/factory-floor/demo-site";

const hall = hallSize(undefined, []);
const site = (more: Partial<FloorSite> = {}): FloorSite =>
  ({ version: "1", label: "", latitude: 0, longitude: 0, building: { width: 60, depth: 40 }, buildings: [], roads: [], grounds: [], ...more });
const square = (x: number, z: number, size: number): SitePoint[] => [[x, z], [x + size, z], [x + size, z + size], [x, z + size]];
const isClear = (object: Object3D) => {
  const box = clearing(hall);
  let inside = 0;
  object.traverse((part) => {
    if (!(part instanceof Mesh) || part instanceof InstancedMesh || part.geometry.type === "PlaneGeometry") return;
    const at = part.geometry.getAttribute("position");
    for (let index = 0; index < at.count; index++) {
      const [x, z] = [at.getX(index), at.getZ(index)]; // the drive way begins under the pavement
      if (x > box.left + 1.7 && x < box.right - 1.7 && z > box.back + 1.7 && z < box.front - 1.7) inside++;
    }
  });
  return inside === 0;
};

it("makes the real building as large as the hall and keeps its neighbours beside it", () => {
  for (const building of [{ width: 60, depth: 40 }, { width: 200, depth: 20 }, { width: 5, depth: 5 }]) {
    expect(building.width * building.depth * siteScale(building, hall) ** 2).toBeCloseTo(10.4 * 7.3);
    const [place, box] = [placer({ building }, hall), clearing(hall)];
    expect(place([0, 0])).toEqual([5, 3.5]);
    // What touches the wall of the real building stands outside the free strip
    expect(place([building.width / 2, 0])[0]).toBeGreaterThanOrEqual(box.right - 1e-6);
    expect(place([-building.width / 2, 0])[0]).toBeLessThanOrEqual(box.left + 1e-6);
    expect(place([0, building.depth / 2])[1]).toBeGreaterThanOrEqual(box.front - 1e-6);
    expect(place([0, -building.depth / 2])[1]).toBeLessThanOrEqual(box.back + 1e-6);
  }
  expect(siteScale({ width: 0, depth: 0 }, hall)).toBeGreaterThan(0);
});

it("cuts a road at the free strip and leaves other roads alone", () => {
  const box = { left: 0, right: 10, back: 0, front: 10 };
  expect(cutLine([[-5, 5], [15, 5]], box)).toEqual([[[-5, 5], [0, 5]], [[10, 5], [15, 5]]]);
  expect(cutLine([[-5, 20], [15, 20]], box)).toEqual([[[-5, 20], [15, 20]]]);
  expect(cutLine([[2, 5], [8, 5]], box)).toEqual([]);
});

it("never stops at a broken shape", () => {
  const bad: SitePoint[][] = [[], [[0, 0]], [[90, 90], [90, 90], [90, 90]], [[90, 90], [130, 130], [130, 90], [90, 130]], [[90, 90], [120, 90], [150, 90]],
    [[NaN, 1], [5, 5], [9, 1]], [[90, 90], [90.01, 90], [90.01, 90.01]], [[Infinity, 0], [0, 1], [1, 1]], square(1e9, 1e9, 5), null as unknown as SitePoint[], [null, null, null] as unknown as SitePoint[]];
  const kinds = ["industrial", "house", "tower", "other"] as const;
  const built = buildRealSite(hall, createPaints(), "winter", site({
    buildings: [...bad.flatMap((outline) => kinds.map((kind) => ({ outline, kind, levels: null, height: null }))),
      { outline: [...square(60, 60, 30)].reverse(), kind: "nothing we know" as "other", levels: -3, height: 1e9 }],
    roads: bad.flatMap((line) => [{ line, kind: "main" as const }, { line, kind: "rail" as const }, { line, kind: "unknown" as "path" }]),
    grounds: bad.flatMap((outline) => (["green", "trees", "water", "parking"] as const).map((kind) => ({ outline, kind }))),
  }));
  built.object.traverse((part) => {
    if (part instanceof Mesh) for (const value of part.geometry.getAttribute("position").array) if (!Number.isFinite(value)) throw new Error("not a number");
  });
  expect(tidyOutline([...square(0, 0, 9)].reverse())).toEqual(expect.arrayContaining(square(0, 0, 9)));
  expect(triangles(tidyOutline([[0, 0], [10, 0], [2, 8], [10, 14]])!)).toBeNull(); // crosses itself
});

it("keeps the hall free and in sight, looks the same on every visit, and drives the truck smoothly along a real road", () => {
  const chosen = demoArea.buildings.find((building) => building.id === "w940217730")!;
  const real = demoFloorSite({ label: "", latitude: 0, longitude: 0, building_id: chosen.id, rect: chosen.rect, front: 0 }, "1");
  for (const front of [0, 1, 2, 3] as const) {
    const turned = demoFloorSite({ label: "", latitude: 0, longitude: 0, building_id: chosen.id, rect: chosen.rect, front }, "1");
    expect(isClear(buildRealSite(hall, createPaints(), "winter", turned).object)).toBe(true);
  }
  const [once, twice] = [0, 1].map(() => buildRealSite(hall, createPaints(), "summer", real));
  expect(isClear(once.object)).toBe(true);
  const shape = (object: Object3D) => object.children.map((part) => [(part as Mesh).geometry.getAttribute("position").count, (part as InstancedMesh).count]);
  expect(shape(once.object)).toEqual(shape(twice.object));
  expect(once.object.children.length).toBeLessThan(34);

  const truck = new Object3D();
  let [seen, before] = [0, null as { at: Vector3; turn: number } | null];
  for (let seconds = 0; seconds < 200; seconds += 0.05) {
    once.drive(truck, seconds);
    if (truck.visible) {
      seen++;
      if (before) {
        expect(truck.position.distanceTo(before.at)).toBeLessThan(0.25);
        expect(Math.cos(truck.rotation.y - before.turn)).toBeGreaterThan(0.9);
      }
    }
    before = truck.visible ? { at: truck.position.clone(), turn: truck.rotation.y } : null;
  }
  expect(seen).toBeGreaterThan(100);
  buildRealSite(hall, createPaints(), "summer", site()).drive(truck, 1);
  expect(truck.visible).toBe(false);
});

it("lowers what stands between the usual view and the hall", () => {
  expect(tallest(square(6, 10, 2), hall)).toBeLessThan(2.5);
  expect(tallest(square(-20, -30, 2), hall)).toBeGreaterThan(8);
  expect(metresTall({ height: 12, levels: 2, kind: "other" }, 100, 0)).toBe(12);
  expect(metresTall({ height: null, levels: null, kind: "house" }, 100, 0.5)).toBeLessThan(8);
});

it("lays snow and leaves around a place with no roads too", () => {
  for (const season of ["winter", "spring", "summer", "autumn"] as const) {
    const settled = buildSettled(hall, { lines: [] }, season, createPaints());
    settled.grow(1);
    settled.free();
  }
});
