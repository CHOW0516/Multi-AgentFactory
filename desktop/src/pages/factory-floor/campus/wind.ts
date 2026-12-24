// The wind over the factory: still when people log in, a little stronger every second, and still again after its strongest moment.
import {
  Color, DoubleSide, Group, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, PlaneGeometry, ShaderMaterial, Vector2, Vector4,
  type IUniform, type MeshStandardMaterial,
} from "three";
import type { HallSize } from "./hall";
import type { Season } from "./season";

export const STRONGEST_AFTER = 180; // seconds
const DYING_DOWN = 4;
const STILL = 6;

/** 0 is no wind, 1 the strongest. */
export function windAt(secondsInApp: number): number {
  const time = secondsInApp % (STRONGEST_AFTER + DYING_DOWN + STILL);
  return time <= STRONGEST_AFTER ? time / STRONGEST_AFTER : Math.max(0, 1 - (time - STRONGEST_AFTER) / DYING_DOWN);
}

export const WIND_DIRECTION = new Vector2(0.9, -0.43).normalize(); // x and z: across the picture people start with
export const STRONGEST_SPEED = 6.5; // campus units a second

/** How much of the open hall lies behind a point, as seen by the camera: 0 when it hides nothing in there. */
export const IN_FRONT_OF_HALL = `
float inFrontOfHall(vec3 place, vec4 hall) {
  vec3 ray = place - cameraPosition;
  vec3 one = (vec3(hall.x, 0.0, hall.y) - cameraPosition) / ray;
  vec3 other = (vec3(hall.z, 1.85, hall.w) - cameraPosition) / ray;
  vec3 first = min(one, other);
  vec3 last = max(one, other);
  float enters = max(max(first.x, first.y), first.z);
  float leaves = min(min(last.x, last.y), last.z);
  return leaves > 0.0 ? smoothstep(0.0, 0.8, (leaves - max(enters, 0.0)) * length(ray)) : 0.0;
}`;

const linesVertex = `
attribute vec4 chance;
uniform float travelled;
uniform float seconds;
uniform vec4 area;
uniform vec4 hall;
uniform vec2 direction;
uniform float roofOpen;
varying float strength;
${IN_FRONT_OF_HALL}
const float LONG = 34.0;
vec3 pointAt(float share) {
  float gone = fract(chance.x + travelled) * LONG - LONG * 0.5 - (1.0 - share) * (3.0 + 3.5 * chance.w);
  float aside = (chance.y - 0.5) * 24.0 + 0.3 * sin(gone * 0.7 + chance.z * 30.0);
  vec2 ground = area.xy + area.zw * 0.5 + direction * gone + vec2(-direction.y, direction.x) * aside;
  return vec3(ground.x, 2.3 + chance.z * 3.6 + 0.28 * sin(gone * 0.9 + chance.w * 20.0 + seconds * 0.6), ground.y);
}
void main() {
  float share = position.x + 0.5;
  vec3 place = pointAt(share);
  vec4 seen = viewMatrix * vec4(place, 1.0);
  vec2 along = (viewMatrix * vec4(pointAt(share + 0.02), 1.0)).xy - seen.xy;
  float taper = sin(share * 3.14159265);
  seen.xy += normalize(vec2(-along.y, along.x)) * position.y * 0.07 * taper;
  float gone = fract(chance.x + travelled);
  strength = taper * smoothstep(0.0, 0.2, gone) * smoothstep(1.0, 0.8, gone);
  strength *= 1.0 - inFrontOfHall(place, hall) * roofOpen;
  gl_Position = projectionMatrix * seen;
}`;
const linesFragment = `
uniform vec3 color;
uniform float wind;
varying float strength;
void main() {
  gl_FragColor = vec4(color, strength * min(1.0, wind * 1.5) * 0.6);
  #include <colorspace_fragment>
}`;

// Snow blown over the roofs in long veils.
const veilVertex = `
varying vec3 place;
void main() {
  place = (modelMatrix * vec4(position, 1.0)).xyz;
  gl_Position = projectionMatrix * viewMatrix * vec4(place, 1.0);
}`;
const veilFragment = `
uniform vec4 hall;
uniform vec2 direction;
uniform vec2 middle;
uniform float blown;
uniform float seconds;
uniform float wind;
uniform float roofOpen;
uniform float light;
varying vec3 place;
${IN_FRONT_OF_HALL}
float chanceAt(vec2 cell) { return fract(sin(dot(cell, vec2(127.1, 311.7))) * 43758.5453); }
float patches(vec2 at) {
  vec2 cell = floor(at);
  vec2 inside = smoothstep(0.0, 1.0, fract(at));
  return mix(mix(chanceAt(cell), chanceAt(cell + vec2(1.0, 0.0)), inside.x),
    mix(chanceAt(cell + vec2(0.0, 1.0)), chanceAt(cell + 1.0), inside.x), inside.y);
}
void main() {
  vec2 away = place.xz - middle;
  vec2 at = vec2(dot(away, direction) - blown, dot(away, vec2(-direction.y, direction.x)));
  at.y += 0.5 * sin(at.x * 0.35 + seconds * 0.2);
  float thick = 0.6 * patches(at * vec2(0.16, 0.7)) + 0.4 * patches(at * vec2(0.45, 1.9) + 7.0);
  float cover = smoothstep(0.32, 0.85, thick) * wind * (1.0 - smoothstep(12.0, 21.0, length(away)));
  cover *= 1.0 - inFrontOfHall(place, hall) * roofOpen;
  gl_FragColor = vec4(vec3(0.97, 0.985, 1.0) * light, cover * 0.85);
  #include <colorspace_fragment>
}`;

