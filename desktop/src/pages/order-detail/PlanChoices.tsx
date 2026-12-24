// The plans made for this order side by side, for a quick look. Choosing one happens in the plan review.
import type { PlanOptionOut } from "../../api/types";
import { formatDate, formatMoney, formatNumber, nameLabel } from "../../components/format";
import { Money } from "../../components/Money";
import { useText } from "../../i18n/locale";
import { OPTION_TITLES } from "../approval-detail/ApprovalPackView";

const DAY = 86_400_000;

export function PlanChoices({ plans, chosenId, dueDate }: { plans: PlanOptionOut[]; chosenId?: string; dueDate: string | null }) {
  const t = useText();
  if (plans.length === 0) return null;
  const daysBeforeDue = (finishDate: string) => {
    if (!dueDate) return "—";
    const days = Math.round((Date.parse(dueDate) - Date.parse(finishDate)) / DAY);
    if (days === 0) return t("On the day");
    if (days > 0) return t(days === 1 ? "1 day" : "{count} days", { count: days });
    return <span className="mismatch">{t(days === -1 ? "1 day late" : "{count} days late", { count: -days })}</span>;
  };
  const normalEnergyCost = plans.find((plan) => plan.option_type === "as_requested")?.energy_cost;
  return (
    <table className="plan-choices" data-testid="plan-choices">
      <thead><tr>
        <th>{t("Plan")}</th><th>{t("Finish")}</th><th>{t("Before due date")}</th><th>{t("Extra cost")}</th><th>{t("On time")}</th>
      </tr></thead>
      <tbody>
        {plans.map((plan) => {
          const note = plan.status === "chosen" || plan.status === "locked" ? t("Chosen")
            : plan.is_recommended ? t("Recommended")
            : plan.split_quantity_first ? t("First {count} by {date}", { count: formatNumber(plan.split_quantity_first), date: formatDate(plan.split_finish_date_first) })
            : Number(plan.overtime_hours) > 0 ? t("{hours} h overtime", { hours: formatNumber(plan.overtime_hours, 1) })
            : plan.option_type === "cheaper_energy" && plan.energy_cost != null && normalEnergyCost != null
              ? t("Saves {cost} (estimate)", { cost: formatMoney(Number(normalEnergyCost) - Number(plan.energy_cost)) }) : null;
          const chance = plan.confidence?.chance_on_time;
          return (
            <tr key={plan.id} data-chosen={plan.id === chosenId || undefined}>
              <td><strong>{t(OPTION_TITLES[plan.option_type] ?? nameLabel(plan.option_type))}</strong>{note ? <small>{note}</small> : null}</td>
              <td><strong>{formatDate(plan.finish_date)}</strong></td>
              <td>{daysBeforeDue(plan.finish_date)}</td>
              <td>{Number(plan.extra_cost) > 0 ? <Money value={plan.extra_cost} /> : t("None")}</td>
              <td>{chance == null ? "—" : <strong>{chance}%</strong>}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
