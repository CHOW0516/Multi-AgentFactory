// The five things an order goes through, as real objects: the purchase order, the drawing, the store shelf,
// the calendar and the machine. The papers and screens carry the order's own data.
import { Group, LinearFilter, MeshBasicMaterial, MeshStandardMaterial, TorusGeometry, Mesh, type Object3D } from "three";
import type { SolidItem } from "./studio";
import { block, face, glass, glow, paint, printed, rod } from "./shapes";

/** What is printed on the paper of a clipboard. */
export interface SheetFacts {
  title: string;
  /** The number or name a person looks for first. */
  heading: SheetValue;
  below: SheetValue;
  rows: ({ label: string } & SheetValue)[];
  /** The order lines, when there is more than one. */
  lines?: { columns: string[]; rows: SheetValue[][]; more: string };
}
export interface SheetValue { value: string; flagged?: boolean }

export interface OrderFacts {
  sheet: SheetFacts;
  /** The day to mark on the calendar, as YYYY-MM-DD. */
  finishDate: string | null;
  today: string;
  language: string;
  orderNumber: string;
  quantityText: string;
}

const BLUE = "#1d4ed8";
const fontFamily = () => getComputedStyle(document.body).fontFamily || "sans-serif";
const paper = (width: number, height: number, draw: (pen: CanvasRenderingContext2D) => void) =>
  new MeshStandardMaterial({ map: printed(width, height, draw), roughness: 0.7 });

function shortened(pen: CanvasRenderingContext2D, text: string, width: number): string {
  if (pen.measureText(text).width <= width) return text;
  let kept = text;
  while (kept && pen.measureText(`${kept}…`).width > width) kept = kept.slice(0, -1);
  return `${kept.trimEnd()}…`;
}

const PAGE: [number, number] = [1000, 1414];
const MARGIN = 70;
const INNER = PAGE[0] - MARGIN * 2;

/** One line in the largest size that fits; a long text goes over two lines before anything is cut. */
function writeFitted(pen: CanvasRenderingContext2D, text: string, x: number, baseline: number, width: number, weight: number, size: number, lines = 2) {
  const font = (pixels: number) => { pen.font = `${weight} ${pixels}px ${fontFamily()}`; };
  const smallest = Math.min(size, 34);
  font(size);
  while (size > smallest && pen.measureText(text).width > width) font(size -= 2);
  if (lines === 1 || pen.measureText(text).width <= width) {
    pen.fillText(shortened(pen, text, width), x, baseline);
    return;
  }
  const words = text.split(/(?<=[\s,])/);
  let first = "";
  while (words.length && pen.measureText(first + words[0]).width <= width) first += words.shift();
  if (!first) { pen.fillText(shortened(pen, text, width), x, baseline); return; }
  pen.fillText(first.trimEnd(), x, baseline - size * 0.55);
  pen.fillText(shortened(pen, words.join(""), width), x, baseline + size * 0.6);
}

function mark(pen: CanvasRenderingContext2D, x: number, y: number, width: number, height: number) {
  pen.fillStyle = "#ffe9b0";
  pen.beginPath();
  pen.roundRect(x, y, width, height, 16);
  pen.fill();
}

