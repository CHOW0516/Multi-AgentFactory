// Soft waves in the floor of the Agent map. The engine sends one out as it breathes in and one as it breathes out, and they fade before they reach the edges.
import { Color, Mesh, PlaneGeometry, ShaderMaterial } from "three";

const vertexShader = `
varying vec2 spot;
void main() {
  vec4 inWorld = modelMatrix * vec4(position, 1.0);
  spot = inWorld.xz;
  gl_Position = projectionMatrix * viewMatrix * inWorld;
}`;

// The slope of a wave decides its shade: the side to the light is bright, the other side lies in soft shadow.
const fragmentShader = `
uniform vec2 centre;
uniform vec3 crest;
uniform vec3 valley;
uniform float breaths;
uniform float strength;
uniform float depth;
varying vec2 spot;
const float TURN = 6.2831853;
const float WAVE_LENGTH = 3.0;
const float WAVES_A_BREATH = 2.0;
void main() {
  vec2 away = spot - centre;
  float angle = atan(away.y, away.x);
  float far = length(away);
  float bent = far + 0.16 * sin(angle * 2.0 + breaths * 0.9) + 0.07 * sin(angle * 5.0 - breaths * 0.6);
  float slope = sin((bent / WAVE_LENGTH - breaths * WAVES_A_BREATH) * TURN);
  float towardsLight = 0.72 + 0.28 * dot(away / max(far, 0.001), normalize(vec2(-0.6, 0.7)));
  float shade = slope * towardsLight;
  float fading = smoothstep(1.2, 2.8, far) * (1.0 - smoothstep(4.0, 15.0, far));
  gl_FragColor = vec4(shade > 0.0 ? crest : valley, abs(shade) * fading * strength * depth);
  #include <colorspace_fragment>
}`;

export function floorWaves([x, z]: [x: number, z: number]): Mesh<PlaneGeometry, ShaderMaterial> {
  const waves = new Mesh(new PlaneGeometry(40, 40), new ShaderMaterial({
    vertexShader, fragmentShader, transparent: true, depthWrite: false,
    uniforms: {
      centre: { value: [x, z] }, crest: { value: new Color() }, valley: { value: new Color() },
      breaths: { value: 0 }, strength: { value: 1 }, depth: { value: 0 },
    },
  }));
  waves.rotation.x = -Math.PI / 2;
  waves.position.set(x, -0.01, z);
  waves.renderOrder = -1; // under the shadows
  return waves;
}
