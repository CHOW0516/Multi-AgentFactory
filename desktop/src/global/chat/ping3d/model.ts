/** Ping's body as triangles, built in code: nothing to download. One unit is 40 CSS pixels. */
type Vec = [number, number, number];
export type Part = "body" | "eye" | "stem" | "foot";
export interface Model { vertices: Float32Array; ranges: Record<Part, { first: number; count: number }> }

const body: Vec = [0.86, 0.58, 0.66];
const LIME: Vec = [0.6, 0.8, 0.15];
const TIP: Vec = [0.66, 0.85, 0.2];
const BARK: Vec = [0.5, 0.29, 0.13];
const CUT: Vec = [0.86, 0.68, 0.42];

const add = (a: Vec, b: Vec, k = 1): Vec => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const unit = (a: Vec): Vec => { const n = Math.hypot(...a) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export function buildModel(): Model {
  const out: number[] = [];
  const put = (point: Vec, normal: Vec, colour: Vec) => out.push(...point, ...normal, ...colour);

  function ball(radius: Vec, colour: Vec, across: number, down: number) {
    const at = (i: number, j: number) => {
      const a = i / across * Math.PI * 2, b = j / down * Math.PI;
      const n: Vec = [Math.sin(b) * Math.cos(a), Math.cos(b), Math.sin(b) * Math.sin(a)];
      put([n[0] * radius[0], n[1] * radius[1], n[2] * radius[2]], unit([n[0] / radius[0], n[1] / radius[1], n[2] / radius[2]]), colour);
    };
    for (let j = 0; j < down; j++) for (let i = 0; i < across; i++) {
      at(i, j); at(i + 1, j); at(i + 1, j + 1);
      at(i, j); at(i + 1, j + 1); at(i, j + 1);
    }
  }

  /** A tapering tube. `top` 0 makes a cone. */
  function taper(from: Vec, axis: Vec, height: number, bottom: number, top: number, sides: number, low: Vec, high: Vec, bend: Vec = [0, 0, 0]) {
    const u = unit(cross(axis, Math.abs(axis[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0])), v = cross(axis, u);
    const end = add(add(from, axis, height), bend);
    const ring = (i: number): Vec => { const a = i / sides * Math.PI * 2; return add([u[0] * Math.cos(a), u[1] * Math.cos(a), u[2] * Math.cos(a)], v, Math.sin(a)); };
    for (let i = 0; i < sides; i++) {
      const a = ring(i), b = ring(i + 1);
      const na = unit(add(a, axis, 0.35)), nb = unit(add(b, axis, 0.35));
      put(add(from, a, bottom), na, low); put(add(from, b, bottom), nb, low); put(add(end, b, top), top ? nb : axis, high);
      if (top) {
        put(add(from, a, bottom), na, low); put(add(end, b, top), nb, high); put(add(end, a, top), na, high);
        put(end, axis, CUT); put(add(end, a, top), axis, CUT); put(add(end, b, top), axis, CUT);
      }
    }
    return end;
  }

  const ranges = {} as Model["ranges"];
  const part = (name: Part, build: () => void) => {
    const first = out.length / 9;
    build();
    ranges[name] = { first, count: out.length / 9 - first };
  };

  part("body", () => {
    ball(body, LIME, 40, 24);
    const spikes = 84;
    for (let i = 0; i < spikes; i++) {
      const y = 1 - (i + 0.5) / spikes * 2, r = Math.sqrt(1 - y * y), a = i * 2.399963;
      const d: Vec = [r * Math.cos(a), y, r * Math.sin(a)];
      const face = d[2] > 0.2 && Math.abs(d[0]) < 0.74 && d[1] > -0.3;  // keep eyes, cheeks and mouth clear
      if (face) continue;
      const root: Vec = [d[0] * body[0] * 0.94, d[1] * body[1] * 0.94, d[2] * body[2] * 0.94];
      const lean = unit(add(unit([d[0] / body[0], d[1] / body[1], d[2] / body[2]]), [0, -0.28, 0]));
      taper(root, lean, 0.29, 0.225, 0, 10, LIME, TIP);
    }
  });
  part("eye", () => ball([1, 1, 1], [1, 0.95, 0.85], 28, 20));
  part("stem", () => { taper([0, 0, 0], [0, 1, 0], 0.36, 0.12, 0.145, 14, [0.36, 0.2, 0.09], BARK, [-0.1, 0, 0]); });
  part("foot", () => ball([0.17, 0.15, 0.2], [0.5, 0.7, 0.12], 16, 10));
  return { vertices: new Float32Array(out), ranges };
}
