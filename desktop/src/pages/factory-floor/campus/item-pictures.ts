// Small pictures of what can be placed, taken once from the real models with the renderer that is there anyway.
import {
  Box3, Color, DirectionalLight, Fog, Group, HemisphereLight, OrthographicCamera, Scene, Vector3, type Object3D,
} from "three";
import type { EditStage } from "./campus-view";
import { floorMark } from "./edit-marks";

export const PICTURE = { width: 232, height: 156 };
const TILE = { light: "#eef2f6", dark: "#182336" }; // --color-surface-muted
const taken = new Map<string, HTMLCanvasElement>(); // kept for the next time someone edits

export interface PictureWish { key: string; model: () => Object3D; into: HTMLCanvasElement; dark: boolean }

export function createPictures({ renderer, scene, canvas }: EditStage) {
  const wishes: PictureWish[] = [];
  const studio = new Scene();
  // The same kinds of light as the campus, so the graphics card can use the same shaders.
  const [sky, sun] = [new HemisphereLight(), new DirectionalLight("#fff4e2")];
  sun.position.set(-3, 8, 5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(256, 256);
  const background = new Color();
  studio.background = background;
  studio.fog = new Fog(background, 900, 1000);
  studio.environment = scene.environment;
  const ground = floorMark({ soft: 0.09, fill: 0.3 }, 0);
  ground.visible = true;
  ground.material.uniforms.strength.value = 1;
  const holder = new Group();
  studio.add(sky, sun, sun.target, ground, holder);
  const camera = new OrthographicCamera();

  const show = (picture: HTMLCanvasElement, into: HTMLCanvasElement) => {
    [into.width, into.height] = [PICTURE.width, PICTURE.height];
    into.getContext("2d")?.drawImage(picture, 0, 0);
    into.dataset.ready = "";
  };

  function take({ key, model, into, dark }: PictureWish) {
    const [width, height] = [Math.min(PICTURE.width, canvas.width), Math.min(PICTURE.height, canvas.height)];
    const object = model();
    holder.add(object);
    const box = new Box3().setFromObject(object);
    const [middle, extent] = [box.getCenter(new Vector3()), box.getSize(new Vector3())];
    ground.position.set(middle.x, box.min.y, middle.z);
    ground.material.uniforms.size.value.set(extent.x, extent.z);
    ground.material.uniforms.color.value.set(dark ? "#02060f" : "#1c2f55");
    background.set(dark ? TILE.dark : TILE.light);
    studio.environmentIntensity = dark ? 0.3 : 0.42;
    sky.color.set(dark ? "#c3d2f2" : "#f4f8ff");
    sky.groundColor.set(dark ? "#3a4a68" : "#cfd8e6");
    sky.intensity = dark ? 0.85 : 1.15;
    sun.intensity = dark ? 1.5 : 2.1;
    sun.target.position.copy(middle);

    // Fit it, seen from the usual angle
    camera.position.copy(middle).add(new Vector3(0.5, 0.62, 0.72).multiplyScalar(40));
    camera.lookAt(middle);
    camera.updateMatrixWorld();
    const seen = new Box3();
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
      seen.expandByPoint(new Vector3(x, y, z).applyMatrix4(camera.matrixWorldInverse));
    }
    const half = Math.max((seen.max.y - seen.min.y) / 2, ((seen.max.x - seen.min.x) / 2) * (height / width), 0.2) * 1.16;
    const [x, y] = [(seen.min.x + seen.max.x) / 2, (seen.min.y + seen.max.y) / 2];
    Object.assign(camera, { left: x - half * (width / height), right: x + half * (width / height), top: y + half, bottom: y - half, near: 1, far: 200 });
    camera.updateProjectionMatrix();

    // Drawn in a corner of the big picture, which is painted over right after this
    const shadowsWait = renderer.shadowMap.needsUpdate;
    const ratio = renderer.getPixelRatio();
    renderer.shadowMap.needsUpdate = true;
    renderer.setViewport(0, 0, width / ratio, height / ratio);
    renderer.setScissor(0, 0, width / ratio, height / ratio);
    renderer.setScissorTest(true);
    renderer.render(studio, camera);
    const picture = document.createElement("canvas");
    [picture.width, picture.height] = [PICTURE.width, PICTURE.height];
    picture.getContext("2d")?.drawImage(canvas, 0, canvas.height - height, width, height, 0, 0, PICTURE.width, PICTURE.height);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, canvas.width / ratio, canvas.height / ratio);
    renderer.setScissor(0, 0, canvas.width / ratio, canvas.height / ratio);
    renderer.shadowMap.needsUpdate = shadowsWait;
    object.removeFromParent();
    taken.set(key, picture);
    show(picture, into);
  }

  return {
    /** Draws at once when the picture is known. Otherwise it comes with one of the next pictures of the factory. */
    wish(wish: PictureWish) {
      const key = `${wish.key}|${wish.dark}`;
      const known = taken.get(key);
      if (known) { show(known, wish.into); return false; }
      const waiting = wishes.findIndex((other) => other.into === wish.into);
      if (waiting >= 0) wishes.splice(waiting, 1);
      wishes.push({ ...wish, key });
      return true;
    },
    /** One picture at a time, so nothing waits. True while more are wanted. */
    next() {
      const wish = wishes.shift();
      if (!wish) return false;
      const known = taken.get(wish.key);
      if (known) show(known, wish.into); else take(wish);
      return wishes.length > 0;
    },
    free() {
      wishes.length = 0;
      sun.dispose();
      ground.material.dispose();
    },
  };
}
