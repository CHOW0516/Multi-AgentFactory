// The machines on the campus floor. Sizes match the drawn floor and the saved layout, so nothing moves between the two.
import { Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, PlaneGeometry, type Object3D } from "three";
import type { FloorMachine, MachineStatus } from "../../../api/types";
import { kindFor, type MachineKind } from "../../../figures/floor-geometry";
import { glow, printed } from "../../../solid/shapes";
import { box, cylinder, joined, type Paints } from "./parts";

export const statusLights: Record<MachineStatus, string> = {
  running: "#1fc063", setup: "#f5a524", idle: "#94a3b8", down: "#ef3b3b", maintenance: "#3b82f6",
};
/** Which of the three lamps is lit: green at the bottom, amber, red on top. */
const litLamp: Record<MachineStatus, number | null> = { running: 0, setup: 1, idle: null, down: 2, maintenance: 0 };

/** Where the control screen and the lamp tower stand, in floor units. */
const fittings: Record<MachineKind, { screen: [number, number, number]; tower: [number, number, number] }> = {
  cnc_lathe: { screen: [81, 79, 73], tower: [97, 26, 85] },
  cnc_mill: { screen: [78, 81, 78], tower: [88, 24, 94] },
  press_brake: { screen: [99, 57, 71], tower: [106, 30, 91] },
  laser_cutter: { screen: [96, 93, 66], tower: [120, 57, 65] },
  qc_station: { screen: [74, 70, 42], tower: [91, 22, 43] },
  packing: { screen: [84, 71, 48], tower: [98, 16, 44] },
};

export interface MachineBody {
  object: Group;
  /** Moves the working parts; `seconds` runs only while the machine runs. */
  work: (seconds: number) => void;
}

export function carton(parent: Object3D, paints: Paints, [x, y, height]: [number, number, number], [width, depth, tall]: [number, number, number]) {
  box(parent, [x, y, height], [width, depth, tall], paints.carton, 0.012);
  box(parent, [x + width / 2 - 2.2, y - 0.1, height], [4.4, depth + 0.2, tall + 0.15], paints.tape);
}

export function bench(parent: Object3D, paints: Paints, width: number, depth: number, height: number, top: MeshStandardMaterial) {
  for (const x of [3, width - 9]) for (const y of [3, depth - 9]) box(parent, [x, y, 0], [6, 6, height], paints.steel, 0.01);
  box(parent, [7, 7, 12], [width - 14, depth - 14, 4], paints.steel);
  box(parent, [0, 0, height], [width, depth, 6], top);
}

