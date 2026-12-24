// Embedded order plan review inside the Schedule stage panel.
// Reuses ApprovalPackView pieces and existing /approvals/:id + /decision endpoints.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { ActionOut, ApprovalDecisionIn, ApprovalPack, HuddleOut, MachineOut } from "../../api/types";
import { HuddleCard } from "../../components/AgentHuddle";
import { useChatPanel } from "../../components/chat-store";
import { formatDate, formatDateTime, formatNumber, nameLabel, timeSince } from "../../components/format";
import { errorText, serverText } from "../../components/server-text";
import { MaterialBars } from "../../components/MaterialBars";
import { MiniGantt } from "../../components/MiniGantt";
import { PlanComparison } from "../../components/PlanComparison";
import { QueryState } from "../../components/QueryState";
import { useText } from "../../i18n/locale";
import { Icon } from "../../shell/icons";
import { DuplicateWarning, OPTION_TITLES, packGantt, RecommendedPlanSummary } from "../approval-detail/ApprovalPackView";
import { RejectDialog, type RejectReason } from "../approval-detail/RejectDialog";
import { WhatIf } from "./WhatIf";
import { nameText } from "../../i18n/names";

export function SchedulePlanReview({
  approvalId,
  orderId,
  promisedDate = null,
  actions,
  huddle,
  onClose,
}: {
  approvalId: string;
  orderId: string;
  promisedDate?: string | null;
  actions: ActionOut[];
  huddle?: HuddleOut;
  onClose: () => void;
}) {
  const t = useText();
  const queryClient = useQueryClient();
  const openChat = useChatPanel((state) => state.openChat);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [whatIfOpen, setWhatIfOpen] = useState(false);

  const packQuery = useQuery({
    queryKey: ["approvals", "pack", approvalId],
    queryFn: () => apiFetch<ApprovalPack>(`/approvals/${approvalId}`),
  });
  const machinesQuery = useQuery({
    queryKey: ["machines"],
    queryFn: () => apiFetch<MachineOut[]>("/machines"),
  });

  const decide = useMutation({
    mutationFn: (decision: ApprovalDecisionIn) =>
      apiFetch(`/approvals/${approvalId}/decision`, { method: "POST", body: decision }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["approvals"] });
      void queryClient.invalidateQueries({ queryKey: ["orders", orderId] });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
      void queryClient.invalidateQueries({ queryKey: ["attention"] });
      onClose();
    },
  });

  // Only expose decision controls that the server explicitly included in progress.actions.
  const canApprove = actions.some((action) => action.code === "approve_plan");
  const canCounterOffer = actions.some((action) => action.code === "counter_offer");
  const canReplan = actions.some((action) => action.code === "replan");
  const canDecline = actions.some((action) => action.code === "decline");
  const canAsk = actions.some((action) => action.code === "ask_question");
  const hasAnyDecision = canApprove || canCounterOffer || canReplan || canDecline || canAsk;

  return (
    <section className="flat-review stack" aria-label={t("Plan review")} data-testid="schedule-plan-review">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h4 className="section-title" style={{ margin: 0 }}>{t("Plan review")}</h4>
        <button type="button" className="button button-small" onClick={onClose}>{t("Close plan review")}</button>
      </div>

      {decide.isError ? (
        <p className="error-text" role="alert">{t("Could not send the decision:")} {errorText(decide.error)}</p>
      ) : null}

      <QueryState query={packQuery} rows={6}>
        {(pack) => {
          const recommended = pack.plan_options.find((option) => option.is_recommended) ?? pack.plan_options[0];
          const gantt = pack.gantt_slots.length > 0 ? packGantt(pack, machinesQuery.data ?? []) : null;
          const waiting = pack.status === "waiting";
          const short = pack.material.needs.filter((need) => Number(need.short) > 0);
          const notOrdered = short.filter((need) => Number(need.short) > Number(need.on_the_way ?? 0));
          const optionName = (optionId: string) => {
            const option = pack.plan_options.find((entry) => entry.id === optionId);
            return option ? OPTION_TITLES[option.option_type] ?? nameLabel(option.option_type) : undefined;
          };

          return (
            <div className="stack">
              {pack.what_changed && pack.what_changed.length > 0 ? (
                <div className="banner" data-testid="approval-what-changed" role="status">
                  <strong>{t("What changed since the last plan")}</strong>
                  <ul>{pack.what_changed.map((change) => <li key={change}>{serverText(change)}</li>)}</ul>
                </div>
              ) : null}
              {waiting && short.length > 0 ? (
                <div className={`banner stack${notOrdered.length > 0 ? " banner-warning" : ""}`} data-testid="approval-incoming-material" role="status">
                  <strong>{t("This plan waits for material")}</strong>
                  <ul>{short.map((need) => {
                    const values = { quantity: `${formatNumber(need.short)} ${need.unit}`, material: need.material_code, date: formatDate(need.arrives) };
                    return <li key={need.material_id}>{notOrdered.includes(need)
                      ? t("{quantity} of {material}: the purchase is not sent yet. If it is sent today, it should arrive on {date}.", values)
                      : t("{quantity} of {material}: the purchase is sent and should arrive on {date}.", values)}</li>;
                  })}</ul>
                  {notOrdered.length > 0 ? (
                    <p>{t("Approve opens after the store sends the purchase to the supplier and enters its arrival date.")}{" "}
                      <Link to="/materials?tab=shortages">{t("Open Materials")}</Link></p>
                  ) : null}
                </div>
              ) : null}
              {!waiting ? (
                <div className="banner">{t("This approval is")} {pack.status}{t(". It can no longer be changed.")}</div>
              ) : null}

              <div className="grid-2">
                <section className="flat-well" aria-label={t("Quotation comparison")}>
                  <h5 className="section-title">{t("PO vs quotation")}</h5>
                  {pack.quotation_comparison.length === 0 ? (
                    <p className="muted small">{t("No quotation found for this order.")}</p>
                  ) : (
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
                <section className="flat-well" aria-label={t("Material")}>
                  <h5 className="section-title">
                    {t("Material")}{" "}
                    {pack.material.material_ready_date ? (
                      <span className="muted small">{t("· ready")} {formatDate(pack.material.material_ready_date)}</span>
                    ) : null}
                  </h5>
                  {pack.material.data_warnings.map((warning) => (
                    <p key={warning} className="error-text inline-icon">
                      <Icon name="warning" size={13} /><span>{serverText(warning)}</span>
                    </p>
                  ))}
                  <MaterialBars needs={pack.material.needs} />
                  <details>
                    <summary className="small">{t("Show the numbers")}</summary>
                  <table className="field-table">
                    <thead>
                      <tr>
                        <th>{t("Material")}</th>
                        <th className="align-right">{t("Needed")}</th>
                        <th className="align-right">{t("Available")}</th>
                        <th className="align-right">{t("Held")}</th>
                        <th className="align-right">{t("Short")}</th>
                        <th>{t("Arrives")}</th>
                        <th>{t("Counted")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pack.material.needs.map((need) => (
                        <tr key={need.material_id}>
                          <td data-tooltip={nameText(need.material_name)} className="mono">{need.material_code}</td>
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
                  </details>
                  {pack.material.hold_expires_at ? (
                    <p className="small muted">{t("Temporary holds expire")} {formatDateTime(pack.material.hold_expires_at)}.</p>
                  ) : null}
                </section>
              </div>

              <section className="flat-well" aria-label={t("Recommended plan")}>
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <h5 className="section-title">{t("Recommended plan")}</h5>
                  {waiting && canApprove && recommended ? (
                    <button
                      type="button"
                      className="button button-small"
                      aria-expanded={whatIfOpen}
                      aria-controls="what-if"
                      onClick={() => setWhatIfOpen((open) => !open)}
                    >
                      {t(whatIfOpen ? "Close What if?" : "What if?")}
                    </button>
                  ) : null}
                </div>
                {recommended ? (
                  <PlanComparison orderNumber={pack.order_number} promisedDate={promisedDate} dueDate={pack.due_date} option={recommended} />
                ) : null}
                <RecommendedPlanSummary option={recommended} huddlePick={huddle?.picks[pack.order_id]} />
              </section>

              {waiting && canApprove && recommended && whatIfOpen ? (
                <WhatIf
                  orderId={pack.order_id}
                  dueDate={pack.due_date}
                  machines={(machinesQuery.data ?? []).filter((machine) => machine.code in (recommended.machine_load ?? {}))}
                />
              ) : null}

              {huddle ? (
                <section className="huddle-callout" aria-label={t("Agent huddle")}>
                  <h5 className="section-title">{t("Agent huddle")}</h5>
                  <HuddleCard huddle={huddle} orderId={pack.order_id} optionName={optionName} />
                </section>
              ) : null}

              <div className="grid-2">
                <section className="flat-well" aria-label={t("Schedule impact")}>
                  <h5 className="section-title">{t("Schedule impact")}</h5>
                  {gantt ? (
                    <MiniGantt {...gantt} ariaLabel={t("This order and the orders that move")} />
                  ) : (
                    <p className="muted small">{t("No slots planned.")}</p>
                  )}
                  <div className="gantt-legend">
                    <span><i className="gantt-highlight" /> {t("This order")}</span>
                    <span><i className="gantt-moved" /> {t("Other orders")}</span>
                  </div>
                </section>
                <section className="flat-well" aria-label={t("Customer message")}>
                  <h5 className="section-title">{t("Draft customer message")}</h5>
                  {pack.customer_message ? (
                    <>
                      <p className="small muted">{pack.customer_message.subject}</p>
                      <pre className="message-preview">{pack.customer_message.draft_text}</pre>
                    </>
                  ) : (
                    <p className="muted small">{t("Drafted after you decide.")}</p>
                  )}
                </section>
              </div>

              {waiting && hasAnyDecision ? (
                <div className="decision-bar" data-testid="schedule-decision-bar" data-guide="plan-decision">
                  <DuplicateWarning orders={pack.duplicate_orders} />
                  <span className="spacer" />
                  {canAsk ? (
                    <button type="button" className="button" onClick={() => openChat({ id: pack.order_id })}>
                      {t("Ask a question")}
                    </button>
                  ) : null}
                  {canReplan || canDecline ? (
                    <button
                      type="button"
                      className="button"
                      data-testid="schedule-reject-button"
                      disabled={decide.isPending}
                      onClick={() => setRejectOpen(true)}
                    >
                      {t(canDecline ? "Reject" : "Re-plan")}
                    </button>
                  ) : null}
                  {canCounterOffer ? (
                    <button
                      type="button"
                      className="button"
                      data-testid="schedule-counter-offer-button"
                      disabled={decide.isPending}
                      onClick={() => decide.mutate({ decision: "reject", reject_reason: "counter_offer" })}
                    >
                      {t("Counter-offer")}
                    </button>
                  ) : null}
                  {canApprove ? (
                    <button
                      type="button"
                      className="button button-primary"
                      data-testid="schedule-approve-button"
                      disabled={decide.isPending || !recommended}
                      onClick={() => decide.mutate({ decision: "approve" })}
                    >
                      {t("Approve")}
                    </button>
                  ) : null}
                </div>
              ) : null}

              <RejectDialog
                open={rejectOpen}
                onClose={() => setRejectOpen(false)}
                busy={decide.isPending}
                allowedReasons={[
                  ...(canReplan ? ["replan" as const] : []),
                  ...(canDecline ? ["decline" as const] : []),
                ]}
                onSubmit={(reason: RejectReason, comment: string) => {
                  decide.mutate({ decision: "reject", reject_reason: reason, comment: comment || null });
                  setRejectOpen(false);
                }}
              />
            </div>
          );
        }}
      </QueryState>
    </section>
  );
}
