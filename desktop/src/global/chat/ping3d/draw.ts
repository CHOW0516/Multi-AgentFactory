import { buildModel, type Part } from "./model";

/** Everything one frame shows. Lengths are model units, angles radians. */
export interface Pose {
  x: number; y: number; roll: number; yaw: number; pitch: number;
  /** 1 is at rest; above stretches tall, below squashes flat. */
  stretch: number;
  lookX: number; lookY: number;
  /** 0 wide open, 1 shut. */
  lid: number;
  /** Lower lid pushed up by a smile, 0 to 1. */
  cheer: number;
  /** Slant of the brow side of the lids: below 0 worried, above 0 determined. */
  brow: number;
  pupil: number;
  /** 1 smile, -1 frown. */
  smile: number;
  mouth: number;
  stem: number;
  feet: number;
  dizzy: number;
  blush: number;
  /** One eye shut, 0 to 1. */
  wink: number;
  /** Off the ground for good: no shadow, 0 to 1. */
  aloft: number;
}
export const REST: Pose = {
  x: 0, y: 0, roll: 0, yaw: 0, pitch: 0, stretch: 1, lookX: 0, lookY: 0, lid: 0, cheer: 0, brow: 0,
  pupil: 1, smile: 1, mouth: 0, stem: 0, feet: 0, dizzy: 0, blush: 0, wink: 0, aloft: 0,
};

const VERTEX = `#version 300 es
layout(location=0) in vec3 aPoint; layout(location=1) in vec3 aNormal; layout(location=2) in vec3 aColour;
uniform mat4 uModel; uniform mat4 uView; uniform float uLine;
out vec3 vNormal; out vec3 vColour; out vec3 vLocal; out vec3 vWorld;
void main() {
  vec4 world = uModel * vec4(aPoint, 1.0);
  vec3 normal = normalize(mat3(transpose(inverse(uModel))) * aNormal);
  world.xyz += normal * uLine;
  vNormal = normal; vColour = aColour; vLocal = aPoint; vWorld = world.xyz;
  gl_Position = uView * world;
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec3 vNormal; in vec3 vColour; in vec3 vLocal; in vec3 vWorld;
uniform float uLine; uniform int uPart; uniform float uSide; uniform float uTime;
uniform vec4 uEye;    // look x, look y, lid, cheer
uniform vec4 uFace;   // brow, pupil, smile, mouth
uniform float uDizzy; uniform vec2 uMore;  // blush, wink
out vec4 colour;
const vec3 INK = vec3(0.055, 0.17, 0.05);
float edge(float d) { float w = fwidth(d); return smoothstep(w, -w, d); }
void main() {
  if (uPart == 4) {  // contact shadow
    float d = length(vLocal.xy);
    colour = vec4(0.0, 0.0, 0.0, 0.24 * smoothstep(1.0, 0.15, d)); return;
  }
  if (uLine > 0.0) { colour = vec4(INK, 1.0); return; }
  vec3 n = normalize(vNormal), c = vColour;
  vec3 light = normalize(vec3(-0.45, 0.85, 0.7));
  if (uPart == 0) {
    vec2 p = vLocal.xy;
    float front = step(0.0, vLocal.z);
    vec2 cheek = vec2(abs(p.x) - 0.47, p.y - 0.0);
    c = mix(c, vec3(0.68, 0.96, 0.67), front * edge(length(cheek) - 0.105));
    c = mix(c, vec3(0.98, 0.5, 0.47), front * uMore.x * 0.85 * smoothstep(0.17, 0.07, length(cheek)));
    // Mouth: a line that opens into a lens
    vec2 m = p - vec2(0.0, -0.05);
    float w = 0.125 + uFace.w * 0.03, t = clamp(m.x / w, -1.0, 1.0);
    float bow = (t * t - 0.5) * 0.085 * uFace.z;
    float drop = uFace.w * 0.2 * (1.0 - t * t);
    float inside = max(m.y - bow, bow - drop - m.y);
    float line = max(abs(m.x) - w, inside) - 0.024;
    c = mix(c, INK, front * edge(line));
    vec3 tongue = mix(vec3(0.42, 0.07, 0.09), vec3(0.95, 0.45, 0.42), smoothstep(0.4, 0.75, (bow - m.y) / max(drop, 0.001)));
    c = mix(c, tongue, front * step(0.05, uFace.w) * edge(max(abs(m.x) - w, inside) + 0.004));
  }
  if (uPart == 1) {
    vec2 p = vLocal.xy;
    float shut = max(uEye.z, uSide > 0.0 ? uMore.y : 0.0);
    vec2 centre = vec2(uEye.x * 0.5 - uSide * 0.12, uEye.y * 0.46 - 0.02);
    float spin = uDizzy * uTime * 9.0;
    centre += uDizzy * 0.24 * vec2(cos(spin), sin(spin * uSide));
    vec2 q = (p - centre) / vec2(0.5, 0.385) / uFace.y;
    float a = atan(q.y, q.x) - 2.75;
    a = abs(atan(sin(a), cos(a)));
    float disc = length(q) - 1.0;
    float bite = max(a - 0.42, 0.12 - length(q));       // the cut-out highlight in Ping's pupils
    c = mix(c, vec3(0.06, 0.05, 0.04), edge(max(disc, -bite)));
    c = mix(c, vec3(1.0), 0.85 * edge(length((q - vec2(0.38, -0.42)) ) - 0.13));
    // Lids meet on one seam, which curves down in sleep and up in a smile
    float seam = -0.12 + (0.34 - uEye.w * 0.75) * p.x * p.x + uEye.w * 0.2;
    float upper = mix(1.25, seam, shut) + uFace.x * p.x * uSide * (1.0 - shut) * 0.5 - abs(uFace.x) * 0.34 * (1.0 - shut);
    float lower = mix(-1.25 + uEye.w * 0.62 - uEye.w * p.x * p.x * 0.3, seam, shut);
    float open = max(p.y - upper, lower - p.y);
    vec3 lid = vec3(0.6, 0.8, 0.15);
    c = mix(mix(lid, INK, edge(open - 0.075)), c, edge(open));
  }
  float lit = dot(n, light);
  // Soft two-step shading keeps the drawn look while the form reads as solid
  float shade = mix(0.74, 1.0, smoothstep(-0.12, 0.2, lit)) + 0.1 * smoothstep(0.72, 0.86, lit);
  if (uPart == 1) shade = mix(0.9, 1.0, smoothstep(-0.3, 0.2, lit));
  c *= shade;
  float rim = pow(1.0 - max(dot(n, normalize(vec3(-vWorld.x * 0.1, 0.0, 1.0))), 0.0), 3.0);
  c += vec3(0.2, 0.24, 0.1) * rim * step(0.0, lit) * (uPart == 0 ? 1.0 : 0.0);
  colour = vec4(c, 1.0);
}`;

