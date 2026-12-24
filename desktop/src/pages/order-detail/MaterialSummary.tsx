// What the material agent reserved for this order, so a step that passes by itself still shows what happened.
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../../api/client";
import type { MaterialNeed, MaterialStatusOut } from "../../api/types";
import { formatDate, formatNumber } from "../../components/format";
import { serverText } from "../../components/server-text";
import { useText } from "../../i18n/locale";
import { DelayEmail } from "./DelayEmail";
import { MaterialDrawing } from "./MaterialDrawing";
import { nameText } from "../../i18n/names";

function MaterialItem({ need }: { need: MaterialNeed }) {
  const t = useText();
  const needed = Number(need.needed);
  const held = Number(need.held);
  const inStock = Number(need.available);
  const short = Math.min(Math.max(Number(need.short), 0), needed);
  const covered = needed - short;
  const left = Math.max(inStock - needed, 0);
  // Decimals only when there are some, so that the parts add up to the whole on screen.
  const amount = (value: number) => {
    const decimals = [0, 1].find((digits) => Math.abs(value - Number(value.toFixed(digits))) < 0.005) ?? 2;
    return `${formatNumber(value, decimals)} ${need.unit}`;
  };
  return (
    <li className="material-item">
      <div className="material-item-name">
        <strong>{nameText(need.material_name)}</strong>
        <span className="mono">{need.material_code}</span>
      </div>
      {needed === 0 ? <p>{t("Taken from stock. {left} left.", { left: amount(inStock) })}</p> : <>
        <MaterialDrawing name={need.material_name} unit={need.unit} share={covered / Math.max(needed, inStock)} missing={short > 0} />
        <div className="material-item-amounts">
          <span>
            <strong>{amount(covered)}</strong>
            {held >= covered && covered > 0
              ? t("reserved, {needed} needed", { needed: amount(needed) })
              : t("in stock, {needed} needed", { needed: amount(needed) })}
          </span>
          {short > 0 ? (
            <span data-short>
              <strong>{amount(short)}</strong>
              {need.arrives ? t("short, arrives {date}", { date: formatDate(need.arrives) }) : t("short, no arrival date yet")}
            </span>
          ) : left > 0 ? (
            <span>
              <strong>{amount(left)}</strong>
              {t("left over, {stock} in stock", { stock: amount(inStock) })}
            </span>
          ) : null}
        </div>
      </>}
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
      <p className="material-answer">
        <strong>
          {short
            ? t("Some material is short. The order waits for supplies; it is not rejected.")
            : allTaken
              ? t("The material was taken from stock. Nothing more is needed.")
              : allReserved
                ? t("All material is reserved from stock for this order.")
                : t("There is enough stock, but not all of it is reserved for this order yet.")}
        </strong>
        {readyDate && !allTaken ? ` ${t("Ready on {date}.", { date: formatDate(readyDate) })}` : ""}
      </p>
      {short && finishDate ? <p className="small" data-testid="predicted-finish">
        <strong>{t("Predicted completion: {date}", { date: formatDate(finishDate) })}</strong>
        {" "}{t("(estimate once the material arrives, based on the current schedule)")}
      </p> : null}
      {short && finishDate && late ? <div className="banner stack" role="status" data-testid="predicted-late">
        <p className="small">{t("This is later than the customer's due date. Let the customer know.")}</p>
        <DelayEmail orderId={orderId} />
      </div> : null}
      <ul className="material-items">
        {needs.map((need) => <MaterialItem key={need.material_id} need={need} />)}
      </ul>
      {warnings.map((warning) => <p key={warning} className="small muted">{serverText(warning)}</p>)}
    </div>
  );
}
