// What the material agent reserved for this order, so a step that passes by itself still shows what happened.
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../../api/client";
import type { MaterialStatusOut } from "../../api/types";
import { formatDate, formatNumber } from "../../components/format";
import { useText } from "../../i18n/locale";

export function MaterialSummary({ orderId }: { orderId: string }) {
  const t = useText();
  const query = useQuery({
    queryKey: ["orders", orderId, "material-status"],
    queryFn: () => apiFetch<MaterialStatusOut>(`/orders/${orderId}/material-status`),
  });
  if (!query.data) return null;
  const { needs, material_ready_date: readyDate, data_warnings: warnings } = query.data;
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
      <div className="table-scroll">
        <table className="field-table">
          <thead><tr>
            <th>{t("Material")}</th><th>{t("Needed")}</th><th>{t("Reserved")}</th><th>{t("In stock")}</th><th>{t("Short")}</th><th>{t("Arrives")}</th>
          </tr></thead>
          <tbody>
            {needs.map((need) => (
              <tr key={need.material_id} className={Number(need.short) > 0 ? "flagged" : undefined}>
                <th scope="row">{need.material_code} · {need.material_name}</th>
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
      {warnings.map((warning) => <p key={warning} className="small muted">{warning}</p>)}
    </div>
  );
}
