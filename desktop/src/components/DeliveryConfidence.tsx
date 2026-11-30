// Delivery confidence: the plan replayed many times with random breakdowns and slower runs.
import type { DeliveryConfidence } from "../api/types";
import { formatDate } from "./format";
import { useText } from "../i18n/locale";

export function confidenceLevel(chance: number | null): "good" | "fair" | "poor" | null {
  if (chance === null) return null;
  return chance >= 80 ? "good" : chance >= 50 ? "fair" : "poor";
}

export function ConfidenceText({ confidence }: { confidence: DeliveryConfidence }) {
  const t = useText();
  const level = confidenceLevel(confidence.chance_on_time);
  return (
    <span className="delivery-confidence" data-testid="delivery-confidence">
      {confidence.chance_on_time !== null
        ? <strong className={`confidence-${level}`}>{confidence.chance_on_time}{t("% on time")}</strong> : null}
      <span className="muted"> {t("Likely")} {formatDate(confidence.likely_date)}{t(", 9 in 10 by")} {formatDate(confidence.safe_date)}
        {" "}({confidence.runs} {t("runs with random breakdowns)")}</span>
      {confidence.low_history
        ? <span className="muted"> {t("Rough guess: some machines have few finished jobs on record.")}</span> : null}
    </span>
  );
}
