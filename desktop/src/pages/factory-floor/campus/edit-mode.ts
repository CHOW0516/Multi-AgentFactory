// "Edit floor" inside the live factory: picking, carrying and dropping items, and what the floor shows meanwhile.
// It knows nothing about the draft. It reports cells, and shows() what the editor page made of them.
import { Color, Group, Mesh, Box3, Plane, Vector3, type Material } from "three";
import type { LayoutDecor } from "../../../api/types";
import { footprint, isMachine, type FloorItem } from "../editor-model";
import type { EditStage, FloorEditing, Thing } from "./campus-view";
import { floorGrid, floorMark, veil, type Mark } from "./edit-marks";
import { decorModel } from "./furniture";
import { createPictures } from "./item-pictures";
import { machineBody } from "./machines";
import { FLOOR, nearTurn, spring, standAt, type Pose } from "./poses";

export type Cell = [number, number];
/** A place on the screen, in pixels of the picture. */
export interface Outline { left: number; top: number; right: number; bottom: number }
export interface EditShown {
  selected: string | null;
  /** What is being placed or moved, where it would go. */
  ghost: FloorItem | null;
  fits: boolean;
  /** A new item, waiting for its place. */
  armed: FloorItem | null;
  /** The cell the arrow keys are on. */
  cursor: Cell | null;
  disabled: boolean;
  dark: boolean;
}
export interface EditReports {
  onDown: (cell: Cell, id?: string) => void;
  onMove: (cell: Cell) => void;
  onUp: (cell: Cell) => void;
  onDrop: (cell: Cell) => void;
  onCancel: () => void;
  /** Before each picture: where an item is now. Null for one that is not there. */
  onDrawing: (outlineOf: (id: string) => Outline | null) => void;
}
export interface EditMode extends FloorEditing {
  show: (shown: EditShown) => void;
  redraw: () => void;
  /** Draw a small picture of an item, now or a little later. */
  picture: (item: FloorItem, into: HTMLCanvasElement, dark: boolean) => void;
  /** An item is dragged here from the palette. False while the pointer is not over the floor. */
  carry: (event: PointerEvent, drop: boolean) => boolean;
}

const LIFT = 0.16;
const FOLLOW = 20; // how fast an item catches up with its cell
const TAP = 5; // pixels a finger may move and still press
const WALL_SAMPLE = 10; // cells of the wall that is stretched while one is drawn
const COLORS = {
  light: { accent: "#1d4ed8", danger: "#dc2626", grid: "#3f5f9c", shadow: "#14264a", veil: "#eef3fa" },
  dark: { accent: "#7db4ff", danger: "#f87171", grid: "#a9c4f2", shadow: "#01040a", veil: "#0f1828" },
};

interface Moving {
  thing: Pick<Thing, "object" | "size">;
  pose: Pose;
  goal: Pose;
  lift: number;
  speed: number;
  held: boolean;
  casting: Mesh[];
  /** The painted bay of a machine stays off the picture while the machine is up, or it would cover the footprint. */
  bay: Mesh[];
}
interface Model { object: Group; size: [number, number]; height: number }