export function machineBody(machineType: string, paints: Paints): MachineBody {
  const kind = kindFor(machineType);
  const still = new Group();
  const sliding: { part: Mesh; home: number }[] = [];
  const slides = (part: Mesh) => {
    part.removeFromParent();
    part.castShadow = false;
    sliding.push({ part, home: part.position.x });
  };
  const { enamel, steel, rubber, blue, window } = paints;

  const base = (width: number, depth: number, deck = 9) => {
    box(still, [5, 8, 1], [width - 10, depth - 8, 7], rubber);
    box(still, [0, 0, 7], [width, depth, 3], steel);
    box(still, [0, 0, 9.5], [width, depth, 3.5], blue);
    box(still, [0, 0, 12.5], [width, depth, deck], steel);
    for (const height of [15, 17.6]) box(still, [9, depth - 0.3, height], [width - 18, 0.8, 1], rubber);
  };
  const windowAt = (x: number, y: number, height: number, width: number, tall: number) => {
    box(still, [x - 2, y - 0.4, height - 2], [width + 4, 1.4, tall + 4], steel);
    box(still, [x, y + 0.6, height], [width, 0.8, tall], window);
  };
  const door = (x: number, y: number, height: number, width: number, tall: number) => {
    box(still, [x, y - 0.2, height], [width, 1.1, tall], enamel);
    box(still, [x + width - 5, y + 0.7, height + tall / 2 - 6], [1.6, 1.4, 12], steel);
  };

  let reach = 0.09;
  let pace = 3.2;
  switch (kind) {
    case "cnc_lathe":
      base(116, 75);
      box(still, [0, 3, 20], [113, 69, 61], enamel, 0.05);
      box(still, [3, 6, 81], [32, 55, 7], blue);
      box(still, [92, 9, 81], [16, 40, 4], steel);
      door(3, 72, 24, 27, 50);
      for (let slot = 0; slot < 5; slot++) box(still, [8, 72.9, 60 - slot * 5], [14, 0.6, 1.2], rubber);
      windowAt(34, 72, 34, 46, 38);
      cylinder(still, [42, 73.4, 54], 9, 3, steel, "z");
      cylinder(still, [42, 74.6, 54], 4, 3, rubber, "z");
      box(still, [46, 73.4, 52], [20, 1.2, 4], steel);
      slides(box(still, [68, 73.4, 46], [9, 1.4, 14], steel));
      break;
    case "cnc_mill":
      base(111, 77);
      box(still, [0, 4, 20], [108, 69, 71], enamel, 0.05);
      box(still, [20, 13, 91], [45, 40, 5], blue);
      box(still, [85, 18, 91], [18, 31, 3], rubber);
      door(2, 73, 24, 20, 60);
      windowAt(26, 73, 34, 46, 48);
      slides(box(still, [42, 74.2, 62], [14, 1.6, 20], steel));
      slides(box(still, [47, 74.4, 52], [4, 1.4, 11], enamel));
      box(still, [32, 74.2, 37], [34, 1.6, 5], steel);
      box(still, [41, 74.6, 42], [16, 1.4, 6], paints.carton);
      break;
    case "press_brake":
      base(134, 57, 5);
      box(still, [4, 4, 16], [126, 19, 67], steel);
      box(still, [8, 28, 20], [118, 21, 18], enamel);
      box(still, [4, 10, 75], [126, 39, 16], blue, 0.04);
      for (const x of [4, 113]) box(still, [x, 23, 37], [17, 26, 38], enamel);
      box(still, [23, 30, 56], [88, 8, 19], steel);
      box(still, [23, 33, 52], [88, 3, 5], rubber);
      box(still, [23, 32, 38], [88, 6, 4], rubber);
      box(still, [30, 24, 43], [70, 30, 1.4], steel);
      break;
    case "laser_cutter":
      base(131, 88);
      box(still, [1, 3, 20], [129, 82, 45], enamel, 0.05);
      box(still, [5, 7, 65], [113, 61, 6], blue);
      box(still, [15, 15, 71], [94, 48, 1], window);
      for (let bar = 0; bar < 10; bar++) box(still, [18 + bar * 9.4, 17, 72], [2, 44, 2], steel);
      for (const y of [14, 60]) box(still, [13, y, 74], [98, 4, 4], steel);
      slides(box(still, [55, 11, 78], [14, 56, 8], enamel));
      slides(box(still, [57, 32, 74], [10, 10, 14], blue));
      windowAt(9, 85, 26, 80, 30);
      door(97, 85, 24, 28, 34);
      reach = 0.32;
      pace = 1.7;
      break;
    case "qc_station":
      bench(still, paints, 110, 70, 37, steel);
      box(still, [7, 13, 43], [32, 36, 4], rubber);
      box(still, [9, 16, 47], [5, 6, 29], steel);
      box(still, [9, 16, 66], [26, 6, 5], enamel);
      box(still, [30, 16, 58], [4, 5, 8], steel);
      box(still, [38, 19, 43], [51, 32, 4], steel);
      box(still, [72, 22, 47], [11, 8, 27], steel);
      box(still, [56, 22, 74], [27, 8, 7], enamel);
      box(still, [56, 23, 60], [6, 6, 14], steel);
      box(still, [50, 33, 47], [23, 12, 5], paints.carton);
      break;
    case "packing":
      bench(still, paints, 120, 72, 38, enamel);
      carton(still, paints, [8, 12, 44], [31, 26, 20]);
      carton(still, paints, [44, 10, 44], [24, 22, 16]);
      carton(still, paints, [44, 38, 44], [32, 25, 11]);
      carton(still, paints, [12, 39, 44], [24, 19, 8]);
      box(still, [80, 19, 44], [13, 10, 8], rubber);
      break;
    default: // a machine type the app has no model for yet
      base(111, 77);
      box(still, [0, 4, 20], [108, 69, 60], enamel, 0.05);
      box(still, [20, 13, 80], [45, 40, 5], blue);
      door(2, 73, 24, 66, 50);
  }

  const object = joined(still);
  for (const { part } of sliding) object.add(part);
  return {
    object,
    work(seconds) {
      for (const { part, home } of sliding) part.position.x = home + Math.sin(seconds * pace) * reach;
    },
  };
}

