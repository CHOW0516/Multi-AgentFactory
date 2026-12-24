// What has fallen stays on the ground: snow on the roads and walls, petals or leaves along the kerbs, and flowers in summer.
// It builds up slowly while people watch.
import {
  BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Group, IcosahedronGeometry, InstancedMesh, Mesh, MeshStandardMaterial, Object3D,
} from "three";
import type { SitePoint } from "../../../api/types";
import { ROOF_TOP, type HallSize } from "./hall";
import { block, joined, type Paints } from "./parts";
import { PIECE_COLORS, pieceShape, type Season } from "./season";

export interface Settled {
  object: Group;
  /** What lies on the closed roof of the hall. */
  roof: Object3D;
  /** 0 is nothing yet, 1 is all of it. */
  grow: (share: number) => void;
  free: () => void;
}

interface DrawnRoads { front: number; side: number }
interface RealRoads { lines: { line: SitePoint[]; width: number }[] }
export type Roads = DrawnRoads | RealRoads;
const HALF_FRONT_ROAD = 0.85;
const HALF_SIDE_ROAD = 0.75;
const REACH = 13; // how far along the roads, from the hall
const PIECES: Record<Exclude<Season, "winter">, { count: number; size: number }> = {
  spring: { count: 1300, size: 0.075 }, summer: { count: 420, size: 0.085 }, autumn: { count: 680, size: 0.11 },
};

type Place = [x: number, z: number, turn: number];
const between = (low: number, high: number) => low + Math.random() * (high - low);

/** A flat strip over a road. It knows how far along the road each point lies and how far from its middle. */
function strips(lines: RealRoads["lines"], y: number): BufferGeometry {
  const [places, onRoad]: [number[], number[]] = [[], []];
  lines.forEach(({ line, width }, road) => {
    let gone = road * 17.3; // every road gets its own pattern
    for (let index = 1; index < line.length; index++) {
      const [[ax, az], [bx, bz]] = [line[index - 1], line[index]];
      const long = Math.hypot(bx - ax, bz - az);
      if (long < 1e-4) continue;
      const [sideX, sideZ] = [((bz - az) / long) * (width / 2), (-(bx - ax) / long) * (width / 2)];
      const corners = [[ax + sideX, az + sideZ, gone, HALF_FRONT_ROAD], [bx + sideX, bz + sideZ, gone + long, HALF_FRONT_ROAD],
        [bx - sideX, bz - sideZ, gone + long, -HALF_FRONT_ROAD], [ax - sideX, az - sideZ, gone, -HALF_FRONT_ROAD]];
      for (const corner of [0, 2, 1, 0, 3, 2]) {
        const [x, z, along, across] = corners[corner];
        places.push(x, y, z);
        onRoad.push(along, across);
      }
      gone += long;
    }
  });
  const shape = new BufferGeometry();
  shape.setAttribute("position", new Float32BufferAttribute(places, 3));
  shape.setAttribute("normal", new Float32BufferAttribute(places.map((_, index) => (index % 3 === 1 ? 1 : 0)), 3));
  shape.setAttribute("road", new Float32BufferAttribute(onRoad, 2));
  return shape;
}

/** Snow lies thick at the kerbs and in the middle of the road, and thin where the lorries drive. */
function snowOnRoad(shape: BufferGeometry, amount: { value: number }): Mesh<BufferGeometry, MeshStandardMaterial> {
  const material = new MeshStandardMaterial({ color: "#fbfdff", roughness: 0.95, transparent: true, depthWrite: false });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.amount = amount;
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nattribute vec2 road;\nvarying vec2 onRoad;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nonRoad = road;");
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
  const snow = new Mesh(shape, material);
  snow.receiveShadow = true;
  return snow;
}

