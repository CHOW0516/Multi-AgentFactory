// What "Edit floor" draws on the floor: the grid, the outlines under items and the haze over everything outside.
// All of it is worked out by the graphics card, so nothing is rebuilt while an item moves.
import { Color, CustomBlending, Group, Mesh, OneFactor, PlaneGeometry, ShaderMaterial, Vector2, Vector3, ZeroFactor } from "three";

const flat = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2);

const onTheFloor = `
uniform vec2 size;
uniform float reach; // drawn this far around it
varying vec2 at;
void main() {
  at = position.xz * (size + reach * 2.0);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(at.x, 0.0, at.y, 1.0);
}`;

function drawn(fragmentShader: string, uniforms: Record<string, { value: unknown }>, order: number) {
  const mesh = new Mesh(flat, new ShaderMaterial({
    vertexShader: onTheFloor, fragmentShader, transparent: true, depthWrite: false,
    uniforms: { size: { value: new Vector2(1, 1) }, reach: { value: 0 }, color: { value: new Color() }, ...uniforms },
  }));
  mesh.renderOrder = order;
  mesh.frustumCulled = false; // its real size is known only to the graphics card
  mesh.visible = false;
  return mesh;
}
export type Mark = ReturnType<typeof drawn>;

/** A rounded rectangle: an outline of `line` pixels, a `fill`, or with `soft` a shadow. */
export function floorMark({ fill = 0, line = 0, soft = 0 }, order: number): Mark {
  const mark = drawn(`
uniform vec2 size;
uniform vec3 color;
uniform float fill;
uniform float line;
uniform float soft;
uniform float strength;
varying vec2 at;
void main() {
  float corner = min(0.045, min(size.x, size.y) * 0.45);
  vec2 past = abs(at) - size * 0.5 + corner;
  float away = length(max(past, 0.0)) + min(max(past.x, past.y), 0.0) - corner;
  float pixel = max(fwidth(away), 1e-5);
  float inside = soft > 0.0 ? 1.0 - smoothstep(-soft, soft, away) : 1.0 - smoothstep(-pixel, pixel, away);
  float edge = line > 0.0 ? 1.0 - smoothstep(line * 0.5 - 0.5, line * 0.5 + 0.5, abs(away) / pixel) : 0.0;
  gl_FragColor = vec4(color, max(inside * fill, edge) * strength);
  #include <colorspace_fragment>
}`, { fill: { value: fill }, line: { value: line }, soft: { value: soft }, strength: { value: 0 } }, order);
  mark.material.uniforms.reach.value = 0.35;
  return mark;
}

/** A line every cell and a clearer one every ten. The cells show best around the item being placed. */
export function floorGrid(): Mark {
  return drawn(`
uniform vec2 size;
uniform vec3 color;
uniform vec3 near; // x, z and how strongly
uniform float strength;
varying vec2 at;
float lines(vec2 cell, float wide) {
  vec2 pixel = fwidth(cell);
  vec2 away = abs(fract(cell - 0.5) - 0.5) / pixel;
  return (1.0 - smoothstep(wide - 0.5, wide + 0.5, min(away.x, away.y))) * (1.0 - smoothstep(0.2, 0.55, max(pixel.x, pixel.y)));
}
void main() {
  vec2 cell = (at + size * 0.5) / 0.1;
  vec2 past = abs(at) - size * 0.5;
  float border = 1.0 - smoothstep(0.7, 1.7, abs(max(past.x, past.y)) / max(fwidth(max(past.x, past.y)), 1e-5));
  float close = near.z * (1.0 - smoothstep(0.5, 2.6, distance(at, near.xy)));
  float shown = max(max(lines(cell, 0.5) * mix(0.07, 0.4, close), lines(cell / 10.0, 0.7) * mix(0.2, 0.5, close)), border * 0.55);
  gl_FragColor = vec4(color, shown * strength);
  #include <colorspace_fragment>
}`, { near: { value: new Vector3() }, strength: { value: 0 } }, -5);
}

/** Lies over everything drawn before it, which is only what stands outside the hall. */
export function veil() {
  const mesh = new Mesh(new PlaneGeometry(2, 2), new ShaderMaterial({
    vertexShader: "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: `
uniform vec3 color;
uniform float strength;
void main() {
  gl_FragColor = vec4(color, strength);
  #include <colorspace_fragment>
}`,
    // Not marked transparent, because those things are drawn last, after the hall.
    blending: CustomBlending, blendSrcAlpha: ZeroFactor, blendDstAlpha: OneFactor, depthTest: false, depthWrite: false,
    uniforms: { color: { value: new Color() }, strength: { value: 0 } },
  }));
  mesh.frustumCulled = false;
  const group = new Group();
  group.renderOrder = -1;
  group.add(mesh);
  return { group, material: mesh.material, free: () => { mesh.geometry.dispose(); mesh.material.dispose(); } };
}
