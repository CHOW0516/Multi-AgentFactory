// What the material agent reserved for this order, so a step that passes by itself still shows what happened.
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../../api/client";
import type { MaterialStatusOut } from "../../api/types";
import { formatDate, formatNumber } from "../../components/format";
import { serverText } from "../../components/server-text";
import { useText } from "../../i18n/locale";
import { DelayEmail } from "./DelayEmail";
import { nameText } from "../../i18n/names";

export function MaterialSummary({ orderId }: { orderId: string }) {
  const t = useText();
  const query = useQuery({
    queryKey: ["orders", orderId, "material-status"],
    queryFn: () => apiFetch<MaterialStatusOut>(`/orders/${orderId}/material-status`),
  });
  if (!query.data) return null;
  const { needs, material_ready_date: readyDate, data_warnings: warnings, predicted_finish_date: finishDate, predicted_late: late } = query.data;
  if (!needs.length) return <p className="muted small">{t("This order needs no listed materials.")}</p>;
  const short = needs.some((need) => Number(need.short) > 0);
  return (
    <div className="stack" data-testid="material-summary">
      <p className="small">
        {short
          ? t("Some material is short. The order waits for supplies; it is not rejected.")
          : t("All material is reserved from stock for this order.")}
        {readyDate ? ` ${t("Ready on {date}.", { date: formatDate(readyDate) })}` : ""}
      </p>
      {short && finishDate ? <p className="small" data-testid="predicted-finish">
        <strong>{t("Predicted completion: {date}", { date: formatDate(finishDate) })}</strong>
        {" "}{t("(estimate once the material arrives, based on the current schedule)")}
      </p> : null}
      {short && finishDate && late ? <div className="banner stack" role="status" data-testid="predicted-late">
        <p className="small">{t("This is later than the customer's due date. Let the customer know.")}</p>
        <DelayEmail orderId={orderId} />
      </div> : null}
      <div className="table-scroll">
        <table className="field-table">
          <thead><tr>
            <th>{t("Material")}</th><th>{t("Needed")}</th><th>{t("Reserved")}</th><th>{t("In stock")}</th><th>{t("Short")}</th><th>{t("Arrives")}</th>
          </tr></thead>
          <tbody>
            {needs.map((need) => (
              <tr key={need.material_id} className={Number(need.short) > 0 ? "flagged" : undefined}>
                <th scope="row">{need.material_code} · {nameText(need.material_name)}</th>
                <td>{formatNumber(Number(need.needed))} {need.unit}</td>
                <td>{formatNumber(Number(need.held))} {need.unit}</td>
                <td>{formatNumber(Number(need.available))} {need.unit}</td>
                <td>{Number(need.short) > 0 ? `${formatNumber(Number(need.short))} ${need.unit}` : "—"}</td>
                <td>{need.arrives ? formatDate(need.arrives) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {warnings.map((warning) => <p key={warning} className="small muted">{serverText(warning)}</p>)}
    </div>
  );
}
