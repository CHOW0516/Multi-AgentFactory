// "Needs attention": what the agents found that needs a person today. Built by the backend
// from database queries and fixed sentences (no AI calls).
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { AttentionItem } from "../../api/types";
import { AgentBadge, messageText } from "../../components/AgentBadge";
import { CompactList } from "../../components/CompactList";
import { QueryState } from "../../components/QueryState";
import { Icon } from "../../shell/icons";
import { useText } from "../../i18n/locale";

export function NeedsAttention() {
  const t = useText();
  const query = useQuery({
    queryKey: ["attention"], queryFn: () => apiFetch<AttentionItem[]>("/attention"), refetchInterval: 60_000,
  });
  return (
    <section className="dashboard-section needs-attention" aria-labelledby="needs-attention-heading" data-testid="needs-attention">
      <header className="dashboard-section-heading"><span className="section-symbol"><Icon name="approvals" size={18} /></span>
        <div><h2 id="needs-attention-heading">{t("What needs you today")}</h2><p>{t("Start here. Each item has one button that takes you to the fix.")}</p></div></header>
      <QueryState query={query}>
        {(items) => (
          <CompactList items={items} label={t("items")} empty={t("Nothing needs attention. All orders are on track.")}
            itemKey={(item) => `${item.kind}-${item.link}-${item.title}`}
            render={(item) => (
              <div className="attention-item">
                <span className={`badge ${item.severity === "high" ? "badge-problem" : "badge-action"}`}>
                  {t(item.severity === "high" ? "Urgent" : "To do")}</span>
                <div className="attention-text"><strong>{item.message_template ? messageText(item.message_template) : t(item.title)}</strong>
                  {item.detail && <small>{item.detail_template ? messageText(item.detail_template) : t(item.detail)}</small>}
                  <AgentBadge agent={item.agent} />
                </div>
                <Link className="button button-small" to={item.link}>{t(item.action)}</Link>
              </div>
            )} />
        )}
      </QueryState>
    </section>
  );
}
