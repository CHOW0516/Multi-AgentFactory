import { expect, it } from "vitest";
import { createPaints } from "../../src/pages/factory-floor/campus/parts";
import { paintSeason, seasonAir, seasonOf } from "../../src/pages/factory-floor/campus/season";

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
  expect(air.geometry.getAttribute("chance").count).toBe(air.geometry.instanceCount);
  expect(air.frustumCulled).toBe(false);
});
