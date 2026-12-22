// Unified Action Queue ("Needs attention"): ranked operational issues needing human intervention today.
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { AttentionItem } from "../../api/types";
import { AgentBadge, messageText } from "../../components/AgentBadge";
import { CompactList } from "../../components/CompactList";
import { QueryState } from "../../components/QueryState";
import { Icon } from "../../shell/icons";
import { useText } from "../../i18n/locale";

// The item kinds come from the server; an unknown kind still gets a sensible symbol.
const KIND_ICONS: [prefix: string, icon: string][] = [
  ["machine", "factory"], ["plc", "bolt"], ["approval", "approvals"], ["customer", "mail"], ["email", "mail"],
  ["material", "materials"], ["order", "clock"], ["person", "help"],
];
const kindIcon = (kind: string) => KIND_ICONS.find(([prefix]) => kind.startsWith(prefix))?.[1] ?? "warning";

type SeverityFilter = "all" | "high" | "normal";

export function NeedsAttention() {
  const t = useText();
  const [filter, setFilter] = useState<SeverityFilter>("all");
  const query = useQuery({
    queryKey: ["attention"],
    queryFn: () => apiFetch<AttentionItem[]>("/attention"),
    refetchInterval: 60_000,
  });

  const allItems = query.data ?? [];
  const urgentCount = allItems.filter((item) => item.severity === "high").length;
  const todoCount = allItems.length - urgentCount;

  return (
    <section className="card triage-card dashboard-section needs-attention" aria-labelledby="needs-attention-heading" data-testid="needs-attention">
      <header className="triage-head">
        <div className="triage-head-title">
          <span className="section-symbol"><Icon name="approvals" size={17} /></span>
          <div>
            <h2 id="needs-attention-heading">{t("What needs you today")}</h2>
            <p>{t("Start here. Each item has one button that takes you to the fix.")}</p>
          </div>
        </div>
        {allItems.length > 0 ? (
          <div className="triage-tabs" role="group" aria-label={t("Filter attention items")}>
            <button type="button" className="triage-tab" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>
              {t("All")} ({allItems.length})
            </button>
            <button type="button" className="triage-tab" aria-pressed={filter === "high"} onClick={() => setFilter("high")}>
              {t("Urgent")} ({urgentCount})
            </button>
            <button type="button" className="triage-tab" aria-pressed={filter === "normal"} onClick={() => setFilter("normal")}>
              {t("To do")} ({todoCount})
            </button>
          </div>
        ) : null}
      </header>
      <QueryState query={query}>
        {(items) => {
          const shown = filter === "all"
            ? items
            : items.filter((item) => (filter === "high" ? item.severity === "high" : item.severity !== "high"));
          return (
            <CompactList
              items={shown}
              label={t("items")}
              empty={t("Nothing needs attention. All orders are on track.")}
              itemKey={(item) => `${item.kind}-${item.link}-${item.title}`}
              render={(item) => (
                <div className="attention-item">
                  <span className="attention-symbol" data-severity={item.severity}><Icon name={kindIcon(item.kind)} size={18} /></span>
                  <span className={`badge ${item.severity === "high" ? "badge-problem" : "badge-warn"}`}>
                    {t(item.severity === "high" ? "Urgent" : "To do")}
                  </span>
                  <div className="attention-text">
                    <strong>{item.message_template ? messageText(item.message_template) : t(item.title)}</strong>
                    <div className="attention-meta">
                      {item.detail ? <small>{item.detail_template ? messageText(item.detail_template) : t(item.detail)}</small> : null}
                      <AgentBadge agent={item.agent} />
                    </div>
                  </div>
                  <Link className="button button-small" to={item.link}>{t(item.action)}</Link>
                </div>
              )}
            />
          );
        }}
      </QueryState>
    </section>
  );
}
