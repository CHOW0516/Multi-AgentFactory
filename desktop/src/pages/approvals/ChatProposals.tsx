import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiFetch } from "../../api/client";
import { sizeText } from "../../components/material-size";
import { ConfirmDialog } from "../../components/Dialog";
import { PdfViewer } from "../../components/PdfViewer";
import { formatDate, formatDateTime, formatMoney, formatNumber, stateLabel } from "../../components/format";
import { QueryState } from "../../components/QueryState";
import { formatLocale, useText } from "../../i18n/locale";
import { proposalLabels, proposalStatusLabel, type ActionProposal, type ProposedSlot } from "./proposal-types";
import { ProposalConflicts } from "./ProposalConflicts";
import { messagesKey, useChatAccount } from "../../global/chat/threads";

const proposalsKey = ["action-proposals"];

function Slots({ slots, timeZone }: { slots: ProposedSlot[]; timeZone: string }) {
  const t = useText();
  const formatter = new Intl.DateTimeFormat(formatLocale(), { dateStyle: "medium", timeStyle: "short", timeZone });
  if (!slots.length) return <p className="muted">{t("No slots planned.")}</p>;
  return <div className="table-wrap"><table className="field-table">
    <thead><tr>{["Machine", "Routing step", "Starts", "Ends", "Quantity", "Overtime"].map((label) => <th key={label}>{t(label)}</th>)}</tr></thead>
    <tbody>{slots.map((slot, index) => <tr key={index}>
      <td>{slot.machine}</td><td>{slot.step}</td>
      <td>{formatter.format(new Date(slot.start))}</td><td>{formatter.format(new Date(slot.end))}</td>
      <td>{formatNumber(slot.quantity, 3)}</td><td>{t(slot.overtime ? "Yes" : "No")}</td>
    </tr>)}</tbody>
  </table></div>;
}

function ReuseDesignReview({ change }: Extract<ActionProposal, { kind: "reuse_design" }>) {
  const t = useText();
  const [preview, setPreview] = useState(false);
  const { plan, drawing_id, source_order_id } = change;
  return <div className="stack">
    <p><strong>{plan.routes[0]?.part_number} · {t("Rev")} {change.revision}</strong> · {t("Qty")} {formatNumber(change.quantity, 3)}</p>
    <p>{change.source_order_number} · {change.file_name}</p>
    <button type="button" className="button button-small" aria-expanded={preview} onClick={() => setPreview(!preview)}>
      {preview ? t("Hide drawing") : t("Preview drawing")}
    </button>
    {preview && <PdfViewer title={change.file_name}
      path={`/orders/${change.order_id}/design/reuse/drawing?${new URLSearchParams({ drawing_id, source_order_id })}`} />}
    <p>{t("Machine steps")} · {plan.routes.map(step => stateLabel(step.machine_type)).join(" → ")}</p>
    <p>{t("Materials")} · {plan.materials.map(m => [m.code, m.grade, sizeText(m.code, m.size), formatNumber(m.quantity, 3), m.unit].filter(Boolean).join(" ")).join(", ")}</p>
    <details><summary>{t("DFM details")}</summary>
      {plan.routes.map(step => <p key={step.step_number}>{step.step_number}. {stateLabel(step.machine_type)} · {step.setup_minutes} min + {step.cycle_seconds_per_part} s/{t("part")}</p>)}
      {[[ "Manufacturing steps", plan.manufacturing_steps ], ["Tooling or fixtures", plan.tooling],
        ["Critical tolerances", plan.tolerances], ["Finishes", plan.finishes], ["Inspection requirements", plan.inspection],
        ["Missing information", plan.missing_information], ["Proposed changes", plan.proposed_changes]]
        .map(([label, value]) => value && <p key={label}><strong>{t(label)}</strong> · {value}</p>)}
    </details>
    <p className="small muted">{t("Apply approves this drawing and DFM and starts the material check.")}</p>
  </div>;
}

