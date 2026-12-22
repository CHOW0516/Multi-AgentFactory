// Compatibility redirect: order plan approvals now live in the order's Schedule stage.
// Non-order or unavailable IDs fall back to the chat proposals view.
import { useQuery } from "@tanstack/react-query";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { useCan } from "../../components/roles";
import { SchedulePlanReview } from "../order-detail/SchedulePlanReview";
import { ApiError, apiFetch } from "../../api/client";
import type { ApprovalPack } from "../../api/types";
import { LoadingSkeleton } from "../../components/QueryState";

export function ApprovalDetailPage() {
  const canSeeOrders = useCan("orders.view");
  const navigate = useNavigate();
  const { approvalId = "" } = useParams();
  const packQuery = useQuery({
    queryKey: ["approvals", "pack", approvalId],
    queryFn: () => apiFetch<ApprovalPack>(`/approvals/${approvalId}`),
    enabled: Boolean(approvalId),
    retry: false,
  });

  if (!approvalId) return <Navigate to="/approvals?view=chat" replace />;
  if (packQuery.isPending) return <LoadingSkeleton rows={6} />;
  if (packQuery.isError && (!(packQuery.error instanceof ApiError) || packQuery.error.status !== 404))
    return <p role="alert">{packQuery.error.message}</p>;
  if (packQuery.data?.order_id) {
    if (!canSeeOrders) return <SchedulePlanReview approvalId={approvalId} orderId={packQuery.data.order_id}
      actions={packQuery.data.actions ?? []} onClose={() => navigate("/approvals", { replace: true })} />;
    return <Navigate to={`/orders/${packQuery.data.order_id}?stage=schedule`} replace />;
  }
  return <Navigate to="/approvals?view=chat" replace />;
}