export interface Wind {
  object: Group;
  blow: (passed: number, wind: number, roofOpen: number) => void;
  /** 0 by day, 1 in the dark theme. */
  setNight: (night: number) => void;
  free: () => void;
}

export function buildWind(hall: HallSize, season: Season): Wind {
  const shared = {
    seconds: { value: 0 }, wind: { value: 0 }, roofOpen: { value: 0 }, direction: { value: WIND_DIRECTION },
    hall: { value: new Vector4(hall.left - 0.2, hall.back - 0.2, hall.right + 0.2, hall.front + 0.2) },
  };
  const travelled: IUniform<number> = { value: 0 };
  const blown: IUniform<number> = { value: 0 };
  const color: IUniform<Color> = { value: new Color() };
  const light: IUniform<number> = { value: 1 };
  const object = new Group();

  const strip = new PlaneGeometry(1, 1, 28, 1);
  const shape = new InstancedBufferGeometry();
  shape.index = strip.index;
  shape.setAttribute("position", strip.getAttribute("position"));
  shape.instanceCount = 26;
  shape.setAttribute("chance", new InstancedBufferAttribute(Float32Array.from({ length: 26 * 4 }, () => Math.random()), 4));
  const lines = new Mesh(shape, new ShaderMaterial({
    vertexShader: linesVertex, fragmentShader: linesFragment, transparent: true, depthWrite: false, side: DoubleSide,
    uniforms: { ...shared, travelled, color, area: { value: new Vector4(hall.left, hall.back, hall.right - hall.left, hall.front - hall.back) } },
  }));
  object.add(lines);

  const veil = season !== "winter" ? null : new Mesh(new PlaneGeometry(44, 44), new ShaderMaterial({
    vertexShader: veilVertex, fragmentShader: veilFragment, transparent: true, depthWrite: false, side: DoubleSide,
    uniforms: { ...shared, blown, light, middle: { value: new Vector2((hall.left + hall.right) / 2, (hall.back + hall.front) / 2) } },
  }));
  if (veil) {
    veil.rotation.x = -Math.PI / 2;
    veil.position.set((hall.left + hall.right) / 2, 2.5, (hall.back + hall.front) / 2);
    object.add(veil);
  }
  for (const part of object.children) part.frustumCulled = false;

  return {
    object,
    blow(passed, wind, roofOpen) {
      shared.seconds.value += passed;
      shared.wind.value = wind;
      shared.roofOpen.value = roofOpen;
      travelled.value = (travelled.value + (passed * (1.5 + wind * STRONGEST_SPEED * 1.3)) / 34) % 1;
      blown.value += passed * wind * STRONGEST_SPEED * 0.8;
    },
    setNight(night) {
      color.value.set("#7fa3c9").lerp(new Color("#a9bfe4"), night);
      light.value = 1 - night * 0.5;
    },
    free: () => { lines.material.dispose(); veil?.material.dispose(); },
  };
}

/** Trees lean and shake with the wind. Their shapes are joined in place, so the height of a point tells how far it swings. */
export function createSway(trees: MeshStandardMaterial[]) {
  const [wind, seconds]: IUniform<number>[] = [{ value: 0 }, { value: 0 }];
  for (const material of trees) {
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, { swayWind: wind, swaySeconds: seconds, swayDirection: { value: WIND_DIRECTION } });
      shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>
uniform float swayWind;
uniform float swaySeconds;
uniform vec2 swayDirection;`).replace("#include <begin_vertex>", `#include <begin_vertex>
float swing = max(0.0, position.y - 0.45) * swayWind;
transformed.xz += swayDirection * swing * (0.13 + 0.1 * sin(swaySeconds * 5.0 + position.x * 1.3 + position.z) + 0.04 * sin(swaySeconds * 11.0 + position.z * 3.0));`);
    };
  }
  return (passed: number, strength: number) => {
    wind.value = strength;
    seconds.value = (seconds.value + passed) % 3600;
  };
}