/** Prints the facts over the whole page: the fewer there are, the more room each one gets. */
export function printSheet(pen: CanvasRenderingContext2D, { title, heading, below, rows, lines }: SheetFacts) {
  const [ink, grey] = ["#0b1220", "#475569"];
  pen.fillStyle = "#fff";
  pen.fillRect(0, 0, ...PAGE);
  if (heading.flagged) mark(pen, MARGIN - 24, 122, INNER + 48, 92);
  if (below.flagged) mark(pen, MARGIN - 24, 222, INNER + 48, 62);
  pen.fillStyle = grey;
  writeFitted(pen, title, MARGIN, 100, INNER, 500, 40, 1);
  pen.fillStyle = ink;
  writeFitted(pen, heading.value, MARGIN, 190, INNER, 700, 76, 1);
  writeFitted(pen, below.value, MARGIN, 266, INNER, 500, 44, 1);
  pen.fillStyle = BLUE;
  pen.fillRect(MARGIN, 306, INNER, 6);

  const [top, bottom] = [330, PAGE[1] - 30];
  const lineHeight = 66;
  const mostLines = Math.floor((bottom - top - rows.length * 112 - 64) / lineHeight);
  const shownLines = !lines ? 0 : lines.rows.length <= mostLines ? lines.rows.length : Math.max(1, mostLines - 1);
  const hidden = (lines?.rows.length ?? 0) - shownLines;
  const tableHeight = lines ? 64 + (shownLines + (hidden ? 1 : 0)) * lineHeight : 0;
  if (lines) {
    const starts = lines.columns.length === 4 ? [0, 0.46, 0.6, 0.77] : [0, 0.58, 0.76];
    const cell = (at: number) => ({ x: MARGIN + starts[at] * INNER, width: ((starts[at + 1] ?? 1) - starts[at]) * INNER - 16 });
    pen.fillStyle = grey;
    lines.columns.forEach((column, at) => writeFitted(pen, column, cell(at).x, top + 40, cell(at).width, 500, 30, 1));
    lines.rows.slice(0, shownLines).forEach((row, index) => {
      const y = top + 64 + index * lineHeight;
      pen.fillStyle = "#dbe1ea";
      pen.fillRect(MARGIN, y - 2, INNER, 2);
      row.forEach(({ value, flagged }, at) => {
        if (flagged) mark(pen, cell(at).x - 10, y + 5, cell(at).width + 14, lineHeight - 12);
        pen.fillStyle = ink;
        writeFitted(pen, value, cell(at).x, y + 45, cell(at).width, 600, 38, 1);
      });
    });
    pen.fillStyle = grey;
    if (hidden) writeFitted(pen, lines.more.replace("{count}", String(hidden)), MARGIN, top + 64 + shownLines * lineHeight + 44, INNER, 500, 32, 1);
  }
  const rowHeight = Math.min(190, (bottom - top - tableHeight) / Math.max(1, rows.length));
  rows.forEach(({ label, value, flagged }, index) => {
    const y = top + tableHeight + index * rowHeight;
    if (index || lines) {
      pen.fillStyle = "#dbe1ea";
      pen.fillRect(MARGIN, y - 1, INNER, 2);
    }
    if (flagged) mark(pen, MARGIN - 24, y + 6, INNER + 48, rowHeight - 12);
    const middle = y + rowHeight / 2;
    pen.fillStyle = grey;
    writeFitted(pen, label, MARGIN, middle - 18, INNER, 500, 32, 1);
    pen.fillStyle = ink;
    writeFitted(pen, value, MARGIN, middle + 38, INNER, 600, rowHeight > 130 ? 52 : 44, rowHeight > 150 ? 2 : 1);
  });
}

/** A clipboard with a printed sheet, or with the picture of a real page. `pixels` is how high its paper gets on the screen. */
export function clipboard(paperFacts: SheetFacts | ImageBitmap, pixels: number): SolidItem {
  const board = new Group();
  const picture = "rows" in paperFacts ? null : paperFacts;
  // A page that lies flat turns the board; a very long one keeps to a shape the board can hold.
  const shape = picture ? Math.min(1.6, Math.max(0.62, picture.width / picture.height)) : PAGE[0] / PAGE[1];
  const [across, high] = shape > 1 ? [4.1, 4.1 / shape] : [3.5 * shape, 3.5];
  const paperHeight = Math.min(2048, Math.round(shape > 1 ? (pixels * 1.17) / shape : pixels));
  const print = printed(Math.round(paperHeight * shape), paperHeight, (pen) => {
    if (!picture) {
      pen.scale(paperHeight / PAGE[1], paperHeight / PAGE[1]);
      printSheet(pen, paperFacts as SheetFacts);
      return;
    }
    const { width, height } = pen.canvas;
    const fit = Math.min(width / picture.width, height / picture.height);
    pen.fillStyle = "#fff";
    pen.fillRect(0, 0, width, height);
    pen.imageSmoothingQuality = "high";
    pen.drawImage(picture, (width - picture.width * fit) / 2, (height - picture.height * fit) / 2, picture.width * fit, picture.height * fit);
  });
  // Printed a little larger than it is shown, so the smaller copies three.js mixes in would only blur the text.
  print.generateMipmaps = false;
  print.minFilter = LinearFilter;
  const [blue, white, steel] = [paint(BLUE, 0.35), paint("#f3f5f8"), paint("#cfd5dd", 0.26, 1)];
  const middle = high / 2 + 0.13;
  block(board, [across + 0.26, high + 0.42, 0.1], [0, middle + 0.08, -0.08], blue, 0.09);
  block(board, [across + 0.02, high + 0.02, 0.03], [0, middle, 0], white, 0.02);
  // Ink on white paper, without the light of the room on it, so small text keeps its contrast.
  face(board, across, high, [0, middle, 0.018], new MeshBasicMaterial({ map: print, toneMapped: false }));
  const top = middle + high / 2;
  block(board, [0.95, 0.2, 0.14], [0, top + 0.12, 0.03], steel, 0.05);
  block(board, [0.4, 0.16, 0.1], [0, top + 0.26, 0.02], steel, 0.05);
  board.rotation.x = -0.03;
  // Seen from the front, a cast shadow is only a grey block beside the board; the soft one under it is enough.
  board.traverse((part) => { part.castShadow = part.receiveShadow = false; });
  const centre = (top + 0.34) / 2;
  return { object: board, middle: centre, ground: [across + 0.4, 0.8], from: [-0.8, centre + 0.6, 11], frame: [across + 0.6, top + 0.5] };
}

