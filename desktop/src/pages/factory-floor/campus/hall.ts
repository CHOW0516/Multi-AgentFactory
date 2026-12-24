// The factory hall itself. Its roof and two near walls are made of small cubes that lift away to show the floor.
import { BoxGeometry, Color, Group, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Vector3 } from "three";
import type { FloorDocument, FloorCatalogItem } from "../../../api/types";
import { footprint, isMachine, type FloorItem } from "../editor-model";
import { roofUnits } from "./surroundings";
import { block, joined, slab, type Paints } from "./parts";
import type { Season } from "./season";
import { snowOnLowWalls } from "./settled";

/** Inner edges of the hall floor, in campus units. */
export interface HallSize { left: number; right: number; back: number; front: number }

const OUTDOOR = new Set(["road", "road_mark", "curb", "loading_wing", "dispatch"]);
const HEIGHT = 1.75;
export const ROOF_TOP = HEIGHT + 0.16;
const LOW_WALL = 0.42;
const CUBE = 0.26;
const NEARLY = 0.01; // rounding

/** The usual hall, made larger when machines or furniture were placed beyond it. */
export function hallSize(layout: (FloorDocument & { catalog?: FloorCatalogItem[] }) | undefined, items: FloorItem[]): HallSize {
  const size: HallSize = { left: 0, right: 10, back: 0, front: 7 };
  if (!layout) return size;
  for (const item of items) {
    if (!isMachine(item) && OUTDOOR.has(item.kind)) continue;
    const [columns, rows] = footprint(item, layout.catalog ?? []);
    const [x, z] = [layout.origin_x / 100 + item.x / 10, layout.origin_y / 100 + item.y / 10];
    const [farX, farZ] = [x + columns / 10, z + rows / 10];
    if (x < size.left - NEARLY) size.left = x - 0.2;
    if (farX > size.right + NEARLY) size.right = farX + 0.2;
    if (z < size.back - NEARLY) size.back = z - 0.2;
    if (farZ > size.front + NEARLY) size.front = farZ + 0.2;
  }
  return size;
}

/** What is only drawn while editing when it lies outside the hall. */
export const ROADSIDE = ["road", "road_mark", "curb"];

/** Roads and kerbs of the drawn floor lie outside, where the campus already has its own. */
export function isOutside(item: { kind: string }, x: number, z: number, size: HallSize): boolean {
  return ROADSIDE.includes(item.kind) && (z >= size.front || x >= size.right || x < size.left || z < size.back);
}

export interface Hall {
  object: Group;
  /** 0 is a closed roof, 1 an open one. */
  open: (share: number) => void;
}

