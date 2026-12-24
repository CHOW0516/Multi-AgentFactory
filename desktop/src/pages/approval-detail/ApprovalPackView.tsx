// Everything the manager needs for one decision, on one screen.
import { useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import type { ApprovalPack, HuddleOut, MachineOut, PlanOptionOut } from "../../api/types";
import { HuddleCard } from "../../components/AgentHuddle";
import { confidenceLevel, ConfidenceText } from "../../components/DeliveryConfidence";
import { formatDate, formatDateTime, formatNumber, nameLabel, stateLabel, timeSince } from "../../components/format";
import { serverText } from "../../components/server-text";
import { MiniGantt, type GanttBar } from "../../components/MiniGantt";
import { Money } from "../../components/Money";
import { PlanComparison } from "../../components/PlanComparison";
import { PdfViewer } from "../../components/PdfViewer";
import { useText } from "../../i18n/locale";
import { Icon } from "../../shell/icons";
import { FieldCheck } from "../order-detail/FieldCheck";
import { RejectDialog, type RejectReason } from "./RejectDialog";
import { nameText } from "../../i18n/names";

export const OPTION_TITLES: Record<PlanOptionOut["option_type"], string> = {
  as_requested: "As requested",
  delay: "Deliver later",
  split: "Split delivery",
  overtime: "Overtime",
  move_other_order: "Move another order",
  cheaper_energy: "Cheaper energy",
};

export interface DecisionHandlers {
  onApprove: () => void;
  onCounterOffer: () => void;
  onReject: (reason: RejectReason, comment: string) => void;
  onAsk: () => void;
  busy?: boolean;
}

/** Inside the decision bar, which stays on screen, so nobody approves the same PO twice by accident. */
export function DuplicateWarning({ orders }: { orders: ApprovalPack["duplicate_orders"] }) {
  const t = useText();
  if (!orders?.length) return null;
  return (
    <div className="banner banner-warning duplicate-warning" role="alert" data-testid="duplicate-warning">
      <strong>{t("This PO may be a duplicate")}</strong>
      <div>{t("Same customer, PO number and revision as:")}{" "}
        {orders.map((order, index) => (
          <span key={order.id}>{index > 0 ? ", " : ""}<Link to={`/orders/${order.id}`}>{order.order_number}</Link> ({stateLabel(order.status)})</span>
        ))}
      </div>
      <div>{t("Check that order first. If this PO was sent twice, cancel this order instead of approving it.")}</div>
    </div>
  );
}

export function RecommendedPlanSummary({
  option,
  huddlePick,
}: {
  option: PlanOptionOut | undefined;
  huddlePick?: { option_id: string; reason: string };
}) {
  const t = useText();
  if (!option) return <p className="empty-state">{t("No recommended plan.")}</p>;
  const chance = option.confidence?.chance_on_time ?? null;
  const level = confidenceLevel(chance);
  return (
    <div className="option-card selected" style={{ cursor: "default" }} data-testid="recommended-plan-summary">
      <div className="row" style={{ gap: 8 }}>
        {option.is_recommended ? <span className="tag-recommended">{t("Recommended")}</span> : null}
        {huddlePick?.option_id === option.id ? <span className="tag-huddle" data-testid="huddle-pick">{t("Huddle pick")}</span> : null}
      </div>
      {huddlePick?.option_id === option.id && huddlePick.reason ? <p className="huddle-reason">{huddlePick.reason}</p> : null}
      <h3>{t(OPTION_TITLES[option.option_type] ?? nameLabel(option.option_type))}</h3>
      <div className="plan-facts">
        {chance !== null && level ? (
          <div className="chance-ring" data-level={level} role="img" aria-label={`${chance}${t("% on time")}`}
            style={{ "--chance": `${chance}%` } as CSSProperties}>
            <strong>{chance}%</strong><small>{t("on time")}</small>
          </div>
        ) : null}
        <dl className="plan-tiles">
          <div><dt>{t("Finish")}</dt><dd>{formatDate(option.finish_date)}</dd></div>
          {option.split_quantity_first ? (
            <div><dt>{t("First part")}</dt><dd>{formatNumber(option.split_quantity_first)} {t("pcs by")} {formatDate(option.split_finish_date_first)}</dd></div>
          ) : null}
          <div><dt>{t("Overtime")}</dt><dd>{Number(option.overtime_hours) > 0 ? `${formatNumber(option.overtime_hours, 1)} h` : t("None")}</dd></div>
          <div><dt>{t("Extra cost")}</dt><dd>{Number(option.extra_cost) > 0 ? <Money value={option.extra_cost} /> : t("None")}</dd></div>
          {option.energy_cost != null ? (
            <div><dt>{t("Electricity")}</dt><dd><Money value={option.energy_cost} /><small>{t("Estimate, {energy} kWh", { energy: formatNumber(option.energy_kwh, 0) })}</small></dd></div>
          ) : null}
          {option.margin !== null ? <div><dt>{t("Margin")}</dt><dd><span className={Number(option.margin) < 0 ? "mismatch" : undefined}><Money value={option.margin} /></span><small>{t("Before labour and overheads")}</small></dd></div> : null}
          <div><dt>{t("Other orders")}</dt><dd>{option.impacted_orders.length === 0 ? t("None move") : t("{count} move", { count: option.impacted_orders.length })}</dd></div>
        </dl>
      </div>
      {option.explanation || option.confidence ? (
        <details className="plan-why">
          <summary className="small">{t("Why this plan")}</summary>
          {option.explanation ? <p className="explanation">{serverText(option.explanation)}</p> : null}
          {option.confidence ? <p className="explanation"><ConfidenceText confidence={option.confidence} /></p> : null}
        </details>
      ) : null}
    </div>
  );
}

export function packGantt(pack: ApprovalPack, machines: MachineOut[]) {
  const machineIds = [...new Set(pack.gantt_slots.map((slot) => slot.machine_id))];
  const lanes = machineIds.map((machineId) => ({ key: machineId, label: machines.find((machine) => machine.id === machineId)?.code ?? "Machine" }));
  const bars: GanttBar[] = pack.gantt_slots.map((slot) => ({
    id: slot.id, lane: slot.machine_id, label: slot.order_number, start: slot.start_at, end: slot.end_at,
    tone: slot.order_id === pack.order_id ? "highlight" : "moved",
  }));
  const times = pack.gantt_slots.flatMap((slot) => [new Date(slot.start_at).getTime(), new Date(slot.end_at).getTime()]);
  const from = new Date(Math.min(...times) - 12 * 3_600_000).toISOString();
  const to = new Date(Math.max(...times) + 12 * 3_600_000).toISOString();
  return { lanes, bars, from, to };
}

export function ApprovalPackView({ pack, machines, userName, handlers, huddle }: {
  pack: ApprovalPack; machines: MachineOut[]; userName?: (userId: string | null) => string | undefined; handlers: DecisionHandlers;
  huddle?: HuddleOut;
}) {
  const t = useText();
  const recommended = pack.plan_options.find((option) => option.is_recommended) ?? pack.plan_options[0];
  const [rejectOpen, setRejectOpen] = useState(false);
  const waiting = pack.status === "waiting";
  const gantt = pack.gantt_slots.length > 0 ? packGantt(pack, machines) : null;
  const optionName = (optionId: string) => {
    const option = pack.plan_options.find((entry) => entry.id === optionId);
    return option ? OPTION_TITLES[option.option_type] ?? nameLabel(option.option_type) : undefined;
  };

  return (
    <div className="stack" data-testid="approval-pack">
      {pack.what_changed && pack.what_changed.length > 0 ? (
        <div className="banner" data-testid="approval-what-changed" role="status">
          <strong>{t("What changed since the last plan")}</strong>
          <ul>{pack.what_changed.map((change) => <li key={change}>{change}</li>)}</ul>
        </div>
      ) : null}
      {!waiting ? <div className="banner">{t("This approval is")} {pack.status}{t(". It can no longer be changed.")}</div> : null}

      <div className="split-view">
        <section className="card compact" aria-label={t("Original purchase order")}>
          <h2 className="section-title">{t("Original PO")}</h2>
          <PdfViewer path={pack.document_url} title={t("PO for {order}", { order: pack.order_number })} />
        </section>
        <section className="card compact" aria-label={t("Extracted fields")}>
          <h2 className="section-title">{t("Extracted fields")}</h2>
          <FieldCheck fields={pack.fields} editable={false} userName={userName} />
        </section>
      </div>

      <div className="grid-2">
        <section className="card compact" aria-label={t("Quotation comparison")}>
          <h2 className="section-title">{t("PO vs quotation")}</h2>
          {pack.quotation_comparison.length === 0 ? <p className="muted small">{t("No quotation found for this order.")}</p> : (
            <table className="field-table">
              <thead><tr><th>{t("Field")}</th><th>{t("PO")}</th><th>{t("Quotation")}</th></tr></thead>
              <tbody>
                {pack.quotation_comparison.map((row) => (
                  <tr key={row.field}>
                    <td>{t(row.field)}</td>
                    <td className={row.matches ? undefined : "mismatch"}>{row.po_value ?? "—"}</td>
                    <td>
                      <span className="inline-icon">
                        <span>{row.quote_value ?? "—"}</span>
                        {!row.matches ? <span className="inline-icon-warn"><Icon name="warning" size={13} /></span> : null}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
        <section className="card compact" aria-label={t("Material")}>
          <h2 className="section-title">{t("Material")} {pack.material.material_ready_date ? <span className="muted small">{t("· ready")} {formatDate(pack.material.material_ready_date)}</span> : null}</h2>
          {pack.material.data_warnings.map((warning) => (
            <p key={warning} className="error-text inline-icon">
              <Icon name="warning" size={13} /><span>{serverText(warning)}</span>
            </p>
          ))}
          <table className="field-table">
            <thead><tr><th>{t("Material")}</th><th className="align-right">{t("Needed")}</th><th className="align-right">{t("Available")}</th><th className="align-right">{t("Held")}</th><th className="align-right">{t("Short")}</th><th>{t("Arrives")}</th><th>{t("Counted")}</th></tr></thead>
            <tbody>
              {pack.material.needs.map((need) => (
                <tr key={need.material_id}>
                  <td data-tooltip={nameText(need.material_name)}>{need.material_code}</td>
                  <td className="align-right">{formatNumber(need.needed)} {need.unit}</td>
                  <td className="align-right">{formatNumber(need.available)}</td>
                  <td className="align-right">{formatNumber(need.held)}</td>
                  <td className={`align-right${Number(need.short) > 0 ? " mismatch" : ""}`}>{formatNumber(need.short)}</td>
                  <td>{formatDate(need.arrives)}</td>
                  <td className="small muted">{need.last_counted_at ? t("{time} ago", { time: timeSince(need.last_counted_at) }) : t("Never")}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {pack.material.hold_expires_at ? <p className="small muted">{t("Temporary holds expire")} {formatDateTime(pack.material.hold_expires_at)}.</p> : null}
        </section>
      </div>

      <section className="card compact" aria-label={t("Recommended plan")}>
        <h2 className="section-title">{t("Recommended plan")}</h2>
        {recommended ? (
          <PlanComparison orderNumber={pack.order_number} promisedDate={null} dueDate={pack.due_date} option={recommended} />
        ) : null}
        <RecommendedPlanSummary option={recommended} huddlePick={huddle?.picks[pack.order_id]} />
      </section>

      {huddle ? (
        <section className="card compact" aria-label={t("Agent huddle")}>
          <h2 className="section-title">{t("Agent huddle")}</h2>
          <HuddleCard huddle={huddle} orderId={pack.order_id} optionName={optionName} />
        </section>
      ) : null}

      <div className="grid-2">
        <section className="card compact" aria-label={t("Schedule impact")}>
          <h2 className="section-title">{t("Schedule impact")}</h2>
          {gantt ? <MiniGantt {...gantt} ariaLabel={t("This order and the orders that move")} /> : <p className="muted small">{t("No slots planned.")}</p>}
          <div className="gantt-legend">
            <span><i className="gantt-highlight" /> {t("This order")}</span>
            <span><i className="gantt-moved" /> {t("Other orders")}</span>
          </div>
        </section>
        <section className="card compact" aria-label={t("Customer message")}>
          <h2 className="section-title">{t("Draft customer message")}</h2>
          {pack.customer_message ? (
            <>
              <p className="small muted">{pack.customer_message.subject}</p>
              <pre className="message-preview">{pack.customer_message.draft_text}</pre>
            </>
          ) : <p className="muted small">{t("Drafted after you decide.")}</p>}
        </section>
      </div>

      {waiting ? (
        <div className="decision-bar">
          <DuplicateWarning orders={pack.duplicate_orders} />
          <Link to={`/orders/${pack.order_id}`} className="small">{t("Open order")}</Link>
          <span className="spacer" />
          <button type="button" className="button" onClick={handlers.onAsk}>{t("Ask a question")}</button>
          <button type="button" className="button" data-testid="reject-button" disabled={handlers.busy} onClick={() => setRejectOpen(true)}>{t("Reject")}</button>
          <button type="button" className="button" data-testid="counter-offer-button" disabled={handlers.busy} onClick={handlers.onCounterOffer}>{t("Counter-offer")}</button>
          <button type="button" className="button button-primary" data-testid="approve-button" disabled={handlers.busy || !recommended}
            onClick={handlers.onApprove}>{t("Approve")}</button>
        </div>
      ) : null}

      <RejectDialog open={rejectOpen} onClose={() => setRejectOpen(false)} busy={handlers.busy}
        onSubmit={(reason, comment) => { handlers.onReject(reason, comment); setRejectOpen(false); }} />
    </div>
  );
}
