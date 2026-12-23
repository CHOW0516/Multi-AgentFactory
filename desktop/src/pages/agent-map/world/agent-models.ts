// What stands on the platforms of the Agent map: a small work station for each agent, with a robot that does the agent's real job there.
// About 2.3 wide, standing on y = 0. The line simulator is a tool and not an agent, so it has no robot.
import {
  CatmullRomCurve3, Color, ExtrudeGeometry, Group, Mesh, MeshBasicMaterial, RepeatWrapping, Shape, ShapeGeometry, SphereGeometry, TorusGeometry, TubeGeometry, Vector3,
  type Material, type Object3D,
} from "three";
import type { MapNode, Station } from "../../../figures/agent-geometry";
import { face, printed, rod, type Point } from "../../../solid/shapes";
import { block } from "../../factory-floor/campus/parts";
import type { AgentState } from "../model";
import { createWorker, paints, tinted, type Lamp, type Mood, type Worker } from "./robots";

/** What the robot of a station does, and the things that move with it. */
interface Job {
  worker?: Worker;
  lamps?: Lamp[];
  /** Seconds for one round of the job. */
  round: number;
  /** The moment of the round that shows the job best, for people who want no motion. */
  still: number;
  /** Moves the things around the robot. `phase` is how far the round is, `seconds` runs on. */
  props: (phase: number, seconds: number, state: AgentState) => void;
}
export interface AgentModel {
  object: Group;
  worker?: Worker;
  lamps: Lamp[];
  /** Moves the whole station on by the time that has passed. */
  move: (passed: number, state: AgentState, active: boolean, reduced: boolean) => void;
}

const { enamel, steel, rubber, blue, carton, tape, yellow, orange, window: darkGlass, middleLeaf, lawn, red } = paints;
const lampColors = { off: new Color("#5d6b80"), green: new Color("#2fd573"), amber: new Color("#ffb52e"), red: new Color("#ff4d4d"), blue: new Color("#5b9bff") };

const smooth = (from: number, to: number, at: number) => { const share = Math.min(1, Math.max(0, (at - from) / (to - from))); return share * share * (3 - 2 * share); };
/** Grows out of nothing and back into it. */
function grow(object: Object3D, size: number) {
  object.visible = size > 0.01;
  object.scale.setScalar(Math.max(0.01, size));
}
function put<Kind extends Object3D>(parent: Object3D, object: Kind, [x, y, z]: Point = [0, 0, 0]): Kind {
  object.position.set(x, y, z);
  parent.add(object);
  return object;
}
function lamp(parent: Object3D, position: Point, size: number, color: Color): Lamp {
  const at = put(parent, new Group(), position);
  at.scale.setScalar(size);
  return { at, color: color.clone() };
}
const part = (parent: Object3D, shape: ConstructorParameters<typeof Mesh>[0], material: Material, position: Point) => put(parent, new Mesh(shape, material), position);

function letter(parent: Object3D, [x, y, z]: Point, turn = 0) {
  const envelope = put(parent, new Group(), [x, y, z]);
  envelope.rotation.y = turn;
  block(envelope, [0.46, 0.05, 0.31], [0, 0, 0], enamel, 0.02);
  for (const side of [-1, 1]) block(envelope, [0.25, 0.012, 0.03], [side * 0.105, 0.028, -0.06], blue).rotation.y = side * 0.62;
}
/** A purchase order: a blue heading and lines of text. */
function sheet(parent: Object3D, [x, y, z]: Point) {
  block(parent, [0.4, 0.025, 0.52], [x, y, z], enamel);
  block(parent, [0.3, 0.012, 0.07], [x, y + 0.014, z - 0.18], blue);
  for (const [row, width] of [0.3, 0.22, 0.3, 0.16].entries()) block(parent, [width, 0.012, 0.03], [x - (0.3 - width) / 2, y + 0.014, z - 0.07 + row * 0.08], rubber);
}