export function ProposalChanges({ proposal }: { proposal: ActionProposal }) {
  const t = useText();
  if (proposal.kind === "reuse_design") return <ReuseDesignReview {...proposal} />;
  if (proposal.kind === "schedule") {
    const { change } = proposal;
    return <div className="stack">
      <dl className="row">
        <div><dt>{t("Requested finish")}</dt><dd>{formatDate(change.target_date)}</dd></div>
        <div><dt>{t("Expected finish")}</dt><dd>{formatDate(change.finish_date)}</dd></div>
        <div><dt>{t("Promised delivery")}</dt><dd>{
          change.previous_promise_date && change.previous_promise_date !== change.promise_date
            ? `${formatDate(change.previous_promise_date)} → ${formatDate(change.promise_date)}`
            : formatDate(change.promise_date)
        }</dd></div>
        <div><dt>{t("Overtime")}</dt><dd>{formatNumber(change.overtime_hours, 2)} h</dd></div>
        <div><dt>{t("Extra cost")}</dt><dd>{formatMoney(change.extra_cost, change.currency)}</dd></div>
        {change.energy_cost && <div><dt>{t("Electricity (estimate)")}</dt><dd>{formatMoney(change.energy_cost, change.currency)}</dd></div>}
        <div><dt>{t("Time zone")}</dt><dd>{change.timezone}</dd></div>
      </dl>
      {!change.meets_target && <p role="status" className="banner">{t("This plan misses the requested finish date.")}</p>}
      <div><h3 className="section-title">{t("Current schedule")}</h3>
        <Slots timeZone={change.timezone} slots={change.current.map((slot) => ({ ...slot, start: slot.start_at, end: slot.end_at }))} />
      </div>
      <div><h3 className="section-title">{t("Proposed schedule")}</h3><Slots timeZone={change.timezone} slots={change.slots} /></div>
    </div>;
  }
  if (proposal.kind === "stock_count") {
    const { change } = proposal;
    return <div>
      <dl className="row">
        <div><dt>{t("Current value")}</dt><dd>{formatNumber(change.before, 3)} {change.unit}</dd></div>
        <div><dt>{t("Reported count")}</dt><dd>{formatNumber(change.after, 3)} {change.unit}</dd></div>
        <div><dt>{t("Ledger adjustment")}</dt><dd>{formatNumber(change.adjustment, 3)} {change.unit}</dd></div>
      </dl>
      {change.note && <p>{change.note}</p>}
    </div>;
  }
  if (proposal.kind === "confirm_fields") {
    return <p>{t("Confirms the PO fields and checks for a matching previous design.")}</p>;
  }
  if (proposal.kind === "add_part") {
    const { change } = proposal;
    const source = change.copy_from;
    return <div className="stack">
      <dl className="row">
        <div><dt>{t("New part")}</dt><dd>{change.part_number} rev {change.revision}</dd></div>
        <div><dt>{t("Customer")}</dt><dd>{change.customer}</dd></div>
        <div><dt>{t("Copies from")}</dt><dd>{source ? `${source.part_number} rev ${source.revision}` : t("None")}</dd></div>
      </dl>
      {source ? <>
        <p className="small">{t("Machine steps")}: {source.routing.map((step) => `${step.step_number}. ${stateLabel(step.machine_type)}`).join(", ")}</p>
        <p className="small">{t("Materials")}: {source.materials.length
          ? source.materials.map((line) => `${line.code} ${formatNumber(line.quantity_per_part, 3)} ${line.unit}`).join(", ")
          : t("None")}</p>
        <p className="small muted">{t("Check that this part is made the same way. If not, tell Ping which part to copy.")}</p>
      </> : <p role="status" className="banner">{t("No similar part found. After you confirm the fields, choose Designing (DFM) and enter the machine steps and materials there.")}</p>}
      {change.alternatives.length > 0 && <p className="small muted">{t("Other similar parts")}: {change.alternatives.join(", ")}</p>}
      {change.other_missing.length > 0 && <p className="small muted">{t("Also missing")}: {change.other_missing.join(", ")}</p>}
    </div>;
  }
  if (proposal.kind === "approve_plan") {
    const { change } = proposal;
    return <div className="stack">
      {change.duplicate_orders?.length ? (
        <p className="banner banner-warning">{t("Possible duplicate: {orders} has the same customer and PO number.", { orders: change.duplicate_orders.join(", ") })}</p>
      ) : null}
      <dl className="row">
      <div><dt>{t("Option")}</dt><dd>{stateLabel(change.option_type)}{change.recommended ? ` (${t("recommended")})` : ""}</dd></div>
      <div><dt>{t("Expected finish")}</dt><dd>{formatDate(change.finish_date)}</dd></div>
      <div><dt>{t("Due date")}</dt><dd>{formatDate(change.due_date)}</dd></div>
      <div><dt>{t("Overtime")}</dt><dd>{formatNumber(change.overtime_hours, 2)} h</dd></div>
      </dl>
    </div>;
  }
  if (proposal.kind === "replan") {
    return <div className="stack">
      <p>{proposal.change.reason}</p>
      <p className="small muted">{t("Makes a new plan. You still approve it before anything is booked.")}</p>
    </div>;
  }
  if (proposal.kind === "calibrate_routing") {
    const { change } = proposal;
    return <div className="stack">
      <dl className="row">
        <div><dt>{t("Part")}</dt><dd>{change.part_number}</dd></div>
        <div><dt>{t("Machine")}</dt><dd>{change.machine_code}</dd></div>
        <div><dt>{t("Cycle time")}</dt><dd>{change.cycle_before} s → {change.cycle_after} s</dd></div>
        <div><dt>{t("Setup")}</dt><dd>{change.setup_before} min → {change.setup_after} min</dd></div>
      </dl>
      {change.note && <p className="small muted">{change.note}</p>}
    </div>;
  }
  if (proposal.kind === "send_reply") {
    const { change } = proposal;
    return <div className="stack">
      <dl className="row">
        <div><dt>{t("To")}</dt><dd>{change.recipient}</dd></div>
        <div><dt>{t("Subject")}</dt><dd>{change.subject}</dd></div>
      </dl>
      <pre style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", margin: 0 }}>{change.body}</pre>
      {change.confirmation === "ready" && <p className="small">{t("Attached: order confirmation PDF. Open the order to view it.")}</p>}
      {change.on_po_thread && <p className="small muted">{t("Sent as a reply on the customer's PO email.")}</p>}
    </div>;
  }
  if (proposal.kind === "send_email") {
    const { change } = proposal;
    return <div className="stack">
      <dl className="row">
        <div><dt>{t("To")}</dt><dd>{change.recipient}</dd></div>
        <div><dt>{t("Subject")}</dt><dd>{change.subject}</dd></div>
        <div><dt>{t("Attachments")}</dt><dd>{change.document_ids.length ? t("{count} linked order document(s)", { count: change.document_ids.length }) : t("None")}</dd></div>
      </dl>
      <div>
        <h3 className="section-title">{t("Message (plain text)")}</h3>
        <pre style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", margin: 0 }}>{change.body}</pre>
      </div>
      <p className="small muted">{t(change.delivery_policy)}</p>
    </div>;
  }
  return <div className="stack">
    <dl className="row">
      <div><dt>{t("Current value")}</dt><dd>{stateLabel(proposal.change.before)}</dd></div>
      <div><dt>{t("Proposed value")}</dt><dd>{stateLabel(proposal.change.after)}</dd></div>
      {proposal.kind === "breakdown" && <div><dt>{t("Estimated downtime")}</dt>
        <dd>{proposal.change.expected_hours === null ? t("Unknown") : `${formatNumber(proposal.change.expected_hours, 2)} h`}</dd>
      </div>}
    </dl>
    {proposal.kind === "breakdown" && proposal.change.note && <p>{proposal.change.note}</p>}
    <div><h3 className="section-title">{t("Affected bookings")}</h3>
      {proposal.change.bookings.length ? <ul>{proposal.change.bookings.map((slot) => (
        <li key={slot.id}>{slot.order} · {formatDateTime(slot.start)} – {formatDateTime(slot.end)}</li>
      ))}</ul> : <p className="muted">{t("No slots planned.")}</p>}
    </div>
  </div>;
}

