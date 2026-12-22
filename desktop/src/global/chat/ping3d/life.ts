import type { Pose } from "./draw";

/** How Ping feels: a face that stays until the next feeling. */
export type Mood = "calm" | "happy" | "excited" | "curious" | "worried" | "focus" | "bliss" | "drowsy" | "asleep";
/** What Ping does: a short movement with an end. */
export type Act = "hop" | "cheer" | "nod" | "shake" | "scan" | "read" | "spin" | "rewind" | "tilt" | "sway" | "weigh"
  | "ponder" | "greet" | "peek" | "startle" | "stretch" | "travel" | "land" | "perk";
export interface Reaction { act: Act; mood: Mood }

export const MOODS: Record<Mood, Partial<Pose>> = {
  calm: {},
  happy: { cheer: 0.55, smile: 1.25 },
  excited: { cheer: 0.3, mouth: 0.75, pupil: 1.12, smile: 1.2 },
  curious: { pupil: 1.14, smile: 0.6, mouth: 0.14, roll: 0.09 },
  worried: { brow: -0.6, smile: -0.9, pupil: 0.84 },
  focus: { brow: 0.55, lid: 0.12, smile: 0.35 },
  bliss: { lid: 1, cheer: 1, mouth: 0.3, smile: 1.2 },
  drowsy: { lid: 0.55, smile: 0.5, pitch: 0.06, stretch: 0.98 },
  asleep: { lid: 1, smile: 0.4, pitch: 0.12, stretch: 0.94 },
};

const wave = (p: number, times: number) => Math.sin(p * Math.PI * 2 * times);
const swell = (p: number) => Math.sin(Math.min(1, Math.max(0, p)) * Math.PI);
const ease = (p: number) => p < 0.5 ? 4 * p ** 3 : 1 - (2 - 2 * p) ** 3 / 2;

/** Crouch, leave the ground, land and give. Every jump is built from this. */
function jump(p: number, height: number): Partial<Pose> {
  if (p < 0.24) return { stretch: -0.22 * swell(p / 0.34) };
  if (p < 0.72) {
    const air = (p - 0.24) / 0.48;
    return { y: height * 4 * air * (1 - air), stretch: 0.14 * Math.abs(1 - 2 * air), feet: swell(air) };
  }
  return { stretch: -0.2 * swell((p - 0.72) / 0.28) };
}
const hops = (p: number, count: number, height: number) => p >= 1 ? {} : jump(p * count % 1, height);

/**
 * `at` takes 0 to 1. Position, turn and stretch add to the mood; face values replace it.
 */
