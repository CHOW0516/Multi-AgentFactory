// When an order moves on to its next step while you look at it, the page tilts back and stands in a row with the
// finished steps, the row moves one place, and the next step comes forward. The movement is in step-move.css.
import "./step-move.css";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { OrderDetail } from "../../api/types";
import { formatDate } from "../../components/format";
import { useText } from "../../i18n/locale";
import { STAGE_KEYS, STAGE_LABELS } from "./OrderProgress";

export function movesForward(before: OrderDetail | undefined, after: OrderDetail | undefined): boolean {
  const from = before?.progress?.current_stage;
  const to = after?.progress?.current_stage;
  return Boolean(from && to && before?.id === after?.id && STAGE_KEYS.indexOf(to) > STAGE_KEYS.indexOf(from));
}

function StandingPanels({ order }: { order: OrderDetail }) {
  const t = useText();
  const current = STAGE_KEYS.indexOf(order.progress?.current_stage ?? "po_review");
  // The step that was just finished is the old page itself, so only the ones before it need a panel.
  return <>{(order.progress?.stages ?? []).slice(0, current - 1).map((stage, index) => (
    <div key={stage.key} className="standing-panel" aria-hidden="true" data-place={current - 1 - index}
      style={{ viewTransitionName: `standing-${current - 1 - index}` } as CSSProperties}>
      <strong>{t(STAGE_LABELS[stage.key])}</strong>
      <span>{t("Done")} {stage.updated_at ? formatDate(stage.updated_at) : ""}</span>
    </div>
  ))}</>;
}

/** Holds the old order on screen until the movement starts, then swaps in the new one behind it. */
export function useStepMove(latest: OrderDetail | undefined): { shownOrder: OrderDetail | undefined; movingPanels: ReactNode } {
  const [shown, setShown] = useState(latest);
  const [moving, setMoving] = useState(false);
  useEffect(() => {
    if (latest === shown) return;
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (still || !document.startViewTransition || document.visibilityState !== "visible" || !movesForward(shown, latest)) {
      setShown(latest);
      return;
    }
    const root = document.documentElement;
    root.dataset.stepMove = "true";
    const movement = document.startViewTransition(() => flushSync(() => { setShown(latest); setMoving(true); }));
    movement.ready.catch(() => {}); // the window was hidden or another movement began: the new order shows at once
    void movement.finished.finally(() => {
      delete root.dataset.stepMove;
      setMoving(false);
    });
  }, [latest, shown]);
  const shownOrder = shown?.id === latest?.id ? shown : latest;
  return { shownOrder, movingPanels: moving && shownOrder ? <StandingPanels order={shownOrder} /> : null };
}