/** Approve or reject a chat proposal, then refresh every view it can change. */
export function useDecideProposal(proposalId: string, onDone?: () => void) {
  const cache = useQueryClient();
  const account = useChatAccount();
  return useMutation({
    mutationFn: (decision: "approve" | "reject") => apiFetch<ActionProposal>(`/action-proposals/${proposalId}/decision`, {
      method: "POST", body: { decision },
    }),
    onSuccess: (updated) => {
      cache.setQueryData([...proposalsKey, updated.id], updated);
      void cache.invalidateQueries({ queryKey: proposalsKey, exact: true });
      void cache.invalidateQueries({ queryKey: messagesKey(account) });
      for (const area of ["schedule", "orders", "approvals", "materials", "machines", "p5", "guide"]) {
        void cache.invalidateQueries({ queryKey: [area] });
      }
      onDone?.();
    },
  });
}

/** Approve or reject an entire Incident Action Plan proposal bundle in one action. */
export function useDecideBundle(bundleId: string, onDone?: () => void) {
  const cache = useQueryClient();
  const account = useChatAccount();
  return useMutation({
    mutationFn: (decision: "approve" | "reject") =>
      apiFetch<ActionProposal[]>(`/action-proposals/bundles/${bundleId}/decision`, {
        method: "POST",
        body: { decision },
      }),
    onSuccess: (updatedList) => {
      for (const updated of updatedList) {
        cache.setQueryData([...proposalsKey, updated.id], updated);
      }
      void cache.invalidateQueries({ queryKey: proposalsKey, exact: true });
      void cache.invalidateQueries({ queryKey: messagesKey(account) });
      for (const area of ["schedule", "orders", "approvals", "materials", "machines", "p5", "guide"]) {
        void cache.invalidateQueries({ queryKey: [area] });
      }
      onDone?.();
    },
  });
}

