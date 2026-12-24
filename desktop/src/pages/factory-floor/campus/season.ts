// The season outside the factory, taken from today's date: its colours, and what falls or flies over the campus.
import {
  BufferGeometry, Color, DoubleSide, Float32BufferAttribute, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, ShaderMaterial, Vector2, Vector4,
} from "three";
import type { HallSize } from "./hall";
import type { Paints } from "./parts";
import { IN_FRONT_OF_HALL, STRONGEST_SPEED, WIND_DIRECTION } from "./wind";

export type Season = "winter" | "spring" | "summer" | "autumn";

/** Northern seasons, each starting on the first day of a month. */
export function seasonOf(date: Date): Season {
  return (["winter", "spring", "summer", "autumn"] as const)[Math.floor(((date.getMonth() + 1) % 12) / 3)];
}

type SeasonPaint = "ground" | "lawn" | "lowLeaf" | "middleLeaf" | "topLeaf" | "crown" | "paleCrown" | "litter" | "paleLitter";
const PINE = { lowLeaf: "#4c9b52", middleLeaf: "#5cac5b", topLeaf: "#7bbf6c" };
const COLORS: Record<Season, Record<SeasonPaint, string> & { sky: string }> = {
  winter: {
    sky: "#c3d1e2", ground: "#e3eaf3", lawn: "#f4f8fc", lowLeaf: "#5f9480", middleLeaf: "#6fa38d", topLeaf: "#83b39d",
    crown: "#e6edf5", paleCrown: "#f7fafd", litter: "#f4f8fc", paleLitter: "#ffffff",
  },
  spring: {
    ...PINE, sky: "#dfe4ee", ground: "#d2d8e1", lawn: "#8fca78",
    crown: "#f3a6c0", paleCrown: "#fbd0de", litter: "#f3a6c0", paleLitter: "#fbd0de",
  },
  summer: {
    ...PINE, sky: "#d5e6f4", ground: "#cfd6e0", lawn: "#79b86a",
    crown: "#58a854", paleCrown: "#7cc266", litter: "#f5c63c", paleLitter: "#ffffff",
  },
  autumn: {
    ...PINE, sky: "#e6e2dc", ground: "#d6d6d8", lawn: "#a9b468",
    crown: "#d9692c", paleCrown: "#eda53a", litter: "#c8562a", paleLitter: "#eda53a",
  },
};

export const skyColor = (season: Season) => COLORS[season].sky;

export function paintSeason(paints: Paints, season: Season) {
  const { sky: _sky, ...colors } = COLORS[season];
  for (const [name, color] of Object.entries(colors)) paints[name as SeasonPaint].color.set(color);
}

/** A small flat shape as triangles around its middle: x is across, y is along. `bend` lifts its sides. */
function flatShape(outline: [across: number, along: number][], bend: number): BufferGeometry {
  const points = outline.flatMap((point, index) => [[0, 0], point, outline[(index + 1) % outline.length]]);
  return new BufferGeometry().setAttribute("position",
    new Float32BufferAttribute(points.flatMap(([across, along]) => [across, along, Math.abs(across) * bend]), 3));
}

const SHAPES = {
  winter: () => flatShape([[-1, -1], [1, -1], [1, 1], [-1, 1]], 0),
  spring: () => flatShape([[0, -1], [0.55, -0.35], [0.62, 0.35], [0.25, 0.95], [0, 0.72], [-0.25, 0.95], [-0.62, 0.35], [-0.55, -0.35]], 0.5),
  summer: () => flatShape([[0, 0.25], [0.5, 0.95], [0.95, 0.95], [1, 0.45], [0.55, 0.02], [0.78, -0.35], [0.62, -0.8], [0.25, -0.75], [0, -0.3],
    [-0.25, -0.75], [-0.62, -0.8], [-0.78, -0.35], [-0.55, 0.02], [-1, 0.45], [-0.95, 0.95], [-0.5, 0.95]], 0),
  autumn: () => flatShape([[0, -1.25], [0.07, -0.75], [0.55, -0.6], [0.42, -0.2], [0.95, 0.05], [0.5, 0.3], [0.45, 0.65], [0.2, 0.5], [0, 1.1],
    [-0.2, 0.5], [-0.45, 0.65], [-0.5, 0.3], [-0.95, 0.05], [-0.42, -0.2], [-0.55, -0.6], [-0.07, -0.75]], 0.35),
};