/** Takes letters from the tray, reads the purchase order and lays it on the pile of orders. */
function order(object: Group): Job {
  object.add(tinted((parts) => {
    block(parts, [1.8, 0.08, 0.66], [0, 0.42, 0.46], steel, 0.03);
    for (const x of [-0.78, 0.78]) block(parts, [0.1, 0.4, 0.56], [x, 0.2, 0.46], enamel, 0.02);
    block(parts, [1.5, 0.28, 0.04], [0, 0.26, 0.24], enamel);
    block(parts, [0.6, 0.03, 0.44], [-0.55, 0.475, 0.48], blue);
    for (const z of [0.27, 0.69]) block(parts, [0.6, 0.13, 0.03], [-0.55, 0.52, z], blue);
    for (const x of [-0.84, -0.26]) block(parts, [0.03, 0.13, 0.44], [x, 0.52, 0.48], blue);
    letter(parts, [-0.55, 0.51, 0.48], 0.06);
    letter(parts, [-0.55, 0.565, 0.48], -0.08);
    for (const [index, y] of [0.475, 0.5].entries()) sheet(parts, [0.56 + index * 0.02, y, 0.46]);
  }, true));
  const worker = createWorker([0, -0.3], 1.16, {}, [
    [0.14, { turn: -0.55, lean: 0.24, right: 1.15, left: 0.5, look: -0.1, nod: 0.05 }], [0.2, { turn: -0.55, lean: 0.24, right: 1.15, left: 0.5, look: -0.1, nod: 0.05 }],
    [0.32, { right: 1.5, left: 1.5, nod: 0.02, look: -0.18, rightOut: -0.1, leftOut: -0.1 }], [0.45, { right: 1.5, left: 1.5, nod: 0.06, look: 0.2, rightOut: -0.1, leftOut: -0.1 }],
    [0.58, { right: 1.5, left: 1.5, nod: 0.1, look: -0.18, rightOut: -0.1, leftOut: -0.1 }], [0.66, { right: 1.5, left: 1.5, nod: -0.2, rightOut: -0.1, leftOut: -0.1 }],
    [0.8, { turn: 0.55, lean: 0.24, left: 1.15, right: 0.9, look: 0.1, nod: 0.05 }], [0.86, { turn: 0.55, lean: 0.24, left: 1.15, right: 0.9, look: 0.1, nod: 0.05 }],
  ]);
  const incoming = put(object, tinted((parts) => letter(parts, [0, 0, 0], 0.14)), [-0.55, 0.62, 0.48]);
  const page = put(worker.hold, tinted((parts) => sheet(parts, [0, 0, 0])));
  page.rotation.x = 0.62;
  const filed = put(object, tinted((parts) => sheet(parts, [0, 0, 0])), [0.57, 0.53, 0.46]);
  return {
    worker, round: 6.5, still: 0.45,
    props(phase) {
      grow(incoming, phase < 0.2 ? 1 : smooth(0.9, 1, phase));
      grow(page, smooth(0.18, 0.28, phase) * (1 - smooth(0.78, 0.84, phase)));
      grow(filed, smooth(0.8, 0.86, phase) * (1 - smooth(0.94, 1, phase)));
    },
  };
}

function box(parent: Object3D, size: number, position: Point = [0, 0, 0]) {
  block(parent, [size, size, size], position, carton, 0.025);
  block(parent, [size * 0.2, size + 0.012, size + 0.012], position, tape);
}

