// Steps move as a row of cards: equal cards side by side slide one way, at one speed, with the steps in between passing by.
// It is the same movement when you press a step on the progress line and when the order goes on to its next step while
// you look at it. The movement is in step-move.css.
import "./step-move.css";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import type { OrderDetail, StageKey } from "../../api/types";
import { STAGE_KEYS } from "./OrderProgress";

/** The steps an order went through since `before`, the new one last. Empty when it did not move on. */
export function stepsForward(before: OrderDetail | undefined, after: OrderDetail | undefined): StageKey[] {
  const from = before?.progress?.current_stage;
  const to = after?.progress?.current_stage;
  if (!from || !to || before?.id !== after?.id) return [];
  return STAGE_KEYS.slice(STAGE_KEYS.indexOf(from) + 1, STAGE_KEYS.indexOf(to) + 1);
}

export type StepMove = "forward" | "back";
const SCROLL_MILLISECONDS = 450;
let newestMovement: ViewTransition | null = null;

/** Tells the movement how many places the row goes, and where the old step was, so that every card has the same height. */
function measureRow(change: () => void, places: number) {
  const style = document.documentElement.style;
  const step = () => document.querySelector(".order-step")?.getBoundingClientRect();
  const before = step();
  flushSync(change);
  const after = step();
  style.setProperty("--row-places", String(places));
  style.setProperty("--step-old-height", `${before?.height ?? 0}px`);
  if (before && after) { // the row shrinks towards the middle of what is seen of it, so it stays clear of the progress line
    const seenBottom = Math.min(before.bottom, after.bottom, window.innerHeight);
    style.setProperty("--step-middle", `${Math.round((Math.max(0, after.top) + seenBottom) / 2 - after.top)}px`);
  }
  style.setProperty("--step-old-shift", `${(before?.top ?? 0) - (after?.top ?? 0)}px`);
}

/** False when this computer or this moment shows no movement. */
function cardsCanMove(): boolean {
  const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  return !still && Boolean(document.startViewTransition) && document.visibilityState === "visible";
}

/** Runs `change` as a movement of cards. False when this computer shows no movement; then nothing was changed yet. */
export function moveCards(kind: StepMove, change: () => void, finished: () => void, places = 1): boolean {
  if (!cardsCanMove()) return false;
  const root = document.documentElement;
  root.dataset.stepMove = kind;
  const movement = document.startViewTransition(() => measureRow(change, places));
  newestMovement = movement;
  movement.ready.catch(() => {}); // the window was hidden or another movement began: the new page shows at once
  void movement.finished.finally(() => {
    if (newestMovement !== movement) return;
    delete root.dataset.stepMove;
    finished();
  });
  return true;
}

/** Where the step stands in the window: seen from its top, only partly (scrolled down to its buttons), or not at all. */
function stepInWindow(): { step: Element; seen: "whole" | "partly" | "not" } | null {
  const step = document.querySelector(".order-step");
  if (!step) return null;
  const { top, bottom } = step.getBoundingClientRect();
  const pageTop = document.querySelector(".shell-topbar")?.getBoundingClientRect().bottom ?? 0;
  return { step, seen: bottom <= pageTop || top >= window.innerHeight ? "not" : top < pageTop ? "partly" : "whole" };
}

/** Holds the old order on screen until the cards move, then swaps in the new one behind them. `reading` is the step on screen. */
export function useStepMove(latest: OrderDetail | undefined, reading: string | null): { shownOrder: OrderDetail | undefined; passingSteps: StageKey[] } {
  const [shown, setShown] = useState(latest);
  const [passingSteps, setPassingSteps] = useState<StageKey[]>([]);
  useEffect(() => {
    if (latest === shown) return;
    const steps = stepsForward(shown, latest);
    const watching = !reading || reading === shown?.progress?.current_stage; // someone reading another step is left alone
    const place = watching && steps.length > 0 && cardsCanMove() ? stepInWindow() : null;
    if (!place || place.seen === "not") { setShown(latest); return; }
    const move = () => {
      if (!moveCards("forward", () => { setShown(latest); setPassingSteps(steps.slice(0, -1)); }, () => setPassingSteps([]), steps.length)) setShown(latest);
    };
    if (place.seen === "whole") { move(); return; }
    // First the page goes up to the start of the step, then the cards move straight to the side
    place.step.scrollIntoView({ behavior: "smooth", block: "start" });
    const timer = window.setTimeout(move, SCROLL_MILLISECONDS);
    return () => window.clearTimeout(timer);
  }, [latest, shown, reading]);
  return { shownOrder: shown?.id === latest?.id ? shown : latest, passingSteps };
}
