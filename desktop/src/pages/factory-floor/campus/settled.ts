// What has fallen stays on the ground: snow on the roads and walls, petals or leaves along the kerbs, and flowers in summer.
// It builds up slowly while people watch.
import {
  Color, DoubleSide, Group, IcosahedronGeometry, InstancedMesh, Mesh, MeshStandardMaterial, Object3D, PlaneGeometry,
} from "three";
import type { HallSize } from "./hall";
import { block, joined, type Paints } from "./parts";
import { PIECE_COLORS, pieceShape, type Season } from "./season";

export interface Settled {
  object: Group;
  /** 0 is nothing yet, 1 is all of it. */
  grow: (share: number) => void;
  free: () => void;
}

interface Roads { front: number; side: number }
const HALF_FRONT_ROAD = 0.85;
const HALF_SIDE_ROAD = 0.75;
const REACH = 13; // how far along the roads, from the hall
const PIECES: Record<Exclude<Season, "winter">, { count: number; size: number }> = {
  spring: { count: 1300, size: 0.075 }, summer: { count: 420, size: 0.085 }, autumn: { count: 680, size: 0.11 },
};

const between = (low: number, high: number) => low + Math.random() * (high - low);

/** Snow lies thick at the kerbs and in the middle of the road, and thin where the lorries drive. */
function snowOnRoad(length: number, halfWidth: number, amount: { value: number }): Mesh<PlaneGeometry, MeshStandardMaterial> {
  const material = new MeshStandardMaterial({ color: "#fbfdff", roughness: 0.95, transparent: true, depthWrite: false });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.amount = amount;
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nvarying vec2 onRoad;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nonRoad = position.xy;");
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>
varying vec2 onRoad;
uniform float amount;
float chanceAt(vec2 cell) { return fract(sin(dot(cell, vec2(127.1, 311.7))) * 43758.5453); }
float patches(vec2 at) {
  vec2 cell = floor(at);
  vec2 inside = smoothstep(0.0, 1.0, fract(at));
  return mix(mix(chanceAt(cell), chanceAt(cell + vec2(1.0, 0.0)), inside.x),
    mix(chanceAt(cell + vec2(0.0, 1.0)), chanceAt(cell + 1.0), inside.x), inside.y);
}`).replace("#include <color_fragment>", `#include <color_fragment>
float fromMiddle = abs(onRoad.y);
float driven = smoothstep(0.03, 0.2, fromMiddle) * (1.0 - smoothstep(0.52, 0.72, fromMiddle));
float rough = 0.7 * patches(onRoad * vec2(0.9, 2.2)) + 0.3 * patches(onRoad * vec2(3.0, 6.0));
float depth = rough - driven * 0.78 + amount * 0.88 - 0.6;
diffuseColor.a = smoothstep(0.0, 0.3, depth) * 0.96;
diffuseColor.rgb *= mix(0.94, 1.0, smoothstep(0.1, 0.5, depth));`);
  };
  const snow = new Mesh(new PlaneGeometry(length, halfWidth * 2), material);
  snow.rotation.x = -Math.PI / 2;
  snow.receiveShadow = true;
  return snow;
}

export function buildSettled(hall: HallSize, roads: Roads, season: Season, paints: Paints): Settled {
  const object = new Group();
  const [west, east, north, south] = [hall.left - REACH, hall.right + REACH, hall.back - REACH, hall.front + REACH];
  const onFrontRoad = (z: number) => Math.abs(z - roads.front) < HALF_FRONT_ROAD;
  const onSideRoad = (x: number) => Math.abs(x - roads.side) < HALF_SIDE_ROAD;
  const isPavement = (x: number, z: number) => x > hall.left - 0.7 && x < hall.right + 0.65 && z > hall.back - 1.9 && z < hall.front + 0.5;
  const heightAt = (x: number, z: number) => (onFrontRoad(z) || onSideRoad(x) ? 0.045 : isPavement(x, z) ? 0.08 : -0.015);

  /** A place along one of the four kerbs, `aside` from it, or null where the roads cross. */
  function besideRoad(aside: number): [x: number, z: number, alongX: boolean] | null {
    const farSide = Math.random() < 0.5 ? 1 : -1;
    if (Math.random() < 0.55) {
      const x = between(west, east);
      return Math.abs(x - roads.side) < HALF_SIDE_ROAD + 0.15 ? null : [x, roads.front + farSide * (HALF_FRONT_ROAD - aside), true];
    }
    const z = between(north, south);
    return Math.abs(z - roads.front) < HALF_FRONT_ROAD + 0.15 ? null : [roads.side + farSide * (HALF_SIDE_ROAD - aside), z, false];
  }

  if (season === "winter") {
    const amount = { value: 0 };
    const front = snowOnRoad(130, HALF_FRONT_ROAD, amount);
    front.position.set(5, 0.04, roads.front);
    const side = snowOnRoad(130, HALF_SIDE_ROAD, amount);
    side.rotation.z = Math.PI / 2;
    side.position.set(roads.side, 0.041, 5);

    const heaps = new Group();
    // Long and low, so that they flow together into one bank of snow
    const heap = (x: number, z: number, alongX: boolean) => {
      const lump = new Mesh(new IcosahedronGeometry(1, 2), paints.snow);
      const [long, wide] = [between(0.6, 1.2), between(0.13, 0.22)];
      lump.position.set(x, heightAt(x, z) - 0.02, z);
      lump.scale.set(alongX ? long : wide, between(0.07, 0.12), alongX ? wide : long);
      heaps.add(lump);
    };
    for (let count = 0; count < 230; count++) {
      const place = besideRoad(between(-0.07, 0.03));
      if (place) heap(...place);
    }
    // Along the foot of the hall
    for (let x = hall.left; x < hall.right; x += 0.6) heap(x, hall.front + between(0.2, 0.26), true);
    for (let z = hall.back; z < hall.front; z += 0.6) heap(hall.right + between(0.3, 0.36), z, false);
    const piles = joined(heaps);
    piles.traverse((part) => { part.castShadow = false; });
    object.add(front, side, piles);
    return {
      object,
      grow(share) {
        amount.value = share;
        piles.scale.y = Math.max(0.01, share);
      },
      free: () => { front.material.dispose(); side.material.dispose(); },
    };
  }

  const { count, size } = PIECES[season];
  const pieces = new InstancedMesh(pieceShape(season), new MeshStandardMaterial({ roughness: 0.85, side: DoubleSide }), count);
  const colors = PIECE_COLORS[season].map((color) => new Color(color));
  const piece = new Object3D();
  piece.rotation.order = "YXZ";
  for (let index = 0; index < count; index++) {
    // Most lie along the kerbs, some anywhere on the road or around the hall. Flowers grow only beside the road.
    const away = Math.random() ** 2;
    let place: ReturnType<typeof besideRoad> = null;
    while (!place) {
      const kind = Math.random();
      if (season === "summer") place = besideRoad(-0.12 - away * 0.3);
      else if (kind < 0.62) place = besideRoad(0.04 + away * 0.55);
      else if (kind < 0.8) place = [between(hall.left - 0.4, hall.right + 0.5), hall.front + 0.22 + away * 0.8, true];
      else place = [hall.right + 0.32 + away * 0.9, between(hall.back, hall.front), false];
    }
    const [x, z] = place;
    piece.position.set(x, heightAt(x, z) + 0.004 + Math.random() * 0.012, z);
    piece.rotation.set(-Math.PI / 2 + between(-0.25, 0.25), Math.random() * Math.PI * 2, 0);
    piece.scale.setScalar(size * between(0.7, 1.25));
    piece.updateMatrix();
    pieces.setMatrixAt(index, piece.matrix);
    pieces.setColorAt(index, colors[index % colors.length]);
  }
  pieces.receiveShadow = true;
  pieces.frustumCulled = false;
  object.add(pieces);
  return {
    object,
    grow: (share) => { pieces.count = Math.round(count * share); },
    free: () => { pieces.material.dispose(); pieces.dispose(); },
  };
}

/** A soft edge of snow on the two low walls of the open hall. */
export function snowOnLowWalls([x0, x1, z0, z1]: [number, number, number, number], top: number, paints: Paints): Group {
  const cover = new Group();
  block(cover, [x1 - x0 + 0.2, 0.07, 0.2], [(x0 + x1) / 2, 0.03, z1], paints.snow, 0.034);
  block(cover, [0.2, 0.07, z1 - z0 + 0.1], [x1, 0.03, (z0 + z1) / 2], paints.snow, 0.034);
  for (let x = x0 + 0.2; x < x1; x += between(0.35, 0.8)) lump(x, z1, true);
  for (let z = z0 + 0.2; z < z1; z += between(0.35, 0.8)) lump(x1, z, false);
  function lump(x: number, z: number, alongX: boolean) {
    const soft = new Mesh(new IcosahedronGeometry(1, 1), paints.snow);
    const long = between(0.2, 0.42);
    soft.position.set(x, 0.045, z);
    soft.scale.set(alongX ? long : 0.105, between(0.035, 0.06), alongX ? 0.105 : long);
    cover.add(soft);
  }
  const result = joined(cover);
  result.position.y = top;
  return result;
}
