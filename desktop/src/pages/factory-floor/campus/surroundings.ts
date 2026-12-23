// The site around the hall: roads, neighbours, trees, solar panels and wind turbines. It is scenery and shows no data.
import { Group, LatheGeometry, Mesh, PlaneGeometry, Vector2, type Material } from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { rod } from "../../../solid/shapes";
import type { HallSize } from "./hall";
import { block, joined, slab, type Paints } from "./parts";

export interface Surroundings {
  object: Group;
  /** Turbine heads, turned around z to make them spin. */
  rotors: Group[];
  /** Middle of the road along the front, where the truck drives. */
  frontRoad: number;
}

export function buildSurroundings(hall: HallSize, paints: Paints): Surroundings {
  // Drawn around a hall of 0..10 by 0..7 and pushed outwards when the real one is larger.
  const [west, east, north, south] = [Math.min(0, hall.left), Math.max(0, hall.right - 10), Math.min(0, hall.back), Math.max(0, hall.front - 7)];
  const across = (x: number) => (x > 10.5 ? x + east : x < -0.5 ? x + west : x);
  const along = (z: number) => (z > 7.4 ? z + south : z < -0.5 ? z + north : z);

  const site = new Group();
  const rotors: Group[] = [];
  const put = (x: number, z: number, bottom: number, size: [number, number, number], corner: number, material: Material, bevel = 0.04) =>
    slab(site, [x, z, bottom], size, corner, material, bevel);

  function lowHall(x: number, z: number, width: number, depth: number, height: number, band: Material = paints.band) {
    put(x - 0.35, z - 0.35, -0.02, [width + 0.7, depth + 0.7, 0.1], 0.5, paints.wall, 0.03);
    put(x, z, 0, [width, depth, height], 0.28, paints.wall, 0.07);
    put(x - 0.012, z - 0.012, height * 0.42, [width + 0.024, depth + 0.024, height * 0.26], 0.3, band, 0.02);
    put(x + 0.1, z + 0.1, height - 0.02, [width - 0.2, depth - 0.2, 0.1], 0.24, paints.wall, 0.03);
    put(x + 0.22, z + 0.22, height + 0.055, [width - 0.44, depth - 0.44, 0.04], 0.2, paints.roof, 0.01);
  }
  function tower(x: number, z: number, width: number, depth: number, floors: number) {
    const storey = 0.72;
    put(x - 0.3, z - 0.3, 0, [width + 0.6, depth + 0.6, 0.1], 0.4, paints.wall, 0.03);
    for (let floor = 0; floor < floors; floor++) {
      put(x + 0.05, z + 0.05, 0.1 + floor * storey, [width - 0.1, depth - 0.1, 0.7], 0.26, floor % 3 === 2 ? paints.paleWindows : paints.windows, 0.03);
    }
    const top = 0.1 + floors * storey;
    put(x, z, top, [width, depth, 0.42], 0.3, paints.wall, 0.06);
    put(x + 0.2, z + 0.2, top + 0.42, [width - 0.4, depth - 0.4, 0.04], 0.2, paints.roof, 0.01);
    put(x, z, Math.floor(floors / 2) * storey, [width, depth, 0.26], 0.3, paints.wall, 0.05);
  }
  function pine(x: number, z: number, size: number) {
    rod(site, 0.07 * size, 0.5 * size, [x, 0.05 + 0.2 * size, z], paints.trunk, "y", 12);
    const layers: [number, number, number, Material][] = [
      [0.52, 0.8, 0.7, paints.lowLeaf], [0.42, 0.72, 1.12, paints.middleLeaf], [0.3, 0.7, 1.52, paints.topLeaf],
    ];
    for (const [radius, height, middle, leaf] of layers) {
      const profile = [[0, -height / 2], [radius * 0.8, -height / 2], [radius, -height / 2 + 0.09], [radius * 0.55, -height * 0.05], [0.05, height / 2], [0, height / 2]];
      const cone = new Mesh(new LatheGeometry(profile.map(([out, up]) => new Vector2(out * size, up * size)), 20), leaf);
      cone.position.set(x, 0.05 + middle * size, z);
      cone.castShadow = cone.receiveShadow = true;
      site.add(cone);
    }
  }
  function turbine(x: number, z: number, height: number) {
    put(x - 0.4, z - 0.4, 0, [0.8, 0.8, 0.12], 0.38, paints.wall, 0.02);
    rod(site, 0.09, height, [x, height / 2, z], paints.wall, "y", 16);
    const wings = new Group();
    rod(wings, 0.13, 0.3, [0, 0, 0], paints.wall, "z", 20);
    for (let wing = 0; wing < 3; wing++) {
      const arm = new Group();
      arm.rotation.z = (wing * Math.PI * 2) / 3;
      const blade = new Mesh(new RoundedBoxGeometry(0.13, 1.35, 0.035, 1, 0.017), paints.wall);
      blade.position.y = 0.74;
      arm.add(blade);
      wings.add(arm);
    }
    const rotor = joined(wings);
    rotor.traverse((part) => { part.castShadow = false; });
    const head = new Group();
    head.position.set(x, height, z);
    head.rotation.y = 0.55;
    rotor.position.z = 0.16;
    head.add(rotor);
    rotors.push(rotor);
    return head;
  }

  // Ground and roads
  const ground = new Mesh(new PlaneGeometry(200, 200), paints.ground);
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.03;
  ground.receiveShadow = true;
  const frontRoad = along(9);
  const sideRoad = across(12.35);
  put(-60, frontRoad - 0.85, -0.06, [130, 1.7, 0.08], 0.1, paints.road, 0.01);
  put(sideRoad - 0.75, -60, -0.058, [1.5, 130, 0.08], 0.1, paints.road, 0.01);
  for (let mark = -20; mark < 28; mark++) {
    if (Math.abs(mark * 1.2 - sideRoad) > 1.5) block(site, [0.55, 0.012, 0.05], [mark * 1.2, 0.03, frontRoad], paints.wall, 0.004);
    if (Math.abs(mark * 1.2 - frontRoad) > 1.5) block(site, [0.05, 0.012, 0.55], [sideRoad, 0.03, mark * 1.2], paints.wall, 0.004);
  }

  // Across the front road
  const front = along(11);
  lowHall(-9.5, front, 12.5, 4.6, 1.9);
  put(-0.6, front + 1, 2, [2.5, 2.5, 0.05], 0.5, paints.rack, 0.015);
  put(0.15, front + 2.15, 2.05, [1, 0.2, 0.04], 0.09, paints.wall, 0.01);
  put(-5.8, front + 1.1, 1.98, [3.6, 2.3, 0.07], 0.4, paints.wall, 0.02);
  for (const x of [-5.2, -3.6]) put(x, front + 1.8, 2.04, [0.8, 0.8, 0.12], 0.2, paints.wall, 0.03);
  lowHall(5, front, 6 + Math.min(east, 1), 4.4, 1.7, paints.greenBand);
  roofUnits(site, 7.5, front + 0.5, 1.82, paints);
  put(5.6, front + 2.1, 1.8, [2.6, 1.6, 0.06], 0.35, paints.wall, 0.02);
  lowHall(across(14), front - 0.2, 6, 5, 2.2);

  // Behind the hall and to its sides
  tower(1.2, along(-8.2), 3.6, 3.2, 6);
  tower(4.7, along(-6.8), 2.6, 2, 2);
  roofUnits(site, 5, along(-6.5), 1.98, paints);
  tower(across(-5.6), along(-9), 4.6, 3.6, 3);
  lowHall(across(14), 1.8, 5, 5.6, 2);
  roofUnits(site, across(15.4), 2.8, 2.12, paints);
  tower(across(14.4), along(-5), 3.6, 3.8, 5);
  lowHall(across(-12.5), -3.5, 5.6, 9, 2);
  put(across(-11.5), -2, 2.1, [3, 2.6, 0.07], 0.4, paints.wall, 0.02);
  put(8.2, along(-8.6), -0.05, [2.9, 4.2, 0.08], 0.4, paints.parking, 0.01);
  for (const z of [along(-8.1), along(-6.4)]) {
    put(8.6, z, 0, [2, 1.2, 0.9], 0.12, paints.wall, 0.05);
    put(9.2, z + 0.35, 0.9, [0.7, 0.5, 0.06], 0.2, paints.mint, 0.015);
  }
  for (const column of [0, 1, 2]) for (const row of [0, 1]) solarPanel(site, across(14.8) + column * 1.75, along(-9.5) + row * 1.7, paints);

  // Green
  const garden = across(-5.6);
  put(garden, -3.6, -0.04, [3.4, 7.4, 0.08], 0.5, paints.lawn, 0.01);
  for (const [x, z, size] of [[0.7, -2.7, 1.25], [2, -1.6, 1.1], [0.9, -0.3, 1.3], [2.1, 1.1, 1.05], [1, 2.5, 1.2], [1, 6, 1.05], [2.4, 5.8, 0.85]]) pine(garden + x, z, size);
  put(garden, 4.9, -0.04, [3.4, 2.5, 0.08], 0.5, paints.lawn, 0.01);
  const hedge = along(-4.3);
  put(0.2, hedge, -0.04, [7, 1, 0.08], 0.4, paints.lawn, 0.01);
  for (let tree = 0; tree < 5; tree++) pine(1 + tree * 1.4, hedge + 0.5, 0.62);

  const heads = [turbine(across(13.6), along(9.9) + 0.2, 3.4), turbine(across(-7), along(9.95), 3.2), turbine(9.7, along(-10.5), 4.2)];
  const object = joined(site);
  object.add(ground, ...heads);
  return { object, rotors, frontRoad };
}

