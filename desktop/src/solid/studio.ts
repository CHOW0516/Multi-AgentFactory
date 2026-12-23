// One renderer takes every 3D picture of a page. Each picture is drawn once and kept on a plain canvas of its own,
// so an open page costs nothing, the zoom is only CSS, and going to another step does not build a new renderer.
import {
  CanvasTexture, DirectionalLight, Group, HemisphereLight, MathUtils, Mesh, MeshBasicMaterial, NeutralToneMapping,
  PerspectiveCamera, PlaneGeometry, PMREMGenerator, Scene, ShadowMaterial, VSMShadowMap, WebGLRenderer, type Object3D,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { discard, type Point } from "./shapes";
import { CLOSER } from "./SolidPicture";

const KEPT_OBJECTS = 8; // the five steps of one order, and some of the order before
const CLOSE_AFTER = 5000; // ms without a page that uses it

export interface SolidItem {
  object: Object3D;
  /** Height the camera looks at. */
  middle: number;
  /** Width and depth of the ground it stands on. */
  ground: [number, number];
  /** Where the camera stands, and the width and height it then shows in full. */
  from?: Point;
  frame?: [number, number];
}
export type BuildItem = () => Promise<SolidItem>;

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

function openStudio() {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true });
  renderer.debug.checkShaderErrors = false; // checking waits for every shader, one by one
  renderer.toneMapping = NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = VSMShadowMap;
  renderer.shadowMap.autoUpdate = false; // nothing moves, so the shadow is drawn once for each object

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

  const emptySceneReady = renderer.compileAsync(scene, camera);
  const kept = new Map<string, Promise<{ item: SolidItem; group: Group }>>();
  const freeWhenBuilt = (entry: Promise<{ group: Group }>) => void entry.then(({ group }) => { group.removeFromParent(); discard(group); }, () => {});

  /** The object for these contents, built the first time and kept for the next. */
  function ready(contents: string, build: BuildItem) {
    let entry = kept.get(contents);
    if (entry) {
      kept.delete(contents); // back in as the newest
    } else {
      entry = build().then(async (item) => {
        const group = new Group();
        group.add(item.object, softShadow(...item.ground));
        // The browser prepares the shaders beside the page instead of holding it up.
        await Promise.all([emptySceneReady, renderer.compileAsync(group, camera, scene)]);
        return { item, group };
      });
      entry.catch(() => kept.delete(contents));
    }
    kept.set(contents, entry);
    if (kept.size > KEPT_OBJECTS) {
      const [oldest, dropped] = kept.entries().next().value!;
      kept.delete(oldest);
      freeWhenBuilt(dropped);
    }
    return entry;
  }

  function draw(canvas: HTMLCanvasElement, { item, group }: { item: SolidItem; group: Group }) {
    const [width, height] = [canvas.clientWidth, canvas.clientHeight];
    if (!width || !height) return;
    if (plate.children[0] !== group) {
      plate.clear();
      plate.add(group);
      renderer.shadowMap.needsUpdate = true;
    }
    // Drawn as large as it gets under the pointer, so it is just as sharp from close by.
    const ratio = Math.min(window.devicePixelRatio, 2) * CLOSER;
    renderer.setSize(Math.round(width * ratio), Math.round(height * ratio), false);
    camera.aspect = width / height;
    // A narrow picture steps back, so the object is never cut off at the sides.
    camera.fov = item.from && item.frame
      ? 2 * MathUtils.radToDeg(Math.atan(Math.max(item.frame[1], item.frame[0] / camera.aspect) / 2 / item.from[2]))
      : camera.aspect < 1.15 ? 24 * (1.15 / camera.aspect) : 24;
    camera.updateProjectionMatrix();
    camera.position.set(...(item.from ?? [-4, 3.6, 10.5]));
    camera.lookAt(0, item.middle, 0);
    renderer.render(scene, camera);
    canvas.width = renderer.domElement.width;
    canvas.height = renderer.domElement.height;
    canvas.getContext("2d")?.drawImage(renderer.domElement, 0, 0);
  }

  return {
    ready, draw,
    /** Waits for what is still being built: a renderer that is gone cannot finish its shaders. */
    async close() {
      kept.forEach(freeWhenBuilt);
      await Promise.allSettled([emptySceneReady, ...kept.values()]);
      floor.geometry.dispose();
      floor.material.dispose();
      sun.dispose();
      scene.environment?.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}

let studio: ReturnType<typeof openStudio> | null = null;
let users = 0;
let closing = 0;

/** Keeps the studio open. Call the result when the page no longer needs it; without users it closes and frees everything. */
export function enterStudio(): () => void {
  window.clearTimeout(closing);
  users += 1;
  return () => {
    users -= 1;
    if (users) return;
    closing = window.setTimeout(() => { void studio?.close(); studio = null; }, CLOSE_AFTER);
  };
}

/** Builds an object before it is asked for. */
export async function prepare(contents: string, build: BuildItem): Promise<void> {
  await (studio ??= openStudio()).ready(contents, build);
}

/** Shows an object on this canvas, and draws it again when the canvas changes size. */
export function showOn(canvas: HTMLCanvasElement, contents: string, build: BuildItem, failed: () => void): () => void {
  const asked = performance.now();
  const leave = enterStudio();
  let left = false;
  let resize: ResizeObserver | null = null;
  void (async () => {
    const here = (studio ??= openStudio());
    const built = await here.ready(contents, build);
    if (left) return;
    here.draw(canvas, built);
    const again = canvas.dataset.ready;
    canvas.dataset.ready = "true";
    if (!again && performance.now() - asked > 60) canvas.animate?.([{ opacity: 0 }, { opacity: 1 }], 280);
    resize = new ResizeObserver(() => {
      const ratio = canvas.width / Math.max(1, canvas.clientWidth);
      if (Math.abs(canvas.clientHeight * ratio - canvas.height) > 2 || Math.abs(ratio - Math.min(window.devicePixelRatio, 2) * CLOSER) > 0.02) here.draw(canvas, built);
    });
    resize.observe(canvas);
  })().catch(() => { if (!left) failed(); });
  return () => { left = true; resize?.disconnect(); leave(); };
}
