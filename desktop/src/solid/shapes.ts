// Shared building blocks for the 3D pictures: materials, rounded blocks, rods and printed faces. Heights are along y.
import {
  CanvasTexture, CylinderGeometry, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, PlaneGeometry, SRGBColorSpace,
  type BufferGeometry, type Material, type Object3D, type Texture,
} from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

export type Point = [number, number, number];

export function paint(color: string, roughness = 0.42, metalness = 0): MeshPhysicalMaterial {
  return new MeshPhysicalMaterial({ color, roughness, metalness, clearcoat: metalness ? 0 : 0.35, clearcoatRoughness: 0.35 });
}

export function glow(color: string, strength: number): MeshStandardMaterial {
  return new MeshStandardMaterial({ color, emissive: color, emissiveIntensity: strength });
}

export function glass(color: string, opacity: number): MeshPhysicalMaterial {
  return new MeshPhysicalMaterial({ color, roughness: 0.06, transparent: true, opacity, clearcoat: 1 });
}

function add(parent: Object3D, geometry: BufferGeometry, position: Point, material: Material): Mesh {
  const mesh = new Mesh(geometry, material);
  mesh.position.set(...position);
  mesh.castShadow = mesh.receiveShadow = !material.transparent;
  parent.add(mesh);
  return mesh;
}

export function block(parent: Object3D, size: Point, position: Point, material: Material, radius = 0.04): Mesh {
  return add(parent, new RoundedBoxGeometry(...size, 4, Math.min(radius, Math.min(...size) / 2.01)), position, material);
}

export function rod(parent: Object3D, radius: number, length: number, position: Point, material: Material,
  axis: "x" | "y" | "z" = "y", sides = 40): Mesh {
  const mesh = add(parent, new CylinderGeometry(radius, radius, length, sides), position, material);
  if (axis === "x") mesh.rotation.z = Math.PI / 2;
  if (axis === "z") mesh.rotation.x = Math.PI / 2;
  return mesh;
}

export function printed(width: number, height: number, draw: (pen: CanvasRenderingContext2D) => void): Texture {
  const sheet = document.createElement("canvas");
  sheet.width = width;
  sheet.height = height;
  const pen = sheet.getContext("2d");
  if (pen) draw(pen);
  const texture = new CanvasTexture(sheet);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

export function face(parent: Object3D, width: number, height: number, position: Point, material: Material): Mesh {
  const mesh = new Mesh(new PlaneGeometry(width, height), material);
  mesh.position.set(...position);
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

/** Frees the graphics memory of an object that is no longer shown. */
export function discard(object: Object3D) {
  object.traverse((part) => {
    if (!(part instanceof Mesh)) return;
    (part.geometry as BufferGeometry).dispose();
    for (const material of [part.material].flat() as (Material & { map?: Texture | null })[]) {
      material.map?.dispose();
      material.dispose();
    }
  });
}