export const ACTS: Record<Act, { seconds: number; at(p: number): Partial<Pose> }> = {
  hop: { seconds: 0.72, at: (p) => jump(p, 0.5) },
  cheer: { seconds: 1.5, at: (p) => ({ ...hops(p, 2, 0.85), yaw: p > 0.5 ? ease((p - 0.5) * 2) * Math.PI * 2 : 0, mouth: 1 }) },
  nod: { seconds: 0.62, at: (p) => ({ pitch: 0.24 * Math.abs(wave(p, 1)), stretch: -0.05 * Math.abs(wave(p, 1)) }) },
  shake: { seconds: 0.6, at: (p) => ({ yaw: 0.42 * wave(p, 2) * (1 - p) }) },
  scan: { seconds: 2, at: (p) => ({ yaw: 0.55 * wave(p, 1), lookX: wave(p, 1), lookY: 0.1 }) },
  read: { seconds: 1.8, at: (p) => ({ lookX: -0.8 + 1.6 * (p * 3 % 1), lookY: 0.2 - Math.floor(p * 3) * 0.3, pitch: 0.08 }) },
  spin: { seconds: 0.9, at: (p) => ({ ...jump(p, 0.45), yaw: ease(p) * Math.PI * 2 }) },
  rewind: { seconds: 1, at: (p) => ({ yaw: -ease(p) * Math.PI * 2, roll: -0.12 * swell(p) }) },
  tilt: { seconds: 1.1, at: (p) => ({ roll: 0.24 * swell(p), stretch: 0.04 * swell(p) }) },
  sway: { seconds: 2, at: (p) => ({ roll: 0.17 * wave(p, 2), x: -0.05 * wave(p, 2) }) },
  weigh: { seconds: 1.1, at: (p) => ({ stretch: -0.19 * swell(p * 1.6) + 0.1 * swell((p - 0.6) / 0.4) }) },
  ponder: { seconds: 1.7, at: (p) => ({ roll: -0.13 * swell(p), lookX: 0.55, lookY: 0.9, pitch: -0.1 * swell(p) }) },
  greet: { seconds: 1.2, at: (p) => ({ ...jump(Math.min(1, p * 1.6), 0.4), roll: p > 0.55 ? 0.16 * wave((p - 0.55) / 0.45, 1.5) : 0, mouth: 0.7 }) },
  peek: { seconds: 0.95, at: (p) => ({ stretch: -0.34 * swell(p / 0.45) + 0.2 * swell((p - 0.45) / 0.5), pupil: p > 0.4 ? 1.2 : 0.9 }) },
  startle: { seconds: 0.55, at: (p) => ({ ...jump(0.24 + p * 0.76, 0.35), pupil: 0.7, lid: 0 }) },
  stretch: { seconds: 1.5, at: (p) => ({ stretch: 0.2 * swell(p), lid: 0.85 * swell(p), mouth: 0.8 * swell(p), pitch: -0.12 * swell(p) }) },
  travel: { seconds: 0.72, at: (p) => hops(p, 3, 0.34) },
  land: { seconds: 0.5, at: (p) => ({ stretch: -0.3 * swell(p * 1.7) + 0.1 * swell((p - 0.55) / 0.45) }) },
  perk: { seconds: 0.4, at: (p) => ({ stretch: 0.09 * swell(p), pupil: 1.16 }) },
};

/** Each section of the app gets its own entrance, matched to the work done there. */
const PAGES: Record<string, Reaction> = {
  "": { act: "scan", mood: "focus" },                 // factory floor: look over the machines
  dashboards: { act: "nod", mood: "happy" },          // go through the numbers
  orders: { act: "read", mood: "focus" },
  mailbox: { act: "peek", mood: "curious" },          // pop up to see what arrived
  schedule: { act: "sway", mood: "calm" },            // tick, tock
  materials: { act: "weigh", mood: "calm" },          // feel the load
  quotations: { act: "ponder", mood: "curious" },     // work out a price
  "line-simulator": { act: "spin", mood: "excited" },
  "agent-map": { act: "greet", mood: "happy" },       // say hello to the other agents
  history: { act: "rewind", mood: "curious" },
  settings: { act: "tilt", mood: "curious" },
  "agent-chat": { act: "greet", mood: "happy" },
  approvals: { act: "tilt", mood: "focus" },
};
export function pageReaction(pathname: string): Reaction {
  return PAGES[pathname.split("/")[1] ?? ""] ?? { act: "hop", mood: "calm" };
}

/** What Ping makes of the thing just clicked, or null when it is not worth a reaction. */
export function controlReaction(target: Element): Reaction | null {
  const control = target.closest("button, a, input, select, [role=option], [role=tab], tr.clickable, summary");
  if (!control || control.closest(".ping-launcher-area")) return null;
  if (control.matches(".button-danger")) return { act: "startle", mood: "worried" };
  if (control instanceof HTMLInputElement) {
    if (control.type !== "checkbox" && control.type !== "radio") return null;
    return control.checked ? { act: "nod", mood: "happy" } : { act: "shake", mood: "calm" };
  }
  if (control.matches(".button-primary")) return { act: "hop", mood: "focus" };
  if (control.matches("[role=option], [role=tab]")) return { act: "nod", mood: "curious" };
  if (control.matches("tr.clickable")) return { act: "perk", mood: "curious" };
  return null;
}

export const DROWSY_AFTER = 70, ASLEEP_AFTER = 120;  // seconds without the pointer or keyboard

/** Milliseconds between frames. The calmer Ping is, the less it draws. */
export function frameGap(state: { hidden: boolean; moving: boolean; asleep: boolean }): number {
  if (state.hidden) return Infinity;
  if (state.moving) return 15;   // about 60 a second, also on 120 Hz screens
  return state.asleep ? 80 : 33;
}
