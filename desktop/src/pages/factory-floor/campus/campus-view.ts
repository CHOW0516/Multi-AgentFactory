// Draws the campus and handles its camera. Shadows are only drawn again when a building or machine changes, and nothing is
// drawn at all while the scene is still, so the page stays light on a laptop.
import {
  Box3, Color, DirectionalLight, Fog, Group, HemisphereLight, NeutralToneMapping, PCFShadowMap, PerspectiveCamera, Plane,
  PMREMGenerator, Raycaster, Scene, Vector2, Vector3, WebGLRenderer,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { FloorCatalogItem, FloorDocument, FloorMachine } from "../../../api/types";
import { discard } from "../../../solid/shapes";
import { footprint, rotationOffset, type FloorItem } from "../editor-model";
import { decorModel, forkliftModel, truckModel } from "./furniture";
import { buildHall, hallSize, isOutside, type Hall, type HallSize } from "./hall";
import { machineBody, machineState, type MachineBody } from "./machines";
import { createPaints } from "./parts";
import { buildSurroundings, type Surroundings } from "./surroundings";

export type CampusLayout = FloorDocument & { catalog?: FloorCatalogItem[] };
/** Where a machine is on the screen, in pixels of the picture. */
export interface Spot { left: number; top: number; width: number; height: number; labelLeft: number; labelTop: number }

interface View { around: number; up: number; distance: number; x: number; z: number }

const RADIANS = Math.PI / 180;
const LENS = 20; // degrees
const HOME_ANGLE = { around: 35 * RADIANS, up: 41 * RADIANS };
const NEAREST = 9;
const FARTHEST = 60;
const FOCUS_DISTANCE = 15;
const OPENING_SECONDS = 2.1;
const MACHINE_HEIGHT = 1.15;
const CALM_FRAME = 31; // ms between pictures while only machines and vehicles move
const SLOW_FRAME = 70; // ms, a computer that needs longer gets a lighter picture

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export interface CampusView {
  setFloor: (machines: FloorMachine[], layout: CampusLayout | undefined) => void;
  setDark: (dark: boolean) => void;
  setMotion: (shown: boolean, reduced: boolean) => void;
  /** Pixels at both sides that are covered by panels; the hall is centred between them. */
  setCovered: (left: number, right: number) => void;
  setRoof: (open: boolean) => void;
  /** Fly in from above the neighbours while the roof breaks up. */
  playOpening: () => void;
  focus: (machineId: string) => void;
  deliverTo: (x: number) => void;
  zoom: (ratio: number) => void;
  turn: (degrees: number, tilt?: number) => void;
  reset: () => void;
  destroy: () => void;
}

export function createCampusView(canvas: HTMLCanvasElement, handlers: {
  onSpots: (spots: Map<string, Spot>) => void;
  onHover: (machineId: string | null) => void;
  onPick: (machineId: string) => void;
}, startOpen: boolean): CampusView {
  const renderer = new WebGLRenderer({ canvas, antialias: true });
  let sharpness = Math.min(window.devicePixelRatio, 1.5);
  renderer.setPixelRatio(sharpness);
  renderer.toneMapping = NeutralToneMapping;
  renderer.toneMappingExposure = 0.9;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;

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
  let furniture = new Group();
  let furnitureKey = "";
  let aisle: { from: number; to: number; z: number } | null = null;
  interface Standing { group: Group; body: MachineBody; state: Group; bodyKey: string; stateKey: string; bounds: Box3; running: boolean }
  const standing = new Map<string, Standing>();

  // Camera
  let [width, height] = [1, 1];
  let covered = { left: 0, right: 0 };
  let shift = 0;
  let view: View = { ...HOME_ANGLE, distance: 48, x: 5, z: 3.5 };
  let goal: View = { ...view };
  let pace = 7;
  let homeWanted = true; // stay fitted to the window until the person moves the camera
  let roofOpen = startOpen ? 1 : 0;
  let roofGoal = 1;

  // Motion
  let [shown, reduced] = [true, false];
  let frame = 0;
  let lastFrame = 0;
  let lastPicture = 0;
  let seconds = 0;
  let changed = true;
  let slowPictures = 0;
  let tooSlow = false;
  let lift = { x: 0, heading: 0, target: null as number | null, waiting: 0, ready: false };

  const direction = new Vector3();
  function placeCamera({ around, up, distance, x, z }: View) {
    direction.set(Math.cos(up) * Math.sin(around), Math.sin(up), Math.cos(up) * Math.cos(around));
    camera.position.set(x, 0, z).addScaledVector(direction, distance);
    camera.lookAt(x, 0, z);
    camera.setViewOffset(width, height, -shift, 0, width, height);
    camera.updateMatrixWorld();
  }

  /** The angle people start from, far enough away to see the whole hall in the uncovered part. */
  function home(): View {
    const { left, right, back, front } = size ?? { left: 0, right: 10, back: 0, front: 7 };
    const start: View = { ...HOME_ANGLE, distance: 0, x: (left + right) / 2, z: (back + front) / 2 };
    const down = Math.tan((LENS / 2) * RADIANS);
    const clear = Math.max(0.35, (width - covered.left - covered.right) / width);
    const aside = down * (width / height) * clear;
    const [cosUp, sinUp, cosAround, sinAround] = [Math.cos(start.up), Math.sin(start.up), Math.cos(start.around), Math.sin(start.around)];
    for (const x of [left - 0.2, right + 0.2]) for (const z of [back - 0.2, front + 0.2]) {
      const [dx, dz] = [x - start.x, z - start.z];
      const towards = cosUp * (dx * sinAround + dz * cosAround);
      const sideways = Math.abs(dx * cosAround - dz * sinAround);
      const upwards = Math.abs(sinUp * (dx * sinAround + dz * cosAround));
      start.distance = Math.max(start.distance, towards + sideways / aside, towards + upwards / down);
    }
    start.distance = clamp(start.distance * 0.98, NEAREST, FARTHEST);
    return start;
  }

  /** Where the opening flight to a view starts. */
  const farFrom = (end: View): View => ({ ...end, distance: end.distance * 1.45, up: end.up - 0.12, around: end.around + 0.12 });

  function keepOnSite(next: View): View {
    const { left, right, back, front } = size ?? { left: 0, right: 10, back: 0, front: 7 };
    return {
      ...next,
      up: clamp(next.up, 20 * RADIANS, 74 * RADIANS),
      distance: clamp(next.distance, NEAREST, FARTHEST),
      x: clamp(next.x, left - 5, right + 5),
      z: clamp(next.z, back - 5, front + 5),
    };
  }

  function moveTo(next: View, speed: number) {
    goal = keepOnSite(next);
    pace = speed;
    if (reduced) view = { ...goal };
    wake();
  }

  function reportSpots() {
    const spots = new Map<string, Spot>();
    const corner = new Vector3();
    for (const [id, { bounds }] of standing) {
      const spot = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
      for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) {
        corner.set(x, y, z).project(camera);
        const [across, down] = [((corner.x + 1) / 2) * width, ((1 - corner.y) / 2) * height];
        spot.left = Math.min(spot.left, across);
        spot.right = Math.max(spot.right, across);
        spot.top = Math.min(spot.top, down);
        spot.bottom = Math.max(spot.bottom, down);
      }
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
    surroundings?.rotors.forEach((rotor, index) => { rotor.rotation.z = -seconds * 1.4 + index; });
    truck.position.set(((seconds * 1.7 + 14) % 62) - 26, 0.03, (surroundings?.frontRoad ?? 9) - 0.4);
    for (const { body, running } of standing.values()) if (running) body.work(seconds);
    driveForklift(passed);
  }

  const isMoving = () => Math.abs(goal.around - view.around) + Math.abs(goal.up - view.up) > 0.0008
    || Math.abs(goal.distance - view.distance) + Math.abs(goal.x - view.x) + Math.abs(goal.z - view.z) > 0.008
    || Math.abs(goalShift() - shift) > 0.5;
  const goalShift = () => (covered.left - covered.right) / 2;

  function step(time: number) {
    frame = 0;
    if (!shown) return;
    const sinceFrame = time - lastFrame;
    const passed = Math.min(0.25, sinceFrame / 1000);
    const moving = isMoving();
    const roofMoving = roofOpen !== roofGoal;
    const lively = !reduced && !tooSlow;
    if (!changed && !moving && !roofMoving) {
      if (!lively) return;
      if (time - lastPicture < CALM_FRAME) { frame = requestAnimationFrame(step); return; }
    }
    lastFrame = time;
    const ease = reduced ? 1 : 1 - Math.exp(-passed * pace);
    for (const key of ["around", "up", "distance", "x", "z"] as const) view[key] += (goal[key] - view[key]) * ease;
    shift += (goalShift() - shift) * ease;
    if (roofMoving) {
      roofOpen = reduced ? roofGoal : clamp(roofOpen + Math.sign(roofGoal - roofOpen) * (passed / OPENING_SECONDS), 0, 1);
      hall?.open(roofOpen);
      renderer.shadowMap.needsUpdate = true;
    }
    if (lively) animate(passed);
    placeCamera(view);
    if (changed || moving) reportSpots();
    renderer.render(scene, camera);
    changed = false;

    // Machines moving on their own is a nice extra. A slow computer first gets a coarser picture, then a still one.
    const between = time - lastPicture;
    lastPicture = time;
    const verySlow = between > SLOW_FRAME * 3;
    if (between < 3000) slowPictures = between > SLOW_FRAME ? slowPictures + (verySlow ? 6 : 1) : Math.max(0, slowPictures - 1);
    if (slowPictures > 25) {
      slowPictures = 0;
      if (sharpness > 1) {
        sharpness = 1;
        renderer.setPixelRatio(1);
        renderer.setSize(width, height, false);
      } else tooSlow = true;
    }
    frame = requestAnimationFrame(step);
  }

  function wake() {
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
  function zoomBy(ratio: number, at?: { clientX: number; clientY: number }, speed = 12) {
    const distance = clamp(goal.distance / ratio, NEAREST, FARTHEST);
    const place = at && aim(at).intersectPlane(ground, new Vector3());
    const share = 1 - distance / goal.distance;
    homeWanted = false;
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
      if (event.pointerType === "mouse") {
        const machine = machineAt(event);
        canvas.style.cursor = machine ? "pointer" : "";
        handlers.onHover(machine);
      }
      return;
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const now = middle();
    const [dx, dy] = [now.x - gesture.x, now.y - gesture.y];
    if (!gesture.moved && Math.hypot(dx, dy) < 5) return;
    gesture.moved = true;
    homeWanted = false;
    canvas.style.cursor = "grabbing";
    const from = gesture.view;
    if (!gesture.pan && !gesture.apart) {
      moveTo({ ...from, around: from.around - dx * 0.0062, up: from.up + dy * 0.0045 }, 18);
      return;
    }
    const distance = gesture.apart ? clamp((from.distance * gesture.apart) / Math.max(1, now.apart), NEAREST, FARTHEST) : from.distance;
    const perPixel = (2 * distance * Math.tan((LENS / 2) * RADIANS)) / height;
    const [aside, away] = [dx * perPixel, (dy * perPixel) / Math.sin(from.up)];
    const [cosine, sine] = [Math.cos(from.around), Math.sin(from.around)];
    moveTo({ ...from, distance, x: from.x - aside * cosine - away * sine, z: from.z + aside * sine - away * cosine }, 18);
  });
  const letGo = (event: PointerEvent, cancelled: boolean) => {
    if (!pointers.delete(event.pointerId) || !gesture) return;
    const { moved, pan } = gesture;
    if (!pointers.size) canvas.style.cursor = "";
    startGesture(pan, moved);
    const machine = cancelled || moved || pan ? null : machineAt(event);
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
    homeWanted = false;
    moveTo({ ...goal, around: goal.around + degrees * RADIANS, up: goal.up + tilt * RADIANS }, 7);
  };
  const reset = () => {
    homeWanted = true;
    // Go back the short way round.
    const start = home();
    const turns = Math.round((goal.around - start.around) / (Math.PI * 2));
    moveTo({ ...start, around: start.around + turns * Math.PI * 2 }, 6);
  };
  listen("keydown", (event) => {
    const actions: Record<string, () => void> = {
      ArrowLeft: () => turn(-15), ArrowRight: () => turn(15), ArrowUp: () => turn(0, 6), ArrowDown: () => turn(0, -6),
      "+": () => zoomBy(1.2), "=": () => zoomBy(1.2), "-": () => zoomBy(1 / 1.2), Home: reset, 0: reset,
    };
    if (event.ctrlKey || event.metaKey || event.altKey || !actions[event.key]) return;
    event.preventDefault();
    actions[event.key]();
  });
  canvas.addEventListener("webglcontextrestored", () => { renderer.shadowMap.needsUpdate = true; redraw(); }, { signal: listening.signal });

  let firstSize = true;
  const resize = new ResizeObserver(([entry]) => {
    width = Math.max(1, entry.contentRect.width);
    height = Math.max(1, entry.contentRect.height);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    if (homeWanted) goal = home();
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
  const removeShapes = (group: Group) => {
    group.removeFromParent();
    group.traverse((part) => { (part as { geometry?: { dispose: () => void } }).geometry?.dispose(); });
  };

  return {
    setFloor(machines, layout) {
      const catalog = layout?.catalog ?? [];
      const asItem = (machine: FloorMachine): FloorItem => ({
        id: machine.id, code: machine.code, name: machine.name, machine_type: machine.machine_type,
        x: (machine.floor_x - (layout?.origin_x ?? 0)) / 10, y: (machine.floor_y - (layout?.origin_y ?? 0)) / 10,
        rotation: (machine.rotation ?? 0) as FloorItem["rotation"],
      });
      const place = (group: Group, item: FloorItem) => {
        const [dx, dy] = rotationOffset(item, catalog);
        group.position.set(((layout?.origin_x ?? 0) + item.x * 10 + dx) / 100, 0.08, ((layout?.origin_y ?? 0) + item.y * 10 + dy) / 100);
        group.rotation.y = -item.rotation * RADIANS;
      };

      const nextSize = hallSize(layout, [...machines.map(asItem), ...(layout?.decor ?? [])]);
      if (!size || JSON.stringify(nextSize) !== JSON.stringify(size)) {
        if (hall) { hall.object.removeFromParent(); removeShapes(hall.object); }
        if (surroundings) removeShapes(surroundings.object);
        size = nextSize;
        hall = buildHall(size, paints);
        surroundings = buildSurroundings(size, paints);
        hall.open(roofOpen);
        scene.add(hall.object, surroundings.object);
        if (homeWanted && !firstSize) goal = home();
        renderer.shadowMap.needsUpdate = true;
      }

      const nextFurniture = JSON.stringify(layout?.decor ?? []);
      if (nextFurniture !== furnitureKey) {
        furnitureKey = nextFurniture;
        removeShapes(furniture);
        furniture = new Group();
        aisle = null;
        lift.ready = false;
        for (const item of layout?.decor ?? []) {
          const [x, z] = [(layout!.origin_x + item.x * 10) / 100, (layout!.origin_y + item.y * 10) / 100];
          if (isOutside(item, x, z, size)) continue;
          const model = decorModel(item, paints);
          place(model, item);
          furniture.add(model);
          // The forklift keeps to the longest aisle that runs along the hall.
          const [columns, rows] = footprint(item, catalog);
          const length = columns / 10 - 1.4;
          if (item.kind === "aisle" && length > 2 && (!aisle || length > aisle.to - aisle.from)) {
            aisle = { from: x + 0.7, to: x + columns / 10 - 0.7, z: z + rows / 20 };
          }
        }
        scene.add(furniture);
        renderer.shadowMap.needsUpdate = true;
      }

      const present = new Set(machines.map((machine) => machine.id));
      for (const [id, machine] of standing) {
        if (present.has(id)) continue;
        removeShapes(machine.group);
        standing.delete(id);
        renderer.shadowMap.needsUpdate = true;
      }
      for (const machine of machines) {
        const item = asItem(machine);
        const bodyKey = [machine.machine_type, machine.floor_x, machine.floor_y, item.rotation, layout?.origin_x, layout?.origin_y].join("|");
        const stateKey = [machine.status, machine.current_order_number, machine.part_count, machine.code].join("|");
        let entry = standing.get(machine.id);
        if (entry?.bodyKey === bodyKey && entry.stateKey === stateKey) continue;
        const [columns, rows] = footprint({ ...item, rotation: 0 }, catalog);
        if (!entry || entry.bodyKey !== bodyKey) {
          if (entry) removeShapes(entry.group);
          const group = new Group();
          const body = machineBody(machine.machine_type, paints);
          group.add(body.object);
          place(group, item);
          scene.add(group);
          group.updateMatrixWorld(true);
          const bounds = new Box3(new Vector3(0, 0, 0), new Vector3(columns / 10, MACHINE_HEIGHT, rows / 10)).applyMatrix4(group.matrixWorld);
          entry = { group, body, state: new Group(), bodyKey, stateKey: "", bounds, running: false };
          standing.set(machine.id, entry);
          renderer.shadowMap.needsUpdate = true;
        }
        removeShapes(entry.state);
        entry.state = machineState(machine, [columns * 10, rows * 10], paints);
        entry.group.add(entry.state);
        entry.stateKey = stateKey;
        entry.running = machine.status === "running";
      }
      animate(0);
      redraw();
    },
    setDark(dark) {
      background.set(dark ? "#18233a" : "#dce3ec");
      haze.color.copy(background);
      scene.environmentIntensity = dark ? 0.1 : 0.42;
      sky.color.set(dark ? "#8fa9dc" : "#f4f8ff");
      sky.groundColor.set(dark ? "#1d2942" : "#cfd8e6");
      sky.intensity = dark ? 0.42 : 1.15;
      sun.color.set(dark ? "#a9c1f5" : "#fff4e2");
      sun.intensity = dark ? 0.5 : 2.1;
      for (const lit of [paints.windows, paints.paleWindows]) {
        lit.emissive.set("#ffd58a");
        lit.emissiveIntensity = dark ? 0.32 : 0;
      }
      redraw();
    },
    setMotion(nextShown, nextReduced) {
      [shown, reduced] = [nextShown, nextReduced];
      wake();
    },
    setCovered(left, right) {
      covered = { left, right };
      if (homeWanted && !firstSize) goal = home();
      wake();
    },
    setRoof(open) {
      roofGoal = open ? 1 : 0;
      wake();
    },
    playOpening() {
      if (firstSize || reduced) return;
      homeWanted = true;
      goal = home();
      view = farFrom(goal);
      pace = 1.7;
      [roofOpen, roofGoal] = [0, 1];
      hall?.open(0);
      renderer.shadowMap.needsUpdate = true;
      redraw();
    },
    focus(machineId) {
      const machine = standing.get(machineId);
      if (!machine) return;
      const centre = machine.bounds.getCenter(new Vector3());
      homeWanted = false;
      moveTo({ ...goal, x: centre.x, z: centre.z, distance: Math.min(goal.distance, FOCUS_DISTANCE) }, 5);
    },
    deliverTo(x) {
      if (aisle) lift = { ...lift, target: clamp(x, aisle.from, aisle.to), waiting: 0 };
      wake();
    },
    zoom: (ratio) => zoomBy(ratio, undefined, 7),
    turn,
    reset,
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
