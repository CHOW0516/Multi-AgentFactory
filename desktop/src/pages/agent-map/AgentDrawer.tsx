import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { AgentMessageOut, AgentSummary, Page } from "../../api/types";
import { stationArt, type MapAgent } from "../../figures/agent-geometry";
import { formatDateTime, itemsOf, percent, QueryNotice } from "../../figures/figure-ui";
import { Inspector } from "../../components/Inspector";
import { CompactList } from "../../components/CompactList";
import { AGENT_LABELS, messageSentence } from "../../components/AgentBadge";
import { useCan } from "../../components/roles";
import { messageType, parcelFor, pendingTasks, sortMessages, type Message, type Selection } from "./model";
import { useText } from "../../i18n/locale";

function MessageContent({ message }: { message: Message }) {
  const t = useText();
  return <details>
      <summary><strong>{messageSentence(message)}</strong>
        <span className="p5-message-state" data-kind={message.status === "failed" ? "failed" : messageType(message)}>
          {message.status === "failed" ? t("failed") : t(messageType(message))}
        </span>
        <small>{t(AGENT_LABELS[message.from_agent] ?? message.from_agent)} → {message.to_agent ? t(AGENT_LABELS[message.to_agent] ?? message.to_agent) : t("event exchange")} · {formatDateTime(message.sent_at)}</small>
      </summary>
      <p className="p5-message-action">{message.action.replaceAll("_", " ")}</p>
      <pre>{JSON.stringify(message, null, 2)}</pre>
  </details>;
}

export function AgentDrawer({ selection, live, onClose, onLocate }: { selection: Selection; live: Message[]; onClose: () => void; onLocate: () => void }) {
  const t = useText();
  const canUseSimulator = useCan("simulator.use");

  if (selection.type === "tool") {
    return (
      <Inspector title={t("Line simulator")} code={t("Planning")} icon="line" onLocate={onLocate} onClose={onClose} testId="agent-drawer">
        <p className="agent-scope">
          {t("Interactive discrete-event line sandbox under Planning. Tests what-if scenarios without changing the live schedule or machines.")}
        </p>
        <p className="p5-notice" data-testid="tool-no-process-note">{t("Planning tool · no live queue or process")}</p>
        {canUseSimulator ? (
          <div className="p5-actions">
            <Link className="button button-primary" to="/line-simulator">{t("Open Line simulator")}</Link>
          </div>
        ) : null}
      </Inspector>
    );
  }

  const name = selection.name;
  const station = selection.type === "station";
  const path = `/agents/${encodeURIComponent(name)}`;
  const summary = useQuery({
    queryKey: ["p5", "agent", name], enabled: station, queryFn: ({ signal }) => apiFetch<AgentSummary>(path, { signal }), refetchInterval: 15_000,
  });
  const messages = useQuery({
    queryKey: ["p5", "agent-messages", name], queryFn: async ({ signal }) =>
      itemsOf(await apiFetch<AgentMessageOut[] | Page<AgentMessageOut>>(`${path}/messages?limit=50`, { signal })),
    refetchInterval: 15_000,
  });
  const matches = live.filter((message) => message.from_agent === name || message.to_agent === name);
  const recent = sortMessages([...matches, ...(messages.data ?? [])]).filter((message) =>
    station || parcelFor(message)?.link === name).reverse().slice(0, 50);
  const pending = pendingTasks(recent).filter((message) => message.to_agent === name);
  const stats = summary.data;
  const parentLabel = stats?.parent ? (stationArt[stats.parent as MapAgent]?.label ?? stats.parent) : undefined;

  return <Inspector
    title={station ? t(stationArt[name].label) : t("{name} rail", { name: t(stationArt[name].label) })}
    code={parentLabel ? t("Part of {group}", { group: t(parentLabel) }) : undefined}
    icon="agents"
    onLocate={onLocate}
    onClose={onClose}
    testId="agent-drawer"
  >
    {station && <>
      <QueryNotice pending={summary.isPending} error={summary.isError} retry={() => void summary.refetch()} />
      {stats && <>
        <p className="agent-scope">{t(stats.job_scope)}</p>
        <dl className="floor-inspector-metrics">
          <div><dt>{t("In progress")}</dt><dd>{stats.in_progress}</dd></div>
          <div><dt>{t("Queued")}</dt><dd>{stats.queue_depth}</dd></div>
        </dl>
        <dl className="p5-details">
          <div><dt>{t("Success rate today")}</dt><dd>{percent(stats.success_rate_today)}</dd></div>
          <div><dt>{t("Average latency")}</dt><dd>{Math.round(stats.average_latency_ms)} ms</dd></div>
        </dl>
        <section><h3>{t("Now doing")}</h3>
          <CompactList items={pending} label={t("tasks")} empty={t(stats.in_progress ? "No corresponding task appears in the recent messages." : "No tasks in progress.")}
            itemKey={(message) => message.message_id} render={(message) => <MessageContent message={message} />} />
        </section>
        <details className="inspector-more inspector-section"><summary>{t("Usage & diagnostics")}</summary>
          <dl className="p5-details">
            {([
              ["Uses an LLM", t(stats.uses_llm ? "Yes" : "No")], ["Tokens today", stats.tokens_today.toLocaleString()],
              ["Cost today", new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 4 }).format(stats.cost_today_usd)],
              ["Dead-letter count", stats.dead_letter_count],
            ] as const).map(([label, value]) => <div key={label}><dt>{t(label)}</dt><dd>{value}</dd></div>)}
          </dl>
        </details>
      </>}
    </>}
    <section>
      <h3>{station ? t("Last 50 messages") : t("Recent messages on this link")}</h3>
      <QueryNotice pending={messages.isPending && !recent.length} error={messages.isError} retry={() => void messages.refetch()} />
      <CompactList items={recent} label={t("messages")} empty={t("No messages yet.")} itemKey={(message) => message.message_id}
        render={(message) => <MessageContent message={message} />} />
    </section>
  </Inspector>;
}