function storeShelf(): Object3D {
  const shelf = new Group();
  const [blue, white, steel, bright] = [paint(BLUE, 0.35), paint("#f3f5f8"), paint("#cfd5dd", 0.26, 1), paint("#e9edf2", 0.16, 1)];
  const [cardboard, tape] = [paint("#c99a68", 0.8), paint("#e8c79d", 0.7)];
  for (const across of [-1.75, 1.75]) for (const deep of [-0.6, 0.6]) block(shelf, [0.12, 3.2, 0.12], [across, 1.6, deep], blue, 0.02);
  for (const height of [0.22, 1.3, 2.38]) {
    block(shelf, [3.6, 0.09, 1.35], [0, height, 0], white, 0.02);
    for (const deep of [-0.62, 0.62]) block(shelf, [3.6, 0.15, 0.05], [0, height, deep], blue, 0.01);
  }
  const barRadius = 0.095;
  for (let layer = 0; layer < 3; layer += 1) {
    for (let bar = 0; bar < 6 - layer; bar += 1) {
      rod(shelf, barRadius, 3.1,
        [0, 1.35 + barRadius + layer * barRadius * 1.74, (bar - (5 - layer) / 2) * barRadius * 2.02], bright, "x", 24);
    }
  }
  for (let plate = 0; plate < 9; plate += 1) block(shelf, [2.9, 0.035, 1.05], [0, 0.29 + plate * 0.042, 0], plate % 2 ? steel : bright, 0.005);
  for (const [across, height] of [[-1.15, 0.6], [-0.35, 0.52], [0.45, 0.6], [1.2, 0.44]]) {
    block(shelf, [0.68, height, 0.8], [across, 2.43 + height / 2, 0], cardboard, 0.03);
    block(shelf, [0.12, height + 0.004, 0.806], [across, 2.43 + height / 2, 0], tape, 0.005);
  }
  return shelf;
}

/** The calendar shows the month of the finish date, with the days from today up to it as one band. */
export function calendarDays(finishDate: string | null, today: string) {
  const shown = finishDate ?? today;
  const [year, month] = shown.split("-").map(Number);
  const firstOfMonth = new Date(Date.UTC(year, month - 1, 1));
  const monthStart = shown.slice(0, 8);
  const finish = finishDate ? Number(finishDate.slice(8, 10)) : null;
  const start = finish === null || today > shown ? finish : today.startsWith(monthStart) ? Number(today.slice(8, 10)) : 1;
  return {
    firstOfMonth,
    blanksBefore: (firstOfMonth.getUTCDay() + 6) % 7,
    dayCount: new Date(Date.UTC(year, month, 0)).getUTCDate(),
    start, finish,
  };
}

