import { Select } from "../../components/Select";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { apiFetch, USE_MOCKS, useLiveEvents } from "../../api/client";
import type { AgentMessageEventData, AgentMessageOut, AgentSummary, HealthOut, OrderSummary, Page } from "../../api/types";
import { useCan } from "../../components/roles";
import { stationArt, stations, type MapAgent, type MapNode, type Station, type ToolNode } from "../../figures/agent-geometry";
import { demoOrders, useDemoEvents } from "../../figures/demo-events";
import { formatDateTime, itemsOf, QueryNotice } from "../../figures/figure-ui";
import { Icon } from "../../shell/icons";
import { useThemeStore } from "../../theme/theme-store";
import "../factory-floor/factory-floor.css";
import "./agent-map.css";
import { AgentDrawer } from "./AgentDrawer";
import { HuddlePanel } from "./HuddlePanel";
import { MapScene, type ReplayMotion } from "./MapScene";
import { AgentWorldScene } from "./world/AgentWorldScene";
import {
  createTrafficBuffer, currentActivity, ingestTraffic, pendingTasks, replayPlan, snapshotTraffic, TRAFFIC_FLUSH_MS,
  type Message, type Selection, type TrafficBuffer, type TrafficSnapshot,
} from "./model";
import { useText } from "../../i18n/locale";

const emptyMessages: Message[] = [];
const emptySummaries: AgentSummary[] = [];
const emptyTraffic: TrafficSnapshot = { recent: [], rate: 0, failed: 0 };

const HIERARCHY_ORDER: { node: MapNode; indent: number; parentLabel?: string; isTool?: boolean; external?: boolean }[] = [
  { node: "orchestrator", indent: 0 },
  { node: "order", indent: 1, parentLabel: "Orchestrator" },
  { node: "material", indent: 1, parentLabel: "Orchestrator" },
  { node: "planning", indent: 1, parentLabel: "Orchestrator" },
  { node: "line_simulator", indent: 2, parentLabel: "Planning", isTool: true },
  { node: "plc", indent: 1, parentLabel: "Orchestrator" },
  { node: "monitoring", indent: 2, parentLabel: "PLC" },
  { node: "maintenance", indent: 2, parentLabel: "PLC" },
  { node: "simulator", indent: 0, external: true },
];

const FALLBACK_SCOPES: Record<MapNode, string> = {
  orchestrator: "Coordinates order workflows, approvals and chat.",
  order: "Extracts purchase orders and drafts customer replies.",
  material: "Checks inventory, holds materials and prepares purchase requests.",
  planning: "Schedules orders and explains options and their impact.",
  line_simulator: "Line simulator scenario tool under Planning. Simulates what-if runs without changing live data.",
  plc: "Reads machine signals from the PLC over Modbus TCP (read-only) and reports them.",
  monitoring: "Records machine data and detects delays.",
  maintenance: "Publishes machine unavailability from maintenance windows.",
  simulator: "Produces demo purchase orders and machine events (demo mode only; outside the hierarchy).",
};

function clockLabel(milliseconds: number) {
  const seconds = Math.floor(milliseconds / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function useTraffic() {
  const [traffic, setTraffic] = useState<TrafficSnapshot>(emptyTraffic);
  const snapshotRef = useRef<TrafficSnapshot>(emptyTraffic);
  const bufferRef = useRef<TrafficBuffer | null>(null);
  const lastFlushRef = useRef(-Infinity);
  const flushTimerRef = useRef<number | null>(null);
  const pendingRef = useRef(false);

  const getBuffer = () => {
    bufferRef.current ??= createTrafficBuffer();
    return bufferRef.current;
  };

  const commitSnapshot = useCallback(() => {
    const buffer = getBuffer();
    const next = snapshotTraffic(buffer, Date.now(), snapshotRef.current);
    if (next !== snapshotRef.current) {
      snapshotRef.current = next;
      setTraffic(next);
    }
  }, []);

  const flush = useCallback(() => {
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    if (document.visibilityState === "hidden") {
      pendingRef.current = true;
      return;
    }
    pendingRef.current = false;
    lastFlushRef.current = performance.now();
    commitSnapshot();
  }, [commitSnapshot]);

  useLiveEvents(["agent_message"], (event) => {
    const buffer = getBuffer();
    if (!ingestTraffic(buffer, event.data as AgentMessageEventData, Date.now())) return;
    if (document.visibilityState === "hidden") {
      pendingRef.current = true;
      return;
    }
    const elapsed = performance.now() - lastFlushRef.current;
    if (flushTimerRef.current === null && elapsed >= TRAFFIC_FLUSH_MS) {
      flush();
    } else if (flushTimerRef.current === null) {
      flushTimerRef.current = window.setTimeout(flush, Math.max(0, TRAFFIC_FLUSH_MS - elapsed));
    }
  });

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== "hidden" && pendingRef.current) flush();
    };
    document.addEventListener("visibilitychange", onVisibility);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden" || flushTimerRef.current !== null) return;
      commitSnapshot();
    }, 5000);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(timer);
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
    };
  }, [commitSnapshot, flush]);

  return traffic;
}

