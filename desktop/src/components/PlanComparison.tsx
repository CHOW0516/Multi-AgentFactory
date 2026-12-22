// Old finish date beside the new one, for this order and every order the plan moves.
import type { PlanOptionOut } from "../api/types";
import { useText } from "../i18n/locale";
import { formatDate } from "./format";

const DAY = 86_400_000;

interface Comparison { key: string; name: string; late: boolean; passed: boolean; beforeLabel: string; before: string; after: string }

function dayNumber(date: string): number {
  return Date.parse(`${date.slice(0, 10)}T00:00:00Z`) / DAY;
}

export function PlanComparison({ orderNumber, promisedDate, dueDate, option }: {
  orderNumber: string; promisedDate: string | null; dueDate: string | null; option: PlanOptionOut;
}) {
  const t = useText();
  const now = new Date();
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY;
  const before = promisedDate ?? dueDate;
  const comparisons: Comparison[] = [
    ...(before ? [{
      key: orderNumber, name: orderNumber, late: Boolean(dueDate && option.finish_date > dueDate), passed: dayNumber(option.finish_date) < today, before, after: option.finish_date,
      beforeLabel: promisedDate ? "Promised now" : "Customer asked",
    }] : []),
    ...option.impacted_orders.flatMap((moved) => (moved.old_finish && moved.new_finish ? [{
      key: moved.order_id, name: moved.order_number, late: !moved.still_meets_due_date, passed: false, before: moved.old_finish, after: moved.new_finish, beforeLabel: "Planned now",
    }] : [])),
  ];
  if (comparisons.length === 0) return null;

  const days = comparisons.flatMap((row) => [dayNumber(row.before), dayNumber(row.after)]);
  const start = Math.min(today, ...days) - 1;
  const span = Math.max(...days) - start;
  const width = (date: string) => `${((dayNumber(date) - start) / span) * 100}%`;

  return (
    <div className="plan-comparison" data-testid="plan-comparison">
      {comparisons.map((row) => {
        const change = dayNumber(row.after) - dayNumber(row.before);
        const tone = change > 0 ? "later" : change < 0 ? "earlier" : "same";
        const count = Math.abs(change);
        return (
          <section key={row.key} aria-label={row.name}>
            <header>
              <strong>{row.name}</strong>
              <span className={`badge ${change > 0 ? "badge-warn" : "badge-ok"}`}>
                {tone === "same" ? t("Same date")
                  : t(count === 1 ? `1 day ${tone}` : `{count} days ${tone}`, { count })}
              </span>
              {row.late ? <span className="badge badge-problem">{t("Late")}</span> : null}
              {row.passed ? <span className="badge badge-problem">{t("This date has passed. Re-plan first.")}</span> : null}
            </header>
            <dl>
              <dt>{t(row.beforeLabel)}</dt>
              <dd><span className="plan-bar" style={{ width: width(row.before) }} /><b>{formatDate(row.before)}</b></dd>
              <dt>{t("New plan")}</dt>
              <dd><span className="plan-bar" data-tone={tone} style={{ width: width(row.after) }} /><b>{formatDate(row.after)}</b></dd>
            </dl>
          </section>
        );
      })}
    </div>
  );
}
