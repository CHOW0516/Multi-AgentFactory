import { useState } from "react";
import type { LocalizedMessage, StageKey, TimelineEntry } from "../../api/types";
import { AgentBadge, AGENT_LABELS, isAgentName, messageText } from "../../components/AgentBadge";
import { formatDateTime } from "../../components/format";
import { Icon } from "../../shell/icons";
import { StatusChange, hasStatusChange } from "../../components/StatusChange";
import { useText } from "../../i18n/locale";

// A long order has close to 100 entries; the newest ones matter most.
const RECENT_GROUPS = 6;

export interface TimelineGroup {
  key: string;
  entries: TimelineEntry[];
  summary: string | null;
}

function entryTitle(entry: TimelineEntry, t: (key: string, values?: Record<string, string | number>) => string): string {
  if (entry.kind === "agent_message" && entry.detail?.message_template) {
    return messageText(entry.detail.message_template as LocalizedMessage);
  }
  return t(entry.title);
}

function isTechnical(entry: TimelineEntry): boolean {
  return entry.kind === "state_change" || entry.kind === "agent_message";
}

function sameTechnicalBucket(a: TimelineEntry, b: TimelineEntry): boolean {
  if (!isTechnical(a) || !isTechnical(b)) return false;
  if (a.kind !== b.kind) return false;
  if (a.kind === "state_change") return true;
  return a.actor === b.actor && a.title === b.title;
}

function looksRawEventName(text: string): boolean {
  return !text.includes(" ") && (text.includes("_") || text.includes("."));
}

/** Group consecutive repetitive technical events into readable summaries, keeping all originals inside expandable details. */
export function groupTimelineEntries(
  entries: TimelineEntry[],
  t: (key: string, values?: Record<string, string | number>) => string,
): TimelineGroup[] {
  const groups: TimelineGroup[] = [];
  for (let index = 0; index < entries.length; index++) {
    const start = entries[index];
    const bucket: TimelineEntry[] = [start];
    while (index + 1 < entries.length && sameTechnicalBucket(start, entries[index + 1])) {
      index++;
      bucket.push(entries[index]);
    }
    if (bucket.length === 1) {
      groups.push({ key: `${start.at}-${index}`, entries: bucket, summary: null });
      continue;
    }
    if (start.kind === "state_change") {
      const summary = t("{count} status updates", { count: bucket.length });
      groups.push({ key: `${start.at}-${index}`, entries: bucket, summary });
    } else {
      const actorName = start.actor && isAgentName(start.actor) ? t(AGENT_LABELS[start.actor]) : (start.actor ?? t("Agent"));
      const shownTitle = entryTitle(start, t);
      const summary = looksRawEventName(shownTitle)
        ? t("{count} updates from {actor}", { count: bucket.length, actor: actorName })
        : t("{count} repeated updates from {actor}: {title}", {
          count: bucket.length,
          actor: actorName,
          title: shownTitle,
        });
      groups.push({ key: `${start.at}-${index}`, entries: bucket, summary });
    }
  }
  return groups;
}

type Values = Record<string, unknown> | null | undefined;
const valuesBefore = (entry: TimelineEntry) => entry.detail?.before as Values;
const valuesAfter = (entry: TimelineEntry) => entry.detail?.after as Values;

function EntryText({ entry }: { entry: TimelineEntry }) {
  const t = useText();
  return entry.kind === "state_change" && hasStatusChange(valuesBefore(entry), valuesAfter(entry))
    ? <StatusChange before={valuesBefore(entry)} after={valuesAfter(entry)} /> : <>{entryTitle(entry, t)}</>;
}

function ActorLabel({ actor }: { actor: string | null }) {
  if (!actor) return null;
  return isAgentName(actor) ? <> · <AgentBadge agent={actor} /></> : <> · {actor}</>;
}

export function Timeline({
  entries,
  stageFilter,
  historyAvailable = true,
}: {
  entries: TimelineEntry[];
  stageFilter?: StageKey | null;
  historyAvailable?: boolean;
}) {
  const t = useText();
  const [showAll, setShowAll] = useState(false);
  const visible = stageFilter ? entries.filter((entry) => entry.stage === stageFilter) : entries;
  if (visible.length === 0) {
    if (!historyAvailable) {
      return <p className="empty-state">{t("No workflow history was recorded for this order.")}</p>;
    }
    return <p className="empty-state">{stageFilter ? t("No activity recorded for this stage.") : t("No history yet.")}</p>;
  }
  const groups = groupTimelineEntries(visible, t);
  const hiddenCount = showAll ? 0 : Math.max(0, groups.length - RECENT_GROUPS);
  return (<>
    {groups.length > RECENT_GROUPS ? (
      <button type="button" className="button button-small timeline-earlier" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
        <Icon name={showAll ? "chevron-down" : "chevron-up"} size={14} />{showAll ? t("Show fewer") : t("Show {count} earlier", { count: hiddenCount })}
      </button>
    ) : null}
    <ol className="timeline">
      {groups.slice(hiddenCount).map((group) => {
        if (!group.summary) {
          const entry = group.entries[0];
          return (
            <li key={group.key} className={`kind-${entry.kind}`}>
              <div className="timeline-time">{formatDateTime(entry.at)}<ActorLabel actor={entry.actor} /></div>
              <div><EntryText entry={entry} /></div>
            </li>
          );
        }
        const first = group.entries[0];
        const last = group.entries[group.entries.length - 1];
        return (
          <li key={group.key} className={`kind-${first.kind} timeline-group`}>
            <div className="timeline-time">
              {formatDateTime(first.at)} – {formatDateTime(last.at)}
              <ActorLabel actor={first.actor} />
            </div>
            <div className="timeline-group-summary">{group.summary}
              {first.kind === "state_change" ? <> <StatusChange before={valuesBefore(first)} after={valuesAfter(last)} /></> : null}</div>
            <details className="timeline-details">
              <summary className="small">{t("Details")} ({group.entries.length})</summary>
              <ol className="timeline-sublist">
                {group.entries.map((entry, idx) => (
                  <li key={`${entry.at}-${idx}`}>
                    <span className="timeline-time">{formatDateTime(entry.at)}<ActorLabel actor={entry.actor} /></span>
                    <span><EntryText entry={entry} /></span>
                  </li>
                ))}
              </ol>
            </details>
          </li>
        );
      })}
    </ol>
  </>);
}
