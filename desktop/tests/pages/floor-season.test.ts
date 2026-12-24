import { expect, it } from "vitest";
import { Matrix4, Vector3, type InstancedMesh } from "three";
import { buildHall } from "../../src/pages/factory-floor/campus/hall";
import { createPaints } from "../../src/pages/factory-floor/campus/parts";
import { paintSeason, seasonAir, seasonOf } from "../../src/pages/factory-floor/campus/season";
import { buildSettled } from "../../src/pages/factory-floor/campus/settled";

const hall = { left: 0, right: 10, back: 0, front: 7 };

it.each([
  ["winter", [12, 1, 2]], ["spring", [3, 4, 5]], ["summer", [6, 7, 8]], ["autumn", [9, 10, 11]],
] as const)("takes %s from the date, from the first to the last day of its months", (season, months) => {
  for (const month of months) {
    expect(seasonOf(new Date(2027, month - 1, 1))).toBe(season);
    expect(seasonOf(new Date(2027, month, 0, 23, 59))).toBe(season);
  }
});

it("paints the trees and the lawn again when the season changes", () => {
  const paints = createPaints();
  paintSeason(paints, "spring");
  const blossom = paints.crown.color.getHex();
  paintSeason(paints, "winter");
  expect(paints.crown.color.getHex()).not.toBe(blossom);
  paintSeason(paints, "spring");
  expect(paints.crown.color.getHex()).toBe(blossom);
});

it.each(["winter", "spring", "summer", "autumn"] as const)("draws everything in the air of %s in one go", (season) => {
  const air = seasonAir(season, hall);
  expect(air.geometry.getAttribute("chance").count).toBeGreaterThanOrEqual(air.geometry.instanceCount); // more come in a strong wind
  expect(air.frustumCulled).toBe(false);
});

it.each(["spring", "summer", "autumn"] as const)("lets more lie on the ground in %s as time passes", (season) => {
  const settled = buildSettled(hall, { front: 9, side: 12.35 }, season, createPaints());
  const pieces = settled.object.children[0] as InstancedMesh;
  settled.grow(0.25);
  const early = pieces.count;
  settled.grow(1);
  expect(early).toBeGreaterThan(0);
  expect(pieces.count).toBeGreaterThan(early);
});

it("keeps petals and leaves out of the hall", () => {
  for (const season of ["spring", "summer", "autumn"] as const) {
    const pieces = buildSettled(hall, { front: 9, side: 12.35 }, season, createPaints()).object.children[0] as InstancedMesh;
    const [matrix, place] = [new Matrix4(), new Vector3()];
    for (let index = 0; index < pieces.count; index++) {
      pieces.getMatrixAt(index, matrix);
      place.setFromMatrixPosition(matrix);
      expect(place.x > hall.left && place.x < hall.right && place.z > hall.back && place.z < hall.front).toBe(false);
    }
  }
});

it("lays snow on the low walls only when the roof is open", () => {
  const { object, open } = buildHall(hall, createPaints(), "winter");
  const wallSnow = object.children.at(-1)!;
  open(0);
  expect(wallSnow.visible).toBe(false);
  open(1);
  expect(wallSnow.visible).toBe(true);
});