export function buildSettled(hall: HallSize, roads: Roads, season: Season, paints: Paints): Settled {
  const object = new Group();
  const [west, east, north, south] = [hall.left - REACH, hall.right + REACH, hall.back - REACH, hall.front + REACH];
  const isPavement = (x: number, z: number) => x > hall.left - 0.7 && x < hall.right + 0.65 && z > hall.back - 1.9 && z < hall.front + 0.5;
  const { onRoad, besideRoad, snow } = "lines" in roads ? realRoads(roads) : drawnRoads(roads);
  const heightAt = (x: number, z: number) => (onRoad(x, z) ? 0.045 : isPavement(x, z) ? 0.08 : "lines" in roads ? 0 : -0.015);

  /** `besideRoad` is a place along a kerb, `aside` from it, and the way the kerb runs, or null where roads cross. */
  function drawnRoads({ front: frontRoad, side: sideRoad }: DrawnRoads) {
    return {
      onRoad: (x: number, z: number) => Math.abs(z - frontRoad) < HALF_FRONT_ROAD || Math.abs(x - sideRoad) < HALF_SIDE_ROAD,
      besideRoad(aside: number): Place | null {
        const farSide = Math.random() < 0.5 ? 1 : -1;
        if (Math.random() < 0.55) {
          const x = between(west, east);
          return Math.abs(x - sideRoad) < HALF_SIDE_ROAD + 0.15 ? null : [x, frontRoad + farSide * (HALF_FRONT_ROAD - aside), 0];
        }
        const z = between(north, south);
        return Math.abs(z - frontRoad) < HALF_FRONT_ROAD + 0.15 ? null : [sideRoad + farSide * (HALF_SIDE_ROAD - aside), z, Math.PI / 2];
      },
      snow: () => [
        strips([{ line: [[-60, frontRoad], [70, frontRoad]], width: HALF_FRONT_ROAD * 2 }], 0.04),
        strips([{ line: [[sideRoad, -60], [sideRoad, 70]], width: HALF_SIDE_ROAD * 2 }], 0.041),
      ],
    };
  }

  function realRoads({ lines }: RealRoads) {
    const pieces = lines.flatMap(({ line, width }) => line.slice(1).map((to, index) => ({ line, half: width / 2, from: line[index], to, long: Math.hypot(to[0] - line[index][0], to[1] - line[index][1]) })))
      .filter(({ from, to, long }) => long > 0.01 && Math.min(from[0], to[0]) < east && Math.max(from[0], to[0]) > west && Math.min(from[1], to[1]) < south && Math.max(from[1], to[1]) > north);
    const whole = pieces.reduce((sum, { long }) => sum + long, 0);
    const covers = (x: number, z: number, but?: SitePoint[]) => pieces.some((piece) => {
      const { from, half, long } = piece;
      if (Math.abs(x - from[0]) > long + half || Math.abs(z - from[1]) > long + half || piece.line === but) return false;
      const [[ax, az], [bx, bz]] = [from, piece.to];
      const along = ((x - ax) * (bx - ax) + (z - az) * (bz - az)) / long;
      return along > -half && along < long + half && Math.abs((x - ax) * (bz - az) - (z - az) * (bx - ax)) / long < half;
    });
    return {
      onRoad: (x: number, z: number) => covers(x, z),
      besideRoad(aside: number): Place | null {
        let at = Math.random() * whole;
        const piece = pieces.find(({ long }) => (at -= long) <= 0);
        if (!piece) return null;
        const { from, to, half, long, line } = piece;
        const [dx, dz] = [(to[0] - from[0]) / long, (to[1] - from[1]) / long];
        const [share, side] = [Math.random() * long, (Math.random() < 0.5 ? 1 : -1) * (half - Math.min(aside, half))];
        const [x, z] = [from[0] + dx * share + dz * side, from[1] + dz * share - dx * side];
        return x < west || x > east || z < north || z > south || covers(x, z, line) ? null : [x, z, Math.atan2(-dz, dx)];
      },
      snow: () => [strips(lines, 0.052)],
    };
  }

  if (season === "winter") {
    const amount = { value: 0 };
    const covers = snow().map((shape) => snowOnRoad(shape, amount));

    const heaps = new Group();
    const ball = new IcosahedronGeometry(1, 2);
    // Long and low, so that they flow together into one bank of snow
    const heap = (x: number, z: number, turn: number) => {
      const lump = new Mesh(ball, paints.snow);
      const [long, wide] = [between(0.6, 1.2), between(0.13, 0.22)];
      lump.position.set(x, heightAt(x, z) - 0.02, z);
      lump.scale.set(long, between(0.07, 0.12), wide);
      lump.rotation.y = turn;
      heaps.add(lump);
    };
    for (let count = 0; count < 230; count++) {
      const place = besideRoad(between(-0.07, 0.03));
      if (place) heap(...place);
    }
    // Along the foot of the hall
    for (let x = hall.left; x < hall.right; x += 0.6) heap(x, hall.front + between(0.2, 0.26), 0);
    for (let z = hall.back; z < hall.front; z += 0.6) heap(hall.right + between(0.3, 0.36), z, Math.PI / 2);
    const piles = joined(heaps);
    piles.traverse((part) => { part.castShadow = false; });
    // Drifts along the edges of the roof
    const drifts = new Group();
    const drift = (x: number, z: number, turn: number) => {
      const lump = new Mesh(ball, paints.snow);
      lump.position.set(x, 0, z);
      lump.scale.set(between(0.5, 1), between(0.07, 0.13), between(0.14, 0.26));
      lump.rotation.y = turn;
      drifts.add(lump);
    };
    for (let x = hall.left + 0.8; x < hall.right - 0.8; x += 0.6) { drift(x, hall.front - 0.05, 0); drift(x, hall.back + 0.1, 0); }
    for (let z = hall.back + 0.8; z < hall.front - 0.8; z += 0.6) { drift(hall.right + 0.02, z, Math.PI / 2); drift(hall.left, z, Math.PI / 2); }
    const roof = joined(drifts);
    roof.position.y = ROOF_TOP - 0.03;
    roof.traverse((part) => { part.castShadow = false; });
    object.add(...covers, piles, roof);
    return {
      object, roof,
      grow(share) {
        amount.value = share;
        piles.scale.y = Math.max(0.01, share);
      },
      free: () => { for (const cover of covers) cover.material.dispose(); },
    };
  }

  const { count, size } = PIECES[season];
  const material = new MeshStandardMaterial({ roughness: 0.85, side: DoubleSide });
  const pieces = new InstancedMesh(pieceShape(season), material, count);
  const roofCount = season === "summer" ? 0 : Math.round(count / 4);
  const roof = new InstancedMesh(pieceShape(season), material, roofCount);
  pieces.instanceMatrix.array.fill(0);
  const colors = PIECE_COLORS[season].map((color) => new Color(color));
  const piece = new Object3D();
  piece.rotation.order = "YXZ";
  function lay(mesh: InstancedMesh, index: number, x: number, y: number, z: number) {
    piece.position.set(x, y + Math.random() * 0.012, z);
    piece.rotation.set(-Math.PI / 2 + between(-0.25, 0.25), Math.random() * Math.PI * 2, 0);
    piece.scale.setScalar(size * between(0.7, 1.25));
    piece.updateMatrix();
    mesh.setMatrixAt(index, piece.matrix);
    mesh.setColorAt(index, colors[index % colors.length]);
  }
  for (let index = 0; index < roofCount; index++) lay(roof, index, between(hall.left, hall.right), ROOF_TOP + 0.05, between(hall.back, hall.front));
  for (let index = 0; index < count; index++) {
    // Most lie along the kerbs, some anywhere on the road or around the hall. Flowers grow only beside the road.
    const away = Math.random() ** 2;
    let place: Place | null = null;
    for (let tries = 0; !place && tries < 40; tries++) {
      const kind = Math.random();
      if (season === "summer") place = besideRoad(-0.12 - away * 0.3);
      else if (kind < 0.62) place = besideRoad(0.04 + away * 0.55);
      else if (kind < 0.8) place = [between(hall.left - 0.4, hall.right + 0.5), hall.front + 0.22 + away * 0.8, 0];
      else place = [hall.right + 0.32 + away * 0.9, between(hall.back, hall.front), 0];
    }
    if (!place) continue; // no road to lie beside; the piece stays unseen
    const [x, z] = place;
    lay(pieces, index, x, heightAt(x, z) + 0.004, z);
  }
  for (const mesh of [pieces, roof]) {
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
  }
  object.add(pieces, roof);
  return {
    object, roof,
    grow(share) {
      pieces.count = Math.round(count * share);
      roof.count = Math.round(roofCount * share);
    },
    free: () => { material.dispose(); pieces.dispose(); roof.dispose(); },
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
