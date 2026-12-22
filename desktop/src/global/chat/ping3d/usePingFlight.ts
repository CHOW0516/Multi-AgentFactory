import { useCallback, useLayoutEffect, type RefObject } from "react";
import type { Point } from "../ping-placement";
import { planFlight, type Flight, type Moving } from "./flight";
import { livePing } from "./useLivePing";

// Kept outside React: Ping's button is rebuilt on every page, and a guide step often opens one mid-flight
let state: { at: Moving; to: Point; trip: string | null; phase: "rest" | "follow" | "crouch" | "air"; clock: number; flight: Flight | null; frame: number; last: number } | null = null;

const resting = (at: Point): Moving => ({ ...at, vx: 0, vy: 0, ax: 0, ay: 0 });

/**
 * Carries Ping between home and the spots the guide points at. React places the button at `to` straight
 * away; this only offsets it with a transform on the way there, so the page is never laid out again.
 * `trip` names the errand: the spot moving under Ping during one errand is followed, not flown to.
 * It is null while the user has Ping in hand. Returns a way to drop the flight on the spot.
 */
export function usePingFlight(area: RefObject<HTMLElement>, to: Point, trip: string | null) {
  const stop = useCallback(() => {
    if (!state) return;
    cancelAnimationFrame(state.frame);
    state.frame = 0;
    if (state.phase === "crouch" || state.phase === "air") livePing()?.set({ flight: null });
    state.phase = "rest";
    state.flight = null;
    if (area.current) { area.current.style.transform = ""; delete area.current.dataset.flying; }
  }, [area]);

  useLayoutEffect(() => {
    const now = state ??= { at: resting(to), to, trip, phase: "rest", clock: 0, flight: null, frame: 0, last: 0 };
    const node = area.current, before = now.trip, moved = to.x !== now.to.x || to.y !== now.to.y;
    now.trip = trip;
    now.to = { x: to.x, y: to.y };
    if (!node) return;
    const busy = now.phase !== "rest";
    // At home, Ping only moves by hand or with the window: no flight
    if (trip === null || (trip === "home" && (before === "home" || before === null) && !busy)) {
      if (busy) stop();
      now.at = resting(to);
      return;
    }
    if (!moved && !busy) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      now.at = resting(to);
      node.animate?.([{ opacity: 0 }, { opacity: 1 }], 160);
      return;
    }
    const distance = Math.hypot(to.x - now.at.x, to.y - now.at.y);
    if (now.phase === "air") {
      if (moved) { now.flight = planFlight(now.at, to, true); now.clock = 0; }
    } else if (now.phase !== "crouch") {
      if (distance < 12 || (trip === before && distance < 400)) now.phase = "follow";
      else {
        now.phase = "crouch";
        now.clock = 0;
        now.at = resting(now.at);
      }
    }
    if (now.phase !== "follow") node.dataset.flying = "true";
    show();
    if (!now.frame) { now.last = performance.now(); now.frame = requestAnimationFrame(step); }

    function show() {
      node!.style.transform = `translate3d(${(now.at.x - now.to.x).toFixed(2)}px, ${(now.at.y - now.to.y).toFixed(2)}px, 0)`;
    }
    function step(time: number) {
      const dt = Math.min(0.05, Math.max(0, time - now.last) / 1000);
      now.last = time;
      now.clock += dt;
      const goal = now.to, gapX = goal.x - now.at.x, gapY = goal.y - now.at.y, gap = Math.hypot(gapX, gapY) || 1;
      if (now.phase === "follow") {
        // Critically damped, so Ping stays by a spot that scrolls and never swings past it
        const w = 2 * Math.PI / 0.28, ease = Math.exp(-w * dt);
        for (const [axis, speed] of [["x", "vx"], ["y", "vy"]] as const) {
          const off = now.at[axis] - goal[axis], push = (now.at[speed] + w * off) * dt;
          now.at[axis] = goal[axis] + (off + push) * ease;
          now.at[speed] = (now.at[speed] - w * push) * ease;
        }
        if (gap < 0.4 && Math.hypot(now.at.vx, now.at.vy) < 8) { now.at = resting(goal); stop(); return; }
      } else {
        if (now.phase === "crouch") {
          // The way is planned at take-off: the page may still be scrolling the spot into view
          now.flight ??= planFlight(now.at, goal, false);
          if (now.clock >= now.flight.wait) {
            now.flight = planFlight(now.at, goal, false);
            now.phase = "air";
            now.clock = 0;
          }
        } else if (now.clock >= now.flight!.seconds) {
          now.at = resting(goal);
          stop();
          livePing()?.react({ act: "land", mood: "happy" }, 1.4);
          livePing()?.react(now.trip === "home" ? { act: "plop", mood: "proud" } : { act: "beckon", mood: "excited" }, 1.8, 0.45);
          return;
        } else now.at = now.flight!.at(now.clock);
        const { vx, vy, ax } = now.at;
        livePing()?.set({ flight: { grounded: now.phase === "crouch", x: gapX / gap, y: gapY / gap, vx, vy, ax } });
      }
      show();
      now.frame = requestAnimationFrame(step);
    }
  }, [area, stop, to.x, to.y, trip]);

  // Rebuilt mid-flight: hold the frame here, the next button carries on from it
  useLayoutEffect(() => () => { if (state) { cancelAnimationFrame(state.frame); state.frame = 0; } }, []);
  return stop;
}