/** Takes the reserved material from the shelf to the pallet of the order. */
function material(object: Group): Job {
  object.add(tinted((parts) => {
    for (const z of [-0.55, 0.15]) for (const x of [-0.98, -0.56]) block(parts, [0.05, 1.3, 0.05], [x, 0.65, z], steel);
    for (const y of [0.12, 0.54, 0.96]) block(parts, [0.5, 0.05, 0.78], [-0.77, y, -0.2], blue, 0.016);
    box(parts, 0.3, [-0.77, 0.3, -0.38]);
    box(parts, 0.3, [-0.77, 0.3, 0]);
    box(parts, 0.3, [-0.77, 0.72, -0.38]);
    box(parts, 0.3, [-0.77, 1.14, -0.36]);
    // The pallet
    for (const z of [-0.02, 0.22, 0.46]) block(parts, [0.86, 0.04, 0.17], [0.68, 0.12, z], tape);
    for (const x of [0.32, 0.68, 1.04]) block(parts, [0.08, 0.09, 0.66], [x, 0.055, 0.22], tape);
    box(parts, 0.38, [0.48, 0.33, 0.02]);
    box(parts, 0.38, [0.89, 0.33, 0.02]);
    box(parts, 0.38, [0.89, 0.33, 0.43]);
  }, true));
  const carry = { right: 1.4, left: 1.4, rightOut: 0, leftOut: 0 };
  const worker = createWorker([-0.02, 0.18], 1.1, { turn: 0.1 }, [
    [0.14, { turn: -1.6, ...carry, nod: -0.05 }], [0.22, { turn: -1.6, lean: 0.16, ...carry, nod: 0 }], [0.3, { turn: -1.4, lean: -0.08, ...carry }],
    [0.52, { turn: 1.1, lean: -0.08, ...carry }], [0.62, { turn: 1.15, lean: 0.34, ...carry, right: 1.1, left: 1.1, nod: 0.05 }],
    [0.68, { turn: 1.15, lean: 0.3, ...carry, right: 1.1, left: 1.1, rightOut: 0.3, leftOut: 0.3, nod: 0.05 }], [0.8, { nod: -0.42, tilt: 0.1 }],
  ]);
  const stored = put(object, tinted((parts) => box(parts, 0.3)), [-0.77, 0.72, 0]);
  const carried = put(worker.hold, tinted((parts) => box(parts, 0.32)), [0, 0.03, 0]);
  const packed = put(object, tinted((parts) => box(parts, 0.36)), [0.48, 0.32, 0.43]);
  return {
    worker, round: 6, still: 0.42,
    props(phase) {
      grow(stored, phase < 0.22 ? 1 : smooth(0.88, 1, phase));
      grow(carried, phase >= 0.22 && phase < 0.64 ? 1 : 0);
      grow(packed, phase < 0.64 ? 0 : 1 - smooth(0.9, 1, phase));
    },
  };
}

/** Moves the bars of the orders on the plan until they fit. */
function planning(object: Group): Job {
  object.add(tinted((parts) => {
    for (const x of [-0.92, 0.92]) block(parts, [0.07, 1.66, 0.07], [x, 0.83, -0.56], steel);
    block(parts, [1.98, 1.2, 0.08], [0, 1.08, -0.52], enamel, 0.03);
    block(parts, [1.86, 0.17, 0.03], [0, 1.55, -0.475], blue);
    for (const x of [-0.62, -0.31, 0, 0.31, 0.62]) block(parts, [0.014, 0.9, 0.01], [x, 1, -0.476], steel);
    block(parts, [0.62, 0.15, 0.06], [-0.5, 1.34, -0.46], middleLeaf, 0.02);
    block(parts, [0.4, 0.15, 0.06], [0.62, 1.13, -0.46], lawn, 0.02);
    block(parts, [0.56, 0.15, 0.06], [0.52, 0.71, -0.46], blue, 0.02);
  }, true));
  const reach = { turn: 1.8, look: -0.3, nod: -0.36, leftOut: 0.2 };
  const worker = createWorker([-0.66, -0.02], 1.12, { turn: 0.3 }, [
    [0.12, { ...reach, left: 1.95 }], [0.2, { ...reach, left: 1.95 }], [0.4, { ...reach, turn: 1.45, left: 1.95, lean: 0.1 }],
    [0.5, { turn: 0.5, nod: -0.36, tilt: 0.16 }], [0.6, { turn: 0.5, nod: -0.36, tilt: 0.16 }],
    [0.7, { ...reach, turn: 1.45, left: 1.95, lean: 0.1 }], [0.88, { ...reach, left: 1.95 }],
  ]);
  const early = put(object, tinted((parts) => block(parts, [0.52, 0.17, 0.09], [0, 0, 0], orange, 0.025)), [0, 0.92, -0.44]);
  const late = put(object, tinted((parts) => block(parts, [0.42, 0.17, 0.09], [0, 0, 0], yellow, 0.025)), [0, 1.13, -0.44]);
  return {
    worker, round: 7, still: 0.3,
    props(phase) {
      const share = smooth(0.2, 0.4, phase) - smooth(0.7, 0.88, phase);
      early.position.x = -0.3 + share * 0.62;
      late.position.x = 0.05 - share * 0.28;
    },
  };
}

function cable(parent: Object3D, points: Point[], material: Material) {
  part(parent, new TubeGeometry(new CatmullRomCurve3(points.map((point) => new Vector3(...point))), 24, 0.032, 8), material, [0, 0, 0]);
}

