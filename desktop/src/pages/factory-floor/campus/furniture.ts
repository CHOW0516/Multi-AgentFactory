// Everything else that can be placed on the floor in "Edit floor", plus the forklift and the truck.
import { CanvasTexture, Group, Mesh, MeshBasicMaterial, PlaneGeometry } from "three";
import type { LayoutDecor } from "../../../api/types";
import { bench, carton } from "./machines";
import { box, cylinder, joined, slab, type Paints } from "./parts";

const LINE_HEIGHT = 0.5;

export function decorModel({ kind, width: columns, height: rows }: LayoutDecor, paints: Paints): Group {
  const { enamel, steel, rubber, blue, glass, yellow } = paints;
  const [width, depth] = [columns * 10, rows * 10];
  const model = new Group();
  const chair = (x: number, y: number) => {
    box(model, [x, y, 22], [28, 26, 5], blue, 0.04);
    box(model, [x, y + 24, 27], [28, 4, 26], blue, 0.03);
    box(model, [x + 10, y + 10, 3], [7, 7, 20], steel);
  };
  const computer = (x: number, y: number, height: number) => {
    box(model, [x, y, height + 6], [38, 3, 26], rubber);
    box(model, [x + 2, y + 3, height + 8], [34, 0.6, 22], paints.monitor);
    box(model, [x + 15, y - 2, height], [8, 6, 7], steel);
    box(model, [x + 4, y + 14, height], [30, 10, 1.6], rubber);
  };
  const outline = () => {
    for (const y of [0, depth - 3]) box(model, [0, y, LINE_HEIGHT], [width, 3, 0.2], yellow);
    for (const x of [0, width - 3]) box(model, [x, 0, LINE_HEIGHT], [3, depth, 0.2], yellow);
  };
  switch (kind) {
    case "rack":
      for (const x of [0, 89]) for (const y of [0, 29]) box(model, [x, y, 0], [5, 5, 108], paints.rack);
      [8, 40, 72].forEach((height, row) => {
        box(model, [3, 1, height], [88, 32, 4], paints.rack);
        [9, 36, 63].forEach((x, column) => carton(model, paints, [x, 5, height + 4], [21, 25, 14 + ((row + column) % 3) * 4]));
      });
      break;
    case "pallet":
      for (const y of [2, 17, 32]) box(model, [0, y, 0], [88, 6, 5], paints.carton);
      box(model, [0, 0, 5], [88, 40, 3], paints.carton);
      carton(model, paints, [3, 2, 8], [38, 35, 24]);
      carton(model, paints, [44, 4, 8], [35, 30, 18]);
      break;
    case "office": {
      box(model, [0, 0, 0], [116, 122, 1], paints.aisle);
      box(model, [0, 0, 3], [116, 3, 62], glass);
      box(model, [113, 3, 3], [3, 60, 40], glass);
      for (const [x, y] of [[0, 0], [113, 0], [113, 62]]) box(model, [x, y, 1], [3, 3, 64], enamel);
      const desk = new Group();
      bench(desk, paints, 80, 42, 34, enamel);
      desk.position.set(0.14, 0.01, 0.3);
      model.add(desk);
      computer(36, 38, 41);
      chair(50, 84);
      break;
    }
    case "table": bench(model, paints, 89, 45, 34, enamel); break;
    case "chair": chair(1, 1); break;
    case "computer": computer(1, 4, 0); break;
    case "wall": box(model, [0, 0, 0], [width, depth, 60], paints.wall); break;
    case "loading_wing":
      slab(model, [0, 0, 0.02], [width / 100, depth / 100, 1.45], 0.2, paints.wall, 0.06);
      slab(model, [0.15, 0.15, 1.45], [width / 100 - 0.3, depth / 100 - 0.3, 0.06], 0.16, paints.roof, 0.015);
      for (const share of [0.13, 0.43, 0.73]) slab(model, [width / 100 * share, 0.4, 1.5], [0.7, 0.6, 0.14], 0.12, paints.wall, 0.03);
      break;
    case "dispatch": for (const x of [12, 55, 105]) cylinder(model, [x, 12, 15], 3.4, 30, blue); break;
    case "curb": box(model, [0, 0, 0], [width, depth, 5], paints.wall); break;
    case "road": box(model, [0, 0, 0.1], [width, depth, 0.2], paints.road); break;
    case "road_mark": box(model, [0, 0, 0.3], [width, depth, 0.2], enamel); break;
    case "zone": outline(); break;
    case "aisle": box(model, [0, 0, 0.2], [width, depth, 0.2], paints.aisle); outline(); break;
    case "crossing": for (let x = 4; x + 7 <= width; x += 14) box(model, [x, 2, LINE_HEIGHT], [7, depth - 4, 0.3], enamel); break;
  }
  return joined(model);
}

