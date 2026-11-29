// Agent huddle: what the agents said when one problem hit several orders, and the orchestrator's pick.
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../api/client";
import type { HuddleOut } from "../api/types";
import { AgentBadge } from "./AgentBadge";
import { formatDateTime } from "./format";

export const HUDDLE_SPEAKERS = ["planning", "material", "quality", "order"] as const;

/** The newest huddle about this order, or undefined. Roles that cannot read huddles just get none. */
export function useOrderHuddle(orderId: string | undefined) {
  const query = useQuery({
    queryKey: ["huddles", "order", orderId], enabled: Boolean(orderId), retry: false,
    queryFn: () => apiFetch<HuddleOut[]>(`/huddles?order_id=${encodeURIComponent(orderId ?? "")}&limit=1`),
    refetchInterval: (state) => {
      const status = state.state.data?.[0]?.status;
      return status && status !== "done" && status !== "no_pick" ? 10_000 : false;
    },
  });
  return query.data?.[0];
}

export function huddleStatusText(huddle: HuddleOut): string {
  if (huddle.status === "done") return "Picked";
  if (huddle.status === "no_pick") return "No pick";
  return "Agents are meeting";
}

/** One order's view of a huddle: each agent's words, then the pick for this order. */
export function HuddleCard({ huddle, orderId, optionName }: {
  huddle: HuddleOut; orderId: string; optionName?: (optionId: string) => string | undefined;
}) {
  const pick = huddle.picks[orderId];
  const others = huddle.orders.filter((order) => order.order_id !== orderId).map((order) => order.order_number);
  return (
    <div className="huddle-card" data-testid="huddle-card">
      <p className="small muted">{formatDateTime(huddle.created_at)} · {huddle.reason}
        {others.length ? ` · also about ${others.join(", ")}` : ""} · {huddleStatusText(huddle)}</p>
      <ul className="huddle-lines">
        {HUDDLE_SPEAKERS.map((agent) => {
          const view = huddle.views[agent];
          if (!view) return null;
          const facts = view.facts[orderId] ?? [];
          const words = view.view ?? (facts.length ? facts.join("; ") : view.failed ? "Could not answer." : "Nothing to report.");
          return <li key={agent}><AgentBadge agent={agent} /><span>{agent === "planning" ? facts.join(" · ") || words : words}</span></li>;
        })}
        {huddle.summary ? <li><AgentBadge agent="orchestrator" /><span>{huddle.summary}</span></li> : null}
      </ul>
      {pick ? <p className="huddle-pick"><strong>Huddle pick: {optionName?.(pick.option_id) ?? "see the marked option"}.</strong> {pick.reason}</p> : null}
    </div>
  );
}
