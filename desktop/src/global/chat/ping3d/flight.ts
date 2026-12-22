import type { Point } from "../ping-placement";

export interface Moving extends Point { vx: number; vy: number; ax: number; ay: number }
export interface Flight {
  /** Seconds spent crouching before the feet leave the ground. */
  wait: number;
  seconds: number;
  /** Where Ping is, `t` seconds after take-off. */
  at(t: number): Moving;
}

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** One axis from a place and speed to another, with no jolt at either end. */
function glide(from: number, v0: number, a0: number, to: number, v1: number, seconds: number) {
  const T = seconds, d = to - from - v0 * T - a0 * T * T / 2, v = v1 - v0 - a0 * T, a = -a0;
  const c3 = (10 * d - 4 * v * T + a * T * T / 2) / T ** 3;
  const c4 = (-15 * d + 7 * v * T - a * T * T) / T ** 4;
  const c5 = (6 * d - 3 * v * T + a * T * T / 2) / T ** 5;
  return (t: number) => [
    from + v0 * t + a0 * t * t / 2 + c3 * t ** 3 + c4 * t ** 4 + c5 * t ** 5,
    v0 + a0 * t + 3 * c3 * t ** 2 + 4 * c4 * t ** 3 + 5 * c5 * t ** 4,
    a0 + 6 * c3 * t + 12 * c4 * t ** 2 + 20 * c5 * t ** 3,
  ];
}

/**
 * Near places are a hop, far ones a flight in an arc; further takes longer, but never in proportion.
 * Already in the air, the new path carries on from the current speed instead of starting over.
 */
export function planFlight(from: Moving, to: Point, inAir: boolean): Flight {
  const dx = to.x - from.x, dy = to.y - from.y, distance = Math.hypot(dx, dy), hop = distance < 180;
  const seconds = hop ? 0.34 + distance / 600 : clamp(0.36 + Math.sqrt(distance) * 0.028, 0.6, 1.5);
  if (inAir) {
    const T = Math.max(0.42, seconds);
    const x = glide(from.x, from.vx, from.ax, to.x, 0, T), y = glide(from.y, from.vy, from.ay, to.y, 120, T);
    return { wait: 0, seconds: T, at: (t) => join(x(t), y(t)) };
  }
  // Leaves at part of the average speed, arrives slower: launch, cruise, brake
  const launch = hop ? 1 : 0.5, brake = hop ? 1 : 0.12;
  const x = glide(from.x, dx / seconds * launch, 0, to.x, dx / seconds * brake, seconds);
  const y = glide(from.y, dy / seconds * launch, 0, to.y, dy / seconds * brake, seconds);
  const arc = (lift: number) => (t: number) => {
    const p = t / seconds, [py, vy, ay] = y(t);
    return join(x(t), [py - lift * 4 * p * (1 - p), vy - lift * 4 * (1 - 2 * p) / seconds, ay + lift * 8 / seconds ** 2]);
  };
  // Fly lower rather than off the top of the window
  const ceiling = Math.min(4, from.y, to.y);
  let lift = hop ? 18 + distance * 0.2 : clamp(distance * 0.14, 44, 130);
  for (let i = 0; i < 8 && highest(arc(lift), seconds) < ceiling; i++) lift *= 0.6;
  return { wait: hop ? 0.16 : 0.3, seconds, at: arc(lift) };
}

function join([x, vx, ax]: number[], [y, vy, ay]: number[]): Moving { return { x, y, vx, vy, ax, ay }; }
function highest(at: (t: number) => Moving, seconds: number) {
  let top = Infinity;
  for (let i = 1; i < 12; i++) top = Math.min(top, at(seconds * i / 12).y);
  return top;
}
