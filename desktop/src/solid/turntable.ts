// One object on a turntable: press to spin it, drag to turn it by hand, point at it to look closer.
// It draws only while something moves, so an order page that is just open costs nothing.
import {
  CanvasTexture, DirectionalLight, Group, HemisphereLight, Mesh, MeshBasicMaterial, NeutralToneMapping, 
  PerspectiveCamera, PlaneGeometry, PMREMGenerator, Scene, ShadowMaterial, VSMShadowMap, WebGLRenderer, type Object3D,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { discard } from "./shapes";

const SPIN_SPEED = 1.5; // radians a second while pressed and held still
const CLOSER = 1.5; // how much larger the picture gets under the pointer
const DRAG_START = 4; // px, a press that moves less than this is held still
const FULL_TURN = Math.PI * 2;

export interface SolidItem {
  object: Object3D;
  /** Height the camera looks at. */
  middle: number;
  /** Width and depth of the ground it stands on. */
  ground: [number, number];
  /** 1 fits an object about 4 wide; a wider one needs more. */
  distance?: number;
}

export interface Turntable {
  show: (item: SolidItem) => void;
  destroy: () => void;
}

function softShadow(width: number, depth: number): Mesh {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const pen = canvas.getContext("2d");
  if (pen) {
    pen.filter = "blur(11px)";
    pen.fillStyle = "rgba(20, 34, 66, 0.5)";
    pen.fillRect(29, 29, 70, 70);
  }
  const shadow = new Mesh(new PlaneGeometry(width * 1.6, depth * 1.6),
    new MeshBasicMaterial({ map: new CanvasTexture(canvas), transparent: true, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.005;
  return shadow;
}

export function createTurntable(canvas: HTMLCanvasElement): Turntable {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  const renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.toneMapping = NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = VSMShadowMap;

  const scene = new Scene();
  const surroundings = new PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  scene.environment = surroundings.fromScene(room, 0.04).texture;
  scene.environmentIntensity = 0.62;
  room.dispose();
  surroundings.dispose();
  const sun = new DirectionalLight("#fff", 1.7);
  sun.position.set(-5, 10, 6.5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.radius = 7;
  sun.shadow.blurSamples = 14;
  sun.shadow.normalBias = 0.06;
  sun.shadow.bias = -0.0002;
  Object.assign(sun.shadow.camera, { left: -4, right: 4, top: 5, bottom: -4, far: 30 });
  const floor = new Mesh(new PlaneGeometry(40, 40), new ShadowMaterial({ color: "#1b2b4d", opacity: 0.13 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  const plate = new Group();
  scene.add(new HemisphereLight("#fff", "#dfe7f5", 1.1), sun, floor, plate);
  const camera = new PerspectiveCamera(24, 1, 0.1, 60);

  let [width, height] = [1, 1];
  let zoom = 1;
  let zoomGoal = 1;
  let pointer = { across: 0.5, down: 0.5 }; // where the pointer is, as a share of the picture
  let look = { ...pointer };
  let spin = 0; // speed in radians a second
  let press: { startX: number; lastX: number; lastAt: number; dragging: boolean } | null = null;
  let inside = false;
  let frame = 0;
  let previousTime = 0;

  function draw() {
    // Keeps the place under the pointer still while everything around it grows.
    const [shownWidth, shownHeight] = [width / zoom, height / zoom];
    camera.setViewOffset(width, height, (width - shownWidth) * look.across, (height - shownHeight) * look.down, shownWidth, shownHeight);
    renderer.render(scene, camera);
  }

  function step(time: number) {
    const seconds = Math.min(0.05, (time - previousTime) / 1000);
    previousTime = time;
    const ease = 1 - Math.exp(-seconds * 9);
    zoom += (zoomGoal - zoom) * ease;
    look.across += (pointer.across - look.across) * ease;
    look.down += (pointer.down - look.down) * ease;
    if (press && !press.dragging) spin += ((still.matches ? 0 : SPIN_SPEED) - spin) * ease;
    if (!press) spin *= Math.exp(-seconds * 2.6);
    if (!press?.dragging) plate.rotation.y += spin * seconds;
    // Left alone, it turns back to its front so the text can be read again.
    const awayFromFront = plate.rotation.y - Math.round(plate.rotation.y / FULL_TURN) * FULL_TURN;
    if (!press && !inside) {
      spin = 0;
      plate.rotation.y -= awayFromFront * ease * 0.6;
    }
    const settled = !press && Math.abs(spin) < 0.01 && Math.abs(zoomGoal - zoom) < 0.002
      && Math.abs(pointer.across - look.across) + Math.abs(pointer.down - look.down) < 0.002
      && (inside || Math.abs(awayFromFront) < 0.002);
    draw();
    frame = settled ? 0 : requestAnimationFrame(step);
  }

  function wake() {
    if (frame) return;
    previousTime = performance.now();
    frame = requestAnimationFrame(step);
  }

  function follow(event: PointerEvent) {
    const box = canvas.getBoundingClientRect();
    pointer = {
      across: Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)),
      down: Math.min(1, Math.max(0, (event.clientY - box.top) / box.height)),
    };
  }

  const listening = new AbortController();
  const listen = <Name extends keyof HTMLElementEventMap>(name: Name, handler: (event: HTMLElementEventMap[Name]) => void) =>
    canvas.addEventListener(name, handler, { signal: listening.signal });
  listen("pointerenter", (event) => {
    if (event.pointerType !== "mouse") return; // a finger has no hover
    inside = true;
    zoomGoal = CLOSER;
    follow(event);
    if (zoom < 1.05) look = { ...pointer };
    wake();
  });
  listen("pointermove", (event) => {
    if (press) {
      if (!press.dragging && Math.abs(event.clientX - press.startX) > DRAG_START) press.dragging = true;
      if (press.dragging) {
        const turn = ((event.clientX - press.lastX) / width) * Math.PI * 1.4;
        plate.rotation.y += turn;
        spin = turn / Math.max(0.008, (event.timeStamp - press.lastAt) / 1000);
      }
      press.lastX = event.clientX;
      press.lastAt = event.timeStamp;
    } else {
      follow(event);
      if (inside) zoomGoal = CLOSER;
    }
    wake();
  });
  listen("pointerleave", () => {
    if (press) return;
    inside = false;
    zoomGoal = 1;
    wake();
  });
  listen("pointerdown", (event) => {
    if (event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    press = { startX: event.clientX, lastX: event.clientX, lastAt: event.timeStamp, dragging: false };
    zoomGoal = 1; // the whole object stays in view while it turns
    spin = 0;
    wake();
  });
  const release = (event: PointerEvent) => {
    if (!press) return;
    // Held still before letting go: it stays where the hand left it.
    if (press.dragging && event.timeStamp - press.lastAt > 80) spin = 0;
    spin = Math.max(-12, Math.min(12, spin));
    press = null;
    wake();
  };
  listen("pointerup", release);
  listen("pointercancel", (event) => { inside = false; zoomGoal = 1; release(event); });
  listen("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    inside = true;
    plate.rotation.y += event.key === "ArrowRight" ? 0.26 : -0.26;
    wake();
  });
  listen("blur", () => {
    if (canvas.matches(":hover")) return;
    inside = false;
    zoomGoal = 1;
    wake();
  });

  const resize = new ResizeObserver(([entry]) => {
    width = Math.max(1, entry.contentRect.width);
    height = Math.max(1, entry.contentRect.height);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    // A narrow picture steps back, so the object is never cut off at the sides.
    camera.fov = camera.aspect < 1.15 ? 24 * (1.15 / camera.aspect) : 24;
    camera.updateProjectionMatrix();
    draw();
  });
  resize.observe(canvas);

  function clearPlate() {
    for (const child of [...plate.children]) {
      discard(child);
      plate.remove(child);
    }
  }

  return {
    show({ object, middle, ground, distance = 1 }) {
      clearPlate();
      plate.rotation.y = 0;
      spin = 0;
      plate.add(object, softShadow(...ground));
      camera.position.set(-4 * distance, 3.6 * distance, 10.5 * distance);
      camera.lookAt(0, middle, 0);
      draw();
    },
    destroy() {
      cancelAnimationFrame(frame);
      listening.abort();
      resize.disconnect();
      clearPlate();
      scene.environment?.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
