// A date with a short bar: the bar empties as the date gets closer.
import { useText } from "../i18n/locale";
import { formatDate, todayIso } from "./format";

const FULL_BAR_DAYS = 21;

export function daysUntil(date: string, today = todayIso()): number {
  return Math.round((Date.parse(date) - Date.parse(today)) / 86_400_000);
}

export function DaysLeft({ date }: { date: string | null }) {
  const t = useText();
  if (!date) return <>—</>;
  const days = daysUntil(date.slice(0, 10));
  const label = days < 0 ? t("{count} d late", { count: -days }) : days === 0 ? t("Today") : t("{count} d left", { count: days });
  return (
    <span className="days-left" data-level={days < 0 ? "late" : days <= 7 ? "soon" : "fine"} data-tooltip={formatDate(date)}>
      <span className="days-left-text"><span>{formatDate(date)}</span><small>{label}</small></span>
      <span className="days-left-bar" aria-hidden="true"><i style={{ width: `${days < 0 ? 100 : Math.min(100, (days / FULL_BAR_DAYS) * 100)}%` }} /></span>
    </span>
  );
}