function calendar(facts: OrderFacts): Object3D {
  const stand = new Group();
  const { firstOfMonth, blanksBefore, dayCount, start, finish } = calendarDays(facts.finishDate, facts.today);
  const [white, grey, steel] = [paint("#f3f5f8"), paint("#c3cad5"), paint("#cfd5dd", 0.26, 1)];
  const sheet = paper(1200, 1000, (pen) => {
    const font = fontFamily();
    pen.fillStyle = "#fff";
    pen.fillRect(0, 0, 1200, 1000);
    pen.fillStyle = BLUE;
    pen.fillRect(0, 0, 1200, 210);
    pen.fillStyle = "#fff";
    pen.font = `700 84px ${font}`;
    pen.fillText(firstOfMonth.toLocaleDateString(facts.language, { month: "long", year: "numeric", timeZone: "UTC" }), 70, 136);
    pen.textAlign = "center";
    pen.font = `500 34px ${font}`;
    pen.fillStyle = "#1e293b";
    // 5 January 2026 is a Monday.
    for (let weekday = 0; weekday < 7; weekday += 1) {
      const name = new Date(Date.UTC(2026, 0, 5 + weekday)).toLocaleDateString(facts.language, { weekday: "short", timeZone: "UTC" });
      pen.fillText(name, 120 + weekday * 160, 280);
    }
    const rowHeight = blanksBefore + dayCount > 35 ? 114 : 128;
    const place = (day: number) => {
      const cell = blanksBefore + day - 1;
      return { column: cell % 7, middleX: 120 + (cell % 7) * 160, middleY: 350 + Math.floor(cell / 7) * rowHeight };
    };
    if (start !== null && finish !== null) {
      pen.fillStyle = "#dbe7ff";
      for (let day = start; day <= finish; day += 1) {
        const { column, middleX, middleY } = place(day);
        const opens = day === start || column === 0;
        const closes = day === finish || column === 6;
        pen.beginPath();
        pen.roundRect(middleX - (opens ? 56 : 81), middleY - 46, (opens ? 56 : 81) + (closes ? 56 : 81), 92,
          [opens ? 46 : 0, closes ? 46 : 0, closes ? 46 : 0, opens ? 46 : 0]);
        pen.fill();
      }
    }
    for (let day = 1; day <= dayCount; day += 1) {
      const { column, middleX, middleY } = place(day);
      if (day === finish) {
        pen.fillStyle = BLUE;
        pen.beginPath();
        pen.arc(middleX, middleY, 50, 0, 7);
        pen.fill();
      }
      pen.fillStyle = day === finish ? "#fff" : column > 4 ? "#64748b" : "#000";
      pen.font = `${day === finish ? 700 : 600} 52px ${font}`;
      pen.fillText(String(day), middleX, middleY + 19);
    }
  });
  const front = new Group();
  block(front, [3.7, 3.1, 0.08], [0, 1.62, 0], white, 0.05);
  face(front, 3.6, 3, [0, 1.62, 0.045], sheet);
  front.rotation.x = -0.2;
  front.position.z = 0.55;
  stand.add(front);
  block(stand, [3.7, 3.1, 0.06], [0, 1.55, -0.6], grey, 0.04).rotation.x = 0.2;
  for (let index = 0; index < 9; index += 1) {
    const ring = new Mesh(new TorusGeometry(0.13, 0.022, 10, 32), steel);
    ring.rotation.y = Math.PI / 2;
    ring.position.set(-1.5 + index * 0.375, 3.13, 0.1);
    ring.castShadow = true;
    stand.add(ring);
  }
  return stand;
}

