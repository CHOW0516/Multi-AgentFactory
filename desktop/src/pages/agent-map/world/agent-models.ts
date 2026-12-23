// What stands on the platforms of the Agent map: one familiar object for each agent. About 1.5 wide, standing on y = 0.
import { Group, Mesh, MeshBasicMaterial, TorusGeometry } from "three";
import type { MapNode } from "../../../figures/agent-geometry";
import { block, face, glow, paint, printed, rod } from "../../../solid/shapes";

function materials() {
  return {
    white: paint("#f3f5f8"), blue: paint("#1d4ed8", 0.38), steel: paint("#b7c2d0", 0.32, 0.35), dark: paint("#22304a", 0.5),
    carton: paint("#cf9f6b", 0.8), tape: paint("#e8c79d", 0.7), orange: paint("#ee9a5b", 0.5), green: glow("#1fc063", 0.9), amber: glow("#f5a524", 0.7),
  };
}

const picture = (width: number, height: number, draw: (pen: CanvasRenderingContext2D) => void) => new MeshBasicMaterial({ map: printed(width, height, draw) });

function paperStack(object: Group, { white, blue, steel }: ReturnType<typeof materials>) {
  const board = new Group();
  block(board, [1.02, 1.36, 0.08], [0, 0.74, 0], blue, 0.05);
  face(board, 0.88, 1.18, [0, 0.7, 0.048], picture(300, 400, (pen) => {
    pen.fillStyle = "#fff"; pen.fillRect(0, 0, 300, 400);
    pen.fillStyle = "#0f172a"; pen.fillRect(28, 40, 150, 24);
    pen.fillStyle = "#1d4ed8"; pen.fillRect(28, 84, 244, 5);
    for (let row = 0; row < 6; row++) {
      pen.fillStyle = "#9fb0c8"; pen.fillRect(28, 118 + row * 42, 78, 13);
      pen.fillStyle = "#334155"; pen.fillRect(128, 118 + row * 42, row % 2 ? 104 : 144, 13);
    }
  }));
  block(board, [0.42, 0.13, 0.12], [0, 1.4, 0.02], steel, 0.04);
  board.rotation.x = -0.16;
  object.add(board);
  block(object, [1.1, 0.1, 0.5], [0, 0.05, -0.02], white, 0.04);
}

function cartons(object: Group, { carton, tape, blue }: ReturnType<typeof materials>) {
  block(object, [1.36, 0.1, 0.92], [0, 0.05, 0], blue, 0.03);
  for (const [x, y, z, size] of [[-0.34, 0.1, 0, 0.6], [0.36, 0.1, 0.04, 0.54], [-0.12, 0.7, 0, 0.5]]) {
    block(object, [size, size, size], [x, y + size / 2, z], carton, 0.03);
    block(object, [size * 0.18, size + 0.012, size + 0.012], [x, y + size / 2, z], tape, 0.004);
  }
}

function planningBoard(object: Group, { white, steel }: ReturnType<typeof materials>) {
  for (const x of [-0.62, 0.62]) block(object, [0.07, 1.25, 0.07], [x, 0.62, -0.06], steel, 0.02);
  block(object, [1.56, 1, 0.09], [0, 0.86, 0], white, 0.05);
  face(object, 1.42, 0.86, [0, 0.86, 0.05], picture(420, 254, (pen) => {
    pen.fillStyle = "#fff"; pen.fillRect(0, 0, 420, 254);
    pen.fillStyle = "#1d4ed8"; pen.fillRect(0, 0, 420, 42);
    pen.fillStyle = "#dbe4f0"; for (let day = 1; day < 7; day++) pen.fillRect(day * 60, 42, 2, 212);
    for (const [x, y, length, color] of [[16, 62, 150, "#3b82f6"], [96, 104, 190, "#1fc063"], [190, 146, 130, "#f5a524"], [250, 190, 152, "#3b82f6"]] as const) {
      pen.fillStyle = color; pen.beginPath(); pen.roundRect(x, y, length, 28, 9); pen.fill();
    }
  }));
}