type Matrix = Float32Array;
const matrix = (...v: number[]) => new Float32Array(v);
function times(a: Matrix, b: Matrix): Matrix {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
}
const move = (x: number, y: number, z: number) => matrix(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1);
const scale = (x: number, y: number, z: number) => matrix(x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1);
const turnX = (a: number) => matrix(1, 0, 0, 0, 0, Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1);
const turnY = (a: number) => matrix(Math.cos(a), 0, -Math.sin(a), 0, 0, 1, 0, 0, Math.sin(a), 0, Math.cos(a), 0, 0, 0, 0, 1);
const turnZ = (a: number) => matrix(Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
const chain = (...all: Matrix[]) => all.reduce(times);

/** Canvas size in CSS pixels, and where Ping's feet stand in it. Taller than Ping so hops are not cut off. */
export const STAGE = { width: 156, height: 156, floor: 14, unit: 40 };

export interface Painter { draw(pose: Pose, time: number): void; resize(ratio: number): void; dispose(): void }

/** Returns null when the machine has no real GPU for it; the caller keeps the drawn sprite. */
export function createPainter(canvas: HTMLCanvasElement): Painter | null {
  const gl = canvas.getContext("webgl2", {
    alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: "low-power", failIfMajorPerformanceCaveat: true,
  });
  if (!gl) return null;
  const program = gl.createProgram()!;
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn("Ping 3D is off:", gl.getProgramInfoLog(program));
    return null;
  }
  gl.useProgram(program);
  const at = Object.fromEntries(["uModel", "uView", "uLine", "uPart", "uSide", "uTime", "uEye", "uFace", "uDizzy", "uMore"]
    .map((name) => [name, gl.getUniformLocation(program, name)]));

  const model = buildModel();
  const quad = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]].flatMap(([x, y]) => [x, y, 0, 0, 0, 1, 0, 0, 0]);
  const all = new Float32Array(model.vertices.length + quad.length);
  all.set(model.vertices);
  all.set(quad, model.vertices.length);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, all, gl.STATIC_DRAW);
  for (let i = 0; i < 3; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 36, i * 12); }
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.CULL_FACE);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  // A long lens: enough perspective to feel solid, not enough to bulge at 88 pixels
  const distance = 9, half = STAGE.width / STAGE.unit / 2, near = 5, far = 14, f = distance / half;
  const middle = (STAGE.height / 2 - STAGE.floor) / STAGE.unit;
  const view = times(
    matrix(f, 0, 0, 0, 0, f * STAGE.width / STAGE.height, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0),
    move(0, -middle, -distance));
  gl.uniformMatrix4fv(at.uView, false, view);

  const PARTS: Record<Part, number> = { body: 0, eye: 1, stem: 2, foot: 3 };
  function part(name: Part, place: Matrix, side = 1) {
    const { first, count } = model.ranges[name];
    gl!.uniformMatrix4fv(at.uModel, false, place);
    gl!.uniform1i(at.uPart, PARTS[name]);
    gl!.uniform1f(at.uSide, side);
    // Outline: the same shape drawn slightly larger, inside out
    gl!.uniform1f(at.uLine, 0.042);
    gl!.cullFace(gl!.FRONT);
    gl!.drawArrays(gl!.TRIANGLES, first, count);
    gl!.uniform1f(at.uLine, 0);
    gl!.cullFace(gl!.BACK);
    gl!.drawArrays(gl!.TRIANGLES, first, count);
  }

  return {
    resize(ratio) {
      canvas.width = Math.round(STAGE.width * ratio);
      canvas.height = Math.round(STAGE.height * ratio);
      gl.viewport(0, 0, canvas.width, canvas.height);
    },
    draw(pose, time) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniform1f(at.uTime, time);
      gl.uniform1f(at.uDizzy, pose.dizzy);
      gl.uniform2f(at.uMore, pose.blush, pose.wink);
      gl.uniform4f(at.uEye, pose.lookX, pose.lookY, pose.lid, pose.cheer);
      gl.uniform4f(at.uFace, pose.brow, pose.pupil, pose.smile, pose.mouth);

      const lift = Math.max(0, pose.y);
      gl.enable(gl.BLEND);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.uniform1f(at.uLine, 0);
      gl.uniform1i(at.uPart, 4);
      const spread = Math.max(0, 1 - pose.aloft) / (1 + lift * 1.1);
      gl.uniformMatrix4fv(at.uModel, false, chain(move(pose.x, 0, 0), scale(0.8 * spread, 0.13 * spread, 1)));
      gl.drawArrays(gl.TRIANGLES, model.vertices.length / 9, 6);
      gl.disable(gl.BLEND);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.CULL_FACE);

      const wide = 1 / Math.sqrt(Math.max(0.3, pose.stretch));   // keep the volume
      const ground = move(pose.x, pose.y, 0);
      const body = chain(ground, move(0, 0.1, 0), turnZ(pose.roll), scale(wide, pose.stretch, wide),
        move(0, 0.68, 0), turnY(pose.yaw), turnX(pose.pitch));
      part("body", body);
      part("stem", chain(body, move(-0.52, 0.42, 0.05), turnZ(0.42 + pose.stem), turnX(0.4)));
      for (const side of [-1, 1]) {
        part("eye", chain(body, move(side * 0.255, 0.47, 0.42), scale(0.275, 0.385, 0.27)), side);
        part("foot", chain(ground, turnZ(pose.roll * 0.35), move(side * 0.21, 0.13 - pose.feet * 0.1, 0.08), turnX(pose.feet * 0.7)), side);
      }
    },
    dispose() { gl.deleteBuffer(buffer); gl.deleteProgram(program); },
  };
}
