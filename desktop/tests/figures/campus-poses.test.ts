import { Group } from "three";
import { expect, it } from "vitest";
import { FLOOR, nearTurn, spring, standAt, standsAt } from "../../src/pages/factory-floor/campus/poses";

it("turns an item around its middle", () => {
  const thing = { object: new Group(), size: [1.2, 0.8] as [number, number] };
  for (const angle of [0, -Math.PI / 2, -Math.PI, 1]) {
    standAt(thing, { x: 3, z: 2, angle });
    const pose = standsAt(thing);
    expect(pose.x).toBeCloseTo(3);
    expect(pose.z).toBeCloseTo(2);
  }
  standAt(thing, { x: 3, z: 2, angle: 0 });
  expect(thing.object.position.toArray()).toEqual([3 - 0.6, FLOOR, 2 - 0.4]);
});

it("turns the short way round", () => {
  expect(nearTurn(0, -Math.PI * 1.5)).toBeCloseTo(-Math.PI * 2);
  expect(nearTurn(-Math.PI / 2, 0)).toBeCloseTo(-Math.PI / 2);
});

it("settles after going a little past the goal, also on a slow computer", () => {
  for (const frame of [1 / 60, 0.25]) {
    let [at, speed, lowest] = [0.16, 0, 0];
    for (let time = 0; time < 2; time += frame) {
      [at, speed] = spring(at, speed, 0, frame);
      lowest = Math.min(lowest, at);
    }
    expect(at).toBeCloseTo(0, 4);
    expect(lowest).toBeGreaterThan(-0.05);
    if (frame < 0.1) expect(lowest).toBeLessThan(0);
  }
});