export function roofUnits(parent: Group, x: number, z: number, bottom: number, paints: Paints) {
  slab(parent, [x, z, bottom], [1.7, 1.1, 0.16], 0.22, paints.wall);
  slab(parent, [x + 0.25, z + 0.2, bottom + 0.16], [1.1, 0.7, 0.08], 0.14, paints.roof, 0.02);
  slab(parent, [x + 0.4, z + 0.35, bottom + 0.22], [0.3, 0.3, 0.2], 0.05, paints.orange, 0.02);
  slab(parent, [x + 0.8, z + 0.4, bottom + 0.22], [0.3, 0.3, 0.2], 0.05, paints.mint, 0.02);
}

function solarPanel(parent: Group, x: number, z: number, paints: Paints) {
  const stand = new Group();
  stand.position.set(x, 0, z);
  rod(stand, 0.3, 0.06, [0, 0.03, 0], paints.wall, "y", 24);
  rod(stand, 0.05, 0.7, [0, 0.35, 0], paints.wall, "y", 12);
  const panel = new Group();
  panel.position.y = 0.72;
  panel.rotation.x = 0.5;
  block(panel, [1.6, 0.05, 1.1], [0, 0, 0], paints.wall, 0.02);
  for (let column = 0; column < 4; column++) for (let row = 0; row < 2; row++) {
    block(panel, [0.36, 0.02, 0.5], [-0.58 + column * 0.387, 0.032, -0.26 + row * 0.52], paints.solar, 0.008);
  }
  stand.add(panel);
  parent.add(stand);
}
