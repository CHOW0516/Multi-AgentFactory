// Paints and building blocks for the factory campus. One unit is 100 floor units: x stays x, floor y becomes z, y is up.
import {
  BoxGeometry, BufferGeometry, CylinderGeometry, ExtrudeGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, Shape,
  type Material, type Object3D,
} from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { glass, paint, type Point } from "../../../solid/shapes";

// Glossy paint costs twice as much to draw, so only small things people look at closely get it.
const satin = (color: string, roughness = 0.5, metalness = 0) => new MeshStandardMaterial({ color, roughness, metalness });
const matte = (color: string, roughness = 0.8) => new MeshStandardMaterial({ color, roughness });

export function createPaints() {
  return {
    // Machines and furniture
    enamel: paint("#f1f4f8", 0.38), steel: satin("#aab6c7", 0.4, 0.25), rubber: satin("#2c3543", 0.6), blue: paint("#2156d9", 0.35),
    carton: matte("#cf9f6b"), tape: matte("#e6c79c"), glass: glass("#8fc0f0", 0.28), window: paint("#17263d", 0.15),
    yellow: matte("#e5ac2f"), red: satin("#d23a3a"), lampOff: matte("#cbd3de", 0.3), monitor: new MeshBasicMaterial({ color: "#3b9be0" }),
    rack: satin("#f0b75a", 0.55),
    // Buildings
    wall: satin("#f3f5f8", 0.5), roof: satin("#eceff4", 0.62), windows: satin("#5fb0dc", 0.22, 0.05), paleWindows: satin("#9ed3ec", 0.25),
    band: satin("#4a9fd8", 0.3), greenBand: satin("#7cc08b", 0.35), shutter: satin("#dce6f0", 0.4), orange: satin("#ee9a5b", 0.5), mint: satin("#a6e3d3", 0.4),
    solar: satin("#2b62c4", 0.25, 0.2),
    // Ground
    ground: matte("#cfd6e0", 0.95), road: matte("#aab4c3", 0.9), lawn: matte("#79b86a", 0.9), water: matte("#8fc4e6", 0.25), parking: matte("#efd75c"),
    floor: matte("#dfe6ef", 0.5), aisle: matte("#cfe3f3", 0.7), trunk: matte("#b9936c"),
    lowLeaf: matte("#4c9b52"), middleLeaf: matte("#5cac5b"), topLeaf: matte("#7bbf6c"),
    // Their colours come from the season
    crown: matte("#58a854"), paleCrown: matte("#7cc266"), litter: matte("#f5c63c"), paleLitter: matte("#ffffff"), snow: matte("#fafcff", 0.9),
  };
}

export type Paints = ReturnType<typeof createPaints>;
type Place = [x: number, y: number, height: number];
type Size = [width: number, depth: number, height: number];

// Working out rounded corners is slow and many parts have the same size, so each size is worked out once.
const roundedBoxes = new Map<string, BufferGeometry>();
function roundedBox(width: number, height: number, depth: number, segments: number, radius: number): BufferGeometry {
  const key = [width, height, depth, segments, radius].join();
  let known = roundedBoxes.get(key);
  if (!known) roundedBoxes.set(key, known = new RoundedBoxGeometry(width, height, depth, segments, radius));
  return new BufferGeometry().copy(known); // clone() would run the slow constructor again
}

function add(parent: Object3D, geometry: BufferGeometry, material: Material): Mesh {
  const mesh = new Mesh(geometry, material);
  mesh.castShadow = !material.transparent;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

/** A box in floor units, placed by its corner like everything in the saved floor layout. */
export function box(parent: Object3D, [x, y, height]: Place, [width, depth, tall]: Size, material: Material, radius = 0.025): Mesh {
  const [w, h, d] = [width / 100, tall / 100, depth / 100];
  const thinnest = Math.min(w, h, d);
  const mesh = add(parent, thinnest > 0.035
    ? roundedBox(w, h, d, thinnest > 0.12 ? 2 : 1, Math.min(radius, thinnest / 2.05)) : new BoxGeometry(w, h, d), material);
  mesh.position.set(x / 100 + w / 2, height / 100 + h / 2, y / 100 + d / 2);
  return mesh;
}

/** A box in campus units, placed by its middle. Seen from far away, so its edges are simple. */
export function block(parent: Object3D, size: Point, position: Point, material: Material, radius = 0): Mesh {
  const mesh = add(parent, radius > 0.015 ? roundedBox(...size, 1, Math.min(radius, Math.min(...size) / 2.05)) : new BoxGeometry(...size), material);
  mesh.position.set(...position);
  return mesh;
}

/** A cylinder in floor units, placed by its middle. */
export function cylinder(parent: Object3D, [x, y, height]: Place, radius: number, length: number, material: Material, axis: "x" | "y" | "z" = "y"): Mesh {
  const mesh = add(parent, new CylinderGeometry(radius / 100, radius / 100, length / 100, 24), material);
  if (axis === "x") mesh.rotation.z = Math.PI / 2;
  if (axis === "z") mesh.rotation.x = Math.PI / 2;
  mesh.position.set(x / 100, height / 100, y / 100);
  return mesh;
}

/** A flat-topped block with rounded corners, in campus units. */
export function slab(parent: Object3D, [x, z, bottom]: Place, [width, depth, tall]: Size, corner: number, material: Material, bevel = 0.04): Mesh {
  const [w, d] = [width - bevel * 2, depth - bevel * 2];
  const outline = new Shape();
  outline.moveTo(corner, 0);
  outline.lineTo(w - corner, 0);
  outline.quadraticCurveTo(w, 0, w, corner);
  outline.lineTo(w, d - corner);
  outline.quadraticCurveTo(w, d, w - corner, d);
  outline.lineTo(corner, d);
  outline.quadraticCurveTo(0, d, 0, d - corner);
  outline.lineTo(0, corner);
  outline.quadraticCurveTo(0, 0, corner, 0);
  const geometry = new ExtrudeGeometry(outline, {
    depth: Math.max(0.001, tall - bevel * 2), bevelSize: bevel, bevelThickness: bevel, bevelSegments: bevel > 0.03 ? 2 : 1, curveSegments: 6,
  });
  geometry.rotateX(Math.PI / 2);
  geometry.translate(bevel, tall - bevel, bevel);
  const mesh = add(parent, geometry, material);
  mesh.position.set(x, bottom, z);
  return mesh;
}

/** Joins everything painted alike into one mesh, so a scene of a thousand blocks costs a few dozen draw calls. */
export function joined(source: Object3D): Group {
  source.updateMatrixWorld(true);
  const alike = new Map<Material, BufferGeometry[]>();
  source.traverse((part) => {
    if (!(part instanceof Mesh)) return;
    const geometry = part.geometry as BufferGeometry;
    const flat = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    flat.applyMatrix4(part.matrixWorld);
    for (const name of Object.keys(flat.attributes)) if (!["position", "normal", "uv"].includes(name)) flat.deleteAttribute(name);
    alike.set(part.material as Material, [...(alike.get(part.material as Material) ?? []), flat]);
    geometry.dispose();
  });
  const result = new Group();
  for (const [material, geometries] of alike) {
    add(result, mergeGeometries(geometries), material);
    for (const geometry of geometries) geometry.dispose();
  }
  return result;
}
