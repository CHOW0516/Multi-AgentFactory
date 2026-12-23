import { Vector3 } from "three";
import { expect, it } from "vitest";
import { createPaints } from "../../src/pages/factory-floor/campus/parts";
import { robotArm } from "../../src/pages/factory-floor/campus/robot-arm";

const paints = createPaints();
const tipOf = (arm: NonNullable<ReturnType<typeof robotArm>>) => {
  arm.object.updateMatrixWorld(true);
  return arm.fingertip.getWorldPosition(new Vector3()).multiplyScalar(100).toArray().map(Math.round);
};

it.each([["cnc_lathe", 80, 44, 70, 52], ["cnc_mill", 90, 48, 72, 50], ["press_brake", 60, 40, 46, 50], ["laser_cutter", 100, 30, 84, 42], ["packing", 80, 30, 50, 58]])(
  "the arm of a %s reaches both its bin and the machine", (type, depth, x, y, height) => {
    const stand = depth + (type === "packing" ? -30 : 15);
    for (const [side, binX, binY] of [["front", -17, stand + 45], ["left", -62, stand]] as const) {
      const arm = robotArm(type, depth, side, paints)!;
      arm.move(0, 1);
      expect(tipOf(arm)).toEqual([binX, 28, binY]);
      arm.move(6.5 * 0.5, 1);
      expect(tipOf(arm)).toEqual([x, height, y]);
    }
  });

it("rests in one place when the machine stops, and leaves the QC station without an arm", () => {
  const arm = robotArm("cnc_mill", 90, "front", paints)!;
  arm.move(1, 0);
  const resting = tipOf(arm);
  arm.move(4, 0);
  expect(tipOf(arm)).toEqual(resting);
  expect(robotArm("qc_station", 70, "front", paints)).toBeNull();
});
