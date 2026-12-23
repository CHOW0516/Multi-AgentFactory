// A robot arm beside a machine: it takes parts from a bin and loads the machine, and rests folded when the machine stops.
// At the packing table it works the other way round, from the table into the bin.
import { Group, Mesh } from "three";
import { kindFor, type MachineKind } from "../../../figures/floor-geometry";
import { box, cylinder, joined, type Paints } from "./parts";

const UPPER_ARM = 50; // floor units, from joint to joint
const FOREARM = 46;
const TOOL = 17; // from the wrist to the tip of the fingers
const SHOULDER_HEIGHT = 40;
const BIN_DISTANCE = 45;
const CYCLE_SECONDS = 6.5;
const DOWNWARDS = -Math.PI / 2;

/** The arm stands to the left of its machine, just in front of it. The packing table is open, so there it stands at its side. */
const STAND_X = -17;
const IN_FRONT = 15;
const BESIDE_THE_TABLE = -30;

/** Where the fingers go at the machine, in floor units like the machine itself. A machine that is not here gets no arm. */
const workPoints: Partial<Record<MachineKind, [x: number, y: number, height: number]>> = {
  cnc_lathe: [44, 70, 52], cnc_mill: [48, 72, 50], press_brake: [40, 46, 50], laser_cutter: [30, 84, 42], packing: [30, 50, 58],
};

/** Where the tip of the fingers is: turned around the stand, how far out, how high, and how far the hand is tipped. */
interface Reach { turn: number; out: number; high: number; tip: number }

export interface RobotArm {
  object: Group;
  /** The floor it needs, in floor units from the machine's corner: left, back, right, front. */
  room: [number, number, number, number];
  /** Moves the arm. `working` goes from 0, at rest, to 1. */
  move: (seconds: number, working: number) => void;
  /** The tip of the fingers, for tests. */
  fingertip: Group;
}

const smooth = (share: number) => share * share * (3 - 2 * share);