function ProposalDetail({ proposal, onBack }: { proposal: ActionProposal; onBack(): void }) {
  const t = useText();
  const [confirm, setConfirm] = useState(false);
  const decide = useDecideProposal(proposal.id, () => setConfirm(false));
  const isEmail = proposal.kind === "send_email";
  const emailOutcome = isEmail && proposal.status === "applied" ? (proposal.result?.status ?? "unknown") : null;
  return <section className="card compact stack">
    <div className="row">
      <h2 className="section-title">{t(proposalLabels[proposal.kind])} · {proposal.target_label}</h2>
      <span className="badge">{t(proposalStatusLabel(proposal))}</span>
      <button className="button link-button" type="button" onClick={onBack}>{t("Chat proposals")}</button>
    </div>
    {emailOutcome === "unknown" && <div className="banner" role="status">
      {t("Delivery unknown. Do not assume this email was sent — the system checks Gmail Sent automatically and will never resend on its own.")}
      {proposal.result?.error && <p>{proposal.result.error}</p>}
    </div>}
    {emailOutcome === "failed" && <div className="banner" role="alert">
      {t("Email was not sent.")}
      {proposal.result?.error && <p>{proposal.result.error}</p>}
    </div>}
    {emailOutcome === "sending" && <div className="banner" role="status">
      {t("Sending through the shared Gmail mailbox…")}
    </div>}
    {proposal.status === "stale" && <div className="banner" role="status">
      {t("The factory changed. Ask chat for a fresh proposal.")}{proposal.result?.reason && <p>{t(proposal.result.reason)}</p>}
    </div>}
    {decide.isError && <p className="error-text" role="alert">{t(decide.error.message)}</p>}
    <ProposalChanges proposal={proposal} />
    <ProposalConflicts proposal={proposal} />
    {proposal.status === "pending" && <div className="row">
      <button type="button" className="button" disabled={decide.isPending} onClick={() => decide.mutate("reject")}>{t("Reject proposal")}</button>
      <button type="button" className="button button-primary" disabled={decide.isPending} onClick={() => setConfirm(true)}>
        {t(isEmail ? "Approve and send" : "Approve and apply")}
      </button>
    </div>}
    <ConfirmDialog open={confirm} title={t(isEmail ? "Send this email?" : "Apply this proposal?")}
      confirmLabel={t(isEmail ? "Approve and send" : "Approve and apply")}
      message={isEmail
        ? <div className="stack">
          <p>{t("To")}: {proposal.change.recipient}</p>
          <p>{t("Subject")}: {proposal.change.subject}</p>
          <p className="small muted">{t(proposal.change.delivery_policy)}</p>
        </div>
        : <p>{t(proposalLabels[proposal.kind])} · {proposal.target_label}</p>}
      onClose={() => setConfirm(false)} onConfirm={() => { setConfirm(false); decide.mutate("approve"); }} />
  </section>;
}

export function ChatProposals({ selected, onSelect }: { selected: string | null; onSelect(id: string | null): void }) {
  const t = useText();
  const detail = useQuery({
    queryKey: [...proposalsKey, selected], enabled: Boolean(selected),
    queryFn: () => apiFetch<ActionProposal>(`/action-proposals/${selected}`),
  });
  const list = useQuery({
    queryKey: proposalsKey, enabled: !selected, queryFn: () => apiFetch<ActionProposal[]>("/action-proposals"),
  });
  if (selected) return <QueryState query={detail}>{(proposal) => <ProposalDetail key={proposal.id} proposal={proposal} onBack={() => onSelect(null)} />}</QueryState>;
  return <QueryState query={list}>{(proposals) => proposals.length ?
    <ul className="stack">{proposals.map((item) => <li className="card row compact" key={item.id}>
      <strong>{t(proposalLabels[item.kind])} · {item.target_label}</strong>
      {item.source === "proactive" && <span className="badge">{t("Proactive")}</span>}
      <span className="badge">{t(proposalStatusLabel(item))}</span>
      <time dateTime={item.created_at}>{formatDateTime(item.created_at)}</time>
      <button type="button" className="button" onClick={() => onSelect(item.id)}>{t("Review proposal")}</button>
    </li>)}</ul> : <p className="empty-state">{t("No chat proposals yet.")}</p>
  }</QueryState>;
}
