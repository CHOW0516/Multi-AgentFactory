// When an order moves on to its next step while you look at it, the page tilts back and stands in a row with the
// finished steps, the row moves one place, and the next step comes forward. Pressing a step on the progress line
// slides only the step itself, as two equal cards side by side. The movement is in step-move.css.
import "./step-move.css";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { OrderDetail, StageOut } from "../../api/types";
import { formatDate } from "../../components/format";
import { useText } from "../../i18n/locale";
import { STAGE_KEYS, STAGE_LABELS, STAGE_STATE_LABELS } from "./OrderProgress";

export function movesForward(before: OrderDetail | undefined, after: OrderDetail | undefined): boolean {
  const from = before?.progress?.current_stage;
  const to = after?.progress?.current_stage;
  return Boolean(from && to && before?.id === after?.id && STAGE_KEYS.indexOf(to) > STAGE_KEYS.indexOf(from));
}

/** The steps that stand behind the two moving pages: the first `count` ones. */
export function StandingPanels({ stages, count }: { stages: StageOut[]; count: number }) {
  const t = useText();
  return <>{stages.slice(0, count).map((stage, index) => (
    <div key={stage.key} className="standing-panel" aria-hidden="true"
      style={{ viewTransitionName: `standing-${count - index}` } as CSSProperties}>
      <strong>{t(STAGE_LABELS[stage.key])}</strong>
      <span>{t(stage.state === "done" ? "Done" : STAGE_STATE_LABELS[stage.state])} {stage.state === "done" && stage.updated_at ? formatDate(stage.updated_at) : ""}</span>
    </div>
  ))}</>;
}

export type StepMove = "next" | "forward" | "back";
let newestMovement: ViewTransition | null = null;

/** Runs `change` as a movement of cards. False when this computer shows no movement; then nothing was changed yet. */
export function moveCards(kind: StepMove, change: () => void, finished?: () => void): boolean {
  const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (still || !document.startViewTransition || document.visibilityState !== "visible") return false;
  const root = document.documentElement;
  const pageTop = document.querySelector(kind === "next" ? ".order-page" : ".order-step")?.getBoundingClientRect().top ?? 0;
  root.dataset.stepMove = kind;
  root.style.setProperty("--step-middle", `${Math.round(window.innerHeight / 2 - pageTop)}px`); // the cards stand in the middle of the window
  const movement = document.startViewTransition(() => flushSync(change));
  newestMovement = movement;
  movement.ready.catch(() => {}); // the window was hidden or another movement began: the new page shows at once
  void movement.finished.finally(() => {
    if (newestMovement !== movement) return;
    delete root.dataset.stepMove;
    finished?.();
  });
  return true;
}

/** Holds the old order on screen until the movement starts, then swaps in the new one behind it. */
export function useStepMove(latest: OrderDetail | undefined): { shownOrder: OrderDetail | undefined; movingPanels: ReactNode } {
  const [shown, setShown] = useState(latest);
  const [moving, setMoving] = useState(false);
  useEffect(() => {
    if (latest === shown) return;
    const moves = movesForward(shown, latest)
      && moveCards("next", () => { setShown(latest); setMoving(true); }, () => setMoving(false));
    if (!moves) setShown(latest);
  }, [latest, shown]);
  const shownOrder = shown?.id === latest?.id ? shown : latest;
  const stages = shownOrder?.progress?.stages ?? [];
  // The step that was just finished is the old page itself, so only the ones before it need a panel.
  const finishedBefore = STAGE_KEYS.indexOf(shownOrder?.progress?.current_stage ?? "po_review") - 1;
  return { shownOrder, movingPanels: moving && finishedBefore > 0 ? <StandingPanels stages={stages} count={finishedBefore} /> : null };
}