function machine(facts: OrderFacts): Object3D {
  const lathe = new Group();
  const [white, grey, dark, blue, black] = [paint("#f3f5f8"), paint("#c3cad5"), paint("#2b3340", 0.5), paint(BLUE, 0.35), paint("#12161d", 0.25)];
  const [steel, bright, red] = [paint("#cfd5dd", 0.26, 1), paint("#e9edf2", 0.16, 1), paint("#d95b50")];
  const screen = new MeshBasicMaterial({ map: printed(512, 384, (pen) => {
    pen.fillStyle = "#0c1a33";
    pen.fillRect(0, 0, 512, 384);
    pen.fillStyle = "#7fb0ff";
    pen.font = `600 44px ${fontFamily()}`;
    pen.fillText(shortened(pen, facts.orderNumber, 440), 36, 110);
    pen.fillStyle = "#fff";
    pen.font = `700 72px ${fontFamily()}`;
    pen.fillText(shortened(pen, facts.quantityText, 440), 36, 230);
  }) });
  for (const across of [-1.45, 1.45]) for (const deep of [-0.6, 0.6]) rod(lathe, 0.09, 0.14, [across, 0.07, deep], dark);
  block(lathe, [3.4, 0.5, 1.7], [0, 0.39, 0], dark, 0.06);
  block(lathe, [3.4, 0.95, 0.28], [0, 1.6, -0.71], white, 0.06);
  block(lathe, [0.95, 1.5, 1.7], [-1.225, 1.39, 0], white, 0.1);
  block(lathe, [0.62, 1.5, 1.7], [1.39, 1.39, 0], white, 0.1);
  block(lathe, [3.4, 0.2, 1.7], [0, 2.2, 0], white, 0.09);
  block(lathe, [1.9, 0.42, 1.66], [0.13, 0.84, 0], white, 0.05);
  block(lathe, [1.83, 0.05, 1.2], [0.13, 1.07, -0.05], steel, 0.01);
  block(lathe, [1.83, 1.1, 0.04], [0.13, 1.6, -0.55], black, 0.01);
  block(lathe, [1.5, 0.03, 0.12], [0.13, 2.08, 0.2], glow("#eaf2ff", 1.6), 0.01);
  // Chuck, workpiece and tool
  rod(lathe, 0.36, 0.22, [-0.62, 1.58, -0.02], steel, "x");
  rod(lathe, 0.3, 0.1, [-0.47, 1.58, -0.02], grey, "x");
  for (let jaw = 0; jaw < 3; jaw += 1) {
    const angle = (jaw * 2 * Math.PI) / 3;
    block(lathe, [0.16, 0.2, 0.11], [-0.38, 1.58 + Math.cos(angle) * 0.2, -0.02 + Math.sin(angle) * 0.2], dark, 0.015).rotation.x = angle;
  }
  rod(lathe, 0.13, 0.5, [-0.14, 1.58, -0.02], bright, "x");
  rod(lathe, 0.09, 0.22, [0.2, 1.58, -0.02], bright, "x");
  block(lathe, [0.34, 0.42, 0.4], [0.72, 1.5, -0.12], grey);
  rod(lathe, 0.27, 0.16, [0.5, 1.52, -0.08], steel, "x", 8);
  block(lathe, [0.26, 0.05, 0.05], [0.3, 1.44, 0.08], dark, 0.01);
  // Sliding door, half open
  const door = new Group();
  door.position.set(0.72, 1.6, 0.84);
  for (const height of [-0.52, 0.52]) block(door, [0.92, 0.1, 0.06], [0, height, 0], blue, 0.02);
  for (const across of [-0.42, 0.42]) block(door, [0.1, 1.1, 0.06], [across, 0, 0], blue, 0.02);
  block(door, [0.78, 0.96, 0.02], [0, 0, 0], glass("#9fc0e8", 0.2), 0.005);
  block(door, [0.05, 0.4, 0.06], [-0.42, 0, 0.06], steel, 0.02);
  lathe.add(door);
  // Control panel
  const panel = new Group();
  panel.position.set(1.43, 1.52, 0.93);
  panel.rotation.x = -0.1;
  block(panel, [0.56, 0.92, 0.12], [0, 0, 0], dark);
  face(panel, 0.46, 0.345, [0, 0.22, 0.063], screen);
  for (let row = 0; row < 3; row += 1) for (let column = 0; column < 5; column += 1) {
    block(panel, [0.055, 0.045, 0.02], [-0.17 + column * 0.085, -0.06 - row * 0.075, 0.063], grey, 0.008);
  }
  rod(panel, 0.045, 0.04, [0.14, -0.35, 0.075], red, "z");
  lathe.add(panel);
  block(lathe, [0.97, 0.1, 1.72], [-1.225, 0.82, 0], blue, 0.02);
  for (let slot = 0; slot < 6; slot += 1) block(lathe, [0.5, 0.022, 0.02], [-1.225, 1.22 + slot * 0.07, 0.853], grey, 0.005);
  rod(lathe, 0.03, 0.16, [1.4, 2.36, -0.45], steel);
  [glow("#22c55e", 1.3), paint("#e8b04a"), red].forEach((light, index) => rod(lathe, 0.065, 0.1, [1.4, 2.49 + index * 0.11, -0.45], light));
  return lathe;
}

export function stepObject(stage: "materials" | "schedule" | "production", facts: OrderFacts): SolidItem {
  switch (stage) {
    case "materials": return { object: storeShelf(), middle: 1.55, ground: [4, 1.7] };
    case "schedule": return { object: calendar(facts), middle: 1.55, ground: [4, 1.9] };
    case "production": return { object: machine(facts), middle: 1.35, ground: [4, 2.2] };
  }
}
