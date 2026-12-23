// The little robot that stands for an agent. Every agent has the same one, so they read as one team; what it does tells them apart.
// A robot itself is only joints. All robots are drawn together, one call for each kind of part.
import {
  BufferAttribute, CapsuleGeometry, Color, DynamicDrawUsage, Group, InstancedMesh, Mesh, MeshBasicMaterial, SphereGeometry, type BufferGeometry, type Material, type MeshStandardMaterial, type Object3D,
} from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { paint, rod, type Point } from "../../../solid/shapes";
import { createPaints } from "../../factory-floor/campus/parts";

/** The paints of the factory floor. Here they only lend their colours, see `tinted`. */
export const paints = createPaints();
const skin = Object.assign(paint("#fff", 0.4), { vertexColors: true, clearcoat: 0.15 });

/** Joins parts of any colour into one mesh that carries the colours in its shape, so a whole station costs one draw call. */
export function tinted(build: (parts: Group) => void, castShadow = false): Mesh {
  const parts = new Group();
  build(parts);
  parts.updateMatrixWorld(true);
  const shapes: BufferGeometry[] = [];
  parts.traverse((part) => {
    if (!(part instanceof Mesh)) return;
    const shape: BufferGeometry = part.geometry.index ? part.geometry.toNonIndexed() : part.geometry.clone();
    shape.applyMatrix4(part.matrixWorld);
    shape.deleteAttribute("uv");
    const { color } = part.material as MeshStandardMaterial;
    const colors = new Float32Array(shape.attributes.position.count * 3);
    for (let at = 0; at < colors.length; at += 3) color.toArray(colors, at);
    shape.setAttribute("color", new BufferAttribute(colors, 3));
    shapes.push(shape);
    part.geometry.dispose();
  });
  const mesh = new Mesh(mergeGeometries(shapes), skin);
  for (const shape of shapes) shape.dispose();
  mesh.castShadow = castShadow; // the shadows are drawn once, so a thing that moves must not leave one behind
  mesh.receiveShadow = true;
  return mesh;
}

/** Angles in radians. `turn`, `lean` and `dip` move the body, `look`, `nod` and `tilt` the head; an arm hangs at 0 and points ahead at a quarter turn. */
const channels = ["turn", "lean", "dip", "look", "nod", "tilt", "right", "rightOut", "left", "leftOut"] as const;
export type Pose = Record<(typeof channels)[number], number>;
/** What the robot does in one round of its job. Each step says how far into the round it is; a round starts and ends at rest. */
export type Moves = [at: number, pose: Partial<Pose>][];

// The head leans back a little, so its face is seen from above.
const calm: Pose = { turn: 0, lean: 0, dip: 0, look: 0, nod: -0.26, tilt: 0, right: 0.12, rightOut: 0.16, left: 0.12, leftOut: 0.16 };
const slumped: Pose = { turn: 0, lean: 0.12, dip: 0.09, look: 0, nod: -0.12, tilt: 0.46, right: 0.02, rightOut: 0.05, left: 0.02, leftOut: 0.05 };

const smooth = (share: number) => share * share * (3 - 2 * share);
function mix(pose: Pose, other: Pose, share: number) {
  for (const channel of channels) pose[channel] += (other[channel] - pose[channel]) * share;
}

/** How a robot feels: all from 0 to 1. */
export interface Mood { failed: number; awake: number; greeting: number; waving: number }
export interface Worker {
  object: Group;
  /** Between the hands when both arms point ahead. */
  hold: Group;
  /** In the right hand, with the arm pointing along -y. */
  hand: Group;
  head: Group;
  parts: Record<"feet" | "torso" | "head" | "arms" | "eyes", Object3D[]>;
  eyeColor: Color;
  /** `phase`: how far it is into a round of its job; 0 is at rest. */
  move: (phase: number, seconds: number, mood: Mood) => void;
}

const eyeColors = { well: new Color("#9fe3ff"), failed: new Color("#ff9d92") };
const joint = (parent: Object3D, position: Point) => {
  const group = new Group();
  group.position.set(...position);
  parent.add(group);
  return group;
};

