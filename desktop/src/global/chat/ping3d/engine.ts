import { createPainter, REST, STAGE, type Painter, type Pose } from "./draw";
import { ACTS, ASLEEP_AFTER, DROWSY_AFTER, frameGap, MOODS, type Act, type Mood, type Reaction } from "./life";

type Key = keyof Pose;
const KEYS = Object.keys(REST) as Key[];
const ADDED = new Set<Key>(["x", "y", "roll", "yaw", "pitch", "stretch"]);
/** Seconds to arrive, and damping (below 1 overshoots). Eyes lead, the head follows, the stem lags. */
const SPRINGS: Partial<Record<Key, [response: number, damping: number]>> = {
  y: [0.06, 1], x: [0.2, 1], stretch: [0.2, 0.5], roll: [0.34, 0.62], yaw: [0.26, 0.9], pitch: [0.34, 0.75],
  lookX: [0.13, 1], lookY: [0.13, 1], lid: [0.07, 1], stem: [0.5, 0.28], feet: [0.18, 0.7],
};
const IDLE_ACTS: Act[] = ["scan", "sway", "stretch", "hop", "tilt", "perk", "ponder"];
const clamp = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));
const between = (low: number, high: number) => low + Math.random() * (high - low);
const now = () => performance.now() / 1000;

export interface PingEngine {
  /** Puts the canvas in `host`. Returns the way to take it out again. */
  attach(host: HTMLElement, onLost: () => void): () => void;
  react(reaction: Partial<Reaction>, seconds?: number): void;
  /** Look at a point on the screen, or back at the pointer. */
  look(at: { x: number; y: number } | null, seconds?: number): void;
  set(state: Partial<Settings>): void;
}
interface Settings { dragging: boolean; pressed: boolean; working: boolean; talking: boolean; gaze: "left" | "right" | "up" | "down" | null }