/** `count` is on a still day and `most` in the strongest wind; butterflies hide from it. `size` is half the width in campus units, `speed` in units a second. */
const AIR: Record<Season, { count: number; most: number; size: number; speed: number; colors: [string, string, string] }> = {
  winter: { count: 2400, most: 6500, size: 0.065, speed: 0.85, colors: ["#ffffff", "#ffffff", "#f3f8ff"] },
  spring: { count: 800, most: 2000, size: 0.085, speed: 0.6, colors: ["#f7a8c4", "#fcc9da", "#ee8db0"] },
  summer: { count: 20, most: 0, size: 0.15, speed: 0.35, colors: ["#f59a23", "#3f8fe0", "#f7d23e"] },
  autumn: { count: 300, most: 900, size: 0.12, speed: 0.75, colors: ["#d9582b", "#efa02f", "#b5402a"] },
};
export const PIECE_COLORS: Record<Exclude<Season, "winter">, string[]> = {
  spring: AIR.spring.colors, summer: ["#ffffff", "#ffd84a", "#f58fb4"], autumn: AIR.autumn.colors,
};
const FLOWER = Array.from({ length: 20 }, (_, index): [number, number] => {
  const out = [0.5, 0.95, 1, 0.95][index % 4];
  return [Math.cos((index / 20) * Math.PI * 2) * out, Math.sin((index / 20) * Math.PI * 2) * out];
});

/** The shape of one thing lying on the ground: a petal, a leaf or, in summer, a flower. */
export function pieceShape(season: Exclude<Season, "winter">): BufferGeometry {
  const shape = season === "summer" ? flatShape(FLOWER, 0.2) : SHAPES[season]();
  shape.computeVertexNormals();
  return shape;
}

const MARGIN = 15; // how far around the hall
const TOP = 13;
const LOOP_SECONDS = 7200; // starts over now and then, so the numbers stay small enough to be exact

// The graphics card works out every place from the time alone, so a thousand flakes cost one draw call and no work for the processor.
const vertexShader = `
attribute vec4 chance;
uniform float seconds;
uniform float size;
uniform float speed;
uniform float wind; // 0 to 1
uniform vec2 windSpeed;
uniform vec2 drift; // shares of the area
uniform float turning;
uniform float roofOpen;
uniform vec4 area; // left, back, width, depth
uniform vec4 hall; // left, back, right, front
uniform vec3 colors[3];
varying vec2 spot;
varying vec3 tint;
varying float bright;
const float TURN = 6.2831853;

vec3 turned(vec3 point, vec3 axis, float angle) {
  return mix(dot(axis, point) * axis, point, cos(angle)) + cross(axis, point) * sin(angle);
}

${IN_FRONT_OF_HALL}

void main() {
  vec3 place;
  vec3 offset;
  float scale = size * (0.7 + 0.6 * chance.w);
  float phase = chance.w * TURN;
  spot = position.xy;
  tint = chance.w < 0.45 ? colors[0] : chance.w < 0.8 ? colors[1] : colors[2];
  bright = 1.0;

#ifdef FLIES
  // A butterfly wanders around its own spot and flaps.
  float time = seconds * speed;
  vec2 middle = area.xy + chance.xy * area.zw;
  vec2 path = vec2(sin(time + phase) + 0.45 * sin(time * 2.3 + phase * 3.0), cos(time * 0.8 + phase * 2.0) + 0.4 * sin(time * 1.9 + phase));
  vec2 ahead = vec2(cos(time + phase) + 1.035 * cos(time * 2.3 + phase * 3.0), -0.8 * sin(time * 0.8 + phase * 2.0) + 0.76 * cos(time * 1.9 + phase));
  place = vec3(middle.x + path.x * 1.6, 1.0 + chance.z * 1.8 + 0.3 * sin(seconds * 1.7 + phase), middle.y + path.y * 1.6);
  float flap = 0.35 + 0.95 * abs(sin(seconds * (6.0 + 2.0 * chance.z) + phase));
  offset = vec3(position.x * cos(flap), abs(position.x) * sin(flap), -position.y);
  float heading = atan(ahead.x, ahead.y);
  offset = turned(offset, vec3(0.0, 1.0, 0.0), heading + 3.14159265);
  bright = 0.82 + 0.18 * cos(flap);
#else
  float fallen = fract(chance.z + seconds * speed * (0.75 + 0.5 * chance.w) / ${TOP.toFixed(1)});
  vec2 across = fract(chance.xy + drift);
  place = vec3(area.x + across.x * area.z, ${TOP.toFixed(1)} * (1.0 - fallen), area.y + across.y * area.w);
  place.y += wind * 0.5 * sin(seconds * 2.0 + phase) * min(1.0, place.y);
  place.x += (0.35 + 0.5 * wind) * sin(seconds * (0.6 + 0.5 * chance.x) + phase);
  place.z += 0.3 * cos(seconds * (0.5 + 0.5 * chance.y) + phase);
  // They come and go softly, at the top, on the ground and at the edges.
  vec2 edge = min(across, 1.0 - across);
  scale *= smoothstep(0.0, 0.08, fallen) * smoothstep(1.0, 0.985, fallen) * smoothstep(0.0, 0.05, min(edge.x, edge.y));
  #ifndef ROUND
    vec3 axis = normalize(vec3(chance.x - 0.5, 0.4 + chance.y, chance.z - 0.5));
    float angle = turning * (0.9 + 1.6 * chance.y) + phase;
    offset = turned(turned(position, vec3(1.0, 0.0, 0.0), angle * 0.8), axis, angle);
    vec3 facing = turned(turned(vec3(0.0, 0.0, 1.0), vec3(1.0, 0.0, 0.0), angle * 0.8), axis, angle);
    bright = 0.84 + 0.16 * abs(facing.y);
  #endif
#endif

  // Nothing falls on the machines when the roof is open, and nothing hangs right before the eye.
  bool inside = place.x > hall.x && place.x < hall.z && place.z > hall.y && place.z < hall.w && place.y < 1.95;
  scale *= 1.0 - inFrontOfHall(place, hall) * roofOpen;
  scale *= inside ? 0.0 : smoothstep(5.0, 11.0, distance(cameraPosition, place));

  vec4 seen = viewMatrix * vec4(place, 1.0);
#ifdef ROUND
  // Fast flakes are drawn out along their way.
  vec2 way = normalize((mat3(viewMatrix) * vec3(windSpeed.x, -speed, windSpeed.y)).xy);
  seen.xy += (way * position.x * (1.0 + 3.2 * wind) + vec2(-way.y, way.x) * position.y) * scale;
#else
  seen = viewMatrix * vec4(place + offset * scale, 1.0);
#endif
  gl_Position = projectionMatrix * seen;
}`;

