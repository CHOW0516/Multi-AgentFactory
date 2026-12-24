// What the material agent reserved for this order, so a step that passes by itself still shows what happened.
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../../api/client";
import type { MaterialNeed, MaterialStatusOut } from "../../api/types";
import { formatDate, formatNumber } from "../../components/format";
import { serverText } from "../../components/server-text";
import { formatLocale, useText } from "../../i18n/locale";
import { Icon } from "../../shell/icons";
import { DelayEmail } from "./DelayEmail";
import { nameText } from "../../i18n/names";

/** The day the material is ready, drawn as a page of a calendar. */
function ReadyDay({ date }: { date: string }) {
  const t = useText();
  const day = new Date(`${date}T00:00:00`);
  return (
    <div className="material-day" data-testid="material-day">
      <span className="material-day-page" aria-hidden="true">
        <small>{new Intl.DateTimeFormat(formatLocale(), { month: "short" }).format(day)}</small>
        <strong>{day.getDate()}</strong>
      </span>
      <span>{t("Ready on {date}.", { date: formatDate(date) })}</span>
    </div>
  );
}

function MaterialCard({ need }: { need: MaterialNeed }) {
  const t = useText();
  const needed = Number(need.needed);
  const held = Number(need.held);
  const inStock = Number(need.available);
  const short = Math.min(Math.max(Number(need.short), 0), needed);
  const reserved = short === 0 && held >= needed;
  const taken = needed === 0; // production already took it out of stock
  // The bar is as long as the stock, or as long as the need when the stock is smaller.
  const covered = ((needed - short) / (Math.max(needed, inStock) || 1)) * 100;
  const amount = (value: number) => `${formatNumber(value)} ${need.unit}`;
  return (
    <li className="material-card" data-short={short > 0 || undefined}>
      <div className="material-card-head">
        <span className="material-card-icon" aria-hidden="true"><Icon name="materials" size={20} /></span>
        <span className="material-card-name">
          <strong>{nameText(need.material_name)}</strong>
          <small className="mono">{need.material_code}</small>
        </span>
        <span className={`badge ${short > 0 ? "badge-problem" : "badge-ok"}`}>
          {short > 0 ? t("Short") : taken ? t("Taken from stock") : reserved ? t("Reserved") : t("In stock")}
        </span>
      </div>
      {taken ? null : <span className="material-card-bar" aria-hidden="true"><i style={{ width: `${covered}%` }} /></span>}
      <dl className="material-card-numbers">
        {taken ? null : <>
          <div><dt>{t("Needed")}</dt><dd>{amount(needed)}</dd></div>
          <div data-part="covered"><dt>{t("Reserved")}</dt><dd>{amount(held)}</dd></div>
        </>}
        <div data-part="stock"><dt>{t("In stock")}</dt><dd>{amount(inStock)}</dd></div>
        {short > 0 ? <div data-part="short"><dt>{t("Short")}</dt><dd>{amount(short)}</dd></div> : null}
        {need.arrives ? <div><dt>{t("Arrives")}</dt><dd>{formatDate(need.arrives)}</dd></div> : null}
      </dl>
    </li>
  );
}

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
  const allTaken = needs.every((need) => Number(need.needed) === 0);
  const allReserved = needs.every((need) => Number(need.held) >= Number(need.needed));
  return (
    <div className="stack" data-testid="material-summary">
      <div className="material-status" data-short={short || undefined}>
        <span className="material-status-icon" aria-hidden="true"><Icon name={short ? "clock" : "check"} size={24} /></span>
        <div className="material-status-text">
          <strong>{short ? t("Waiting for material") : allTaken ? t("Material was taken from stock") : t("Material is ready")}</strong>
          <span>
            {short
              ? t("Some material is short. The order waits for supplies; it is not rejected.")
              : allTaken ? t("Nothing more is needed for this order.") : allReserved
                ? t("All material is reserved from stock for this order.")
                : t("There is enough stock, but not all of it is reserved for this order yet.")}
          </span>
        </div>
        {readyDate && !allTaken ? <ReadyDay date={readyDate} /> : null}
      </div>
      {short && finishDate ? <p className="small" data-testid="predicted-finish">
        <strong>{t("Predicted completion: {date}", { date: formatDate(finishDate) })}</strong>
        {" "}{t("(estimate once the material arrives, based on the current schedule)")}
      </p> : null}
      {short && finishDate && late ? <div className="banner stack" role="status" data-testid="predicted-late">
        <p className="small">{t("This is later than the customer's due date. Let the customer know.")}</p>
        <DelayEmail orderId={orderId} />
      </div> : null}
      <ul className="material-cards">
        {needs.map((need) => <MaterialCard key={need.material_id} need={need} />)}
      </ul>
      {warnings.map((warning) => <p key={warning} className="small muted">{serverText(warning)}</p>)}
    </div>
  );
}
