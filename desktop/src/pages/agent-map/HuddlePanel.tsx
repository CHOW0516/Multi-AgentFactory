// Replays an agent huddle at the stations: each agent "speaks" in turn and the camera moves to it.
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { apiFetch } from "../../api/client";
import type { HuddleOut } from "../../api/types";
import { AGENT_LABELS } from "../../components/AgentBadge";
import { HUDDLE_SPEAKERS, huddleStatusText, huddleTranslation } from "../../components/AgentHuddle";
import { formatDateTime } from "../../components/format";
import { Select } from "../../components/Select";
import type { MapAgent } from "../../figures/agent-geometry";
import { translate, useLocale, useText } from "../../i18n/locale";
import { serverText } from "../../components/server-text";

const STEP_MILLISECONDS = 2600;

export interface HuddleLine { agent: MapAgent; text: string }

/** What each agent said, in speaking order, ending with the orchestrator's pick. */
export function huddleLines(huddle: HuddleOut, language = useLocale.getState().language): HuddleLine[] {
  const number = (orderId: string) => huddle.orders.find((order) => order.order_id === orderId)?.order_number ?? "Order";
  const lines: HuddleLine[] = [];
  const localized = huddleTranslation(huddle, language);
  for (const agent of HUDDLE_SPEAKERS) {
    const view = huddle.views[agent];
    if (!view) continue;
    if (agent === "planning") {
      const count = Object.values(view.facts).reduce((sum, options) => sum + options.length, 0);
      lines.push({ agent, text: `${serverText(huddle.reason)}${language === "zh-Hans" ? "。" : ". "}${translate("I have {count} options for {orders} orders.", {
        count, orders: huddle.orders.length,
      }, language)}` });
      continue;
    }
    const facts = Object.entries(view.facts).filter(([, items]) => items.length)
      .map(([orderId, items]) => `${number(orderId)}: ${items.join("; ")}`).join(". ");
    lines.push({ agent, text: localized?.views[agent] ?? view.view ??
      (facts || translate(view.failed ? "I could not answer." : "Nothing to report.", undefined, language)) });
  }
  if (huddle.rounds && huddle.rounds.length > 0) {
    const maintNotes = huddle.rounds[0]?.maintenance_notes ?? [];
    if (maintNotes.length > 0) {
      lines.push({ agent: "maintenance", text: serverText(maintNotes.join(" ")) });
    }
    if (huddle.rounds.length >= 2) {
      const r1 = huddle.rounds[0];
      const conflictText = r1.conflicts?.length
        ? `CP-SAT conflict check flagged: ${r1.conflicts.join(" ")} Re-negotiated in Round 2.`
        : "Re-negotiated in Round 2.";
      lines.push({ agent: "planning", text: serverText(conflictText) });
    }
  }
  if (huddle.status === "done" || huddle.status === "no_pick") {
    const picks = Object.entries(huddle.picks).map(([orderId, pick]) =>
      `${number(orderId)}: ${localized?.reasons[orderId] ?? pick.reason}`).join(" ");
    lines.push({ agent: "orchestrator", text: [localized?.summary ?? translate(huddle.summary ?? "", undefined, language), picks].filter(Boolean).join(" ") });
  }
  return lines;
}

export function HuddlePanel({ onSpeak }: { onSpeak: (agent: MapAgent) => void }) {
  const t = useText();
  const language = useLocale((state) => state.language);
  const control = useId();
  const query = useQuery({
    queryKey: ["huddles", "recent"], queryFn: ({ signal }) => apiFetch<HuddleOut[]>("/huddles?limit=10", { signal }),
    refetchInterval: 30_000, retry: false,
  });
  const [chosen, setChosen] = useState("");
  const [step, setStep] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const bubbles = useRef<HTMLOListElement>(null);
  const huddle = query.data?.find((entry) => entry.id === chosen) ?? query.data?.[0];
  const lines = useMemo(() => (huddle ? huddleLines(huddle, language) : []), [huddle, language]);

  useEffect(() => {
    if (!playing) return;
    if (step >= lines.length - 1) { setPlaying(false); return; }
    const timer = window.setTimeout(() => setStep(step + 1), step < 0 ? 0 : STEP_MILLISECONDS);
    return () => window.clearTimeout(timer);
  }, [playing, step, lines.length]);
  useEffect(() => {
    const line = lines[step];
    if (!line) return;
    onSpeak(line.agent);
    // The list is low, so it moves along with the agent that speaks
    const list = bubbles.current;
    const bubble = list?.children[step];
    if (list && bubble) list.scrollTop += bubble.getBoundingClientRect().top - list.getBoundingClientRect().top;
  }, [step, lines, onSpeak]);

  if (query.isError || !query.data?.length) {
    return <p className="p5-notice">{t("No agent huddles yet. The agents meet when one machine problem hits several orders.")}</p>;
  }
  return <section aria-label={t("Agent huddles")} className="p5-replay huddle-replay">
    <div className="p5-replay-field"><label htmlFor={control}>{t("Agent huddle")}</label>
      <Select id={control} value={huddle?.id ?? ""} onChange={(event) => { setChosen(event.target.value); setStep(-1); setPlaying(false); }}>
        {query.data.map((entry) => <option key={entry.id} value={entry.id}>{formatDateTime(entry.created_at)} · {serverText(entry.reason)}</option>)}
      </Select>
    </div>
    <button className="button" type="button" aria-label={t(playing ? "Pause huddle" : "Play huddle")} disabled={!lines.length} onClick={() => {
      if (!playing && step >= lines.length - 1) setStep(-1);
      setPlaying(!playing);
    }}>{t(playing ? "Pause" : "Play")}</button>
    {huddle ? <span className="p5-replay-time">{huddleStatusText(huddle)}</span> : null}
    {huddle?.rounds && huddle.rounds.length > 0 ? (
      <span className="badge" data-testid="huddle-verification-badge">
        {huddle.rounds.length >= 2 && huddle.rounds[huddle.rounds.length - 1]?.verified
          ? t("CP-SAT verified (resolved in Round {count})", { count: huddle.rounds.length })
          : huddle.rounds[huddle.rounds.length - 1]?.verified
            ? t("CP-SAT conflict-free")
            : t("{count} slot conflict(s) flagged", { count: huddle.rounds[huddle.rounds.length - 1]?.conflicts.length ?? 0 })}
      </span>
    ) : null}
    <ol className="huddle-bubbles" ref={bubbles}>
      {lines.map((line, index) => <li key={`${line.agent}-${index}`} aria-current={index === step || undefined}
        data-dim={step >= 0 && index > step ? true : undefined}>
        <strong>{t(AGENT_LABELS[line.agent] ?? line.agent)}</strong><span>{line.text}</span>
      </li>)}
    </ol>
  </section>;
}
