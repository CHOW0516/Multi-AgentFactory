// The Agent map in 3D. The orchestrator is the engine in the middle: it breathes slowly, its light runs along the pipes and every agent
// rises with it. An agent at work breathes deeply, a resting one only a little, and one that failed stands still in red.
import {
  CanvasTexture, CatmullRomCurve3, Color, CylinderGeometry, DirectionalLight, Fog, Group, HemisphereLight, Mesh, MeshBasicMaterial, NeutralToneMapping,
  OctahedronGeometry, PCFShadowMap, PerspectiveCamera, PlaneGeometry, PMREMGenerator, Raycaster, Scene, ShadowMaterial, SphereGeometry, TorusGeometry,
  TubeGeometry, Vector2, Vector3, WebGLRenderer, type BufferGeometry, type MeshStandardMaterial,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import type { MapNode, Station } from "../../../figures/agent-geometry";
import { block, discard, glass, glow, paint, rod } from "../../../solid/shapes";
import { slab } from "../../factory-floor/campus/parts";
import type { ScheduledParcel } from "../model";
import { agentModel } from "./agent-models";
import { floorWaves } from "./floor-waves";

export type AgentState = "resting" | "working" | "failed";
export interface AgentWorld {
  setStates: (states: Map<MapNode, AgentState>) => void;
  setActive: (node: MapNode | null) => void;
  setDark: (dark: boolean) => void;
  setMotion: (shown: boolean, reduced: boolean) => void;
  /** Pixels on the right that are covered by a panel. */
  setCovered: (right: number) => void;
  lookAt: (node: MapNode) => void;
  showAll: () => void;
  zoom: (ratio: number) => void;
  turn: (degrees: number) => void;
  redraw: () => void;
  destroy: () => void;
}

export const places: Record<MapNode, [x: number, z: number]> = {
  orchestrator: [0, 0.2], order: [-5.3, -2.5], material: [-5.5, 2.9], planning: [4.6, -3.3], line_simulator: [8, -3.3],
  plc: [4.4, 0.6], monitoring: [8.2, 0.6], maintenance: [6.3, 4],
};
/** The way of the messages, from the orchestrator to each agent. */
export const routes: Record<Station, [x: number, z: number][]> = {
  order: [[-1, -0.3], [-2.8, -1.7]], material: [[-1, 0.8], [-2.9, 2.3]], planning: [[1, -0.5], [2.6, -2.3]],
  plc: [[1.2, 0.3], [2.7, 0.5]], monitoring: [[1.1, -0.1], [3.6, -1.2], [6.4, -0.9]], maintenance: [[0.8, 1], [2.1, 3.1], [4.1, 4]],
};
const messageColors: Record<ScheduledParcel["kind"], string> = { task: "#2f62e6", result: "#16a34a", event: "#d98a16", failed: "#e5383b" };
const stateColors: Record<AgentState, string> = { resting: "#8db4f7", working: "#2f6bff", failed: "#ef3b3b" };
export const depthOfBreath: Record<AgentState, number> = { resting: 0.32, working: 1, failed: 0 };

const BREATH_SECONDS = 4.6;
const REACH_SECONDS = 0.7; // from the engine to the agents
const PIPE_HEIGHT = 0.16;
const HOME = { x: 1.1, z: 0.35, up: 44, around: 5, halfWidth: 8.9, halfHeight: 4.9 };
const PANELS = { top: 150, bottom: 56 }; // px kept free for the numbers above and the bar below
const LENS = 26;
const NEAR_DISTANCE = 13;
const FRAME = 31; // ms between pictures
const SLOW_FRAME = 90;
const SLOW_PICTURES = 20; // in a row
const PARCELS = 48;
const breathAt = (seconds: number) => (1 - Math.cos((seconds * Math.PI * 2) / BREATH_SECONDS)) / 2;

export function createAgentWorld(canvas: HTMLCanvasElement, names: Station[], handlers: {
  onSpots: (spots: Map<MapNode, { left: number; top: number }>) => void;
  onHover: (node: MapNode | null, viaTouch: boolean) => void;
  onPick: (node: MapNode) => void;
  onPickPipe: (name: Station) => void;
  /** The messages on their way, and the time on their clock. */
  parcelsAfter: (milliseconds: number) => { parcels: ScheduledParcel[]; time: number };
}): AgentWorld {
  const renderer = new WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.toneMapping = NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.shadowMap.autoUpdate = false; // breathing moves things too little for the shadows to change
  renderer.shadowMap.needsUpdate = true;

  const scene = new Scene();
  const background = new Color();
  scene.background = background;
  scene.fog = new Fog(background, 40, 70);
  const surroundings = new PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  scene.environment = surroundings.fromScene(room, 0.04).texture;
  room.dispose();
  surroundings.dispose();
  const sky = new HemisphereLight();
  const sun = new DirectionalLight("#fff", 1.7);
  sun.position.set(-6, 13, 7);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.radius = 5;
  sun.shadow.normalBias = 0.05;
  Object.assign(sun.shadow.camera, { left: -11, right: 11, top: 11, bottom: -11, far: 40 });
  const ground = new Mesh(new PlaneGeometry(120, 120), new ShadowMaterial({ color: "#1b2b4d", opacity: 0.16 }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  const world = new Group();
  scene.add(sky, sun, ground, world);

  const waves = floorWaves(places.orchestrator);
  world.add(waves);

  const [white, steel, dark] = [paint("#f3f5f8"), paint("#b7c2d0", 0.32, 0.35), paint("#2a3850", 0.55)];
  const pad = paint("#d5e0f3", 0.7);
  const nodes: MapNode[] = ["orchestrator", "line_simulator", ...names];

  // An agent and its helpers share one plate on the floor
  slab(world, [3.2, -4.7, 0.005], [6.2, 2.8, 0.07], 0.6, pad, 0.02);
  slab(world, [3, -0.8, 0.005], [6.6, 6.2, 0.07], 0.6, pad, 0.02);
  const owned: [MapNode, MapNode][] = [["planning", "line_simulator"], ["plc", "monitoring"], ["plc", "maintenance"]];
  for (const [parent, child] of owned) {
    const [from, to] = [places[parent], places[child]];
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    for (let at = 1.15; at < length - 1.05; at += 0.2) {
      block(world, [0.09, 0.02, 0.09], [from[0] + ((to[0] - from[0]) * at) / length, 0.09, from[1] + ((to[1] - from[1]) * at) / length], steel, 0.008);
    }
  }

  const haloSheet = document.createElement("canvas");
  haloSheet.width = haloSheet.height = 256;
  const pen = haloSheet.getContext("2d")!;
  const fade = pen.createRadialGradient(128, 128, 40, 128, 128, 128);
  fade.addColorStop(0, "rgba(255,255,255,1)"); fade.addColorStop(0.45, "rgba(255,255,255,.45)"); fade.addColorStop(1, "rgba(255,255,255,0)");
  pen.fillStyle = fade;
  pen.fillRect(0, 0, 256, 256);
  const haloPicture = new CanvasTexture(haloSheet);
  function halo(x: number, z: number, size: number) {
    const mesh = new Mesh(new PlaneGeometry(size, size), new MeshBasicMaterial({ map: haloPicture, transparent: true, depthWrite: false, toneMapped: false }));
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(x, 0.095, z);
    world.add(mesh);
    return mesh;
  }

  interface Standing { lift: Group; light: MeshStandardMaterial; halo: ReturnType<typeof halo>; state: AgentState; strength: number; color: Color; target: Mesh; top: number }
  const standing = new Map<MapNode, Standing>();
  function stand(node: MapNode, radius: number, top: number): Group {
    const [x, z] = places[node];
    rod(world, radius * 0.8, 0.1, [x, 0.06, z], dark, "y", 48);
    const lift = new Group();
    lift.position.set(x, 0.14, z);
    rod(lift, radius, 0.16, [0, 0.08, 0], white, "y", 64);
    const light = glow(stateColors.resting, 0.8);
    const rim = new Mesh(new TorusGeometry(radius, 0.035, 12, 72), light);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 0.08;
    lift.add(rim);
    world.add(lift);
    // An unseen body around it catches the pointer
    const target = new Mesh(new CylinderGeometry(radius, radius, top, 12), new MeshBasicMaterial({ visible: false }));
    target.position.set(x, top / 2, z);
    target.userData.node = node;
    world.add(target);
    standing.set(node, { lift, light, halo: halo(x, z, radius * 4), state: "resting", strength: depthOfBreath.resting, color: new Color(stateColors.resting), target, top });
    return lift;
  }

  // The engine: white rings around a core of light. Breathing in, the rings move apart and the light shows.
  const engine = stand("orchestrator", 1.3, 2.75);
  const coreLight = glow("#3d78ff", 1);
  const core = new Mesh(new CylinderGeometry(0.76, 0.92, 1, 48), coreLight);
  engine.add(core);
  const rings = [1.02, 0.98, 0.94, 0.9, 0.86].map((radius) => {
    const ring = new Group();
    rod(ring, radius, 0.19, [0, 0, 0], white, "y", 64);
    engine.add(ring);
    return ring;
  });
  const cap = rings[rings.length - 1];
  rod(cap, 0.6, 0.12, [0, 0.14, 0], steel, "y", 48);
  const capLight = new Mesh(new CylinderGeometry(0.34, 0.34, 0.06, 40), coreLight);
  capLight.position.y = 0.21;
  cap.add(capLight);

  for (const node of nodes) {
    if (node === "orchestrator") continue;
    const model = agentModel(node);
    model.position.y = 0.16;
    model.rotation.y = 0.12;
    stand(node, 1.06, 1.9).add(model);
  }

  const pipes = new Map<Station, { curve: CatmullRomCurve3; light: MeshStandardMaterial; target: Mesh }>();
  const pipeGlass = glass("#c4d8f7", 0.34);
  for (const name of names) {
    const [end, start] = [places[name], places.orchestrator];
    const curve = new CatmullRomCurve3([start, ...routes[name], end].map(([x, z]) => new Vector3(x, PIPE_HEIGHT, z)), false, "centripetal");
    const light = glow("#5b92ff", 0.6);
    light.transparent = true;
    world.add(new Mesh(new TubeGeometry(curve, 60, 0.045, 8), light), new Mesh(new TubeGeometry(curve, 60, 0.115, 14), pipeGlass));
    const target = new Mesh(new TubeGeometry(curve, 24, 0.24, 6), new MeshBasicMaterial({ visible: false }));
    target.userData.pipe = name;
    world.add(target);
    pipes.set(name, { curve, light, target });
  }

  const shapes = {
    task: new RoundedBoxGeometry(0.3, 0.3, 0.3, 3, 0.06), result: new RoundedBoxGeometry(0.42, 0.13, 0.3, 2, 0.05),
    event: new OctahedronGeometry(0.23), failed: new SphereGeometry(0.19, 24, 16),
  };
  const messagePaints = Object.fromEntries(Object.entries(messageColors).map(([kind, color]) => [kind, glow(color, 0.45)])) as Record<ScheduledParcel["kind"], MeshStandardMaterial>;
  const parcelPool = Array.from({ length: PARCELS }, () => {
    const mesh = new Mesh<BufferGeometry, MeshStandardMaterial>(shapes.task, messagePaints.task);
    mesh.visible = false;
    world.add(mesh);
    return mesh;
  });

  // ---- camera ----
  const camera = new PerspectiveCamera(LENS, 1, 1, 140);
  const controls = new OrbitControls(camera, canvas);
  Object.assign(controls, { enableDamping: true, dampingFactor: 0.12, minDistance: 8, maxDistance: 48, maxPolarAngle: 1.35, minPolarAngle: 0.25, zoomSpeed: 0.8 });
  let [width, height] = [1, 1];
  let covered = 0;
  let shift = 0;
  let atHome = true;
  let journey: { target: Vector3; position: Vector3 } | null = null;

  function travel(x: number, z: number, distance: number, around: number, up: number, atOnce = false) {
    const [turn, tilt] = [(around * Math.PI) / 180, (up * Math.PI) / 180];
    const target = new Vector3(x, 0.4, z);
    const position = new Vector3(Math.sin(turn) * Math.cos(tilt), Math.sin(tilt), Math.cos(turn) * Math.cos(tilt)).multiplyScalar(distance).add(target);
    if (atOnce || reduced) {
      controls.target.copy(target);
      camera.position.copy(position);
      journey = null;
    } else journey = { target, position };
    wake();
  }
  function goHome(atOnce = false) {
    atHome = true;
    const share = Math.max(0.4, (width - covered) / width);
    const across = Math.tan((LENS * Math.PI) / 360) * (width / height) * share;
    travel(HOME.x, HOME.z, Math.max(HOME.halfWidth / across, HOME.halfHeight / (Math.tan((LENS * Math.PI) / 360) * Math.max(0.4, (height - PANELS.top - PANELS.bottom) / height))), HOME.around, HOME.up, atOnce);
  }

  // ---- motion ----
  let [shown, reduced] = [true, false];
  let [frame, last, seconds, slowPictures] = [0, 0, 0, 0];
  let active: MapNode | null = null;
  const place = new Vector3();
  const color = new Color();

  function breathe(passed: number) {
    seconds += passed;
    const ease = 1 - Math.exp(-passed * 3);
    const own = standing.get("orchestrator")!;
    for (const [node, entry] of standing) {
      entry.strength += (depthOfBreath[entry.state] - entry.strength) * (reduced ? 1 : ease);
      entry.color.lerp(color.set(stateColors[entry.state]), reduced ? 1 : ease);
      const breath = reduced ? 0.5 : breathAt(seconds - (node === "orchestrator" ? 0 : REACH_SECONDS));
      const full = breath * entry.strength;
      entry.lift.position.y = 0.14 + (node === "orchestrator" ? 0.05 : 0.24) * full;
      const failed = entry.state === "failed";
      entry.light.color.copy(entry.color);
      entry.light.emissive.copy(entry.color);
      entry.light.emissiveIntensity = active === node ? 1.5 : failed ? 0.9 : 0.3 + full;
      entry.halo.material.color.copy(entry.color);
      entry.halo.material.opacity = (failed ? 0.55 : 0.12 + full * 0.7) + (active === node ? 0.25 : 0);
      entry.halo.scale.setScalar(0.84 + full * 0.36);
      const pipe = pipes.get(node as Station);
      if (pipe) {
        const passing = reduced ? 0.5 : breathAt(seconds - REACH_SECONDS / 2);
        pipe.light.emissiveIntensity = 0.25 + passing * (0.35 + entry.strength * 0.6);
        pipe.light.opacity = 0.3 + passing * 0.6;
      }
    }
    // The engine always turns over, and deeper when it has work itself
    const full = (reduced ? 0.5 : breathAt(seconds)) * (0.55 + own.strength * 0.45);
    const gap = 0.2 + full * 0.25;
    rings.forEach((ring, index) => { ring.position.y = 0.3 + index * gap; });
    core.scale.y = gap * (rings.length - 1);
    core.position.y = 0.3 + core.scale.y / 2;
    coreLight.emissiveIntensity = 0.35 + full * 0.9;
    const wave = waves.material.uniforms;
    if (!reduced) wave.breaths.value = seconds / BREATH_SECONDS;
    wave.strength.value = 0.6 + own.strength * 0.4;
  }

  function moveParcels(milliseconds: number) {
    const { parcels, time } = handlers.parcelsAfter(milliseconds);
    const travelling = parcels.filter((parcel) => pipes.has(parcel.link) && parcel.start <= time && parcel.end + 250 >= time);
    parcelPool.forEach((mesh, index) => {
      const parcel = travelling[index];
      mesh.visible = Boolean(parcel);
      if (!parcel) return;
      const share = Math.min(1, Math.max(0, (time - parcel.start) / (parcel.end - parcel.start)));
      const eased = share * share * (3 - 2 * share);
      mesh.geometry = shapes[parcel.kind];
      mesh.material = messagePaints[parcel.kind];
      mesh.position.copy(pipes.get(parcel.link)!.curve.getPointAt(parcel.outbound ? eased : 1 - eased));
      mesh.position.y = PIPE_HEIGHT + 0.16;
      mesh.rotation.y = time / 600;
      mesh.scale.setScalar(Math.max(0.01, Math.min(1, share * 9, (parcel.end + 250 - time) / 220)));
    });
  }

  function reportSpots() {
    const spots = new Map<MapNode, { left: number; top: number }>();
    for (const [node, { lift, top }] of standing) {
      place.set(lift.position.x, lift.position.y + top, lift.position.z).project(camera);
      if (place.z < 1) spots.set(node, { left: ((place.x + 1) / 2) * width, top: ((1 - place.y) / 2) * height });
    }
    handlers.onSpots(spots);
  }

  function draw(passed: number) {
    breathe(passed);
    moveParcels(passed * 1000);
    if (journey) {
      const ease = 1 - Math.exp(-passed * 4.5);
      controls.target.lerp(journey.target, ease);
      camera.position.lerp(journey.position, ease);
      if (camera.position.distanceTo(journey.position) < 0.02) journey = null;
    }
    shift += (covered / 2 - shift) * (reduced ? 1 : 1 - Math.exp(-passed * 5));
    controls.update();
    camera.setViewOffset(width, height, shift, (PANELS.bottom - PANELS.top) / 2, width, height);
    camera.updateMatrixWorld();
    reportSpots();
    renderer.render(scene, camera);
  }

  function step(time: number) {
    frame = 0;
    if (!shown) return;
    const since = time - last;
    if (since < FRAME) { frame = requestAnimationFrame(step); return; }
    last = time;
    // A slow computer gets a less sharp picture, but everything keeps moving
    if (since < 3000 && !reduced && slowPictures < SLOW_PICTURES) {
      slowPictures = since > SLOW_FRAME ? slowPictures + 1 : Math.max(0, slowPictures - 1);
      if (slowPictures === SLOW_PICTURES) renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1));
    }
    draw(Math.min(0.1, since / 1000));
    // With reduced motion a picture is drawn only when something changes.
    if (!reduced || journey) frame = requestAnimationFrame(step);
  }
  function wake() {
    if (frame || !shown) return;
    frame = requestAnimationFrame(step);
  }

  // ---- pointer and keys ----
  const listening = new AbortController();
  const listen = <Name extends keyof HTMLElementEventMap>(name: Name, handler: (event: HTMLElementEventMap[Name]) => void) =>
    canvas.addEventListener(name, handler, { signal: listening.signal });
  const ray = new Raycaster();
  const targets = [...[...standing.values()].map((entry) => entry.target), ...[...pipes.values()].map((pipe) => pipe.target)];
  function under(event: PointerEvent): { node?: MapNode; pipe?: Station } {
    const box = canvas.getBoundingClientRect();
    ray.setFromCamera(new Vector2(((event.clientX - box.left) / box.width) * 2 - 1, 1 - ((event.clientY - box.top) / box.height) * 2), camera);
    return ray.intersectObjects(targets, false)[0]?.object.userData ?? {};
  }
  let pressed: { x: number; y: number } | null = null;
  let hovered: MapNode | null = null;
  const hover = (node: MapNode | null, viaTouch = false) => {
    if (node === hovered) return;
    hovered = node;
    handlers.onHover(node, viaTouch);
  };
  controls.addEventListener("start", () => { journey = null; atHome = false; });
  controls.addEventListener("change", wake);
  listen("contextmenu", (event) => event.preventDefault());
  listen("pointerdown", (event) => { pressed = event.button === 0 ? { x: event.clientX, y: event.clientY } : null; });
  listen("pointermove", (event) => {
    if (event.buttons || event.pointerType === "touch") return;
    const { node, pipe } = under(event);
    canvas.style.cursor = node || pipe ? "pointer" : "";
    hover(node ?? null);
  });
  listen("pointerleave", () => hover(null));
  listen("pointerup", (event) => {
    if (!pressed || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 5) return;
    pressed = null;
    const { node, pipe } = under(event);
    if (node) handlers.onPick(node);
    else if (pipe) handlers.onPickPipe(pipe);
  });
  function zoomBy(ratio: number) {
    atHome = false;
    const target = journey?.target ?? controls.target.clone();
    const away = (journey?.position ?? camera.position).clone().sub(target);
    journey = { target, position: away.setLength(Math.min(48, Math.max(8, away.length() / ratio))).add(target) };
    wake();
  }
  function turnBy(degrees: number) {
    atHome = false;
    const target = journey?.target ?? controls.target.clone();
    const away = (journey?.position ?? camera.position).clone().sub(target);
    journey = { target, position: away.applyAxisAngle(new Vector3(0, 1, 0), (degrees * Math.PI) / 180).add(target) };
    wake();
  }
  listen("keydown", (event) => {
    const actions: Record<string, () => void> = {
      ArrowLeft: () => turnBy(-15), ArrowRight: () => turnBy(15), "+": () => zoomBy(1.2), "=": () => zoomBy(1.2), "-": () => zoomBy(1 / 1.2), Home: goHome, 0: goHome,
    };
    if (event.ctrlKey || event.metaKey || event.altKey || !actions[event.key]) return;
    event.preventDefault();
    actions[event.key]();
  });
  canvas.addEventListener("webglcontextrestored", () => { renderer.shadowMap.needsUpdate = true; wake(); }, { signal: listening.signal });

  let firstSize = true;
  const resize = new ResizeObserver(([entry]) => {
    width = Math.max(1, entry.contentRect.width);
    height = Math.max(1, entry.contentRect.height);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    if (atHome) goHome(firstSize);
    firstSize = false;
    draw(0);
    wake();
  });
  resize.observe(canvas);

  return {
    setStates(states) {
      for (const [node, entry] of standing) entry.state = states.get(node) ?? "resting";
      wake();
    },
    setActive(node) { active = node; wake(); },
    setDark(isDark) {
      background.set(isDark ? "#131d30" : "#e9f0fa");
      scene.fog!.color.copy(background);
      scene.environmentIntensity = isDark ? 0.22 : 0.55;
      sky.color.set(isDark ? "#8fa9dc" : "#fff");
      sky.groundColor.set(isDark ? "#1d2942" : "#dbe5f4");
      sky.intensity = isDark ? 0.5 : 1.15;
      sun.intensity = isDark ? 0.55 : 1.7;
      pad.color.set(isDark ? "#43557a" : "#d5e0f3");
      waves.material.uniforms.crest.value.set(isDark ? "#4a78d6" : "#ffffff");
      waves.material.uniforms.valley.value.set(isDark ? "#060b18" : "#a3c0f5");
      waves.material.uniforms.depth.value = isDark ? 0.26 : 0.6;
      wake();
    },
    setMotion(nextShown, nextReduced) { [shown, reduced] = [nextShown, nextReduced]; wake(); },
    setCovered(right) { covered = right; if (atHome && !firstSize) goHome(); wake(); },
    lookAt(node) {
      atHome = false;
      travel(...places[node], NEAR_DISTANCE, HOME.around, 30);
    },
    showAll: () => goHome(),
    zoom: zoomBy,
    turn: turnBy,
    redraw: wake,
    destroy() {
      cancelAnimationFrame(frame);
      listening.abort();
      resize.disconnect();
      controls.dispose();
      discard(world);
      Object.values(shapes).forEach((shape) => shape.dispose());
      Object.values(messagePaints).forEach((material) => material.dispose());
      ground.geometry.dispose();
      ground.material.dispose();
      scene.environment?.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}