/** Asks the controller in the cabinet for its signals, one after the other. */
function plc(object: Group): Job {
  object.add(tinted((parts) => {
    block(parts, [1.16, 1.56, 0.5], [0.36, 0.84, -0.36], enamel, 0.05);
    block(parts, [1.2, 0.1, 0.54], [0.36, 0.05, -0.36], rubber, 0.02);
    block(parts, [0.96, 0.3, 0.03], [0.36, 1.37, -0.105], darkGlass, 0.016);
    // The controller with its modules
    block(parts, [0.96, 0.44, 0.03], [0.36, 0.92, -0.105], steel);
    for (const [index, x] of [0.02, 0.24, 0.46, 0.68].entries()) block(parts, [0.18, 0.34, 0.09], [x, 0.92, -0.07], index ? enamel : blue, 0.016);
    cable(parts, [[0.24, 0.76, -0.03], [0.22, 0.5, 0.12], [0.36, 0.16, 0.3], [0.62, 0.06, 0.62]], orange);
    cable(parts, [[0.46, 0.76, -0.03], [0.5, 0.46, 0.14], [0.66, 0.14, 0.24], [0.84, 0.06, 0.5]], blue);
    cable(parts, [[0.68, 0.76, -0.03], [0.76, 0.46, 0.1], [0.92, 0.14, 0.14], [1.02, 0.06, 0.3]], middleLeaf);
    block(parts, [0.52, 0.14, 0.26], [0.82, 0.08, 0.56], rubber, 0.03);
  }, true));
  const press = { turn: 1.75, look: -0.35, nod: -0.24, left: 1.6 };
  const worker = createWorker([-0.52, 0.2], 1.14, { turn: 0.3, right: 1.2, rightOut: -0.2 }, [
    [0.14, { ...press, lean: 0.06 }], [0.24, { ...press, lean: 0.16 }], [0.32, { ...press, lean: 0.06, left: 1.75 }], [0.42, { ...press, lean: 0.16, left: 1.75 }],
    [0.52, { ...press, lean: 0.04 }], [0.64, { turn: 0.35, nod: 0.05, right: 1.35, rightOut: -0.2 }], [0.86, { turn: 0.35, nod: 0.05, right: 1.35, rightOut: -0.2, look: -0.12 }],
  ]);
  // The reader it holds shows the signals
  const reader = put(worker.hand, tinted((parts) => {
    block(parts, [0.32, 0.06, 0.24], [0, 0, 0], rubber, 0.02);
    block(parts, [0.24, 0.02, 0.16], [0, 0.03, 0], paints.windows);
  }), [0.06, -0.06, 0.02]);
  reader.rotation.x = 1.1;
  const lamps = [0, 0.24, 0.48, 0.72].map((x) => lamp(object, [x, 1.37, -0.08], 0.062, lampColors.green));
  return {
    worker, lamps, round: 6, still: 0.24,
    props(phase, seconds, state) {
      lamps.forEach((entry, index) => {
        const lit = state === "failed" ? index === 3 : phase ? Math.floor(seconds * 3.2) % 4 === index : index === 0;
        entry.color.copy(!lit ? lampColors.off : state === "failed" ? lampColors.red : lampColors.green);
      });
    },
  };
}