/** Vehicles carry a painted shadow, so the real shadows stay as they are while they drive. */
function vehicleShadow(width: number, depth: number): Mesh {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const pen = canvas.getContext("2d");
  if (pen) {
    pen.filter = "blur(9px)";
    pen.fillStyle = "rgba(20, 34, 66, 0.45)";
    pen.fillRect(26, 26, 76, 76);
  }
  const shadow = new Mesh(new PlaneGeometry(width * 1.55, depth * 1.7),
    new MeshBasicMaterial({ map: new CanvasTexture(canvas), transparent: true, depthWrite: false }));
  shadow.rotation.x = -Math.PI / 2;
  return shadow;
}

/** Built around its middle, so it can turn on the spot. */
function vehicle(parts: Group, length: number, width: number, shadowHeight: number): Group {
  parts.position.set(-length / 200, 0, -width / 200);
  const body = joined(parts);
  body.traverse((part) => { part.castShadow = false; });
  const whole = new Group();
  const shadow = vehicleShadow(length / 100, width / 100);
  shadow.position.y = shadowHeight;
  whole.add(body, shadow);
  return whole;
}

export function truckModel(paints: Paints): Group {
  const { enamel, blue, rubber, steel, window } = paints;
  const parts = new Group();
  box(parts, [0, 0, 14], [150, 44, 54], enamel, 0.03);
  box(parts, [0, 43.6, 34], [150, 0.8, 10], blue);
  box(parts, [153, 2, 10], [40, 40, 44], blue, 0.07);
  box(parts, [175, 4, 32], [18.6, 36, 17], window, 0.04);
  box(parts, [0, 4, 8], [190, 36, 7], rubber);
  for (const x of [18, 40, 128, 174]) for (const y of [3, 41]) {
    cylinder(parts, [x, y, 9], 9, 7, rubber, "z");
    cylinder(parts, [x, y + (y > 20 ? 3.6 : -3.6), 9], 4.4, 1, steel, "z");
  }
  return vehicle(parts, 193, 44, 0.004);
}

export function forkliftModel(paints: Paints): Group {
  const { yellow, rubber, steel } = paints;
  const parts = new Group();
  box(parts, [0, 0, 7], [44, 26, 16], yellow, 0.05);
  box(parts, [0, 2, 23], [14, 22, 8], yellow, 0.03);
  box(parts, [16, 4, 23], [13, 18, 5], rubber);
  for (const x of [8, 34]) for (const y of [2, 22]) box(parts, [x, y, 23], [2, 2, 32], rubber);
  box(parts, [6, 0, 54], [34, 26, 2], rubber);
  for (const y of [3, 20]) box(parts, [46, y, 3], [3, 3, 58], steel);
  for (const y of [5, 18]) box(parts, [49, y, 5], [26, 3, 1.6], steel);
  carton(parts, paints, [51, 3, 7], [24, 20, 17]);
  for (const x of [9, 35]) for (const y of [1, 25]) cylinder(parts, [x, y, 6], 6, 5, rubber, "z");
  return vehicle(parts, 75, 26, 0.012);
}