/** What changes with the machine's state: lamps, control screen and the coloured bay under it. */
export function machineState(machine: FloorMachine, [width, depth]: [number, number], paints: Paints): Group {
  const state = new Group();
  const kind = kindFor(machine.machine_type) ?? "cnc_mill";
  const { screen, tower } = fittings[kind];
  const color = statusLights[machine.status];

  const [towerX, towerY, towerTop] = tower;
  box(state, [towerX - 3, towerY - 6, towerTop], [17, 13, 3], paints.steel);
  cylinder(state, [towerX + 4.5, towerY + 1, towerTop + 6], 2, 8, paints.rubber);
  for (const lamp of [0, 1, 2]) {
    cylinder(state, [towerX + 4.5, towerY + 1, towerTop + 14 + lamp * 7], 4.6, 6.6,
      litLamp[machine.status] === lamp ? glow(color, 2.4) : paints.lampOff);
  }
  cylinder(state, [towerX + 4.5, towerY + 1, towerTop + 33.5], 4.8, 2, paints.steel);

  const [screenX, screenY, screenTop] = screen;
  box(state, [screenX, screenY - 7, screenTop - 32], [33, 7, 32], paints.rubber);
  for (let key = 0; key < 8; key++) {
    box(state, [screenX + 5 + (key % 4) * 4.4, screenY - 0.2, screenTop - 25 - Math.floor(key / 4) * 3.6], [3, 0.9, 2.4], paints.steel);
  }
  cylinder(state, [screenX + 27, screenY + 0.6, screenTop - 25], 2.6, 2, paints.red, "z");
  const picture = printed(300, 170, (pen) => {
    pen.fillStyle = "#0c1d38";
    pen.fillRect(0, 0, 300, 170);
    pen.fillStyle = color;
    pen.fillRect(0, 0, 14, 170);
    pen.fillStyle = "#fff";
    pen.font = "700 38px Inter, sans-serif";
    pen.fillText(machine.current_order_number ?? machine.code, 32, 72, 256);
    pen.fillStyle = "#9fc0f5";
    pen.font = "500 34px Inter, sans-serif";
    pen.fillText(`${machine.part_count} pcs`, 32, 128, 256);
  });
  const display = new Mesh(new PlaneGeometry(0.28, 0.16), new MeshBasicMaterial({ map: picture }));
  display.position.set((screenX + 16.5) / 100, (screenTop - 11) / 100, (screenY + 0.4) / 100);
  state.add(display);

  const bayPaint = new MeshStandardMaterial({ color, roughness: 0.8, transparent: true, opacity: machine.status === "idle" ? 0.1 : 0.2 });
  const [left, back, bayWidth, bayDepth] = [-8, -8, width + 14, depth + 16];
  box(state, [left, back, 0.2], [bayWidth, bayDepth, 0.3], bayPaint);
  for (const y of [back, back + bayDepth - 2.4]) box(state, [left, y, 0.4], [bayWidth, 2.4, 0.3], paints.yellow);
  for (const x of [left, left + bayWidth - 2.4]) box(state, [x, back, 0.4], [2.4, bayDepth, 0.3], paints.yellow);
  const result = joined(state);
  result.userData.bayPaint = bayPaint; // its light breathes while the machine runs
  return result;
}