/** Watches a machine through its screen and looks up when something changes. */
function monitoring(object: Group): Job {
  object.add(tinted((parts) => {
    block(parts, [0.12, 0.6, 0.1], [0.12, 0.35, -0.6], steel);
    block(parts, [0.7, 0.06, 0.34], [0.12, 0.03, -0.58], steel, 0.02);
    block(parts, [1.7, 1.02, 0.09], [0.12, 1.12, -0.52], enamel, 0.04);
    block(parts, [1.58, 0.9, 0.02], [0.12, 1.12, -0.475], darkGlass);
    // The machine it watches
    block(parts, [0.76, 0.52, 0.5], [0.62, 0.3, 0.32], enamel, 0.04);
    block(parts, [0.8, 0.09, 0.54], [0.62, 0.05, 0.32], blue, 0.02);
    block(parts, [0.42, 0.26, 0.03], [0.53, 0.35, 0.57], darkGlass);
    block(parts, [0.1, 0.2, 0.03], [0.88, 0.35, 0.57], blue);
    rod(parts, 0.022, 0.2, [0.86, 0.64, 0.2], steel, "y", 8);
  }, true));
  const pulse = printed(440, 240, (pen) => {
    pen.fillStyle = "#0c1d38"; pen.fillRect(0, 0, 440, 240);
    pen.strokeStyle = "#1e3a66"; for (let line = 48; line < 240; line += 48) { pen.beginPath(); pen.moveTo(0, line); pen.lineTo(440, line); pen.stroke(); }
    pen.lineWidth = 11; pen.lineJoin = "round"; pen.strokeStyle = "#34d399";
    pen.beginPath(); pen.moveTo(0, 150);
    for (const [x, y] of [[90, 150], [120, 96], [156, 200], [196, 48], [232, 150], [300, 150], [328, 112], [356, 150], [440, 150]]) pen.lineTo(x, y);
    pen.stroke();
  });
  pulse.wrapS = RepeatWrapping;
  face(object, 1.52, 0.84, [0.12, 1.12, -0.462], new MeshBasicMaterial({ map: pulse }));
  const watch = { turn: 1.7, look: 0.3, nod: -0.42 };
  const machine = { turn: 1.15, nod: 0.02 };
  const worker = createWorker([-0.52, 0.28], 1.14, { turn: 0.35 }, [
    [0.12, watch], [0.34, { ...watch, turn: 1.55 }], [0.46, { ...machine, left: 1.3, lean: 0.12 }], [0.62, { ...machine, left: 1.3, lean: 0.16, nod: 0.08 }],
    [0.74, { ...watch, left: 2, lean: -0.04 }], [0.88, { ...watch, left: 2, lean: -0.04 }],
  ]);
  // A headset
  worker.head.add(tinted((parts) => {
    part(parts, new TorusGeometry(0.37, 0.032, 8, 28, Math.PI), rubber, [0, 0.27, 0]);
    for (const x of [-0.39, 0.39]) rod(parts, 0.14, 0.09, [x, 0.27, 0], rubber, "x", 20);
    const boom = block(parts, [0.03, 0.03, 0.28], [-0.37, 0.12, 0.17], rubber);
    boom.rotation.x = 0.35;
  }));
  const signal = lamp(object, [0.86, 0.77, 0.2], 0.075, lampColors.green);
  let shown = 0;
  let before = 0;
  return {
    worker, lamps: [signal], round: 7, still: 0.8,
    props(phase, seconds, state) {
      if (state !== "failed") shown += (seconds - before) * (phase ? 0.3 : 0.07);
      before = seconds;
      pulse.offset.x = shown % 1;
      signal.color.copy(state === "failed" ? lampColors.red : phase > 0.4 && phase < 0.7 ? lampColors.amber : lampColors.green);
    },
  };
}

/** Repairs a machine: turns the big gear with a wrench. */
function maintenance(object: Group): Job {
  object.add(tinted((parts) => {
    block(parts, [1.16, 0.12, 0.66], [0.32, 0.06, -0.34], rubber, 0.02);
    block(parts, [1.1, 0.94, 0.52], [0.32, 0.58, -0.4], enamel, 0.05);
    block(parts, [1.12, 0.16, 0.54], [0.32, 1.06, -0.4], blue, 0.03);
    block(parts, [0.74, 0.7, 0.03], [0.2, 0.55, -0.135], darkGlass);
    // The open door
    const door = block(parts, [0.04, 0.72, 0.42], [0.76, 0.55, 0.06], enamel);
    door.rotation.y = 0.42;
    // The toolbox
    block(parts, [0.58, 0.26, 0.32], [0.66, 0.15, 0.68], red, 0.03);
    block(parts, [0.6, 0.05, 0.34], [0.66, 0.29, 0.68], steel);
    block(parts, [0.34, 0.04, 0.05], [0.66, 0.42, 0.68], rubber);
    for (const x of [0.51, 0.81]) block(parts, [0.04, 0.12, 0.05], [x, 0.37, 0.68], rubber);
  }, true));
  const gear = put(object, tinted((parts) => {
    rod(parts, 0.23, 0.09, [0, 0, 0], yellow, "z", 28);
    for (let tooth = 0; tooth < 8; tooth++) {
      const angle = (tooth * Math.PI) / 4;
      block(parts, [0.1, 0.1, 0.085], [Math.cos(angle) * 0.25, Math.sin(angle) * 0.25, 0], yellow).rotation.z = angle;
    }
    rod(parts, 0.08, 0.13, [0, 0, 0], rubber, "z", 16);
  }), [0.18, 0.56, -0.06]);
  const wrenching = { turn: 2.15, look: -0.75, nod: -0.12, lean: 0.1 };
  const [up, down] = [2.15, 1.45];
  const worker = createWorker([-0.64, 0.34], 1.14, { turn: 0.3 }, [
    [0.12, { ...wrenching, right: up }], [0.24, { ...wrenching, right: down, lean: 0.2 }], [0.34, { ...wrenching, right: up }], [0.46, { ...wrenching, right: down, lean: 0.2 }],
    [0.56, { ...wrenching, right: up }], [0.68, { ...wrenching, right: down, lean: 0.2 }], [0.8, { turn: 0.5, nod: -0.4, tilt: 0.14 }],
  ]);
  worker.hand.add(put(object, tinted((parts) => {
    block(parts, [0.09, 0.5, 0.06], [0, 0, 0], steel, 0.02);
    part(parts, new TorusGeometry(0.11, 0.045, 8, 20, Math.PI * 1.5), steel, [0, -0.34, 0]).rotation.z = Math.PI * 0.75;
  }), [0, -0.12, 0.03]));
  // A hard hat
  worker.head.add(tinted((parts) => {
    const dome = part(parts, new SphereGeometry(0.33, 28, 10, 0, Math.PI * 2, 0, Math.PI / 2), yellow, [0, 0.5, -0.02]);
    dome.scale.y = 0.8;
    rod(parts, 0.41, 0.045, [0, 0.51, 0.02], yellow, "y", 32);
    block(parts, [0.09, 0.1, 0.42], [0, 0.735, -0.02], enamel, 0.03);
  }));
  const quarter = Math.PI / 4;
  return {
    worker, round: 5.5, still: 0.2,
    props(phase) { gear.rotation.z = -(smooth(0.12, 0.24, phase) + smooth(0.34, 0.46, phase) + smooth(0.56, 0.68, phase)) * quarter; },
  };
}

