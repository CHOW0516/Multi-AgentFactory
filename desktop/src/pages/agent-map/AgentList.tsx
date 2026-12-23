// The agents in the side panel: what each one does now, filtered by state or by name. Its filters stay in here, so typing never touches the 3D map.
import { useState } from "react";
import type { AgentSummary } from "../../api/types";
import { stationArt, type MapNode } from "../../figures/agent-geometry";
import { useText } from "../../i18n/locale";
import { agentStateNames, type AgentState } from "./model";

/** Agents that need someone come first. */
const stateOrder: AgentState[] = ["failed", "working", "resting"];

export function AgentList({ agents, summaries, states, activities, selected, onInspect, onHover }: {
  agents: { node: MapNode; indent: number }[];
  summaries: AgentSummary[];
  states: Map<MapNode, AgentState>;
  activities: Map<MapNode, string | null>;
  selected: MapNode | null;
  onInspect: (node: MapNode) => void;
  onHover: (node: MapNode | null) => void;
}) {
  const t = useText();
  const [filter, setFilter] = useState("");
  const [stateFilter, setStateFilter] = useState<AgentState | null>(null);
  const rows = agents.map(({ node, indent }) => {
    // The line simulator is a tool of Planning, so it has no state of its own.
    const state = node === "line_simulator" ? null : states.get(node) ?? "resting";
    const summary = summaries.find((entry) => entry.name === node);
    const activity = activities.get(node);
    const doing = !state ? t("Planning tool · no live queue or process")
      : state === "failed" ? t("Last task failed")
        : activity ? (state === "resting" ? t("Last: {activity}", { activity }) : activity)
          : t("{active} in progress · {queued} queued", { active: summary?.in_progress ?? 0, queued: summary?.queue_depth ?? 0 });
    return { node, indent, state, doing, label: stationArt[node].label };
  });
  const search = filter.trim().toLowerCase();
  const shown = rows.filter(({ state, doing, label }) => (!stateFilter || state === stateFilter)
    && `${label} ${t(label)} ${doing} ${state ? t(agentStateNames[state]) : ""}`.toLowerCase().includes(search));
  return <section className="floor-machines" aria-label={t("Agents in the control room")}>
    <div className="floor-filters" role="group" aria-label={t("Agent states")}>
      {stateOrder.map((state) => {
        const count = rows.filter((row) => row.state === state).length;
        return <button key={state} type="button" className="floor-filter-chip" data-state={state} disabled={count === 0 && stateFilter !== state}
          aria-pressed={stateFilter === state} onClick={() => setStateFilter(stateFilter === state ? null : state)}>
          <i /><span>{t(agentStateNames[state])}</span><b>{count}</b>
        </button>;
      })}
    </div>
    <input type="search" className="floor-find" value={filter} aria-label={t("Find an agent")} placeholder={t("Find an agent")}
      onChange={(event) => setFilter(event.target.value)} />
    <ul className="floor-machine-list">
      {shown.map(({ node, indent, state, doing, label }) => <li key={node} data-indent={indent}>
        <button type="button" aria-pressed={node === selected} onClick={() => onInspect(node)}
          onPointerEnter={() => onHover(node)} onPointerLeave={() => onHover(null)}>
          <span><strong>{t(label)}</strong><small title={doing}>{doing}</small></span>
          {state && <span className="floor-status" data-state={state}>{t(agentStateNames[state])}</span>}
        </button>
      </li>)}
      {shown.length === 0 && <li className="floor-list-empty">{t("No matching agents.")}</li>}
    </ul>
  </section>;
}