function SceneMetric({ icon, label, value, to, tone }: {
  icon: string;
  label: string;
  value: ReactNode;
  to?: string;
  tone?: "ok" | "warn" | "danger";
}) {
  const inner = <>
    <span className="floor-tile-icon"><Icon name={icon} size={17} /></span>
    <div><dt>{label}</dt><dd>{value}</dd></div>
  </>;
  if (to) {
    return <Link to={to} className="floor-metric floor-panel floor-metric-link" data-tone={tone}>{inner}</Link>;
  }
  return <div className="floor-metric floor-panel" data-tone={tone}>{inner}</div>;
}

export function AgentMap() {
  const t = useText();
  const canUseSimulator = useCan("simulator.use");
  const summary = useQuery({
    queryKey: ["p5", "agents"], queryFn: async ({ signal }) => itemsOf(await apiFetch<AgentSummary[] | Page<AgentSummary>>("/agents", { signal })),
    refetchInterval: 15_000,
  });
  const health = useQuery({
    queryKey: ["p5", "health"], queryFn: ({ signal }) => apiFetch<HealthOut>("/health", { signal }), enabled: !USE_MOCKS,
  });
  const orders = useQuery({
    queryKey: ["p5", "orders"], queryFn: async ({ signal }) => USE_MOCKS ? demoOrders :
      itemsOf(await apiFetch<OrderSummary[] | Page<OrderSummary>>("/orders?page=1&page_size=100", { signal })),
  });
  const theme = useThemeStore((state) => state.theme);
  const restoreFocus = useRef<HTMLElement | SVGElement | null>(null);
  const hoverCloseTimer = useRef<number | null>(null);
  const [focus, setFocus] = useState<Selection | null>(null);
  const [search, setSearch] = useState("");
  // Without 3D graphics the drawn map takes over. It shows less at a glance, so there the list starts open.
  const [flat, setFlat] = useState(typeof WebGL2RenderingContext === "undefined");
  const [rosterOpen, setRosterOpen] = useState(flat && (window.matchMedia?.("(min-width: 720px)")?.matches ?? true));
  const [hover, setHover] = useState<MapNode | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [order, setOrder] = useState("");
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<1 | 4>(1);
  const [replayVersion, refreshReplay] = useState(0);
  const orderControl = useId();
  const speedControl = useId();
  const position = useRef(0);
  const slider = useRef<HTMLInputElement>(null);
  const elapsed = useRef<HTMLOutputElement>(null);
  const showSimulator = USE_MOCKS || health.data?.app_mode === "demo";
  const names = useMemo(() => stations.filter((name) => name !== "simulator" || showSimulator), [showSimulator]);

  useDemoEvents();
  const { recent, rate, failed } = useTraffic();
  const history = useQuery({
    queryKey: ["p5", "order-messages", order], enabled: Boolean(order),
    queryFn: async ({ signal }) => itemsOf(await apiFetch<AgentMessageOut[] | Page<AgentMessageOut>>(`/orders/${encodeURIComponent(order)}/messages`, { signal })),
  });
  const plan = useMemo(() => replayPlan(history.data ?? emptyMessages), [history.data]);

  const cancelHoverClose = useCallback(() => {
    if (hoverCloseTimer.current !== null) {
      window.clearTimeout(hoverCloseTimer.current);
      hoverCloseTimer.current = null;
    }
  }, []);

  const handleHover = useCallback((node: MapNode | null, viaTouch = false) => {
    cancelHoverClose();
    if (node) {
      setHover(node);
      return;
    }
    if (viaTouch) return;
    hoverCloseTimer.current = window.setTimeout(() => {
      setHover(null);
      hoverCloseTimer.current = null;
    }, 200);
  }, [cancelHoverClose]);

  useEffect(() => () => cancelHoverClose(), [cancelHoverClose]);

  const inspect = useCallback((next: Selection) => {
    cancelHoverClose();
    setHover(null);
    const trigger = document.activeElement;
    if ((trigger instanceof HTMLElement || trigger instanceof SVGElement) && trigger !== document.body && !trigger.closest(".floor-inspector")) restoreFocus.current = trigger;
    setSelection(next); setFocus(next);
  }, [cancelHoverClose]);
  const onStation = useCallback((name: MapAgent) => inspect({ type: "station", name }), [inspect]);
  const onTool = useCallback((name: ToolNode) => inspect({ type: "tool", name }), [inspect]);
  const onRail = useCallback((name: Station) => inspect({ type: "rail", name }), [inspect]);
  const onSpeak = useCallback((name: MapAgent) => setFocus({ type: "station", name }), []);

  // Badges elsewhere in the app link here as /agent-map?agent=<name> to open that agent or tool.
  const [searchParams, setSearchParams] = useSearchParams();
  const linkedAgent = searchParams.get("agent");
  useEffect(() => {
    if (!linkedAgent) return;
    if (linkedAgent === "line_simulator") onTool("line_simulator");
    else if (linkedAgent === "orchestrator" || names.includes(linkedAgent as Station)) onStation(linkedAgent as MapAgent);
    setSearchParams({}, { replace: true });
  }, [linkedAgent, names, onStation, onTool, setSearchParams]);

  const closeInspector = () => {
    setSelection(null);
    requestAnimationFrame(() => {
      if (restoreFocus.current?.isConnected) restoreFocus.current.focus({ preventScroll: true });
      else document.querySelector<SVGSVGElement>(".agent-workspace .floor-model")?.focus({ preventScroll: true });
    });
  };
  const onEnd = useCallback(() => setPlaying(false), []);

  const writeTime = useCallback((next: number) => {
    position.current = next;
    if (slider.current && (Math.abs(Number(slider.current.value) - next) >= 100 || next === Number(slider.current.max))) {
      slider.current.value = String(next);
      slider.current.setAttribute("aria-valuetext", clockLabel(next));
    }
    if (elapsed.current && elapsed.current.value !== clockLabel(next)) elapsed.current.value = clockLabel(next);
  }, []);

  function seek(next: number) {
    writeTime(next);
    if (slider.current) {
      slider.current.value = String(next);
      slider.current.setAttribute("aria-valuetext", clockLabel(next));
    }
    refreshReplay((previous) => previous + 1);
  }

  const motion = useMemo<ReplayMotion | null>(() => (order ? {
    parcels: plan.parcels, end: plan.end, position, speed, playing, onTick: writeTime, onEnd,
  } : null), [order, plan.parcels, plan.end, speed, playing, writeTime, onEnd, replayVersion]);
  const summaries = summary.data ?? emptySummaries;
  const inProgress = summary.data?.reduce((sum, agent) =>
    sum + (agent.name === "orchestrator" || names.includes(agent.name as Station) ? agent.in_progress : 0), 0);
  const liveTasks = useMemo(() => pendingTasks(recent).length, [recent]);
  const activeTasks = Math.max(inProgress ?? 0, liveTasks);

  const visibleRoster = HIERARCHY_ORDER.filter((entry) =>
    (entry.node !== "simulator" || showSimulator)
    && stationArt[entry.node].label.toLowerCase().includes(search.toLowerCase()),
  );

  const previewNode = !selection ? hover : null;
  const previewStats = previewNode && previewNode !== "line_simulator"
    ? summary.data?.find((entry) => entry.name === previewNode)
    : undefined;
  const previewMeta = previewNode ? HIERARCHY_ORDER.find((entry) => entry.node === previewNode) : undefined;
  const previewParentName = previewStats?.parent
    ? (stationArt[previewStats.parent as MapAgent]?.label ?? previewStats.parent)
    : previewMeta?.parentLabel;
  const previewActivity = previewNode && previewNode !== "line_simulator" ? currentActivity(recent, previewNode) : null;
  const previewFreshness = previewStats?.last_seen
    ? formatDateTime(previewStats.last_seen)
    : summary.dataUpdatedAt
      ? formatDateTime(new Date(summary.dataUpdatedAt).toISOString())
      : t("Unknown");

  return <section className="floor-workspace agent-workspace p5-page iso" data-theme={theme} data-inspecting={Boolean(selection) || undefined} data-flat={flat || undefined}
    onKeyDown={(event) => {
      if (event.key === "Escape") {
        if (selection) { event.stopPropagation(); closeInspector(); }
        else if (hover) { event.stopPropagation(); cancelHoverClose(); setHover(null); }
      }
    }}>
    {flat ? <MapScene names={names} summaries={summaries} live={recent} replay={motion}
      onStation={onStation} onTool={onTool} onRail={onRail} focus={focus} selection={selection} hover={hover} onHover={handleHover} />
      : <AgentWorldScene names={names} summaries={summaries} live={recent} replay={motion} onUnavailable={() => setFlat(true)}
        onStation={onStation} onTool={onTool} onRail={onRail} focus={focus} selection={selection} hover={hover} onHover={handleHover} />}
    <header className="floor-overview">
      <h1>{t("Agent map")}</h1>
      <dl className="floor-metrics">
        <SceneMetric icon="agents" label={t("Messages / min")} value={rate} />
        <SceneMetric icon="orders" label={t("Tasks in progress")} value={summary.data || liveTasks ? activeTasks : "—"} />
        <SceneMetric icon="quality" label={t("Failures observed today")} value={failed} />
      </dl>
      <QueryNotice pending={summary.isPending} error={summary.isError} retry={() => void summary.refetch()} />
    </header>

    {previewNode && (
      <section
        className="agent-preview-card floor-panel"
        aria-label={t("{name} preview", { name: stationArt[previewNode].label })}
        data-testid="agent-preview-card"
        data-node={previewNode}
        onPointerEnter={cancelHoverClose}
        onPointerLeave={() => handleHover(null)}
      >
        <header className="agent-preview-head">
          <div>
            <strong>{stationArt[previewNode].label}</strong>
            {previewNode === "simulator" ? (
              <span className="badge">{t("Demo mode")}</span>
            ) : previewParentName ? (
              <span className="badge">{t("Part of {group}", { group: previewParentName })}</span>
            ) : null}
          </div>
          <button type="button" className="icon-button" aria-label={t("Close details")} onClick={() => { cancelHoverClose(); setHover(null); }}>
            <Icon name="close" size={14} />
          </button>
        </header>
        <p className="agent-preview-scope">{previewStats?.job_scope ?? t(FALLBACK_SCOPES[previewNode])}</p>
        {previewNode === "line_simulator" ? (
          <div className="agent-preview-tool-note">
            <p className="small muted">{t("Planning tool · no live queue or process")}</p>
            <div className="row">
              {canUseSimulator ? (
                <Link className="button button-small button-primary" to="/line-simulator">{t("Open Line simulator")}</Link>
              ) : null}
              <button type="button" className="button button-small" onClick={() => onTool("line_simulator")}>{t("Click to inspect")}</button>
            </div>
          </div>
        ) : (
          <>
            <p className="agent-preview-activity">{previewActivity ?? t("No recent activity")}</p>
            <dl className="agent-preview-metrics">
              <div><dt>{t("In progress")}</dt><dd>{previewStats ? previewStats.in_progress : t("Unknown")}</dd></div>
              <div><dt>{t("Queued")}</dt><dd>{previewStats ? previewStats.queue_depth : t("Unknown")}</dd></div>
              <div><dt>{t("Errors today")}</dt><dd>{previewStats ? previewStats.dead_letter_count : t("Unknown")}</dd></div>
            </dl>
            <footer className="agent-preview-foot">
              <span className="small muted">{t("Freshness")}: {previewFreshness}</span>
              <button type="button" className="link-button small" onClick={() => onStation(previewNode)}>{t("Click to inspect")}</button>
            </footer>
          </>
        )}
      </section>
    )}

    <div className="floor-guide floor-panel">
      <div className="floor-guide-title"><Icon name="orbit" size={17} />
        <span className="floor-pointer-hint">{t("Drag to orbit · Right-drag to pan · Scroll to zoom")}</span>
        <span className="floor-touch-hint">{t("Drag to orbit · Pinch to zoom")}</span>
      </div>
      <div className="floor-legend">
        {["task", "result", "event", "failed"].map((kind) =>
          <span key={kind}><i className="p5-parcel-key" data-kind={kind} />{kind === "failed" ? t("Failed result") : kind[0].toUpperCase() + kind.slice(1)}</span>)}
        <span><i className="agent-ownership-key" />{t("Ownership")}</span>
      </div>
    </div>

    {!selection && <section className="floor-roster floor-panel" aria-label={t("Agents in the control room")}>
      <button type="button" className="floor-roster-heading" aria-expanded={rosterOpen} onClick={() => setRosterOpen(!rosterOpen)}>
        <span className="floor-tile-icon"><Icon name="agents" size={17} /></span><strong>{t("Agents")}</strong><span className="floor-roster-count">{visibleRoster.length}</span><Icon name={rosterOpen ? "chevron-down" : "chevron-up"} size={16} />
      </button>
      {rosterOpen && <><label className="floor-search"><Icon name="search" size={15} /><span className="sr-only">{t("Find an agent")}</span>
        <input type="search" value={search} placeholder={t("Find an agent")} onChange={(event) => setSearch(event.target.value)} /></label>
        <ul className="floor-roster-list">{visibleRoster.map((entry) => {
          const name = entry.node;
          const stats = name !== "line_simulator" ? summary.data?.find((item) => item.name === name) : undefined;
          const parent = stats?.parent ? (stationArt[stats.parent as MapAgent]?.label ?? stats.parent) : entry.parentLabel;
          return (
            <li key={name} data-indent={entry.indent} data-external={entry.external || undefined}>
              <button
                type="button"
                onClick={() => name === "line_simulator" ? onTool(name) : onStation(name)}
                onPointerEnter={() => handleHover(name)}
                onPointerLeave={() => handleHover(null)}
              >
                <span>
                  <strong>{stationArt[name].label}</strong>
                  {entry.external ? <small>{t("Demo mode")}</small> : parent ? <small>{t("Part of {group}", { group: parent })}</small> : null}
                  {name === "line_simulator" ? (
                    <small>{t("Planning tool · no live queue or process")}</small>
                  ) : (
                    <small>{currentActivity(recent, name) ?? `${stats?.in_progress ?? 0} in progress · ${stats?.queue_depth ?? 0} queued`}</small>
                  )}
                </span>
                <Icon name="chevron-right" size={14} />
              </button>
            </li>
          );
        })}</ul>
        {visibleRoster.length === 0 && <p className="floor-roster-empty">{t("No matching agents.")}</p>}
      </>}
    </section>}

    <details className="agent-replay floor-panel"><summary><Icon name="history" size={16} />{t("Order replay and huddles")} <Icon name="chevron-down" size={14} /></summary>
    <section aria-label={t("Order replay")} className="p5-replay">
      <div className="p5-replay-field"><label htmlFor={orderControl}>{t("Order replay")}</label>
        <Select id={orderControl} value={order} onChange={(event) => { setPlaying(false); seek(0); setOrder(event.target.value); }}>
          <option value="">{t("Live traffic")}</option>
          {orders.data?.map((entry) => <option key={entry.id} value={entry.id}>{entry.order_number}</option>)}
        </Select>
      </div>
      <button className="button" type="button" disabled={!order || !plan.end} onClick={() => {
        if (!playing && position.current >= plan.end) seek(0);
        setPlaying(!playing);
      }}>{playing ? t("Pause") : t("Play")}</button>
      <div className="p5-replay-field"><label htmlFor={speedControl}>{t("Speed")}</label>
        <Select id={speedControl} value={speed} onChange={(event) => setSpeed(event.target.value === "4" ? 4 : 1)}>
          <option value="1">1×</option><option value="4">4×</option>
        </Select>
      </div>
      <label className="p5-scrubber">{t("Replay time")}
        <input key={order} ref={slider} type="range" min="0" max={plan.end || 1} step="1" defaultValue="0"
          aria-valuetext="0:00" disabled={!plan.end} onChange={(event) => seek(Number(event.target.value))} />
      </label>
      <span className="p5-replay-time"><output key={order} ref={elapsed}>0:00</output> / {clockLabel(plan.end)}</span>
    </section>
    <QueryNotice pending={orders.isPending || Boolean(order && history.isPending)} error={orders.isError || history.isError}
      retry={() => void (orders.isError ? orders.refetch() : history.refetch())} />
    {order && history.isSuccess && !plan.ordered.length && <p className="p5-notice">{t("This order has no messages to replay.")}</p>}
    <HuddlePanel onSpeak={onSpeak} />
    </details>
    {selection && <AgentDrawer key={`${selection.type}-${selection.name}`} selection={selection} live={recent}
      onLocate={() => setFocus({ ...selection })} onClose={closeInspector} />}
  </section>;
}