let made = 0;
export function createWorker([x, z]: [x: number, z: number], scale: number, rest: Partial<Pose>, moves: Moves): Worker {
  const resting = { ...calm, ...rest };
  const steps = [[0, resting], ...moves.map(([at, pose]) => [at, { ...resting, ...pose }]), [1, resting]] as [number, Pose][];
  const greeting = { ...resting, turn: 0, look: 0.05, nod: -0.4, tilt: -0.14 };
  const failing = { ...slumped, turn: resting.turn * 0.5 };

  const object = new Group();
  object.position.set(x, 0, z);
  object.scale.setScalar(scale);
  const torso = joint(object, [0, 0.12, 0]);
  const head = joint(torso, [0, 0.4, 0]);
  const [right, left] = [joint(torso, [-0.29, 0.32, 0]), joint(torso, [0.29, 0.32, 0])];
  const hold = joint(torso, [0, 0.3, 0.42]);
  const hand = joint(right, [0, -0.36, 0]);
  const eyes = [-0.12, 0.12].flatMap((side) => [joint(head, [side, 0.27, 0.268]), joint(head, [side, 0.27, 0.268])]);
  const own = { ...resting };
  const offset = (made++ * 1.7) % 4.1; // so they do not all blink at once
  const eyeColor = new Color();

  return {
    object, hold, hand, head, eyeColor,
    parts: { feet: [object], torso: [torso], head: [head], arms: [right, left], eyes },
    move(phase, seconds, { failed, awake, greeting: hello, waving }) {
      let next = 1;
      while (steps[next][0] < phase) next++;
      const [before, after] = [steps[next - 1], steps[next]];
      Object.assign(own, before[1]);
      mix(own, after[1], after[0] > before[0] ? smooth((phase - before[0]) / (after[0] - before[0])) : 1);
      const breath = Math.sin(seconds * 1.37 + offset) * (1 - failed);
      own.nod += breath * 0.035;
      if (hello) mix(own, greeting, hello * (phase ? 0.6 : 1));
      if (waving && !phase) {
        own.right += (2.75 - own.right) * waving;
        own.rightOut += (0.42 + Math.sin(seconds * 11) * 0.3 - own.rightOut) * waving;
      }
      mix(own, failing, failed);

      object.rotation.y = own.turn;
      torso.position.y = 0.12 - own.dip;
      torso.rotation.x = own.lean;
      torso.scale.set(1 - breath * 0.012, 1 + breath * 0.022, 1);
      head.rotation.set(own.nod, own.look, own.tilt, "YXZ");
      right.rotation.set(-own.right, 0, -own.rightOut);
      left.rotation.set(-own.left, 0, own.leftOut);

      // Awake the eyes are open, at rest half shut, and after a failure each one is a cross
      const blink = Math.abs(((seconds + offset + 50) % 4.1) - 2) < 0.07 ? 0.12 : 1;
      const open = (0.3 + 0.7 * Math.max(awake, hello)) * blink;
      eyes.forEach((bar, index) => {
        bar.rotation.z = (index % 2 ? 0.8 : -0.8) * failed;
        bar.scale.set(1.12 - 0.62 * failed, open + (1.25 - open) * failed, 1);
      });
      eyeColor.copy(eyeColors.well).lerp(eyeColors.failed, failed);
    },
  };
}

const softBox = (parent: Object3D, size: Point, position: Point, material: Material, radius: number) => {
  const mesh = new Mesh(new RoundedBoxGeometry(...size, 4, radius), material);
  mesh.position.set(...position);
  parent.add(mesh);
};

/** A thing that shines in a colour of its own, such as a signal lamp. */
export interface Lamp { at: Object3D; color: Color }

/** Draws all robots and lamps. Call `sync` after the joints have moved. */
export function drawCrew(workers: Worker[], lamps: Lamp[]) {
  const { enamel, blue, rubber, steel, window } = paints;
  const shapes = {
    feet: tinted((parts) => { for (const x of [-0.13, 0.13]) softBox(parts, [0.2, 0.16, 0.3], [x, 0.08, 0.03], rubber, 0.07); }),
    torso: tinted((parts) => {
      softBox(parts, [0.5, 0.42, 0.4], [0, 0.19, 0], blue, 0.15);
      softBox(parts, [0.24, 0.15, 0.06], [0, 0.22, 0.185], enamel, 0.025);
      rod(parts, 0.12, 0.08, [0, 0.41, 0], steel, "y", 20);
    }),
    head: tinted((parts) => {
      softBox(parts, [0.7, 0.52, 0.5], [0, 0.27, 0], enamel, 0.19);
      softBox(parts, [0.54, 0.33, 0.1], [0, 0.265, 0.215], window, 0.049);
      for (const x of [-0.355, 0.355]) rod(parts, 0.11, 0.07, [x, 0.27, 0], blue, "x", 24);
      rod(parts, 0.018, 0.14, [0, 0.58, 0], steel, "y", 8);
      const tip = new Mesh(new SphereGeometry(0.055, 16, 12), blue);
      tip.position.y = 0.67;
      parts.add(tip);
    }),
    arms: tinted((parts) => {
      const sleeve = new Mesh(new CapsuleGeometry(0.075, 0.2, 5, 14), enamel);
      sleeve.position.y = -0.13;
      const mitten = new Mesh(new SphereGeometry(0.095, 16, 12), rubber);
      mitten.position.y = -0.33;
      parts.add(sleeve, mitten);
    }),
    eyes: new Mesh(new CapsuleGeometry(0.043, 0.07, 4, 10).scale(1, 1, 0.3) as BufferGeometry, new MeshBasicMaterial({ toneMapped: false })),
    lamps: new Mesh(new SphereGeometry(1, 16, 10) as BufferGeometry, new MeshBasicMaterial({ toneMapped: false })),
  };
  const object = new Group();
  function draw(kind: keyof typeof shapes, joints: Object3D[], castShadow: boolean) {
    const mesh = new InstancedMesh(shapes[kind].geometry, shapes[kind].material, joints.length);
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = kind !== "eyes" && kind !== "lamps";
    mesh.frustumCulled = false; // its robots stand all over the map
    object.add(mesh);
    return { mesh, joints };
  }
  const all = (kind: keyof Worker["parts"]) => workers.flatMap((worker) => worker.parts[kind]);
  const eyes = draw("eyes", all("eyes"), false);
  const lights = draw("lamps", lamps.map((lamp) => lamp.at), false);
  const drawn = [draw("feet", all("feet"), true), draw("torso", all("torso"), true), draw("head", all("head"), true), draw("arms", all("arms"), false), eyes, lights];

  return {
    object,
    sync() {
      for (const { mesh, joints } of drawn) {
        for (let index = 0; index < joints.length; index++) mesh.setMatrixAt(index, joints[index].matrixWorld);
        mesh.instanceMatrix.needsUpdate = true;
      }
      for (let index = 0; index < eyes.joints.length; index++) eyes.mesh.setColorAt(index, workers[index >> 2].eyeColor);
      for (let index = 0; index < lamps.length; index++) lights.mesh.setColorAt(index, lamps[index].color);
      for (const { mesh } of [eyes, lights]) if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    },
    dispose() { for (const { mesh } of drawn) mesh.dispose(); },
  };
}
