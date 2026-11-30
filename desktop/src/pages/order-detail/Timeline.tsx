import type { TimelineEntry } from "../../api/types";
import { AgentBadge, isAgentName, messageText } from "../../components/AgentBadge";
import type { LocalizedMessage } from "../../api/types";
import { formatDateTime } from "../../components/format";
import { useText } from "../../i18n/locale";

export function Timeline({ entries }: { entries: TimelineEntry[] }) {
  const t = useText();
  if (entries.length === 0) return <p className="empty-state">{t("No history yet.")}</p>;
  return (
    <ol className="timeline">
      {entries.map((entry, index) => (
        <li key={`${entry.at}-${index}`} className={`kind-${entry.kind}`}>
          <div className="timeline-time">{formatDateTime(entry.at)}
            {isAgentName(entry.actor) ? <> · <AgentBadge agent={entry.actor} /></> : entry.actor ? ` · ${entry.actor}` : ""}</div>
          <div>{entry.kind === "agent_message" && entry.detail?.message_template
            ? messageText(entry.detail.message_template as LocalizedMessage) : t(entry.title)}</div>
        </li>
      ))}
    </ol>
  );
}