function createEngine(): PingEngine | null {
  const canvas = document.createElement("canvas");
  canvas.className = "ping-canvas";
  canvas.style.width = `${STAGE.width}px`;
  canvas.style.height = `${STAGE.height}px`;
  const painter: Painter | null = createPainter(canvas);
  if (!painter) return null;

  const pose: Pose = { ...REST };
  const speed = Object.fromEntries(KEYS.map((key) => [key, 0])) as unknown as Pose;
  const settings: Settings = { dragging: false, pressed: false, working: false, talking: false, gaze: null };
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  let host: HTMLElement | null = null, lost = () => {}, dead = false;
  let act: { name: Act; from: number } | null = null;
  let mood: Mood = "calm", moodEnds = 0;
  let spot: { x: number; y: number; until: number } | null = null;
  const pointer = { x: 0, y: 0, at: -99, vx: 0, turns: 0 };
  let input = now(), nextBlink = now() + 3, nextIdle = now() + 8, blinkAt = -1, dizzyUntil = 0, stroke = 0, over = false;
  let frame = 0, timer = 0, last = 0, moving = false;

  // Drop resolution, then give up and show the sprite. Only when most frames stay slow for seconds: one busy page is not a slow machine
  const ratios = [Math.min(2, window.devicePixelRatio || 1), 1];
  let slow = 0, counted = 0, strikes = 0;
  painter.resize(ratios[0]);

  function currentMood(t: number): Mood {
    const quiet = t - input;
    if (settings.dragging) return "excited";
    if (settings.working) return "focus";
    if (t < moodEnds) return mood;
    return quiet > ASLEEP_AFTER ? "asleep" : quiet > DROWSY_AFTER ? "drowsy" : "calm";
  }

  function target(t: number): Pose {
    const feeling = currentMood(t);
    const goal: Pose = { ...REST, ...MOODS[feeling] };
    const asleep = feeling === "asleep" || feeling === "bliss";

    // Eyes: a spot Ping was told to look at, else a side, else the pointer while it is fresh
    if (spot && t > spot.until) spot = null;
    const at = spot ?? (t - pointer.at < 3 ? pointer : null);
    if (settings.gaze) {
      goal.lookX = settings.gaze === "left" ? -1 : settings.gaze === "right" ? 1 : 0;
      goal.lookY = settings.gaze === "up" ? 1 : settings.gaze === "down" ? -1 : 0;
    } else if (at && host && !asleep) {
      const box = host.getBoundingClientRect();
      const dx = at.x - (box.left + box.width / 2), dy = at.y - (box.top + box.height * 0.3);
      const reach = Math.max(90, Math.hypot(dx, dy));
      const pull = Math.min(1, reach / 260);
      goal.lookX = dx / reach * pull;
      goal.lookY = -dy / reach * pull;
    }
    goal.yaw += goal.lookX * 0.42;
    goal.pitch -= goal.lookY * 0.16;

    // Breathing, slower and deeper asleep
    goal.stretch += feeling === "asleep" ? Math.sin(t * 1.5) * 0.028 : Math.sin(t * 2.5) * 0.013;
    if (settings.talking) goal.mouth = 0.25 + 0.5 * Math.abs(Math.sin(t * 13) * Math.sin(t * 7.3));
    if (settings.working) { goal.roll += Math.sin(t * 3) * 0.07; goal.lookY = 0.7; goal.lookX = Math.sin(t * 1.5) * 0.7; }

    if (act) {
      const p = (t - act.from) / ACTS[act.name].seconds;
      const step = ACTS[act.name].at(Math.min(1, p));
      for (const key in step) {
        const k = key as Key;
        goal[k] = ADDED.has(k) ? goal[k] + step[k]! : step[k]!;
      }
      if (p >= 1) {
        act = null;
        const turns = Math.round(pose.yaw / (Math.PI * 2)) * Math.PI * 2;  // a full spin ends where it began
        goal.yaw -= Math.round(goal.yaw / (Math.PI * 2)) * Math.PI * 2;
        pose.yaw -= turns;
      }
    }

    if (settings.dragging) {
      goal.roll = clamp(-pointer.vx * 0.0007, 0.6);
      goal.stretch = 1.1;
      goal.feet = 1;
      pointer.vx *= 0.9;
    } else if (settings.pressed) goal.stretch = 0.84;
    if (t < dizzyUntil) { goal.dizzy = 1; goal.smile = -0.4; goal.roll += Math.sin(t * 7) * 0.14; }

    if (t > nextBlink) { blinkAt = t; nextBlink = t + (Math.random() < 0.15 ? 0.28 : between(2.6, 6.8)); }
    if (t - blinkAt < 0.13) goal.lid = 1;
    goal.stem = -goal.roll * 0.6 - speed.yaw * 0.03;
    return goal;
  }

  function advance(goal: Pose, dt: number) {
    moving = act !== null || settings.dragging || settings.talking || settings.working;
    const steps = Math.ceil(dt / 0.008), h = dt / steps;
    for (const key of KEYS) {
      const [response, damping] = SPRINGS[key] ?? [0.22, 1];
      const k = (2 * Math.PI / response) ** 2, c = 4 * Math.PI * damping / response;
      for (let i = 0; i < steps; i++) {
        speed[key] = (speed[key] + (goal[key] - pose[key]) * k * h) / (1 + c * h + k * h * h);
        pose[key] += speed[key] * h;
      }
      if (Math.abs(speed[key]) > 0.12) moving = true;
    }
  }

  function draw(time: number) {
    frame = 0;
    if (!host || dead) return;
    const t = time / 1000, elapsed = t - last;
    if (still.matches) {
      // Reduced motion: the face changes, nothing moves
      Object.assign(pose, REST, MOODS[settings.working ? "focus" : t < moodEnds ? mood : "calm"]);
      painter!.draw(pose, 0);
      if (t < moodEnds) timer = window.setTimeout(wake, (moodEnds - t) * 1000 + 50);
      return;
    }
    if (elapsed < 0.013) { frame = requestAnimationFrame(draw); return; }
    if (moving && elapsed < 0.5) {
      if (elapsed > 0.034) slow++;
      if (++counted === 90) {
        strikes = slow > 60 ? strikes + 1 : 0;
        slow = counted = 0;
        if (strikes === 2) {
          strikes = 0;
          ratios.shift();
          if (!ratios.length) { stop(); dead = true; lost(); return; }
          painter!.resize(ratios[0]);
        }
      }
    }
    last = t;
    if (t > nextIdle) {
      nextIdle = t + between(7, 16);
      if (!act && !settings.dragging && currentMood(t) === "calm") play(IDLE_ACTS[Math.floor(Math.random() * IDLE_ACTS.length)]);
    }
    advance(target(t), Math.min(elapsed, 0.05));
    painter!.draw(pose, t);
    plan();
  }

  function plan() {
    if (frame || !host || dead) return;
    window.clearTimeout(timer);
    const gap = frameGap({ hidden: document.hidden, moving, asleep: now() - input > ASLEEP_AFTER });
    if (gap === Infinity) return;
    if (gap < 20) frame = requestAnimationFrame(draw);
    else timer = window.setTimeout(() => { frame = requestAnimationFrame(draw); }, gap - 8);
  }
  /** Skip the wait for the next slow frame: something just happened. */
  function wake() {
    if (frame || !host || dead || document.hidden) return;
    window.clearTimeout(timer);
    frame = requestAnimationFrame(draw);
  }
  function stop() { cancelAnimationFrame(frame); window.clearTimeout(timer); frame = 0; }

  function play(name: Act) {
    if (act) pose.yaw -= Math.round(pose.yaw / (Math.PI * 2)) * Math.PI * 2;
    act = { name, from: now() };
    nextIdle = now() + between(7, 16);
    moving = true;
    wake();
  }
  function feel(next: Mood, seconds: number) { mood = next; moodEnds = now() + seconds; wake(); }

  function active() {
    const t = now(), away = t - input;
    input = t;
    if (away > ASLEEP_AFTER && !still.matches) { feel("curious", 1.6); play("startle"); }
    else if (away > DROWSY_AFTER) wake();
  }
  function onMove(event: PointerEvent) {
    active();
    if (event.pointerType === "touch" && !settings.dragging) return;
    const t = now(), dt = Math.max(0.008, t - pointer.at), dx = event.clientX - pointer.x;
    const vx = clamp(dx / dt, 2500);
    if (settings.dragging && Math.abs(vx) > 500 && Math.sign(vx) !== Math.sign(pointer.vx)) pointer.turns++;
    if (dt < 0.2) pointer.vx = pointer.vx * 0.6 + vx * 0.4;
    // Stroking Ping without pressing
    const inside = host?.parentElement?.contains(event.target as Node) ?? false;  // the button around the stage
    if (inside && !over && !settings.dragging) { stroke = 0; if (t > moodEnds) feel("curious", 0.8); if (!act) play("perk"); }
    over = inside;
    if (inside && !event.buttons) {
      stroke += Math.abs(dx);
      if (stroke > 260) { stroke = 120; feel("bliss", 1.3); if (!act) play("sway"); }
    }
    pointer.x = event.clientX; pointer.y = event.clientY; pointer.at = t;
  }

  canvas.addEventListener("webglcontextlost", () => { dead = true; stop(); lost(); });  // shortcut: sprite until reload, restore the context if this shows up in practice
  document.addEventListener("visibilitychange", () => { stop(); last = now(); wake(); });
  still.addEventListener("change", wake);
  window.addEventListener("pointermove", onMove, { passive: true });
  window.addEventListener("keydown", active, { passive: true });
  window.addEventListener("wheel", active, { passive: true });

  return {
    attach(next, onLost) {
      host = next;
      lost = onLost;
      last = now();
      next.append(canvas);
      if (dead) onLost(); else wake();
      return () => { if (host === next) { host = null; stop(); canvas.remove(); } };
    },
    react(reaction, seconds = 2.4) {
      if (reaction.mood) feel(reaction.mood, seconds);
      if (reaction.act && !still.matches) play(reaction.act);
    },
    look(at, seconds = 1.2) { spot = at && { ...at, until: now() + seconds }; wake(); },
    set(next) {
      const wasDragging = settings.dragging;
      Object.assign(settings, next);
      if (next.dragging && !wasDragging) { pointer.turns = 0; act = null; }
      if (next.dragging === false && wasDragging) {
        if (pointer.turns > 5) dizzyUntil = now() + 2.2;
        if (!still.matches) play("land");
      }
      wake();
    },
  };
}

/** One canvas for the whole app: Ping's button is rebuilt on every page, Ping is not. */
let engine: PingEngine | null | undefined;
export function pingEngine(): PingEngine | null {
  if (engine === undefined) engine = createEngine();
  return engine;
}