/** A model of a production line: parts go through two machines and come out finished. */
function lineSimulator(object: Group): Job {
  object.add(tinted((parts) => {
    for (const x of [-0.85, 0, 0.85]) block(parts, [0.08, 0.3, 0.42], [x, 0.15, 0.12], steel);
    block(parts, [2.1, 0.12, 0.52], [0, 0.34, 0.12], enamel, 0.04);
    block(parts, [2.04, 0.03, 0.4], [0, 0.405, 0.12], rubber);
    for (const [x, colour] of [[-0.36, blue], [0.42, orange]] as const) {
      for (const z of [-0.17, 0.41]) block(parts, [0.36, 0.52, 0.08], [x, 0.62, z], enamel, 0.02);
      block(parts, [0.42, 0.2, 0.7], [x, 0.95, 0.12], colour, 0.04);
      block(parts, [0.24, 0.16, 0.02], [x, 0.66, 0.455], darkGlass);
    }
  }, true));
  const made = [steel, blue, orange].map((colour) => tinted((parts) => block(parts, [0.24, 0.22, 0.24], [0, 0, 0], colour, 0.03)));
  object.add(...made);
  let travelled = 0.42;
  let before = 0;
  return {
    round: 1, still: 0,
    props(phase, seconds, state) {
      if (state !== "failed") travelled += (seconds - before) * (phase ? 0.24 : 0.09);
      before = seconds;
      // Inside a machine one part gives way to the next, finished a step further
      const at = -0.94 + (travelled % 0.78);
      made.forEach((mesh, index) => {
        const x = at + index * 0.78 - 0.2;
        mesh.position.set(x, 0.53, 0.12);
        grow(mesh, smooth(-1.1, -0.92, x) * (1 - smooth(0.92, 1.1, x)));
        mesh.position.set(x, 0.42 + 0.11 * mesh.scale.y, 0.12);
      });
    },
  };
}

/** The lamps on the desk of the orchestrator, from left to right. Each one shows how that agent is doing. */
export const deskLamps: Station[] = ["order", "material", "maintenance", "plc", "monitoring", "planning"];

