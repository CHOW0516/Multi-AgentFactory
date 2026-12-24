// Where things stand on the campus floor. A pose is kept by its middle, so things turn on the spot.
import type { Object3D } from "three";

/** The middle and the turn, in campus units and radians. */
export interface Pose { x: number; z: number; angle: number }
/** `size` is the unturned width and depth. The object has its back left corner at the origin. */
interface Standing { object: Pick<Object3D, "position" | "rotation">; size: [number, number] }

/** What everything stands on. */
export const FLOOR = 0.08;

/** From the corner to the middle, once turned. */
const toMiddle = ([wide, deep]: [number, number], angle: number) => ({
  x: (wide / 2) * Math.cos(angle) + (deep / 2) * Math.sin(angle), z: (deep / 2) * Math.cos(angle) - (wide / 2) * Math.sin(angle),
});

export function standAt({ object, size }: Standing, { x, z, angle }: Pose, height = FLOOR) {
  const middle = toMiddle(size, angle);
  object.position.set(x - middle.x, height, z - middle.z);
  object.rotation.y = angle;
}

export function standsAt({ object, size }: Standing): Pose {
  const angle = object.rotation.y;
  const middle = toMiddle(size, angle);
  return { x: object.position.x + middle.x, z: object.position.z + middle.z, angle };
}

/** The same turn written closest to `from`, so it goes the short way round. */
export const nearTurn = (angle: number, from: number) => angle + Math.round((from - angle) / (Math.PI * 2)) * Math.PI * 2;

/** One step of a spring that goes a little past its goal. Returns the new place and speed. */
export function spring(at: number, speed: number, goal: number, passed: number): [at: number, speed: number] {
  for (let left = passed; left > 0; left -= 0.008) { // small steps, so a slow frame does not make it fly away
    const step = Math.min(left, 0.008);
    speed += (420 * (goal - at) - 24 * speed) * step;
    at += speed * step;
  }
  return [at, speed];
}
