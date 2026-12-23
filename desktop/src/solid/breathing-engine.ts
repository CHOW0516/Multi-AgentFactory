// The factory as one engine: a glass cylinder for each machine. The piston of a running machine rises and falls slowly, like breathing.
import { Color, CylinderGeometry, Group, Mesh, MeshBasicMaterial, TorusGeometry } from "three";
import type { MachineStatus } from "../api/types";
import { statusLights } from "../pages/factory-floor/campus/machines";
import { block, face, glass, glow, paint, printed, rod } from "./shapes";
import type { SolidItem } from "./turntable";

export interface EngineCylinder { code: string; status: MachineStatus; label: string }

const SPACING = 1.12;
const BREATH_SECONDS = 4.6; // one breath in and out
const [BLOCK_TOP, GLASS_HEIGHT] = [1.02, 1.62];
const [PISTON_LOW, PISTON_HIGH] = [BLOCK_TOP + 0.3, BLOCK_TOP + 1.3];

export function breathingEngine(cylinders: EngineCylinder[]): SolidItem {
  const engine = new Group();
  const [enamel, steel, dark, blue, clear] = [paint("#f3f5f8"), paint("#b4bfcd", 0.35, 0.3), paint("#2c3543", 0.6), paint("#1d4ed8", 0.4), glass("#bcd6f7", 0.2)];
  const width = cylinders.length * SPACING + 0.5;

  // The engine itself
  block(engine, [width - 0.3, 0.14, 1.5], [0, 0.07, 0], dark, 0.05);
  block(engine, [width, 0.8, 1.64], [0, 0.52, 0], enamel, 0.16);
  block(engine, [width - 0.5, 0.07, 1.68], [0, 0.24, 0], blue, 0.03);
  block(engine, [width - 0.12, 0.12, 1.4], [0, 0.97, 0], steel, 0.05);
  rod(engine, 0.11, width - 0.5, [0, BLOCK_TOP + GLASS_HEIGHT - 0.1, -0.74], blue, "x");

  const pistons = cylinders.map(({ code, status, label: statusText }, index) => {
    const [color, running] = [statusLights[status], status === "running"];
    const across = (index - (cylinders.length - 1) / 2) * SPACING;
    rod(engine, 0.48, 0.12, [across, BLOCK_TOP + 0.06, 0], enamel);
    rod(engine, 0.45, 0.1, [across, BLOCK_TOP + GLASS_HEIGHT + 0.03, 0], enamel);
    rod(engine, 0.2, 0.12, [across, BLOCK_TOP + GLASS_HEIGHT + 0.12, 0], steel);
    rod(engine, 0.055, 0.7, [across, BLOCK_TOP + GLASS_HEIGHT - 0.1, -0.42], blue, "z");
    const sleeve = new Mesh(new CylinderGeometry(0.42, 0.42, GLASS_HEIGHT, 40, 1, true), clear);
    sleeve.position.set(across, BLOCK_TOP + GLASS_HEIGHT / 2, 0);
    engine.add(sleeve);

    // The light under the piston grows as it rises, like a lung that fills
    const light = glow(color, 0.5);
    light.transparent = true;
    const breath = new Mesh(new CylinderGeometry(0.33, 0.33, 1, 36), light);
    breath.position.x = across;
    const piston = new Group();
    piston.position.x = across;
    rod(piston, 0.37, 0.24, [0, 0.12, 0], enamel);
    const ring = new Mesh(new TorusGeometry(0.372, 0.022, 10, 44), glow(color, 0.8));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.12;
    piston.add(ring);
    // Moving parts leave no shadow, so the shadows need not be drawn again for every picture.
    piston.traverse((part) => { part.castShadow = false; });
    engine.add(breath, piston);

    const label = printed(320, 150, (pen) => {
      const font = getComputedStyle(document.body).fontFamily;
      pen.textAlign = "center";
      pen.fillStyle = "#0f172a";
      pen.font = `700 56px ${font}`;
      pen.fillText(code, 160, 62, 310);
      pen.fillStyle = `#${new Color(color).multiplyScalar(0.7).getHexString()}`;
      pen.font = `600 46px ${font}`;
      pen.fillText(statusText, 160, 124, 310);
    });
    face(engine, 1.04, 0.49, [across, 0.6, 0.826], new MeshBasicMaterial({ transparent: true, map: label }));
    return { piston, breath, light, running, phase: index * 0.75 };
  });

  // The flywheel turns while any machine runs
  const flywheel = new Group();
  flywheel.position.set(width / 2 + 0.72, 0.84, 0.5);
  const wheelRim = new Mesh(new TorusGeometry(0.62, 0.11, 18, 60), blue);
  flywheel.add(wheelRim);
  rod(flywheel, 0.17, 0.26, [0, 0, 0], steel, "z");
  for (let spoke = 0; spoke < 5; spoke++) {
    const arm = new Group();
    block(arm, [0.08, 0.5, 0.1], [0, 0.34, 0], enamel, 0.03);
    arm.rotation.z = (spoke * Math.PI * 2) / 5;
    flywheel.add(arm);
  }
  flywheel.traverse((part) => { part.castShadow = false; });
  block(engine, [0.9, 0.3, 0.36], [width / 2 + 0.4, 0.84, 0.18], steel, 0.08);
  engine.add(flywheel);

  const running = cylinders.filter((cylinder) => cylinder.status === "running").length;
  function move(seconds: number) {
    for (const cylinder of pistons) {
      const full = cylinder.running ? (1 - Math.cos((seconds * Math.PI * 2) / BREATH_SECONDS - cylinder.phase)) / 2 : 0;
      const height = PISTON_LOW + (PISTON_HIGH - PISTON_LOW) * full;
      cylinder.piston.position.y = height;
      cylinder.breath.scale.y = height - BLOCK_TOP - 0.12;
      cylinder.breath.position.y = (height + BLOCK_TOP + 0.12) / 2;
      cylinder.light.emissiveIntensity = cylinder.running ? 0.12 + full * 0.34 : 0.12;
      cylinder.light.opacity = cylinder.running ? 0.5 + full * 0.35 : 0.6;
    }
    if (running) flywheel.rotation.z = -seconds * (0.5 + running / cylinders.length);
  }
  move(0);
  engine.position.x = -0.36; // the flywheel sticks out on the right, so this keeps the whole in the middle
  return { object: engine, middle: 1.42, ground: [width + 1.2, 1.9], distance: Math.max(0.7, width / 12.2), aside: 1.5, closer: 1, move: running ? move : undefined };
}