/** Leads the others: stands at the round desk with a lamp for each agent and conducts. */
function orchestrator(object: Group): Job {
  const [from, to] = [Math.PI * 1.04, -Math.PI * 0.04];
  const ring = (outer: number, inner: number, tall: number) => {
    const outline = new Shape();
    outline.absarc(0, 0, outer, from, to, true);
    outline.absarc(0, 0, inner, to, from, false);
    return new ExtrudeGeometry(outline, { depth: tall, bevelSize: 0.015, bevelThickness: 0.015, bevelSegments: 1, curveSegments: 40 }).rotateX(Math.PI / 2);
  };
  object.add(tinted((parts) => {
    part(parts, ring(0.84, 0.76, 0.34), blue, [0, 0.36, 0]);
    part(parts, ring(0.92, 0.6, 0.05), enamel, [0, 0.42, 0]);
  }, true));
  const lamps = deskLamps.map((_, index) => {
    const angle = Math.PI * (0.9 - (index * 0.8) / (deskLamps.length - 1));
    return lamp(object, [Math.cos(angle) * 0.76, 0.445, Math.sin(angle) * 0.76], 0.07, lampColors.off);
  });
  const worker = createWorker([0, 0.02], 1.24, { right: 0.5, left: 0.3 }, [
    [0.12, { right: 2.1, rightOut: 0.5, left: 1.2, leftOut: 0.5, turn: -0.3 }], [0.28, { right: 1.3, rightOut: 0.2, left: 2.1, leftOut: 0.6, turn: 0.35, tilt: -0.08 }],
    [0.44, { right: 2.3, rightOut: 0.7, left: 1.3, leftOut: 0.4, turn: -0.45, tilt: 0.08 }], [0.6, { right: 1.4, rightOut: 0.1, left: 2.2, leftOut: 0.7, turn: 0.45, tilt: -0.08 }],
    [0.78, { right: 2.5, rightOut: 0.4, left: 2.3, leftOut: 0.5, nod: -0.4 }],
  ]);
  worker.hand.add(tinted((parts) => {
    rod(parts, 0.018, 0.46, [0, -0.24, 0], enamel, "y", 10);
    rod(parts, 0.035, 0.12, [0, -0.02, 0], blue, "y", 12);
  }));
  put(object, worker.object, [0, 0, 0.02]);
  return { worker, lamps, round: 6.4, still: 0.44, props() {} };
}

const jobs: Record<MapNode, (object: Group) => Job> = { orchestrator, order, material, planning, plc, monitoring, maintenance, line_simulator: lineSimulator };

/** A sign that stands in front of a station when its last task failed, so the failure shows without its colour. */
function warningSign(): Group {
  const sign = new Group();
  const triangle = (size: number) => {
    const outline = new Shape();
    outline.moveTo(-size, -size * 0.8); outline.lineTo(size, -size * 0.8); outline.lineTo(0, size); outline.closePath();
    return new ShapeGeometry(outline);
  };
  const board = put(sign, tinted((parts) => {
    part(parts, triangle(0.36), red, [0, 0.36, 0]);
    part(parts, triangle(0.27), enamel, [0, 0.35, 0.012]);
    block(parts, [0.065, 0.2, 0.02], [0, 0.4, 0.02], rubber);
    block(parts, [0.065, 0.06, 0.02], [0, 0.23, 0.02], rubber);
    block(parts, [0.5, 0.05, 0.2], [0, 0.03, -0.02], rubber);
  }));
  board.rotation.x = -0.35;
  return sign;
}

export function agentModel(name: MapNode): AgentModel {
  const object = new Group();
  const { worker, lamps = [], round, still, props } = jobs[name](object);
  if (worker) object.add(worker.object);
  const sign = put(object, warningSign(), name === "orchestrator" ? [0.84, 0.46, 0] : [0.02, 0, 0.92]);
  const mood: Mood = { failed: 0, awake: 0, greeting: 0, waving: 0 };
  let [phase, seconds, noticed] = [0, 0, 0];
  return {
    object, worker, lamps,
    move(passed, state, active, reduced) {
      const ease = reduced ? 1 : 1 - Math.exp(-passed * 6);
      noticed = active ? noticed + passed : 0;
      if (!reduced) seconds += passed;
      if (state === "failed") phase = 0;
      else if (reduced) phase = state === "working" ? still : 0;
      // A round that has begun is finished before the robot rests, so nothing it carries hangs in the air
      else if (state === "working" || phase) phase = phase + passed / round < 1 ? phase + passed / round : 0;
      mood.failed += (Number(state === "failed") - mood.failed) * ease;
      mood.awake += (Number(state === "working" || phase > 0) - mood.awake) * ease;
      mood.greeting += (Number(active) - mood.greeting) * ease;
      mood.waving += (Number(active && !reduced && noticed < 1.7) - mood.waving) * ease;
      grow(sign, mood.failed);
      worker?.move(phase, seconds, mood);
      props(phase, seconds, state);
    },
  };
}
