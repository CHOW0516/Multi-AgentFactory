// Compatibility redirect: order plan approvals now live in the order's Schedule stage.
// Non-order or unavailable IDs fall back to the chat proposals view.
import { useQuery } from "@tanstack/react-query";
import { Navigate, useParams } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { ApprovalPack } from "../../api/types";
import { LoadingSkeleton } from "../../components/QueryState";

export function ApprovalDetailPage() {
  const { approvalId = "" } = useParams();
  const packQuery = useQuery({
    queryKey: ["approvals", "pack", approvalId],
    queryFn: () => apiFetch<ApprovalPack>(`/approvals/${approvalId}`),
    enabled: Boolean(approvalId),
    retry: false,
  });

  if (!approvalId) return <Navigate to="/approvals?view=chat" replace />;
  if (packQuery.isPending) return <LoadingSkeleton rows={6} />;
  if (packQuery.data?.order_id) {
    return <Navigate to={`/orders/${packQuery.data.order_id}?stage=schedule`} replace />;
  }
  return <Navigate to="/approvals?view=chat" replace />;
}
