import { expect, it } from "vitest";
import { blowAir, seasonAir } from "../../src/pages/factory-floor/campus/season";
import { STRONGEST_AFTER, windAt } from "../../src/pages/factory-floor/campus/wind";
import { useAuthStore } from "../../src/shell/auth-store";
import type { UserOut } from "../../src/api/types";

const hall = { left: 0, right: 10, back: 0, front: 7 };

it("starts still, grows by the same amount every second, stops after the strongest moment and starts again", () => {
  expect(windAt(0)).toBe(0);
  expect(windAt(STRONGEST_AFTER / 4)).toBeCloseTo(0.25);
  expect(windAt(STRONGEST_AFTER / 2)).toBeCloseTo(0.5);
  expect(windAt(STRONGEST_AFTER)).toBe(1);
  expect(windAt(STRONGEST_AFTER + 5)).toBe(0);
  expect(windAt(STRONGEST_AFTER + 10 + STRONGEST_AFTER / 2)).toBeCloseTo(0.5);
});

it("counts from the moment of logging in", async () => {
  useAuthStore.setState({ signedInAt: 0 });
  await useAuthStore.getState().login("token", { id: "1" } as UserOut);
  expect(Date.now() - useAuthStore.getState().signedInAt).toBeLessThan(1000);
});

it("carries more snow in a strong wind and sends the butterflies home", () => {
  const [snow, butterflies] = [seasonAir("winter", hall), seasonAir("summer", hall)];
  blowAir(snow, "winter", 0.03, 1, 0, 0);
  const still = snow.geometry.instanceCount;
  blowAir(snow, "winter", 0.03, 1, 1, 0);
  expect(snow.geometry.instanceCount).toBeGreaterThan(still);
  expect(snow.geometry.instanceCount).toBeLessThanOrEqual(snow.geometry.getAttribute("chance").count);
  blowAir(butterflies, "summer", 0.03, 1, 0.5, 0);
  expect(butterflies.geometry.instanceCount).toBe(0);
});