export function buildHall({ left, right, back, front }: HallSize, paints: Paints, season: Season): Hall {
  const [x0, x1, z0, z1] = [left - 0.2, right + 0.2, back - 0.2, front + 0.1];
  const [width, depth, middleX, middleZ] = [x1 - x0, z1 - z0, (x0 + x1) / 2, (z0 + z1) / 2];
  const object = new Group();

  const walls = new Group();
  slab(walls, [x0 - 0.55, z0 - 1.75, -0.03], [width + 1.2, depth + 2.2, 0.1], 0.5, paints.wall, 0.03);
  block(walls, [width, 0.1, depth], [middleX, 0.03, middleZ], paints.floor, 0.02);
  block(walls, [width, HEIGHT, 0.16], [middleX, HEIGHT / 2 + 0.05, z0], paints.wall, 0.05);
  block(walls, [0.16, HEIGHT, depth], [x0, HEIGHT / 2 + 0.05, middleZ], paints.wall, 0.05);
  const bays = Math.floor(width / 2);
  for (let bay = 0; bay < bays; bay++) {
    const x = x0 + (width / bays) * (bay + 0.5);
    block(walls, [1.15, 0.95, 0.05], [x, 0.6, z0 + 0.09], paints.shutter, 0.02);
    for (let slat = 0; slat < 6; slat++) block(walls, [1.05, 0.02, 0.02], [x, 0.25 + slat * 0.14, z0 + 0.125], paints.band, 0.004);
    block(walls, [1.2, 0.22, 0.03], [x, 1.35, z0 + 0.09], paints.windows, 0.01);
  }
  const sideWindows = Math.floor(depth / 1.7);
  for (let index = 0; index < sideWindows; index++) {
    block(walls, [0.04, 0.5, 1.1], [x0 + 0.09, 1.1, z0 + (depth / sideWindows) * (index + 0.5)], paints.paleWindows, 0.015);
  }
  block(walls, [width, LOW_WALL, 0.16], [middleX, LOW_WALL / 2 + 0.05, z1], paints.band, 0.05);
  block(walls, [0.16, LOW_WALL, depth], [x1, LOW_WALL / 2 + 0.05, middleZ], paints.band, 0.05);
  object.add(joined(walls));

  // The cubes
  type Cube = { at: Vector3; size: Vector3; blue: boolean; order: number };
  const cubes: Cube[] = [];
  const [columns, rows, wallRows] = [Math.round(width / CUBE), Math.round(depth / CUBE), 5];
  const [stepX, stepZ, stepY] = [(width + 0.16) / columns, (depth + 0.16) / rows, (HEIGHT - LOW_WALL - 0.02) / wallRows];
  const cube = (x: number, y: number, z: number, size: [number, number, number], blue = false) => {
    // The corner nearest the viewer goes first, with a little disorder.
    const order = (((x1 - x) / width) * 0.55 + ((z1 - z) / depth) * 0.4 + (HEIGHT - y) * 0.03) * 1.05 + (((cubes.length * 7919) % 97) / 97) * 0.1;
    cubes.push({ at: new Vector3(x, y, z), size: new Vector3(...size), blue, order });
  };
  const columnX = (column: number) => x0 - 0.08 + stepX * (column + 0.5);
  const rowZ = (row: number) => z0 - 0.08 + stepZ * (row + 0.5);
  for (let column = 0; column < columns; column++) for (let row = 0; row < rows; row++) cube(columnX(column), HEIGHT + 0.05, rowZ(row), [stepX, 0.14, stepZ]);
  for (let level = 0; level < wallRows; level++) {
    const y = LOW_WALL + 0.05 + stepY * (level + 0.5);
    for (let column = 0; column < columns; column++) cube(columnX(column), y, z1, [stepX, stepY, 0.16], level < 2);
    for (let row = 0; row < rows; row++) cube(x1, y, rowZ(row), [0.16, stepY, stepZ], level < 2);
  }
  const roof = new InstancedMesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ roughness: 0.5 }), cubes.length);
  roof.castShadow = roof.receiveShadow = true;
  roof.frustumCulled = false;
  cubes.forEach(({ blue }, index) => roof.setColorAt(index, new Color(blue ? "#4a9fd8" : "#f1f4f7")));
  object.add(roof);

  // While it is closed, whole walls stand in for the cubes, so no seams show.
  const closed = new Group();
  block(closed, [width + 0.18, 0.16, depth + 0.18], [middleX, HEIGHT + 0.05, middleZ], paints.wall, 0.05);
  const levels = [[LOW_WALL + 0.05 + stepY, stepY * 2, paints.band], [LOW_WALL + 0.05 + stepY * 3.5, stepY * 3, paints.wall]] as const;
  for (const [y, tall, material] of levels) {
    block(closed, [width + 0.02, tall, 0.19], [middleX, y, z1], material, 0.005);
    block(closed, [0.19, tall, depth + 0.02], [x1, y, middleZ], material, 0.005);
  }
  const shell = joined(closed);
  const fittings = new Group();
  slab(fittings, [x0 + 0.8, z0 + 1, HEIGHT + 0.11], [width * 0.54, depth * 0.57, 0.05], 0.5, paints.wall, 0.02);
  for (const column of [0, 1]) for (const row of [0, 1]) {
    slab(fittings, [x0 + 1.6 + column * 1.8, z0 + 1.8 + row * 1.6, HEIGHT + 0.15], [0.9, 0.7, 0.12], 0.2, paints.wall, 0.03);
  }
  slab(fittings, [x1 - 3, z0 + 1, HEIGHT + 0.11], [2.4, 1.9, 0.3], 0.3, paints.wall, 0.05);
  roofUnits(fittings, x1 - 2.7, z0 + 1.35, HEIGHT + 0.4, paints);
  const onRoof = joined(fittings);
  object.add(shell, onRoof);
  const wallSnow = season === "winter" ? snowOnLowWalls([x0, x1, z0, z1], LOW_WALL + 0.05, paints) : null;
  if (wallSnow) object.add(wallSnow);

  const [matrix, turn, position, scale] = [new Matrix4(), new Quaternion(), new Vector3(), new Vector3()];
  return {
    object,
    open(share) {
      shell.visible = share <= 0;
      roof.visible = share > 0 && share < 1;
      const lid = Math.max(0, 1 - share / 0.2);
      onRoof.visible = lid > 0.01;
      onRoof.scale.y = Math.max(0.01, lid);
      if (wallSnow) { // only once the wall above it is gone
        wallSnow.visible = share > 0.8;
        wallSnow.scale.y = Math.max(0.01, (share - 0.8) / 0.2);
      }
      onRoof.position.y = (HEIGHT + 0.1) * (1 - onRoof.scale.y);
      if (!roof.visible) return;
      cubes.forEach(({ at, size, order }, index) => {
        const gone = Math.min(1, Math.max(0, (share * 1.42 - order) / 0.27));
        const left = Math.max(1e-5, 1 - gone * gone);
        position.copy(at);
        position.y += gone * 0.5;
        scale.copy(size).multiplyScalar(left);
        if (gone > 0) scale.y *= 1.35;
        roof.setMatrixAt(index, matrix.compose(position, turn, scale));
      });
      roof.instanceMatrix.needsUpdate = true;
    },
  };
}
