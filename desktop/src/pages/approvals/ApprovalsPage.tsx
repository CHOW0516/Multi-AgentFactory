import { useQuery } from "@tanstack/react-query";
import { useCan } from "../../components/roles";
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { ApprovalSummary, Page } from "../../api/types";
import { itemsOf } from "../../components/api-helpers";
import { DataTable, type Column } from "../../components/DataTable";
import { formatDate, timeSince } from "../../components/format";
import { PageHeader } from "../../components/PageHeader";
import { useText } from "../../i18n/locale";
import { ChatProposals } from "./ChatProposals";

type StatusFilter = "waiting" | "decided" | "cancelled";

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
  const navigate = useNavigate();
  const [status, setStatus] = useState<StatusFilter>("waiting");
  const [params, setParams] = useSearchParams();
  const canSeeApprovals = useCan("approvals.view", "approvals.decide");
  const canSeeProposals = useCan("assistant.actions", "email.send");
  const t = useText();
  const showChat = canSeeProposals && (!canSeeApprovals || params.get("view") === "chat" || params.has("proposal"));
  const approvalsQuery = useQuery({
    queryKey: ["approvals", status],
    enabled: canSeeApprovals && !showChat,
    queryFn: () => apiFetch<ApprovalSummary[] | Page<ApprovalSummary>>(`/approvals?status=${status}`),
  });
  const rows = sortApprovals(itemsOf(approvalsQuery.data));

  const columns: Column<ApprovalSummary>[] = [
    { key: "order", header: "Order", render: (approval) => <strong>{approval.order_number}</strong> },
    { key: "customer", header: "Customer", render: (approval) => approval.customer_name ?? "—" },
    { key: "type", header: "Type", render: (approval) => (approval.approval_type === "replan"
      ? <span className="badge badge-action">{t("Re-plan")}</span> : <span className="badge">{t("New order")}</span>) },
    { key: "due", header: "Due", render: (approval) => formatDate(approval.due_date) },
    { key: "waiting", header: "Waiting", render: (approval) => (
      <span className="row">
        {timeSince(approval.waiting_since)}
        {approval.reminded && approval.status === "waiting" ? <span className="badge badge-problem" data-tooltip={t("A reminder was sent")}>{t("Reminder sent")}</span> : null}
      </span>
    ) },
  ];

  return (
    <div>
      <PageHeader title={t("Approvals")} subtitle={t("One decision per order: approve the recommended plan, counter-offer, or reject with a reason.")} />
      <div className="tabs" role="tablist" aria-label={t("Approval status")}>
        {canSeeApprovals && (["waiting", "decided", "cancelled"] as StatusFilter[]).map((tab) => (
          <button key={tab} type="button" role="tab" className="tab" aria-selected={!showChat && status === tab}
            onClick={() => { setStatus(tab); if (showChat) setParams({}); }}>
            {t(tab === "waiting" ? "Waiting" : tab === "decided" ? "Decided" : "Cancelled")}
            {tab === "waiting" && status === "waiting" && approvalsQuery.data ? ` (${rows.length})` : null}
          </button>
        ))}
        {canSeeProposals && <button type="button" role="tab" className="tab" aria-selected={showChat}
          onClick={() => setParams({ view: "chat" })}>{t("Chat proposals")}</button>}
      </div>
      {showChat ? <ChatProposals selected={params.get("proposal")} onSelect={(proposal) => setParams(proposal ? { proposal } : { view: "chat" })} /> :
      <DataTable columns={columns} rows={rows} rowKey={(approval) => approval.id}
        rowTestId={(approval) => `approval-row-${approval.id}`}
        rowClassName={(approval) => (approval.status === "waiting" ? "row-action" : "")}
        onRowClick={(approval) => navigate(`/approvals/${approval.id}`)}
        isLoading={approvalsQuery.isPending} error={approvalsQuery.error} onRetry={() => void approvalsQuery.refetch()}
        emptyText={status === "waiting" ? t("Nothing is waiting for you.") : t("No approvals here.")} caption={t("Approvals")} />}
    </div>
  );
}