function controlBox(object: Group, { white, dark, steel, green, amber, blue }: ReturnType<typeof materials>) {
  block(object, [1.02, 1.36, 0.6], [0, 0.72, 0], white, 0.07);
  block(object, [1.06, 0.1, 0.64], [0, 0.07, 0], dark, 0.03);
  block(object, [0.76, 0.34, 0.03], [0, 1.1, 0.305], dark, 0.015);
  [green, green, amber].forEach((lamp, index) => rod(object, 0.05, 0.04, [-0.22 + index * 0.22, 1.1, 0.325], lamp, "z", 20));
  for (const height of [0.72, 0.5, 0.28]) {
    block(object, [0.76, 0.13, 0.03], [0, height, 0.305], steel, 0.015);
    block(object, [0.12, 0.07, 0.05], [0.28, height, 0.315], blue, 0.015);
  }
}

function screens(object: Group, { white, dark, steel }: ReturnType<typeof materials>) {
  block(object, [0.66, 0.06, 0.42], [0, 0.03, 0], steel, 0.03);
  block(object, [0.12, 0.44, 0.1], [0, 0.26, -0.05], steel, 0.03);
  block(object, [1.62, 1.02, 0.1], [0, 0.98, 0], white, 0.05);
  block(object, [1.5, 0.9, 0.02], [0, 0.98, 0.05], dark, 0.01);
  face(object, 1.46, 0.86, [0, 0.98, 0.062], picture(440, 260, (pen) => {
    pen.fillStyle = "#0c1d38"; pen.fillRect(0, 0, 440, 260);
    pen.strokeStyle = "#1e3a66"; for (let line = 52; line < 260; line += 52) { pen.beginPath(); pen.moveTo(0, line); pen.lineTo(440, line); pen.stroke(); }
    pen.lineWidth = 9; pen.lineJoin = "round"; pen.strokeStyle = "#34d399";
    pen.beginPath(); pen.moveTo(16, 160);
    for (const [x, y] of [[90, 160], [120, 100], [156, 214], [196, 60], [232, 160], [300, 160], [328, 120], [356, 160], [424, 160]]) pen.lineTo(x, y);
    pen.stroke();
  }));
}

function toolbox(object: Group, { blue, steel, white, dark }: ReturnType<typeof materials>) {
  block(object, [1.36, 0.56, 0.66], [0, 0.3, 0], blue, 0.06);
  block(object, [1.4, 0.1, 0.7], [0, 0.6, 0], white, 0.03);
  for (const x of [-0.36, 0.36]) {
    block(object, [0.07, 0.26, 0.07], [x, 0.76, 0], dark, 0.02);
    block(object, [0.16, 0.14, 0.04], [x, 0.52, 0.34], steel, 0.02);
  }
  block(object, [0.8, 0.08, 0.1], [0, 0.9, 0], dark, 0.03);
  const wrench = new Group();
  block(wrench, [0.13, 0.86, 0.07], [0, 0, 0], steel, 0.03);
  const jaw = new Mesh(new TorusGeometry(0.17, 0.065, 12, 30, Math.PI * 1.5), steel);
  jaw.position.y = 0.55;
  jaw.rotation.z = -Math.PI * 1.25 + Math.PI;
  wrench.add(jaw);
  wrench.position.set(0.5, 0.5, 0.42);
  wrench.rotation.set(-0.14, 0, -0.32);
  object.add(wrench);
}

function dataDrum(object: Group, { white, blue }: ReturnType<typeof materials>) {
  for (const level of [0, 1, 2]) {
    rod(object, 0.52, 0.3, [0, 0.17 + level * 0.38, 0], white);
    if (level < 2) rod(object, 0.47, 0.08, [0, 0.36 + level * 0.38, 0], blue);
  }
}

function smallLine(object: Group, { white, dark, steel, orange, blue }: ReturnType<typeof materials>) {
  for (const x of [-0.6, 0.6]) block(object, [0.09, 0.36, 0.42], [x, 0.18, 0], steel, 0.02);
  block(object, [1.62, 0.13, 0.5], [0, 0.42, 0], white, 0.05);
  block(object, [1.54, 0.03, 0.38], [0, 0.49, 0], dark, 0.012);
  for (const x of [-0.5, 0, 0.5]) block(object, [0.26, 0.26, 0.26], [x, 0.635, 0], x ? orange : blue, 0.04);
}

const builders: Record<Exclude<MapNode, "orchestrator">, (object: Group, paints: ReturnType<typeof materials>) => void> = {
  order: paperStack, material: cartons, planning: planningBoard, plc: controlBox, monitoring: screens, maintenance: toolbox, simulator: dataDrum, line_simulator: smallLine,
};

export function agentModel(name: Exclude<MapNode, "orchestrator">): Group {
  const object = new Group();
  builders[name](object, materials());
  return object;
}