export function createEditMode(stage: EditStage, reports: EditReports): EditMode {
  const { canvas, scene, camera, paints, renderer } = stage;
  let shown: EditShown = { selected: null, ghost: null, fits: true, armed: null, cursor: null, disabled: false, dark: false };
  let [ready, entered, left, freed] = [false, false, false, false];

  // ---- what the floor shows ----
  const onFloor = new Group();
  const marks = {
    grid: floorGrid(), hover: floorMark({ line: 1.6 }, -4), selection: floorMark({ line: 2.6, fill: 0.1 }, -4),
    cursor: floorMark({ line: 2, fill: 0.2 }, -4), footprint: floorMark({ line: 2.4, fill: 0.24 }, -3), shadow: floorMark({ fill: 1, soft: 0.1 }, -2),
  };
  const heights: Record<keyof typeof marks, number> = { grid: 0.0135, hover: 0.015, selection: 0.016, cursor: 0.016, footprint: 0.0145, shadow: 0.018 };
  for (const name of Object.keys(marks) as (keyof typeof marks)[]) {
    marks[name].position.y = FLOOR + heights[name];
    onFloor.add(marks[name]);
  }
  const haze = veil();
  let pushedBack: Group[] = [];
  let fading = false;
  /** Fades a mark in or out. True while it still changes. */
  function fade(mark: Mark, goal: number, ease: number) {
    const { strength } = mark.material.uniforms;
    strength.value += (goal - strength.value) * ease;
    if (Math.abs(goal - strength.value) < 0.01) strength.value = goal; else fading = true;
    mark.visible = strength.value > 0;
  }
  function lay(mark: Mark, { x, z, angle }: Pose, [wide, deep]: [number, number], margin = 0) {
    mark.position.x = x;
    mark.position.z = z;
    mark.rotation.y = angle;
    mark.material.uniforms.size.value.set(wide + margin, deep + margin);
  }

  // ---- models of things that are not placed yet ----
  const models = new Map<string, Model>();
  const seeThrough = new Map<Material, Material>();
  function clear(material: Material) {
    let copy = seeThrough.get(material);
    if (!copy) {
      copy = material.clone();
      copy.transparent = true;
      copy.opacity = material.opacity * 0.72;
      seeThrough.set(material, copy);
    }
    return copy;
  }
  /** Walls are stretched to their length, so drawing one does not build a new model for each cell. */
  const sample = (item: FloorItem): FloorItem => (!isMachine(item) && item.kind === "wall" ? { ...item, width: WALL_SAMPLE } : item);
  const modelKey = (item: FloorItem) => (isMachine(item) ? `machine|${item.machine_type}` : `${item.kind}|${item.width}|${item.height}`);
  function modelOf(wanted: FloorItem): Model {
    const item = sample(wanted);
    const key = modelKey(item);
    let model = models.get(key);
    if (!model) {
      const object = isMachine(item) ? machineBody(item.machine_type, paints).object : decorModel(item, paints);
      const [columns, rows] = footprint({ ...item, rotation: 0 }, stage.layout()?.catalog ?? []);
      model = { object, size: [columns / 10, rows / 10], height: new Box3().setFromObject(object).max.y };
      models.set(key, model);
    }
    return model;
  }
  const pictures = createPictures(stage);

  // ---- things on the move ----
  const moving = new Map<string, Moving>();
  let preview: (Moving & { id: string; key: string; model: Model; goalSize: [number, number] }) | null = null;
  let lifted: Moving | null = null; // the last one, for its shadow

  function startMoving(id: string, thing: Thing, from: Pose): Moving {
    const [casting, bay]: Mesh[][] = [[], []];
    thing.object.traverse((part) => {
      if (!(part instanceof Mesh)) return;
      if (part.castShadow) { part.castShadow = false; casting.push(part); }
      if (!isMachine(thing.item)) return;
      part.geometry.computeBoundingBox();
      if (part.geometry.boundingBox!.max.y < 0.02) { part.visible = false; bay.push(part); }
    });
    const entry: Moving = { thing, pose: { ...from }, goal: { ...from }, lift: 0, speed: 0, held: false, casting, bay };
    moving.set(id, entry);
    stage.refreshShadows();
    return entry;
  }
  function stopMoving(id: string, { thing, goal, casting, bay }: Moving) {
    standAt(thing, goal);
    thing.object.scale.setScalar(1);
    thing.object.updateMatrixWorld(true);
    for (const mesh of casting) mesh.castShadow = true;
    for (const mesh of bay) mesh.visible = true;
    moving.delete(id);
    stage.refreshShadows();
  }
  /** Forget what was taken off the floor while it still moved. */
  function forgetGone() {
    for (const [id, entry] of [...moving]) if (stage.things.get(id)?.object !== entry.thing.object) moving.delete(id);
  }
  const aimFor = (entry: Moving, pose: Pose) => { entry.goal = { ...pose, angle: nearTurn(pose.angle, entry.pose.angle) }; };

  function dropPreview() {
    preview?.thing.object.removeFromParent();
    preview = null;
  }
  function showPreview(item: FloorItem) {
    const pose = stage.poseOf(item);
    const key = modelKey(sample(item));
    const [columns, rows] = footprint({ ...item, rotation: 0 }, stage.layout()?.catalog ?? []);
    const size: [number, number] = [columns / 10, rows / 10];
    if (preview?.id !== item.id || preview.key !== key) {
      dropPreview();
      const model = modelOf(item);
      const object = model.object.clone();
      object.traverse((part) => { if (part instanceof Mesh) { part.material = clear(part.material as Material); part.castShadow = false; } });
      scene.add(object);
      preview = { id: item.id, key, model, thing: { object, size: [...size] }, goalSize: size, pose: { ...pose }, goal: pose, lift: LIFT * 0.4, speed: 0, held: true, casting: [], bay: [] };
    }
    aimFor(preview, pose);
    preview.goalSize = size;
    // From the other end of the floor it would fly in, and a wall that changes direction would swing around.
    const far = Math.hypot(pose.x - preview.pose.x, pose.z - preview.pose.z) > 2.5;
    if (far || (!isMachine(item) && item.kind === "wall" && preview.goal.angle !== preview.pose.angle)) {
      preview.pose = { ...preview.goal };
      preview.thing.size = [...size];
    }
  }

  function move(entry: Moving, passed: number, reduced: boolean): boolean {
    const { pose, goal } = entry;
    const ease = reduced ? 1 : 1 - Math.exp(-passed * FOLLOW);
    for (const key of ["x", "z", "angle"] as const) pose[key] += (goal[key] - pose[key]) * ease;
    const height = entry.held ? LIFT : 0;
    [entry.lift, entry.speed] = reduced ? [height, 0] : spring(entry.lift, entry.speed, height, passed);
    standAt(entry.thing, pose, FLOOR + Math.max(0, entry.lift));
    entry.thing.object.scale.y = 1 + Math.min(0, entry.lift) * 1.6; // it gives a little when it lands
    return Math.abs(goal.x - pose.x) + Math.abs(goal.z - pose.z) + Math.abs(goal.angle - pose.angle) > 0.002
      || Math.abs(entry.lift - height) > 0.002 || Math.abs(entry.speed) > 0.03;
  }

  // ---- the pointer ----
  const plane = new Plane(new Vector3(0, 1, 0));
  const spot = new Vector3();
  function cellAt(event: { clientX: number; clientY: number }, height = FLOOR): Cell | null {
    plane.constant = -height;
    const layout = stage.layout();
    if (!layout || !stage.aim(event).intersectPlane(plane, spot)) return null;
    return [Math.floor((spot.x * 100 - layout.origin_x) / 10), Math.floor((spot.z * 100 - layout.origin_y) / 10)];
  }
  /** A new item hangs at the pointer by its middle, a wall starts where it is pressed. */
  function middleOf(cell: Cell | null): Cell | null {
    const item = shown.ghost ?? shown.armed;
    if (!cell || !item || (!isMachine(item) && item.kind === "wall")) return cell;
    const [columns, rows] = footprint(item, stage.layout()?.catalog ?? []);
    return [cell[0] - Math.floor(columns / 2), cell[1] - Math.floor(rows / 2)];
  }
  /** Whatever stands under the pointer, or else the smallest marking around that cell. `height` is where it was touched. */
  function thingAt(event: { clientX: number; clientY: number }): { id: string; height: number } | null {
    const line = stage.aim(event);
    let nearest: { id: string; height: number; distance: number } | null = null;
    const flat: Thing[] = [];
    for (const thing of stage.things.all()) {
      if (!thing.solid) { flat.push(thing); continue; }
      if (!line.intersectBox(thing.bounds, spot)) continue;
      const distance = spot.distanceTo(line.origin);
      if (!nearest || distance < nearest.distance) nearest = { id: thing.item.id, height: spot.y, distance };
    }
    if (nearest) return nearest;
    const cell = cellAt(event);
    let [best, room] = [null as string | null, Infinity];
    for (const { item } of flat) {
      const [columns, rows] = footprint(item, stage.layout()?.catalog ?? []);
      if (cell && cell[0] >= item.x && cell[0] < item.x + columns && cell[1] >= item.y && cell[1] < item.y + rows && columns * rows < room) {
        [best, room] = [item.id, columns * rows];
      }
    }
    return best ? { id: best, height: FLOOR } : null;
  }

  let hovered: string | null = null;
  function hover(id: string | null) {
    if (hovered === id) return;
    hovered = id;
    canvas.style.cursor = id ? "grab" : "";
    stage.wake();
  }
  let last = "";
  const newCell = (cell: Cell | null): cell is Cell => {
    if (!cell || String(cell) === last) return false;
    last = String(cell);
    return true;
  };

  let press: { pointer: number; x: number; y: number; height: number; placing: boolean; moved: boolean } | null = null; // holds an item
  let empty: { pointer: number; x: number; y: number } | null = null; // pressed on nothing
  const fingers = new Set<number>();
  const letGo = (event: PointerEvent, cancelled: boolean) => {
    fingers.delete(event.pointerId);
    if (press?.pointer === event.pointerId) {
      const { height, placing, moved } = press;
      press = null;
      canvas.style.cursor = "";
      const cell = cellAt(event, height);
      const at = placing ? middleOf(cell) : cell;
      if (cancelled || !at || (!moved && !placing)) reports.onCancel(); else reports.onUp(at);
    } else if (empty?.pointer === event.pointerId) {
      const cell = cellAt(event);
      if (!cancelled && cell && !shown.disabled && Math.hypot(event.clientX - empty.x, event.clientY - empty.y) < TAP) reports.onDown(cell);
      empty = null;
    }
  };
  const listening = new AbortController();
  // These run before the listeners of the campus, which leave the camera alone while an item is held.
  const listen = <Name extends keyof HTMLElementEventMap>(name: Name, handler: (event: HTMLElementEventMap[Name]) => void) =>
    canvas.addEventListener(name, handler, { signal: listening.signal, capture: true });
  listen("pointerdown", (event) => {
    byPointer();
    fingers.add(event.pointerId);
    if (fingers.size > 1) { // two fingers move the camera
      empty = null;
      if (press) { press = null; reports.onCancel(); }
      return;
    }
    if (event.button !== 0 || shown.disabled) return;
    hover(null);
    last = "";
    const start = { pointer: event.pointerId, x: event.clientX, y: event.clientY };
    if (shown.armed) {
      const cell = middleOf(cellAt(event));
      if (!cell) return;
      press = { ...start, height: FLOOR, placing: true, moved: false };
      reports.onDown(cell);
      return;
    }
    const thing = thingAt(event);
    const cell = thing && cellAt(event, thing.height);
    if (!cell) { empty = start; return; }
    press = { ...start, height: thing.height, placing: false, moved: false };
    canvas.style.cursor = "grabbing";
    reports.onDown(cell, thing.id);
  });
  listen("pointermove", (event) => {
    byPointer();
    if (shown.disabled) return;
    if (press) {
      if (press.pointer !== event.pointerId) return;
      if (!press.moved && Math.hypot(event.clientX - press.x, event.clientY - press.y) < TAP) return;
      press.moved = true;
      const cell = cellAt(event, press.height);
      const at = press.placing ? middleOf(cell) : cell;
      if (newCell(at)) reports.onMove(at);
    } else if (event.pointerType === "mouse" && !event.buttons) {
      if (!shown.armed) { hover(thingAt(event)?.id ?? null); return; }
      const at = middleOf(cellAt(event));
      if (newCell(at)) reports.onMove(at);
    }
  });
  // The frame around the picture is for people who came here by keyboard.
  const byPointer = () => { canvas.dataset.pointerFocus = ""; };
  listen("pointerenter", byPointer);
  listen("blur", () => { delete canvas.dataset.pointerFocus; });
  listen("pointerup", (event) => letGo(event, false));
  listen("pointercancel", (event) => letGo(event, true));
  listen("pointerleave", () => hover(null));

  // ---- where things are on the screen ----
  const corner = new Vector3();
  function outlineOf(id: string): Outline | null {
    const own = stage.things.get(id);
    const [thing, height] = preview?.id === id ? [preview.thing, preview.model.height] : [own, own ? own.bounds.max.y - FLOOR : 0];
    if (!thing) return null;
    thing.object.updateMatrixWorld();
    const { width, height: tall } = canvas.getBoundingClientRect();
    const outline = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
    // A stretched wall has the size of its sample inside.
    const inner = preview?.id === id ? preview.model.size : thing.size;
    for (const x of [0, inner[0]]) for (const y of [0, height]) for (const z of [0, inner[1]]) {
      corner.set(x, y, z).applyMatrix4(thing.object.matrixWorld).project(camera);
      if (corner.z > 1) return null;
      const [across, down] = [((corner.x + 1) / 2) * width, ((1 - corner.y) / 2) * tall];
      outline.left = Math.min(outline.left, across);
      outline.right = Math.max(outline.right, across);
      outline.top = Math.min(outline.top, down);
      outline.bottom = Math.max(outline.bottom, down);
    }
    return outline;
  }

  // Prepare the shaders of everything that can show up, so the first item in the hand does not freeze the picture.
  const warmUp = new Group();
  const samples = Object.values(paints).map((paint) => {
    const part = new Mesh(marks.grid.geometry, clear(paint));
    part.receiveShadow = true;
    return part;
  });
  for (const mark of Object.values(marks)) mark.visible = true;
  warmUp.add(...samples, haze.group, onFloor);
  void renderer.compileAsync(warmUp, camera, scene).then(() => {
    if (freed) return;
    scene.add(haze.group, onFloor);
    ready = true;
    stage.wake();
  });

  return {
    redraw: stage.wake,
    get busy() { return Boolean(press); },
    frame(passed, share, reduced) {
      fading = false;
      const ease = reduced ? 1 : 1 - Math.exp(-passed * 14);
      entered ||= share >= 1;
      if (!pushedBack.length) {
        for (const part of stage.outdoors()) part.traverse((group) => { if (group instanceof Group) { group.renderOrder = -2; pushedBack.push(group); } });
      }

      forgetGone();
      let busy = false;
      for (const [id, entry] of [...moving]) {
        const stillMoves = move(entry, passed, reduced);
        busy ||= stillMoves;
        if (!stillMoves && !entry.held) stopMoving(id, entry);
      }
      if (preview) {
        const { thing, goalSize, model } = preview;
        for (const side of [0, 1] as const) thing.size[side] += (goalSize[side] - thing.size[side]) * (reduced ? 1 : 1 - Math.exp(-passed * FOLLOW));
        busy = move(preview, passed, reduced) || busy;
        thing.object.scale.x = thing.size[0] / model.size[0];
      }

      const { selected, ghost, fits, cursor, dark } = shown;
      const colors = dark ? COLORS.dark : COLORS.light;
      const view = left || !ready ? 0 : 1;
      const layout = stage.layout();
      const catalog = layout?.catalog ?? [];
      const sizeOf = (item: FloorItem) => footprint({ ...item, rotation: 0 }, catalog).map((side) => side / 10) as [number, number];
      const held = preview ?? (ghost ? moving.get(ghost.id) : undefined);
      if (held) lifted = held;

      // The haze and the grid come with the camera, but never at once when their shaders were late.
      haze.material.uniforms.color.value.set(colors.veil);
      const hazy = haze.material.uniforms.strength;
      const hazeGoal = ready ? share * 0.66 : 0;
      hazy.value += (hazeGoal - hazy.value) * ease;
      if (Math.abs(hazeGoal - hazy.value) > 0.004) fading = true; else hazy.value = hazeGoal;
      haze.group.visible = hazy.value > 0;
      if (layout) {
        const [wide, deep] = [layout.columns / 10, layout.rows / 10];
        const [x, z] = [layout.origin_x / 100 + wide / 2, layout.origin_y / 100 + deep / 2];
        lay(marks.grid, { x, z, angle: 0 }, [wide, deep]);
        marks.grid.material.uniforms.color.value.set(colors.grid);
        const near = marks.grid.material.uniforms.near.value as Vector3;
        if (held) near.set(held.pose.x - x, held.pose.z - z, near.z);
        const nearGoal = held ? 1 : 0;
        near.z += (nearGoal - near.z) * ease;
        if (Math.abs(nearGoal - near.z) > 0.01) fading = true;
      }
      fade(marks.grid, view * share, ease);

      const chosen = selected && !ghost ? stage.things.get(selected) : undefined;
      if (chosen) lay(marks.selection, moving.get(selected!)?.pose ?? stage.poseOf(chosen.item), sizeOf(chosen.item), 0.07);
      marks.selection.material.uniforms.color.value.set(colors.accent);
      fade(marks.selection, chosen ? view : 0, ease);

      const under = hovered && hovered !== selected && !ghost ? stage.things.get(hovered) : undefined;
      if (under) lay(marks.hover, stage.poseOf(under.item), sizeOf(under.item), 0.07);
      marks.hover.material.uniforms.color.value.set(colors.accent);
      fade(marks.hover, under ? view * 0.55 : 0, ease);

      if (cursor && layout) lay(marks.cursor, { x: layout.origin_x / 100 + (cursor[0] + 0.5) / 10, z: layout.origin_y / 100 + (cursor[1] + 0.5) / 10, angle: 0 }, [0.1, 0.1]);
      marks.cursor.material.uniforms.color.value.set(colors.accent);
      fade(marks.cursor, cursor ? view : 0, ease);

      // The footprint is always exactly on its cells, while the item above it is still catching up.
      if (ghost && held) lay(marks.footprint, stage.poseOf(ghost), sizeOf(ghost));
      (marks.footprint.material.uniforms.color.value as Color).lerp(tint.set(fits ? colors.accent : colors.danger), reduced ? 1 : 1 - Math.exp(-passed * 24));
      fade(marks.footprint, ghost && held ? view : 0, reduced ? 1 : 1 - Math.exp(-passed * 24));

      if (lifted) {
        const height = Math.max(0, lifted.lift);
        lay(marks.shadow, lifted.pose, lifted.thing.size, height * 0.25);
        marks.shadow.material.uniforms.color.value.set(colors.shadow);
        marks.shadow.material.uniforms.soft.value = 0.04 + height * 0.5;
        marks.shadow.material.uniforms.strength.value = Math.min(1, height / LIFT) * 0.34;
        marks.shadow.visible = height > 0.002 && lifted.thing.object.parent !== null;
        if (!marks.shadow.visible && !held) lifted = null;
      } else marks.shadow.visible = false;

      // The small pictures wait until the camera has arrived.
      const more = entered && !press && pictures.next();
      return busy || fading || more;
    },
    drawing: () => { if (!left) reports.onDrawing(outlineOf); },
    placed(thing, before) {
      if (left || !entered) return;
      const { id } = thing.item;
      const goal = stage.poseOf(thing.item);
      let entry = moving.get(id);
      if (entry && entry.thing !== thing) { moving.delete(id); entry = undefined; } // its model was replaced
      if (!entry && !before && preview?.id === id) { // the real one takes over from the see-through one
        entry = startMoving(id, thing, preview.pose);
        [entry.lift, entry.speed] = [preview.lift, preview.speed];
        dropPreview();
        lifted = entry;
      } else if (!entry) {
        entry = startMoving(id, thing, before ?? goal);
        if (!before) entry.lift = LIFT;
      }
      if (!entry.held) aimFor(entry, goal);
    },
    leave() {
      left = true;
      delete canvas.dataset.pointerFocus;
      dropPreview();
      press = null;
      listening.abort();
      canvas.style.cursor = "";
      forgetGone();
      for (const [id, entry] of [...moving]) stopMoving(id, entry);
    },
    free() {
      freed = true;
      listening.abort();
      dropPreview();
      forgetGone();
      for (const [id, entry] of [...moving]) stopMoving(id, entry);
      for (const group of pushedBack) group.renderOrder = 0;
      pushedBack = [];
      haze.group.removeFromParent();
      onFloor.removeFromParent();
      haze.free();
      pictures.free();
      for (const mark of Object.values(marks)) mark.material.dispose();
      for (const copy of seeThrough.values()) copy.dispose();
      for (const { object } of models.values()) object.traverse((part) => { if (part instanceof Mesh) part.geometry.dispose(); });
    },
    show(next) {
      shown = next;
      forgetGone();
      const { ghost } = next;
      const own = ghost ? stage.things.get(ghost.id) : undefined;
      for (const [id, entry] of moving) {
        if (!entry.held || id === ghost?.id) continue;
        entry.held = false;
        aimFor(entry, stage.poseOf(stage.things.get(id)!.item));
      }
      if (ghost && own) {
        const away = ghost.x !== own.item.x || ghost.y !== own.item.y || ghost.rotation !== own.item.rotation;
        let entry = moving.get(ghost.id);
        if (away && !entry) entry = startMoving(ghost.id, own, stage.poseOf(own.item));
        if (entry && (away || entry.held)) { entry.held = true; aimFor(entry, stage.poseOf(ghost)); }
      }
      if (ghost && !own) showPreview(ghost); else dropPreview();
      stage.wake();
    },
    picture(item, into, dark) {
      // Long things are shown as a short piece, or nothing of them could be seen.
      const short = isMachine(item) || item.kind === "loading_wing" ? sample(item) : { ...sample(item), width: Math.min(item.kind === "wall" ? WALL_SAMPLE : item.width, 16) } as LayoutDecor;
      if (pictures.wish({ key: modelKey(short), model: () => modelOf(short).object, into, dark })) stage.wake();
    },
    carry(event, drop) {
      const over = document.elementFromPoint(event.clientX, event.clientY) === canvas;
      const at = over ? middleOf(cellAt(event)) : null;
      if (drop) { last = ""; if (at) reports.onDrop(at); else reports.onCancel(); } else if (newCell(at)) reports.onMove(at);
      return Boolean(at);
    },
  };
}
const tint = new Color();