const fragmentShader = `
uniform float light;
varying vec2 spot;
varying vec3 tint;
varying float bright;
void main() {
  float cover = 1.0;
#ifdef ROUND
  cover = smoothstep(1.0, 0.35, length(spot)) * 0.95;
#endif
  gl_FragColor = vec4(tint * bright * light, cover);
  #include <colorspace_fragment>
}`;

export type Falling = Mesh<InstancedBufferGeometry, ShaderMaterial>;

/** Snow, petals or leaves falling around the hall, or butterflies in summer. */
export function seasonAir(season: Season, hall: HallSize): Falling {
  const { count, most, size, speed, colors } = AIR[season];
  const shape = new InstancedBufferGeometry();
  shape.setAttribute("position", SHAPES[season]().getAttribute("position"));
  shape.instanceCount = count;
  shape.setAttribute("chance", new InstancedBufferAttribute(Float32Array.from({ length: Math.max(count, most) * 4 }, () => Math.random()), 4));
  const margin = season === "summer" ? 3 : MARGIN;
  const air = new Mesh(shape, new ShaderMaterial({
    vertexShader, fragmentShader, side: DoubleSide, transparent: season === "winter", depthWrite: season !== "winter",
    defines: { ...(season === "winter" && { ROUND: "" }), ...(season === "summer" && { FLIES: "" }) },
    uniforms: {
      wind: { value: 0 }, windSpeed: { value: new Vector2() }, drift: { value: new Vector2() }, turning: { value: 0 }, roofOpen: { value: 0 },
      seconds: { value: 0 }, light: { value: 1 }, size: { value: size }, speed: { value: speed },
      area: { value: new Vector4(hall.left - margin, hall.back - margin, hall.right - hall.left + margin * 2, hall.front - hall.back + margin * 2) },
      hall: { value: new Vector4(hall.left - 0.3, hall.back - 0.3, hall.right + 0.3, hall.front + 0.2) },
      colors: { value: colors.map((color) => new Color(color)) },
    },
  }));
  air.frustumCulled = false; // its real places are known only to the graphics card
  return air;
}

/** Let some time pass in the air. */
export function blowAir({ geometry, material: { uniforms } }: Falling, season: Season, passed: number, seconds: number, wind: number, roofOpen: number) {
  const { count, most, speed } = AIR[season];
  geometry.instanceCount = Math.max(0, Math.round(count + (most - count) * Math.min(1, season === "summer" ? wind * 2.5 : wind)));
  uniforms.seconds.value = seconds % LOOP_SECONDS;
  uniforms.wind.value = wind;
  uniforms.roofOpen.value = roofOpen;
  uniforms.turning.value = (uniforms.turning.value + passed * (1 + wind * 3)) % LOOP_SECONDS;
  const breeze = 0.35 * speed;
  const windSpeed = (uniforms.windSpeed.value as Vector2).set(breeze, breeze * 0.3).addScaledVector(WIND_DIRECTION, wind * STRONGEST_SPEED);
  const [drift, area] = [uniforms.drift.value as Vector2, uniforms.area.value as Vector4];
  drift.set((drift.x + (windSpeed.x * passed) / area.z + 1) % 1, (drift.y + (windSpeed.y * passed) / area.w + 1) % 1);
}