/** `binSide`: the bin stands in front of the arm, or to its left where there is no room in front. */
export function robotArm(machineType: string, machineDepth: number, binSide: "front" | "left", paints: Paints): RobotArm | null {
  const kind = kindFor(machineType);
  const workPoint = kind && workPoints[kind];
  if (!workPoint) return null;
  const { enamel, steel, rubber, blue, orange } = paints;
  const [standX, standY] = [STAND_X, machineDepth + (kind === "packing" ? BESIDE_THE_TABLE : IN_FRONT)];
  const object = new Group();
  object.position.set(standX / 100, 0, standY / 100);

  // What stands still: the foot, and the bin on its stand
  const still = new Group();
  box(still, [-13, -13, 0], [26, 26, 4], steel, 0.02);
  cylinder(still, [0, 0, 13], 9.5, 20, enamel);
  cylinder(still, [0, 0, 24], 10.5, 3, steel);
  const [binX, binY] = binSide === "front" ? [0, BIN_DISTANCE] : [-BIN_DISTANCE, 0];
  box(still, [binX - 12, binY - 12, 0], [24, 24, 3], steel, 0.01);
  box(still, [binX - 4, binY - 4, 3], [8, 8, 16], steel, 0.01);
  box(still, [binX - 15, binY - 13, 19], [30, 26, 2], blue, 0.01);
  for (const y of [binY - 13, binY + 11]) box(still, [binX - 15, y, 21], [30, 2, 10], blue);
  for (const x of [binX - 15, binX + 13]) box(still, [x, binY - 13, 21], [2, 26, 10], blue);
  const part = kind === "packing" ? paints.carton : orange;
  for (const x of [-9.5, 0.5]) for (const y of [-9, 1]) box(still, [binX + x, binY + y, 21], [9, 8, 7], part, 0.01);
  object.add(joined(still));

  // What moves: each joint turns the next, and every limb points to the right until it is turned
  const limb = (build: (shapes: Group) => void) => {
    const shapes = new Group();
    build(shapes);
    const result = joined(shapes);
    // The shadows on the floor are drawn once, so a moving limb must not leave one behind.
    result.traverse((mesh) => { if (mesh instanceof Mesh) mesh.castShadow = false; });
    return result;
  };
  const waist = new Group();
  waist.add(limb((shapes) => {
    cylinder(shapes, [0, 0, 29], 9.5, 8, enamel);
    box(shapes, [-7.5, -8.5, 28], [15, 17, 14], enamel, 0.05);
    cylinder(shapes, [0, 0, SHOULDER_HEIGHT], 8.5, 21, enamel, "z");
    cylinder(shapes, [0, 0, SHOULDER_HEIGHT], 5.5, 22.4, steel, "z");
  }));
  const shoulder = new Group();
  shoulder.position.y = SHOULDER_HEIGHT / 100;
  shoulder.add(limb((shapes) => {
    box(shapes, [0, -5.5, -5.5], [UPPER_ARM, 11, 11], enamel, 0.05);
    cylinder(shapes, [UPPER_ARM, 0, 0], 7.5, 17, enamel, "z");
    cylinder(shapes, [UPPER_ARM, 0, 0], 4.6, 18.4, steel, "z");
  }));
  const elbow = new Group();
  elbow.position.x = UPPER_ARM / 100;
  elbow.add(limb((shapes) => {
    box(shapes, [0, -4.4, -4.4], [FOREARM, 8.8, 8.8], enamel, 0.04);
    cylinder(shapes, [FOREARM, 0, 0], 5.6, 13, enamel, "z");
    cylinder(shapes, [FOREARM, 0, 0], 3.4, 14.2, steel, "z");
  }));
  const wrist = new Group();
  wrist.position.x = FOREARM / 100;
  wrist.add(limb((shapes) => {
    cylinder(shapes, [6, 0, 0], 4.2, 6, steel, "x");
    box(shapes, [8, -6, -3], [3, 12, 6], rubber, 0.01);
    for (const y of [-6, 4]) box(shapes, [11, y, -2.5], [TOOL - 11, 2, 5], rubber);
  }));
  const fingertip = new Group();
  fingertip.position.x = TOOL / 100;
  const held = box(fingertip, [-4.5, -4, -3.5], [9, 8, 7], part, 0.01);
  held.castShadow = false;
  wrist.add(fingertip);
  elbow.add(wrist);
  shoulder.add(elbow);
  waist.add(shoulder);
  object.add(waist);

  const [aside, forward] = [workPoint[0] - standX, workPoint[1] - standY];
  const atBin: Reach = { turn: binSide === "front" ? DOWNWARDS : -Math.PI, out: BIN_DISTANCE, high: 28, tip: DOWNWARDS };
  const atMachine: Reach = {
    turn: Math.atan2(-forward, aside), out: Math.hypot(aside, forward), high: workPoint[2], tip: kind === "packing" ? DOWNWARDS : 0,
  };
  const rest: Reach = { turn: (atBin.turn + atMachine.turn) / 2, out: 36, high: 48, tip: DOWNWARDS };
  const beforeMachine: Reach = kind === "packing" ? { ...atMachine, high: atMachine.high + 20 } : { ...atMachine, out: atMachine.out - 24 };
  const aboveBin: Reach = { ...atBin, high: atBin.high + 26 };
  // From the bin to the machine and back, with a short stop to open and close the fingers. The share is where in the round it is there.
  const round: [share: number, at: Reach][] = [
    [0, atBin], [0.05, atBin], [0.15, aboveBin], [0.35, beforeMachine], [0.45, atMachine], [0.53, atMachine], [0.63, beforeMachine], [0.86, aboveBin], [1, atBin],
  ];

  const mix = (from: Reach, to: Reach, share: number): Reach => ({
    turn: from.turn + (to.turn - from.turn) * share, out: from.out + (to.out - from.out) * share,
    high: from.high + (to.high - from.high) * share, tip: from.tip + (to.tip - from.tip) * share,
  });

  /** Bends the two limbs so that the fingertips come to the asked point, with the elbow up. */
  function bend({ turn, out, high, tip }: Reach) {
    const [wristOut, wristHigh] = [out - Math.cos(tip) * TOOL, high - Math.sin(tip) * TOOL - SHOULDER_HEIGHT];
    const distance = Math.min(Math.hypot(wristOut, wristHigh), UPPER_ARM + FOREARM - 0.5);
    const atShoulder = Math.acos((UPPER_ARM ** 2 + distance ** 2 - FOREARM ** 2) / (2 * UPPER_ARM * distance));
    const atElbow = Math.acos((UPPER_ARM ** 2 + FOREARM ** 2 - distance ** 2) / (2 * UPPER_ARM * FOREARM));
    waist.rotation.y = turn;
    shoulder.rotation.z = Math.atan2(wristHigh, wristOut) + atShoulder;
    elbow.rotation.z = atElbow - Math.PI;
    wrist.rotation.z = tip - shoulder.rotation.z - elbow.rotation.z;
  }

  const depths = [standY - 13, binSide === "front" ? standY + BIN_DISTANCE + 13 : standY + 13];
  return {
    object,
    fingertip,
    room: [binSide === "front" ? standX - 15 : standX - BIN_DISTANCE - 15, depths[0], standX + 13, depths[1]],
    move(seconds, working) {
      const share = (seconds / CYCLE_SECONDS) % 1;
      const next = round.findIndex(([at]) => at > share);
      const [[from, start], [to, end]] = [round[next - 1], round[next]];
      bend(mix(rest, mix(start, end, smooth((share - from) / (to - from))), smooth(working)));
      const towardsMachine = share > 0.03 && share < 0.49;
      held.visible = working === 1 && (kind === "packing" ? !towardsMachine : towardsMachine);
    },
  };
}
