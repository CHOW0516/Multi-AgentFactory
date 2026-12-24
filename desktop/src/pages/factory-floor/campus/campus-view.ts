// Draws the campus and handles its camera. Shadows are only drawn again when a building or machine changes, and nothing is
// drawn at all while the scene is still, so the page stays light on a laptop.
import {
  Box3, Color, DirectionalLight, Fog, Group, HemisphereLight, NeutralToneMapping, PCFShadowMap, PerspectiveCamera, Plane,
  PMREMGenerator, Raycaster, Scene, Vector2, Vector3, WebGLRenderer, type Object3D, type Ray,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { FloorCatalogItem, FloorDocument, FloorMachine, FloorSite } from "../../../api/types";
import { discard } from "../../../solid/shapes";
import { footprint, type FloorItem } from "../editor-model";
import { decorModel, forkliftModel, truckModel } from "./furniture";
import { buildHall, hallSize, isOutside, ROOF_TOP, type Hall, type HallSize } from "./hall";
import { machineBody, machineState, type MachineBody } from "./machines";
import { createPaints, type Paints } from "./parts";
import { FLOOR, standAt, standsAt, type Pose } from "./poses";
import { robotArm, type RobotArm } from "./robot-arm";
import { blowAir, paintSeason, seasonAir, seasonOf, skyColor, type Falling, type Season } from "./season";
import { buildSettled, type Settled } from "./settled";
import { buildSurroundings, type Surroundings } from "./surroundings";
import { buildWind, createSway, windAt, type Wind } from "./wind";
import { useAuthStore } from "../../../shell/auth-store";

export type CampusLayout = FloorDocument & { catalog?: FloorCatalogItem[] };
/** Where a machine is on the screen, in pixels of the picture. */
export interface Spot { left: number; top: number; width: number; height: number; labelLeft: number; labelTop: number }

/** The camera looks at x, y, z from `distance` away. `lens` is its angle in degrees. */
interface View { around: number; up: number; distance: number; x: number; y: number; z: number; lens: number }

/** A machine or another item on the floor. `object` has its corner at the origin, `size` is its unturned width and depth. */
export interface Thing { object: Group; item: FloorItem; size: [number, number]; bounds: Box3; solid: boolean }

/** What "Edit floor" may use of the picture. */
export interface EditStage {
  canvas: HTMLCanvasElement;
  renderer: WebGLRenderer;
  scene: Scene;
  camera: PerspectiveCamera;
  paints: Paints;
  things: { get: (id: string) => Thing | undefined; all: () => Thing[] };
  layout: () => CampusLayout | undefined;
  poseOf: (item: FloorItem) => Pose;
  /** The line from the eye through the pointer. */
  aim: (event: { clientX: number; clientY: number }) => Ray;
  /** Everything outside the hall, which steps back while editing. */
  outdoors: () => Object3D[];
  wake: () => void;
  refreshShadows: () => void;
}
/** "Edit floor" on top of the picture. It lives in edit-mode.ts, which is only loaded for editing. */
export interface FloorEditing {
  /** The pointer holds an item, so the camera stays. */
  readonly busy: boolean;
  /** Before each picture. `share` goes from 0, the usual view, to 1. True while something still moves. */
  frame: (passed: number, share: number, reduced: boolean) => boolean;
  /** The camera is in place and the picture is about to be drawn. */
  drawing: () => void;
  /** Something was put at the place of the saved or drafted floor; `before` is where it stood. */
  placed: (thing: Thing, before: Pose | null) => void;
  /** The person is done; the view goes back to normal. */
  leave: () => void;
  free: () => void;
}

const RADIANS = Math.PI / 180;
const LENS = 20; // degrees
const HOME_ANGLE = { around: 35 * RADIANS, up: 41 * RADIANS };
const NEAREST = 9;
const FARTHEST = 60;
const NEAREST_TO_MACHINE = 1.8;
const FRONT_LENS = 38; // wide, like standing there
const FRONT_ANGLE = { aside: 15 * RADIANS, up: 11 * RADIANS, overLowWall: 30 * RADIANS };
const EDIT_ANGLE = 57 * RADIANS; // higher, so cells are easy to hit
const EDIT_SECONDS = 0.7;
const OPENING_SECONDS = 2.1;
const NIGHTFALL_SECONDS = 0.7; // about as long as the reveal in theme/theme-reveal.ts
const MACHINE_HEIGHT = 1.15;
const WALL_HEIGHT = 1.75;
const EYE_HEIGHT = 0.68; // what the camera looks at in front of a machine
const LOW_WALL_SIGHT = 0.6;
const ARM_LENGTH = 1.1; // anything nearer than this in front of a machine is in the way
const SETTLING_SECONDS = 60;
const CALM_FRAME = 31; // ms between pictures while only machines and vehicles move
const SLOW_FRAME = 70; // ms, a computer that needs longer gets a lighter picture

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export interface CampusView {
  /** `site` is the real neighbourhood; without one the drawn scenery stands around the hall. */
  setFloor: (machines: FloorMachine[], layout: CampusLayout | undefined, site: FloorSite | null) => void;
  setDark: (dark: boolean) => void;
  setMotion: (shown: boolean, reduced: boolean) => void;
  /** Pixels at both sides that are covered by panels; the hall is centred between them. */
  setCovered: (left: number, right: number) => void;
  setRoof: (open: boolean) => void;
  /** Fly in from above the neighbours while the roof breaks up. */
  playOpening: () => void;
  /** Walk up to the front of a machine. */
  standBefore: (machineId: string) => void;
  /** Step back from the machine to the whole hall. */
  stepBack: () => void;
  deliverTo: (x: number) => void;
  /** Start "Edit floor" on this picture, or with null glide back to the usual view. */
  setEditor: (start: ((stage: EditStage) => FloorEditing) | null) => void;
  zoom: (ratio: number) => void;
  turn: (degrees: number, tilt?: number) => void;
  reset: () => void;
  /** The page is closed but the factory is kept for the next visit, which finds the roof closed. */
  pause: () => void;
  destroy: () => void;
}

export function createCampusView(canvas: HTMLCanvasElement, handlers: {
  onSpots: (spots: Map<string, Spot>) => void;
  onHover: (machineId: string | null) => void;
  onPick: (machineId: string) => void;
  /** The closed factory was pressed. */
  onOpenRoof: () => void;
  /** The first picture is on the screen. */
  onReady: () => void;
}, startOpen: boolean): CampusView {
  const renderer = new WebGLRenderer({ canvas, antialias: true });
  let sharpness = Math.min(window.devicePixelRatio, 1.5);
  renderer.setPixelRatio(sharpness);
  renderer.toneMapping = NeutralToneMapping;
  renderer.toneMappingExposure = 0.9;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.debug.checkShaderErrors = false; // asking for errors waits for every shader, one by one

  const scene = new Scene();
  const background = new Color();
  scene.background = background;
  const haze = new Fog(background, 44, 90);
  scene.fog = haze;
  const surroundingLight = new PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  scene.environment = surroundingLight.fromScene(room, 0.04).texture;
  room.dispose();
  surroundingLight.dispose();
  const sky = new HemisphereLight();
  const sun = new DirectionalLight();
  sun.position.set(-5, 16, 8);
  sun.target.position.set(5, 0, 3);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.radius = 3;
  sun.shadow.normalBias = 0.045;
  sun.shadow.bias = -0.0004;
  Object.assign(sun.shadow.camera, { left: -20, right: 20, top: 20, bottom: -20, far: 60 });
  scene.add(sky, sun, sun.target);
  const camera = new PerspectiveCamera(LENS, 1, 1, 220);

  const paints = createPaints();
  const truck = truckModel(paints);
  const forklift = forkliftModel(paints);
  scene.add(truck, forklift);

  // What stands on the site
  let size: HallSize | null = null;
  let hall: Hall | null = null;
  let surroundings: Surroundings | null = null;
  let siteVersion: string | null = null;
  let season: Season = seasonOf(new Date());
  let air: Falling | null = null; // snow, petals, leaves or butterflies
  let wind: Wind | null = null;
  let windTurned = 0; // how far the turbines have turned
  let storm = 0; // a snowstorm over the closed roof dims the light
  const sway = createSway([paints.crown, paints.paleCrown, paints.lowLeaf, paints.middleLeaf, paints.topLeaf, paints.snow]);
  let settled: Settled | null = null; // what lies on the ground
  const furniture = new Map<string, Thing & { key: string }>();
  let armsKey = "";
  let aisle: { from: number; to: number; z: number } | null = null;
  interface Standing extends Thing { group: Group; body: MachineBody; state: Group; bodyKey: string; stateKey: string; running: boolean; arm: RobotArm | null; armWorking: number }
  const standing = new Map<string, Standing>();
  const solidFurniture = () => [...furniture.values()].filter(({ bounds }) => bounds.max.y > 0.12); // not the lines and lanes on the floor
  const tallFurniture = () => [...furniture.values()].filter(({ bounds }) => bounds.max.y > 0.4);

  // "Edit floor"
  let plan: CampusLayout | undefined;
  let editing: FloorEditing | null = null; // stays until the view is back to normal
  let calm = 0; // 1 while editing: vehicles, arms and falling snow are gone and the surroundings step back
  let calmGoal = 0;
  let airSize = 1; // of one flake or leaf
  let realSite: FloorSite | null = null;
  const calmShare = () => calm * calm * (3 - 2 * calm);

  // Camera
  let [width, height] = [1, 1];
  let covered = { left: 0, right: 0 };
  let shift = 0;
  let view: View = { ...HOME_ANGLE, distance: 48, x: 5, y: 0, z: 3.5, lens: LENS };
  let goal: View = { ...view };
  let pace = 7;
  let framed: "hall" | "machine" | "plan" | null = "hall"; // stays fitted to the window until the person moves the camera
  let closeTo: string | null = null; // the machine the person stands in front of
  // Moving the mouse in front of a machine leans the view a little, which shows its depth.
  let lean = { around: 0, up: 0 };
  let leanGoal = { ...lean };
  let roofOpen = startOpen ? 1 : 0;
  let roofGoal = 1;

  // Motion
  let [shown, reduced] = [true, false];
  let frame = 0;
  let lastFrame = 0;
  let lastPicture = 0;
  let seconds = 0;
  let pictured = false;
  let changed = true;
  let editorMoves = false;
  let settledShare = 0.25; // of what will lie on the ground in the end
  let slowPictures = 0;
  let tooSlow = false;
  let shaders: "none" | "preparing" | "ready" = "none";
  let night: number | null = null; // 0 is day, 1 is night
  let nightGoal = 0;
  let lift = { x: 0, heading: 0, target: null as number | null, waiting: 0, ready: false };

  const shade = new Color();
  const direction = new Vector3();
  function placeCamera({ distance, x, y, z, lens, ...angle }: View) {
    const [around, up] = [angle.around + lean.around, angle.up + lean.up];
    direction.set(Math.cos(up) * Math.sin(around), Math.sin(up), Math.cos(up) * Math.cos(around));
    camera.position.set(x, y, z).addScaledVector(direction, distance);
    camera.lookAt(x, y, z);
    camera.fov = lens;
    camera.near = distance < NEAREST ? 0.2 : 1;
    camera.setViewOffset(width, height, -shift, 0, width, height);
    camera.updateMatrixWorld();
  }

  const clearShare = () => Math.max(0.35, (width - covered.left - covered.right) / width);
  /** The same angle, written as the one closest to where the camera is now, so it goes the short way round. */
  const shortWay = (around: number) => around + Math.round((goal.around - around) / (Math.PI * 2)) * Math.PI * 2;

  /** Eye height in front of a machine, near enough to fill the uncovered part. */
  function frontOf({ group, bounds, arm }: Standing): View {
    const centre = bounds.getCenter(new Vector3());
    const extent = bounds.getSize(new Vector3());
    const facing = group.rotation.y;
    // The robot arm on its left belongs in the picture too, so look a little to that side.
    const besideIt = arm ? 0.2 : 0;
    centre.x -= Math.cos(facing) * besideIt;
    centre.z += Math.sin(facing) * besideIt;
    const sideways = Math.abs(Math.sin(facing)) > 0.5;
    const [wide, deep] = sideways ? [extent.z + besideIt * 2, extent.x] : [extent.x + besideIt * 2, extent.z];
    const down = Math.tan((FRONT_LENS / 2) * RADIANS);
    const distance = deep / 2 + Math.max(0.85 / down, (wide / 2 + 0.3) / (down * (width / height) * clearShare()));
    const around = facing + FRONT_ANGLE.aside;
    const [eyeX, eyeZ] = [centre.x + Math.sin(around) * distance, centre.z + Math.cos(around) * distance];
    // With a wall in between, look over it: the two far walls are tall, the two near ones low.
    const behindTallWall = size && (eyeX < size.left || eyeZ < size.back);
    // The low walls are in the way only close to the machine: further off, the line from the eye to its foot passes above them.
    const wallShare = size ? Math.min(1, ...[(size.right - centre.x) / (eyeX - centre.x), (size.front - centre.z) / (eyeZ - centre.z)].filter((share) => share > 0)) : 1;
    const behindLowWall = wallShare * (EYE_HEIGHT + Math.sin(FRONT_ANGLE.up) * distance) < LOW_WALL_SIGHT;
    const up = behindTallWall ? Math.asin(Math.min(0.9, WALL_HEIGHT / distance)) : behindLowWall ? FRONT_ANGLE.overLowWall : FRONT_ANGLE.up;
    return {
      around: shortWay(around), up, distance, x: centre.x, y: EYE_HEIGHT, z: centre.z, lens: FRONT_LENS,
    };
  }

  /** The angle people start from, far enough away to see the whole hall in the uncovered part. */
  const home = () => wholeOf(size ?? { left: 0, right: 10, back: 0, front: 7 }, HOME_ANGLE.up, FARTHEST);
  /** While editing: the whole plan, seen from higher up. */
  const planView = () => wholeOf(planArea(), EDIT_ANGLE, farthest());
  function planArea(): HallSize {
    if (!plan) return size ?? { left: 0, right: 10, back: 0, front: 7 };
    const [left, back] = [plan.origin_x / 100, plan.origin_y / 100];
    return { left, right: left + plan.columns / 10, back, front: back + plan.rows / 10 };
  }
  /** A large plan needs more distance than the hall, as far as the camera sees. */
  const farthest = () => {
    if (!calmGoal) return FARTHEST;
    const { left, right, back, front } = planArea();
    return clamp((right - left + front - back) * 4, FARTHEST, 190);
  };
  function wholeOf({ left, right, back, front }: HallSize, up: number, limit: number): View {
    const start: View = { ...HOME_ANGLE, up, distance: 0, x: (left + right) / 2, y: 0, z: (back + front) / 2, lens: LENS };
    const down = Math.tan((LENS / 2) * RADIANS);
    const aside = down * (width / height) * clearShare();
    const [cosUp, sinUp, cosAround, sinAround] = [Math.cos(start.up), Math.sin(start.up), Math.cos(start.around), Math.sin(start.around)];
    for (const x of [left - 0.2, right + 0.2]) for (const z of [back - 0.2, front + 0.2]) {
      const [dx, dz] = [x - start.x, z - start.z];
      const towards = cosUp * (dx * sinAround + dz * cosAround);
      const sideways = Math.abs(dx * cosAround - dz * sinAround);
      const upwards = Math.abs(sinUp * (dx * sinAround + dz * cosAround));
      start.distance = Math.max(start.distance, towards + sideways / aside, towards + upwards / down);
    }
    start.distance = clamp(start.distance * 0.98, NEAREST, limit);
    return start;
  }

  /** Where the opening flight to a view starts. */
  const farFrom = (end: View): View => ({ ...end, distance: end.distance * 1.45, up: end.up - 0.12, around: end.around + 0.12 });

  function keepOnSite(next: View): View {
    const { left, right, back, front } = calmGoal ? planArea() : size ?? { left: 0, right: 10, back: 0, front: 7 };
    return {
      ...next,
      up: clamp(next.up, (closeTo ? 3 : 20) * RADIANS, (calmGoal ? 88 : 74) * RADIANS),
      distance: closeTo ? clamp(next.distance, NEAREST_TO_MACHINE, NEAREST) : clamp(next.distance, NEAREST, farthest()),
      x: clamp(next.x, left - 5, right + 5),
      z: clamp(next.z, back - 5, front + 5),
    };
  }

  function moveTo(next: View, speed: number) {
    goal = keepOnSite(next);
    pace = speed;
    if (reduced) [view, changed] = [{ ...goal }, true]; // there is no way to go, so nothing else asks for a picture
    wake();
  }

  /** Fit the view to the window again, unless the person moved the camera. */
  function fitAgain() {
    const machine = closeTo ? standing.get(closeTo) : undefined;
    if (framed === "hall") goal = home();
    else if (framed === "plan") goal = planView();
    else if (framed === "machine" && machine) goal = keepOnSite(frontOf(machine));
  }

  function showHall(speed: number) {
    framed = "hall";
    closeTo = null;
    leanGoal = { around: 0, up: 0 };
    const start = home();
    moveTo({ ...start, around: shortWay(start.around) }, speed);
  }

  function showPlan(speed: number) {
    [framed, closeTo] = ["plan", null];
    leanGoal = { around: 0, up: 0 };
    const start = planView();
    moveTo({ ...start, around: shortWay(start.around) }, speed);
  }

  /** What only belongs to the usual view shrinks away while editing, and what lies outside the hall rises from the ground. */
  function calmDown() {
    const share = calmShare();
    const left = Math.max(0.001, 1 - share);
    forklift.scale.setScalar(left);
    for (const { arm } of standing.values()) arm?.object.scale.setScalar(left);
    if (air) air.material.uniforms.size.value = airSize * (1 - share);
    settled?.grow(settledShare * (1 - share));
    if (settled) settled.object.visible = share < 1;
    if (size) for (const { object, item } of furniture.values()) if (outside(item, size)) object.position.y = FLOOR - 0.12 * (1 - share);
  }

  /** The view is back to normal: drop what only editing shows. */
  function endEditing() {
    editing?.free();
    editing = null;
    if (surroundingsAreOld) buildOutdoors();
    for (const [id, thing] of furniture) if (outside(thing.item, size!)) { removeShapes(thing.object); furniture.delete(id); }
    renderer.shadowMap.needsUpdate = true;
    changed = true;
  }

  /** Hide what stands between the person and the machine they walked up to. */
  function clearTheView() {
    const machine = closeTo ? standing.get(closeTo) : undefined;
    // The arm of the machine next to it would reach into the picture.
    for (const entry of standing.values()) if (entry.arm) entry.arm.object.visible = !machine || entry === machine;
    const others = [...[...standing.values()].map(({ group, bounds }) => ({ object: group as Object3D, bounds })), ...tallFurniture()];
    if (!machine) {
      for (const { object } of others) object.visible = true;
      return;
    }
    const { min, max } = machine.bounds;
    const middleHeight = (min.y + max.y) / 2;
    const targets = [machine.bounds.getCenter(new Vector3()),
      ...[min.x, max.x].flatMap((x) => [min.z, max.z].map((z) => new Vector3(x, middleHeight, z)))];
    const hit = new Vector3();
    for (const { object, bounds } of others) {
      object.visible = object === machine.group || !targets.some((target) => {
        ray.set(camera.position, direction.subVectors(target, camera.position).normalize());
        return bounds.distanceToPoint(camera.position) < ARM_LENGTH
          || Boolean(ray.ray.intersectBox(bounds, hit) && hit.distanceTo(camera.position) < target.distanceTo(camera.position) - 0.3);
      });
    }
  }

  function reportSpots() {
    const spots = new Map<string, Spot>();
    const corner = new Vector3();
    for (const [id, { bounds }] of standing) {
      let behind = false;
      const spot = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
      for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) {
        corner.set(x, y, z).project(camera);
        behind ||= corner.z > 1;
        const [across, down] = [((corner.x + 1) / 2) * width, ((1 - corner.y) / 2) * height];
        spot.left = Math.min(spot.left, across);
        spot.right = Math.max(spot.right, across);
        spot.top = Math.min(spot.top, down);
        spot.bottom = Math.max(spot.bottom, down);
      }
      if (behind) continue;
      bounds.getCenter(corner).setY(bounds.max.y).project(camera);
      spots.set(id, {
        left: spot.left, top: spot.top, width: spot.right - spot.left, height: spot.bottom - spot.top,
        labelLeft: ((corner.x + 1) / 2) * width, labelTop: ((1 - corner.y) / 2) * height - 8,
      });
    }
    handlers.onSpots(spots);
  }

  function driveForklift(passed: number) {
    forklift.visible = Boolean(aisle);
    if (!aisle) return;
    if (!lift.ready) lift = { x: aisle.from, heading: 1, target: null, waiting: 0, ready: true };
    if (lift.waiting > 0) {
      lift.waiting -= passed;
    } else {
      const target = lift.target ?? (lift.heading > 0 ? aisle.to : aisle.from);
      const wanted = target >= lift.x ? 1 : -1;
      const facing = Math.cos(forklift.rotation.y) * wanted;
      if (facing < 0.98) { // turn on the spot before driving off
        const turned = wanted > 0 ? 0 : Math.PI;
        forklift.rotation.y += clamp(turned - forklift.rotation.y, -passed * 3, passed * 3);
      } else if (Math.abs(target - lift.x) < 0.02) {
        lift.waiting = lift.target === null ? 1.5 : 3;
        lift.target = null;
        lift.heading = lift.x > (aisle.from + aisle.to) / 2 ? -1 : 1;
      } else {
        lift.x += wanted * Math.min(passed * 1.3, Math.abs(target - lift.x));
      }
    }
    forklift.position.set(lift.x, 0.09, aisle.z);
  }

  function animate(passed: number) {
    seconds += passed;
    const strength = windAt((Date.now() - useAuthStore.getState().signedInAt) / 1000);
    if (air) blowAir(air, season, passed, seconds, strength, roofOpen);
    wind?.blow(passed, strength, roofOpen);
    sway(passed, strength);
    const nextStorm = season === "winter" ? strength * (1 - roofOpen) : 0;
    if (Math.abs(nextStorm - storm) > 0.004) { storm = nextStorm; light(night ?? nightGoal); }
    windTurned += passed * (0.5 + strength * 6);
    surroundings?.rotors.forEach((rotor, index) => { rotor.rotation.z = -windTurned + index; });
    surroundings?.drive(truck, seconds);
    let place = 0;
    for (const machine of standing.values()) {
      if (machine.running) machine.body.work(seconds);
      const working = clamp(machine.armWorking + (machine.running ? passed : -passed), 0, 1); // a second to start and to fold up
      if (working > 0 || machine.armWorking > 0) machine.arm?.move(seconds + place * 1.9, working);
      machine.armWorking = working;
      place++;
    }
    driveForklift(passed);
  }

  function light(amount: number) {
    night = amount;
    const between = (day: string, dark: string, target: Color) => target.set(day).lerp(shade.set(dark), amount);
    const mix = (day: number, dark: number) => day + (dark - day) * amount;
    between(skyColor(season), "#18233a", background);
    haze.color.copy(background);
    scene.environmentIntensity = mix(0.42, 0.1) * (1 - storm * 0.35);
    between("#f4f8ff", "#8fa9dc", sky.color);
    between("#cfd8e6", "#1d2942", sky.groundColor);
    sky.intensity = mix(1.15, 0.42) * (1 - storm * 0.35);
    between("#fff4e2", "#a9c1f5", sun.color);
    sun.intensity = mix(2.1, 0.5) * (1 - storm * 0.55);
    for (const lit of [paints.windows, paints.paleWindows]) {
      lit.emissive.set("#ffd58a");
      lit.emissiveIntensity = mix(0, 0.32);
    }
    if (air) air.material.uniforms.light.value = mix(1, 0.62);
    wind?.setNight(amount);
  }

  const isMoving = () => Math.abs(goal.around - view.around) + Math.abs(goal.up - view.up) > 0.0008
    || Math.abs(goal.distance - view.distance) + Math.abs(goal.x - view.x) + Math.abs(goal.y - view.y) + Math.abs(goal.z - view.z) > 0.008
    || Math.abs(goal.lens - view.lens) > 0.02
    || Math.abs(leanGoal.around - lean.around) + Math.abs(leanGoal.up - lean.up) > 0.0008
    || Math.abs(goalShift() - shift) > 0.5;
  const goalShift = () => (covered.left - covered.right) / 2;

  function step(time: number) {
    frame = 0;
    if (!shown) return;
    const sinceFrame = time - lastFrame;
    const passed = clamp(sinceFrame / 1000, 0, 0.25); // a frame's time can lie just before the moment it was asked for
    const moving = isMoving();
    const roofMoving = roofOpen !== roofGoal;
    const calming = calm !== calmGoal;
    const lively = !reduced && !tooSlow && !calmGoal;
    if (!changed && !moving && !roofMoving && !calming && !editorMoves) {
      if (!lively && night === nightGoal) return;
      if (time - lastPicture < CALM_FRAME) { frame = requestAnimationFrame(step); return; }
    }
    lastFrame = time;
    if (night !== null && night !== nightGoal) {
      light(reduced ? nightGoal : clamp(night + Math.sign(nightGoal - night) * (passed / NIGHTFALL_SECONDS), 0, 1));
    }
    const ease = reduced ? 1 : 1 - Math.exp(-passed * pace);
    for (const key of ["around", "up", "distance", "x", "y", "z", "lens"] as const) view[key] += (goal[key] - view[key]) * ease;
    for (const key of ["around", "up"] as const) lean[key] += (leanGoal[key] - lean[key]) * ease;
    shift += (goalShift() - shift) * ease;
    if (roofMoving) {
      roofOpen = reduced ? roofGoal : clamp(roofOpen + Math.sign(roofGoal - roofOpen) * (passed / OPENING_SECONDS), 0, 1);
      hall?.open(roofOpen);
      renderer.shadowMap.needsUpdate = true;
    }
    if (lively) animate(passed);
    if (air) air.visible = lively || (calming && !reduced); // nothing hangs still in the air
    if (wind) wind.object.visible = lively && !calm;
    if (settled) settled.roof.visible = roofOpen === 0;
    if (!calmGoal) settledShare = lively ? Math.min(1, settledShare + passed / SETTLING_SECONDS) : 1;
    if (calming) {
      const before = calm;
      calm = reduced ? calmGoal : clamp(calm + Math.sign(calmGoal - calm) * (passed / EDIT_SECONDS), 0, 1);
      if (Math.ceil(before * 5) !== Math.ceil(calm * 5) || calm === calmGoal) renderer.shadowMap.needsUpdate = true; // a few times are enough
      calmDown();
    } else if (!calm) settled?.grow(settledShare);
    editorMoves = editing?.frame(passed, calmShare(), reduced) ?? false;
    const further = Math.max(0, view.distance - 46) * calmShare(); // so that a large plan is not lost in the haze
    [haze.near, haze.far] = [44 + further, 90 + further * 1.5];
    placeCamera(view);
    if (changed || moving) { clearTheView(); if (!calmGoal) reportSpots(); }
    editing?.drawing();
    renderer.render(scene, camera);
    changed = false;
    if (editing && !calm && !calmGoal) endEditing();
    if (!pictured) { pictured = true; handlers.onReady(); }

    // Machines moving on their own is a nice extra. A slow computer first gets a coarser picture, then a still one.
    const between = time - lastPicture;
    lastPicture = time;
    const verySlow = between > SLOW_FRAME * 3;
    if (between < 3000 && !editing) slowPictures = between > SLOW_FRAME ? slowPictures + (verySlow ? 6 : 1) : Math.max(0, slowPictures - 1);
    if (slowPictures > 25) {
      slowPictures = 0;
      if (sharpness > 1) {
        sharpness = 1;
        renderer.setPixelRatio(1);
        renderer.setSize(width, height, false);
      } else {
        tooSlow = true;
        changed = true;
      }
    }
    frame = requestAnimationFrame(step);
  }

  /** Compile all shaders at once and off the main thread, so the first picture does not freeze the app. */
  async function prepareShaders() {
    shaders = "preparing";
    await renderer.compileAsync(scene, camera);
    if (listening.signal.aborted) return;
    shaders = "ready";
    wake();
  }

  function wake() {
    if (shaders !== "ready") {
      if (shaders === "none" && size) void prepareShaders();
      return;
    }
    if (frame || !shown) return;
    lastFrame = performance.now();
    frame = requestAnimationFrame(step);
  }
  function redraw() {
    changed = true;
    wake();
  }

  // ---- pointer, wheel and keys ----
  const ray = new Raycaster();
  const ground = new Plane(new Vector3(0, 1, 0), 0);
  const aim = (event: { clientX: number; clientY: number }) => {
    const box = canvas.getBoundingClientRect();
    ray.setFromCamera(new Vector2(((event.clientX - box.left) / box.width) * 2 - 1, 1 - ((event.clientY - box.top) / box.height) * 2), camera);
    return ray.ray;
  };
  function machineAt(event: { clientX: number; clientY: number }): string | null {
    if (roofOpen < 0.6) return null;
    const line = aim(event);
    const hit = new Vector3();
    let nearest: { id: string; distance: number } | null = null;
    for (const [id, { bounds }] of standing) {
      if (!line.intersectBox(bounds, hit)) continue;
      const distance = hit.distanceTo(line.origin);
      if (!nearest || distance < nearest.distance) nearest = { id, distance };
    }
    return nearest?.id ?? null;
  }
  function onClosedHall(event: { clientX: number; clientY: number }): boolean {
    if (roofGoal === 1 || !size) return false;
    const building = new Box3(new Vector3(size.left, 0, size.back), new Vector3(size.right, ROOF_TOP, size.front));
    return aim(event).intersectsBox(building);
  }
  function zoomBy(ratio: number, at?: { clientX: number; clientY: number }, speed = 12) {
    const distance = closeTo ? clamp(goal.distance / ratio, NEAREST_TO_MACHINE, NEAREST) : clamp(goal.distance / ratio, NEAREST, farthest());
    const place = at && !closeTo && aim(at).intersectPlane(ground, new Vector3());
    const share = 1 - distance / goal.distance;
    framed = null;
    moveTo({ ...goal, distance, x: goal.x + (place ? (place.x - goal.x) * share : 0), z: goal.z + (place ? (place.z - goal.z) * share : 0) }, speed);
  }

  const pointers = new Map<number, { x: number; y: number }>();
  let gesture: { view: View; x: number; y: number; apart: number; pan: boolean; moved: boolean } | null = null;
  const middle = () => {
    const points = [...pointers.values()].slice(0, 2);
    return {
      x: points.reduce((sum, point) => sum + point.x, 0) / points.length,
      y: points.reduce((sum, point) => sum + point.y, 0) / points.length,
      apart: points.length === 2 ? Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y) : 0,
    };
  };
  const startGesture = (pan: boolean, moved: boolean) => { gesture = pointers.size ? { ...middle(), view: { ...goal }, pan, moved } : null; };

  const listening = new AbortController();
  const listen = <Name extends keyof HTMLElementEventMap>(name: Name, handler: (event: HTMLElementEventMap[Name]) => void) =>
    canvas.addEventListener(name, handler, { signal: listening.signal, passive: false });
  listen("contextmenu", (event) => event.preventDefault());
  listen("pointerdown", (event) => {
    if (event.button > 2) return;
    canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    startGesture(event.button !== 0, pointers.size > 1);
  });
  listen("pointermove", (event) => {
    if (!pointers.has(event.pointerId) || !gesture) {
      if (event.pointerType === "mouse" && !calmGoal) {
        const closed = onClosedHall(event);
        const machine = closed ? null : machineAt(event);
        canvas.style.cursor = machine || closed ? "pointer" : "";
        handlers.onHover(machine);
        if (closeTo && !reduced) {
          const box = canvas.getBoundingClientRect();
          leanGoal = {
            around: (0.5 - (event.clientX - box.left) / box.width) * 0.3,
            up: ((event.clientY - box.top) / box.height - 0.5) * 0.12,
          };
          wake();
        }
      }
      return;
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (editing?.busy) return;
    const now = middle();
    const [dx, dy] = [now.x - gesture.x, now.y - gesture.y];
    if (!gesture.moved && Math.hypot(dx, dy) < 5) return;
    gesture.moved = true;
    framed = null;
    canvas.style.cursor = "grabbing";
    const from = gesture.view;
    if (!gesture.pan && !gesture.apart) {
      moveTo({ ...from, around: from.around - dx * 0.0062, up: from.up + dy * 0.0045 }, 18);
      return;
    }
    const distance = gesture.apart ? clamp((from.distance * gesture.apart) / Math.max(1, now.apart), NEAREST, farthest()) : from.distance;
    const perPixel = (2 * distance * Math.tan((from.lens / 2) * RADIANS)) / height;
    const [aside, away] = [dx * perPixel, (dy * perPixel) / Math.sin(from.up)];
    const [cosine, sine] = [Math.cos(from.around), Math.sin(from.around)];
    moveTo({ ...from, distance, x: from.x - aside * cosine - away * sine, z: from.z + aside * sine - away * cosine }, 18);
  });
  const letGo = (event: PointerEvent, cancelled: boolean) => {
    if (!pointers.delete(event.pointerId) || !gesture) return;
    const { moved, pan } = gesture;
    if (!pointers.size) canvas.style.cursor = "";
    startGesture(pan, moved);
    if (cancelled || moved || pan || calmGoal) return;
    if (onClosedHall(event)) {
      handlers.onOpenRoof();
      return;
    }
    const machine = machineAt(event);
    if (machine) handlers.onPick(machine);
  };
  listen("pointerup", (event) => letGo(event, false));
  listen("pointercancel", (event) => letGo(event, true));
  listen("pointerleave", () => handlers.onHover(null));
  listen("wheel", (event) => {
    if (!event.deltaY) return;
    event.preventDefault();
    const amount = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 320 : 1);
    zoomBy(Math.exp(-clamp(amount, -300, 300) * 0.0017), event);
  });
  const turn = (degrees: number, tilt = 0) => {
    framed = null;
    moveTo({ ...goal, around: goal.around + degrees * RADIANS, up: goal.up + tilt * RADIANS }, 7);
  };
  const reset = () => (calmGoal ? showPlan(6) : showHall(6));
  listen("keydown", (event) => {
    const actions: Record<string, () => void> = {
      ArrowLeft: () => turn(-15), ArrowRight: () => turn(15), ArrowUp: () => turn(0, 6), ArrowDown: () => turn(0, -6),
      "+": () => zoomBy(1.2), "=": () => zoomBy(1.2), "-": () => zoomBy(1 / 1.2), Home: reset, 0: reset,
    };
    // While editing, the arrows alone move the cell under work.
    const withAlt = Boolean(calmGoal) && event.key.startsWith("Arrow");
    if (event.ctrlKey || event.metaKey || event.altKey !== withAlt || !actions[event.key]) return;
    event.preventDefault();
    actions[event.key]();
  });
  canvas.addEventListener("webglcontextrestored", () => { renderer.shadowMap.needsUpdate = true; redraw(); }, { signal: listening.signal });

  let firstSize = true;
  const resize = new ResizeObserver(([entry]) => {
    if (!entry.contentRect.width || !entry.contentRect.height) return; // the page is closed
    width = Math.max(1, entry.contentRect.width);
    height = Math.max(1, entry.contentRect.height);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    fitAgain();
    if (firstSize || reduced) {
      shift = goalShift();
      view = startOpen || reduced ? { ...goal } : farFrom(goal);
      pace = 1.7;
      firstSize = false;
    }
    redraw();
  });
  resize.observe(canvas);

  /** Free the shapes only: paints are shared by everything on the site. */
  const removeShapes = (group: Object3D) => {
    group.removeFromParent();
    group.traverse((part) => { (part as { geometry?: { dispose: () => void } }).geometry?.dispose(); });
  };

  function colorSeason() {
    paintSeason(paints, season);
    light(night ?? nightGoal);
  }

  /** A real neighbourhood is slow to build, so while editing only the hall follows and the rest waits until the end. */
  let surroundingsAreOld = false;
  function buildOutdoors() {
    surroundingsAreOld = false;
    if (surroundings) removeShapes(surroundings.object);
    if (air) { removeShapes(air); air.material.dispose(); }
    if (wind) { removeShapes(wind.object); wind.free(); }
    if (settled) { removeShapes(settled.object); settled.free(); }
    surroundings = buildSurroundings(size!, paints, season, realSite);
    surroundings.drive(truck, seconds); // without motion nothing else puts it on its road
    air = seasonAir(season, size!);
    airSize = air.material.uniforms.size.value;
    settled = buildSettled(size!, surroundings.roads, season, paints);
    wind = buildWind(size!, season);
    scene.add(surroundings.object, settled.object, air, wind.object);
    renderer.shadowMap.needsUpdate = true;
  }

  function poseOf(item: FloorItem): Pose {
    const [columns, rows] = footprint(item, plan?.catalog ?? []);
    return {
      x: (plan?.origin_x ?? 0) / 100 + (item.x + columns / 2) / 10, z: (plan?.origin_y ?? 0) / 100 + (item.y + rows / 2) / 10,
      angle: -item.rotation * RADIANS,
    };
  }
  const outside = (item: FloorItem, hallArea: HallSize) => !("machine_type" in item)
    && isOutside(item, ((plan?.origin_x ?? 0) + item.x * 10) / 100, ((plan?.origin_y ?? 0) + item.y * 10) / 100, hallArea);
  const samePlace = (one: FloorItem, other: FloorItem) => one.x === other.x && one.y === other.y && one.rotation === other.rotation;

  /** Put something where the layout has it. `local` is the room it takes before it is moved and turned. */
  function place(thing: Thing, local: Box3, isNew: boolean) {
    const pose = poseOf(thing.item);
    const before = isNew ? null : standsAt(thing);
    standAt(thing, pose);
    thing.object.updateMatrixWorld(true);
    thing.bounds.copy(local).applyMatrix4(thing.object.matrixWorld);
    renderer.shadowMap.needsUpdate = true;
    editing?.placed(thing, before);
  }

  return {
    setFloor(machines, layout, site) {
      const catalog = layout?.catalog ?? [];
      const moved = plan?.origin_x !== layout?.origin_x || plan?.origin_y !== layout?.origin_y;
      plan = layout;
      const asItem = (machine: FloorMachine): FloorItem => ({
        id: machine.id, code: machine.code, name: machine.name, machine_type: machine.machine_type,
        x: (machine.floor_x - (layout?.origin_x ?? 0)) / 10, y: (machine.floor_y - (layout?.origin_y ?? 0)) / 10,
        rotation: (machine.rotation ?? 0) as FloorItem["rotation"],
      });

      const nextSize = hallSize(layout, [...machines.map(asItem), ...(layout?.decor ?? [])]);
      const nextSeason = calmGoal ? season : seasonOf(new Date());
      const newHall = !size || nextSeason !== season || JSON.stringify(nextSize) !== JSON.stringify(size);
      if (newHall || (site?.version ?? null) !== siteVersion) {
        if (nextSeason !== season) settledShare = 0.25;
        size = nextSize;
        season = nextSeason;
        realSite = site;
        siteVersion = site?.version ?? null;
        if (newHall) {
          if (hall) { hall.object.removeFromParent(); removeShapes(hall.object); }
          hall = buildHall(size, paints, season);
          hall.open(roofOpen);
          scene.add(hall.object);
          renderer.shadowMap.needsUpdate = true;
        }
        if (editing && surroundings) surroundingsAreOld = true; else buildOutdoors();
        colorSeason();
        if (!firstSize) fitAgain();
      }

      const wanted = (layout?.decor ?? []).filter((item) => editing || !outside(item, size!));
      const kept = new Set(wanted.map((item) => item.id));
      for (const [id, thing] of furniture) {
        if (kept.has(id)) continue;
        removeShapes(thing.object);
        furniture.delete(id);
        renderer.shadowMap.needsUpdate = true;
      }
      const lane = aisle;
      aisle = null;
      for (const item of wanted) {
        const key = [item.kind, item.width, item.height].join("|");
        let thing = furniture.get(item.id);
        const isNew = !thing || thing.key !== key;
        if (!thing || isNew) {
          if (thing) removeShapes(thing.object);
          const object = decorModel(item, paints);
          const local = new Box3().setFromObject(object);
          thing = { object, item, size: [item.width / 10, item.height / 10], bounds: new Box3(), key, solid: catalog.find((entry) => entry.category !== "Machines" && entry.kind === item.kind)?.solid ?? false };
          object.userData.room = local;
          furniture.set(item.id, thing);
          scene.add(object);
          place(thing, local, true);
        } else {
          const stays = !moved && samePlace(thing.item, item);
          thing.item = item;
          if (!stays) place(thing, thing.object.userData.room as Box3, false);
        }
        // The forklift keeps to the longest aisle that runs along the hall.
        const [columns, rows] = footprint(item, catalog);
        const length = columns / 10 - 1.4;
        if (item.kind === "aisle" && length > 2 && (!aisle || length > aisle.to - aisle.from)) {
          const [x, z] = [(layout!.origin_x + item.x * 10) / 100, (layout!.origin_y + item.y * 10) / 100];
          aisle = { from: x + 0.7, to: x + columns / 10 - 0.7, z: z + rows / 20 };
        }
      }
      if (JSON.stringify(lane) !== JSON.stringify(aisle)) lift.ready = false;

      const present = new Set(machines.map((machine) => machine.id));
      for (const [id, machine] of standing) {
        if (present.has(id)) continue;
        removeShapes(machine.group);
        standing.delete(id);
        renderer.shadowMap.needsUpdate = true;
      }
      for (const machine of machines) {
        const item = asItem(machine);
        const [columns, rows] = footprint({ ...item, rotation: 0 }, catalog);
        const bodyKey = [machine.machine_type, columns, rows].join("|");
        const stateKey = [machine.status, machine.current_order_number, machine.part_count, machine.code].join("|");
        const local = new Box3(new Vector3(0, 0, 0), new Vector3(columns / 10, MACHINE_HEIGHT, rows / 10));
        let entry = standing.get(machine.id);
        if (!entry || entry.bodyKey !== bodyKey) {
          if (entry) removeShapes(entry.group);
          const group = new Group();
          const body = machineBody(machine.machine_type, paints);
          group.add(body.object);
          scene.add(group);
          entry = { object: group, group, item, size: [columns / 10, rows / 10], solid: true, body, state: new Group(), bodyKey, stateKey: "", bounds: new Box3(), running: false, arm: null, armWorking: machine.status === "running" ? 1 : 0 };
          standing.set(machine.id, entry);
          armsKey = ""; // it has no arm yet
          place(entry, local, true);
        } else {
          const stays = !moved && samePlace(entry.item, item);
          entry.item = item;
          if (!stays) place(entry, local, false);
        }
        if (entry.stateKey === stateKey) continue;
        removeShapes(entry.state);
        entry.state = machineState(machine, [columns * 10, rows * 10], paints);
        entry.group.add(entry.state);
        entry.stateKey = stateKey;
        entry.running = machine.status === "running";
      }

      // An arm stands beside each machine where there is room for it, so it is placed after everything else.
      const nextArms = calmGoal ? armsKey : JSON.stringify([layout?.decor, layout?.origin_x, layout?.origin_y, size, machines.map((machine) => [machine.id, machine.machine_type, machine.floor_x, machine.floor_y, machine.rotation])]);
      if (nextArms !== armsKey) {
        armsKey = nextArms;
        const taken = [...standing.values(), ...solidFurniture()].map(({ bounds }) => bounds);
        for (const machine of machines) {
          const entry = standing.get(machine.id)!;
          if (entry.arm) removeShapes(entry.arm.object);
          entry.arm = null;
          const depth = footprint({ ...asItem(machine), rotation: 0 }, catalog)[1] * 10;
          for (const binSide of ["front", "left"] as const) {
            const arm = robotArm(machine.machine_type, depth, binSide, paints);
            if (!arm) break;
            const [left, back, right, front] = arm.room;
            const room = new Box3(new Vector3(left / 100, 0, back / 100), new Vector3(right / 100, 1, front / 100)).applyMatrix4(entry.group.matrixWorld);
            const fits = room.min.x > size!.left && room.max.x < size!.right && room.min.z > size!.back && room.max.z < size!.front
              && !taken.some((other) => other.intersectsBox(room));
            if (!fits) { removeShapes(arm.object); continue; }
            entry.arm = arm;
            entry.group.add(arm.object);
            arm.move(seconds, entry.armWorking);
            taken.push(room);
            break;
          }
        }
        renderer.shadowMap.needsUpdate = true;
      }
      if (!calmGoal) animate(0);
      if (editing) calmDown();
      redraw();
    },
    setDark(dark) {
      nightGoal = dark ? 1 : 0;
      if (night === null || !pictured || !shown) light(nightGoal); // fades only while someone watches
      redraw();
    },
    setMotion(nextShown, nextReduced) {
      [shown, reduced] = [nextShown, nextReduced];
      wake();
    },
    setCovered(left, right) {
      covered = { left, right };
      if (!firstSize) fitAgain();
      wake();
    },
    setRoof(open) {
      roofGoal = open ? 1 : 0;
      wake();
    },
    playOpening() {
      if (firstSize || reduced) return;
      [framed, closeTo] = ["hall", null];
      leanGoal = { around: 0, up: 0 };
      goal = home();
      view = farFrom(goal);
      pace = 1.7;
      [roofOpen, roofGoal] = [0, 1];
      hall?.open(0);
      renderer.shadowMap.needsUpdate = true;
      redraw();
    },
    standBefore(machineId) {
      const machine = standing.get(machineId);
      if (!machine) return;
      [framed, closeTo] = ["machine", machineId];
      moveTo(frontOf(machine), 3.2);
    },
    stepBack() {
      if (closeTo) showHall(3.2);
    },
    deliverTo(x) {
      if (aisle) lift = { ...lift, target: clamp(x, aisle.from, aisle.to), waiting: 0 };
      wake();
    },
    setEditor(start) {
      if (!start) {
        if (!calmGoal) return;
        calmGoal = 0;
        editing?.leave();
        showHall(3.2);
        if (!shown || firstSize) { calm = 0; view = { ...goal }; calmDown(); endEditing(); }
        return;
      }
      editing?.free();
      calmGoal = 1;
      canvas.style.cursor = "";
      handlers.onHover(null);
      editing = start({
        canvas, renderer, scene, camera, paints,
        things: { get: (id) => standing.get(id) ?? furniture.get(id), all: () => [...standing.values(), ...furniture.values()] },
        layout: () => plan, poseOf: (item) => poseOf(item), aim,
        outdoors: () => [surroundings?.object, settled?.object, truck].filter((part) => part !== undefined),
        wake: redraw, refreshShadows: () => { renderer.shadowMap.needsUpdate = true; },
      });
      if (firstSize) framed = "plan"; else showPlan(3.2);
      redraw();
    },
    zoom: (ratio) => zoomBy(ratio, undefined, 7),
    turn,
    reset,
    pause() {
      shown = false;
      [roofOpen, roofGoal] = [0, 0];
      hall?.open(0);
      renderer.shadowMap.needsUpdate = true;
      changed = true;
      cancelAnimationFrame(frame);
      frame = 0;
      pointers.clear();
      gesture = null;
      canvas.style.cursor = "";
      // The time away does not count as a slow picture, and each visit gets a new chance to move.
      [lastPicture, slowPictures, tooSlow] = [0, 0, false];
    },
    destroy() {
      cancelAnimationFrame(frame);
      listening.abort();
      resize.disconnect();
      discard(scene as unknown as Group);
      scene.environment?.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
