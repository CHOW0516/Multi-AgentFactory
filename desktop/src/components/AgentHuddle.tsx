// Agent huddle: what the agents said when one problem hit several orders, and the orchestrator's pick.
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../api/client";
import type { HuddleOut } from "../api/types";
import { AgentBadge } from "./AgentBadge";
import { formatDateTime } from "./format";
import { translate, useLocale, useText, type Language } from "../i18n/locale";
import { serverText } from "../components/server-text";

export const HUDDLE_SPEAKERS = ["planning", "material", "order"] as const;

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
  return translate(huddle.status === "done" ? "Picked" : huddle.status === "no_pick" ? "No pick" : "Agents are meeting");
}

export function huddleTranslation(huddle: HuddleOut, language: Language) {
  return language === "en" ? undefined : huddle.localizations?.[language];
}

/** One order's view of a huddle: each agent's words, then the pick for this order. */
export function HuddleCard({ huddle, orderId, optionName }: {
  huddle: HuddleOut; orderId: string; optionName?: (optionId: string) => string | undefined;
}) {
  const t = useText();
  const language = useLocale((state) => state.language);
  const localized = huddleTranslation(huddle, language);
  const pick = huddle.picks[orderId];
  const others = huddle.orders.filter((order) => order.order_id !== orderId).map((order) => order.order_number);
  return (
    <div className="huddle-card" data-testid="huddle-card">
      <p className="small muted">{formatDateTime(huddle.created_at)} · {serverText(huddle.reason)}
        {others.length ? ` · ${t("also about {orders}", { orders: others.join(", ") })}` : ""} · {huddleStatusText(huddle)}</p>
      <ul className="huddle-lines">
        {HUDDLE_SPEAKERS.map((agent) => {
          const view = huddle.views[agent];
          if (!view) return null;
          const facts = view.facts[orderId] ?? [];
          const words = view.view ?? (facts.length ? facts.join(" · ") : t(view.failed ? "Could not answer." : "Nothing to report."));
          return <li key={agent}><AgentBadge agent={agent} />
            <span>{agent === "planning" ? facts.map(serverText).join(" · ") || words : localized?.views[agent] ?? words}</span>
          </li>;
        })}
        {huddle.summary ? <li><AgentBadge agent="orchestrator" /><span>{localized?.summary ?? t(huddle.summary)}</span></li> : null}
      </ul>
      {pick ? <p className="huddle-pick"><strong>{t("Huddle pick:")} {optionName?.(pick.option_id) ?? t("see the marked option")}.</strong> {localized?.reasons[orderId] ?? pick.reason}</p> : null}
    </div>
  );
}
