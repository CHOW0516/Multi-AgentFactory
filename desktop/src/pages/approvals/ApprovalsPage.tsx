// Non-order chat proposals view (/approvals?proposal=... or /approvals?view=chat).
// Order approvals moved into /orders/:orderId?stage=schedule; bare /approvals redirects to Orders -> Needs decision.
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../../api/client";
import { QueryState } from "../../components/QueryState";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import type { ApprovalSummary } from "../../api/types";
import { PageHeader } from "../../components/PageHeader";
import { useCan } from "../../components/roles";
import { useText } from "../../i18n/locale";
import { ChatProposals } from "./ChatProposals";

/** Waiting approvals first by due date (no date last), then by how long they have waited. */
export function sortApprovals(approvals: ApprovalSummary[]): ApprovalSummary[] {
  return [...approvals].sort((first, second) => {
    const firstDue = first.due_date ?? "9999-12-31";
    const secondDue = second.due_date ?? "9999-12-31";
    if (firstDue !== secondDue) return firstDue.localeCompare(secondDue);
    return first.waiting_since.localeCompare(second.waiting_since);
  });
}

export function ApprovalsPage() {
  const [params, setParams] = useSearchParams();
  const canSeeApprovals = useCan("approvals.view", "approvals.decide");
  const canSeeProposals = useCan("assistant.actions", "email.send");
  const canSeeOrders = useCan("orders.view");
  const t = useText();
  const wantsProposals = params.get("view") === "chat" || params.has("proposal") || (!canSeeApprovals && canSeeProposals);

  const waiting = useQuery({
    queryKey: ["approvals", "waiting"],
    enabled: canSeeApprovals && !canSeeOrders && !wantsProposals,
    queryFn: () => apiFetch<ApprovalSummary[]>("/approvals?status=waiting"),
  });
  if (canSeeApprovals && !canSeeOrders && !wantsProposals) {
    return <div>
      <PageHeader title={t("Needs decision")} />
      <QueryState query={waiting}>{items => items.length
        ? <ul>{sortApprovals(items).map(item => <li key={item.id}>
          <Link to={`/approvals/${item.id}`}>{item.order_number} · {item.customer_name} · {item.due_date}</Link>
        </li>)}</ul>
        : <p>{t("Nothing is waiting for you.")}</p>}</QueryState>
      {canSeeProposals && <Link to="/approvals?view=chat">{t("Chat proposals")}</Link>}
    </div>;
  }
  if (!wantsProposals && canSeeOrders) {
    return <Navigate to="/orders?needs_decision=1" replace />;
  }

  return (
    <div>
      {canSeeOrders ? <Link to="/orders?needs_decision=1" className="small">{t("← Orders")}</Link> : null}
      <PageHeader
        title={t("Chat proposals")}
        subtitle={t("Review pending machine, stock, schedule, and client email proposals before applying.")}
      />
      {canSeeProposals ? (
        <ChatProposals
          selected={params.get("proposal")}
          onSelect={(proposal) => setParams(proposal ? { proposal } : { view: "chat" })}
        />
      ) : (
        <p className="empty-state">{t("Nothing is waiting for you.")}</p>
      )}
    </div>
  );
}
