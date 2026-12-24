import { Select } from "../../components/Select";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { apiFetch, USE_MOCKS, useLiveEvents } from "../../api/client";
import type { AgentMessageEventData, AgentMessageOut, AgentSummary, OrderSummary, Page } from "../../api/types";
import { useCan } from "../../components/roles";
import { stationArt, stations, type MapAgent, type MapNode, type Station, type ToolNode } from "../../figures/agent-geometry";
import { demoOrders, useDemoEvents } from "../../figures/demo-events";
import { formatDateTime, itemsOf, QueryNotice } from "../../figures/figure-ui";
import { Icon } from "../../shell/icons";
import { useThemeStore } from "../../theme/theme-store";
import { PanelToggle, useHiddenPanel } from "../factory-floor/PanelToggle";
import "../factory-floor/factory-floor.css";
import "./agent-map.css";
import { AgentDrawer } from "./AgentDrawer";
import { AgentList } from "./AgentList";
import { HuddlePanel } from "./HuddlePanel";
import { MapScene, type ReplayMotion } from "./MapScene";
import { AgentWorldScene } from "./world/AgentWorldScene";
import {
  agentStates, createTrafficBuffer, currentActivity, ingestTraffic, pendingTasks, replayPlan, snapshotTraffic, TRAFFIC_FLUSH_MS,
  type Message, type Selection, type TrafficBuffer, type TrafficSnapshot,
} from "./model";
import { useLocale, useText } from "../../i18n/locale";

const agentNames: Station[] = [...stations];
const emptyMessages: Message[] = [];
const emptySummaries: AgentSummary[] = [];
const emptyTraffic: TrafficSnapshot = { recent: [], rate: 0, failed: 0 };

const HIERARCHY_ORDER: { node: MapNode; indent: number; parentLabel?: string; isTool?: boolean }[] = [
  { node: "orchestrator", indent: 0 },
  { node: "order", indent: 1, parentLabel: "Orchestrator" },
  { node: "material", indent: 1, parentLabel: "Orchestrator" },
  { node: "planning", indent: 1, parentLabel: "Orchestrator" },
  { node: "line_simulator", indent: 2, parentLabel: "Planning", isTool: true },
  { node: "plc", indent: 1, parentLabel: "Orchestrator" },
  { node: "monitoring", indent: 2, parentLabel: "PLC" },
  { node: "maintenance", indent: 2, parentLabel: "PLC" },
];
const allNodes = HIERARCHY_ORDER.map((entry) => entry.node);

const FALLBACK_SCOPES: Record<MapNode, string> = {
  orchestrator: "Coordinates order workflows, approvals and chat.",
  order: "Extracts purchase orders and drafts customer replies.",
  material: "Checks inventory, holds materials and prepares purchase requests.",
  planning: "Schedules orders and explains options and their impact.",
  line_simulator: "Line simulator scenario tool under Planning. Simulates what-if runs without changing live data.",
  plc: "Reads machine signals from the PLC over Modbus TCP (read-only) and reports them.",
  monitoring: "Records machine data and detects delays.",
  maintenance: "Publishes machine unavailability from maintenance windows.",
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

function AgentNumber({ label, value }: { label: string; value: ReactNode }) {
  return <div className="floor-number"><dt>{label}</dt><dd>{value}</dd></div>;
}

export function AgentMap() {
  const t = useText();
  const canUseSimulator = useCan("simulator.use");
  const summary = useQuery({
    queryKey: ["p5", "agents"], queryFn: async ({ signal }) => itemsOf(await apiFetch<AgentSummary[] | Page<AgentSummary>>("/agents", { signal })),
    refetchInterval: 15_000,
  });
  const orders = useQuery({
    queryKey: ["p5", "orders"], queryFn: async ({ signal }) => USE_MOCKS ? demoOrders :
      itemsOf(await apiFetch<OrderSummary[] | Page<OrderSummary>>("/orders?page=1&page_size=100", { signal })),
  });
  const theme = useThemeStore((state) => state.theme);
  const restoreFocus = useRef<HTMLElement | SVGElement | null>(null);
  const hoverCloseTimer = useRef<number | null>(null);
  const [focus, setFocus] = useState<Selection | null>(null);
  const page = useRef<HTMLElement>(null);
  const panel = useRef<HTMLElement>(null);
  const [covered, setCovered] = useState({ left: 0, right: 0 });
  // Without 3D graphics the drawn map takes over.
  const [flat, setFlat] = useState(typeof WebGL2RenderingContext === "undefined");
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
  const onNode = useCallback((name: MapNode) => (name === "line_simulator" ? onTool(name) : onStation(name)), [onStation, onTool]);
  const onRail = useCallback((name: Station) => inspect({ type: "rail", name }), [inspect]);
  const onSpeak = useCallback((name: MapAgent) => setFocus({ type: "station", name }), []);

  // Badges elsewhere in the app link here as /agent-map?agent=<name> to open that agent or tool.
  const [searchParams, setSearchParams] = useSearchParams();
  const linkedAgent = searchParams.get("agent");
  useEffect(() => {
    if (!linkedAgent) return;
    if (linkedAgent === "line_simulator") onTool("line_simulator");
    else if (linkedAgent === "orchestrator" || agentNames.includes(linkedAgent as Station)) onStation(linkedAgent as MapAgent);
    setSearchParams({}, { replace: true });
  }, [linkedAgent, onStation, onTool, setSearchParams]);

  const closeInspector = useCallback(() => {
    setSelection(null);
    requestAnimationFrame(() => {
      if (restoreFocus.current?.isConnected) restoreFocus.current.focus({ preventScroll: true });
      else document.querySelector<SVGSVGElement>(".agent-workspace .floor-model")?.focus({ preventScroll: true });
      setHover(null); // the focus comes back, but its preview would cover other agents
    });
  }, []);
  const onUnavailable = useCallback(() => setFlat(true), []);

  // The agents stay centred in what the panels leave free.
  const inspecting = Boolean(selection);
  const [listHiddenByUser, setListHiddenByUser] = useHiddenPanel("agent-map-list-hidden");
  const listHidden = listHiddenByUser && !summary.isError; // the error message is in the list
  useEffect(() => {
    const workspace = page.current;
    if (!workspace || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const whole = workspace.getBoundingClientRect();
      // Offsets, because both panels may still be sliding. The list is folded away while an agent is open.
      const beside = (element: HTMLElement | null) => (element && element.offsetWidth < whole.width * 0.6 ? element : null);
      const left = inspecting || listHidden ? null : beside(panel.current);
      const right = beside(workspace.querySelector<HTMLElement>(".floor-inspector"));
      setCovered({ left: left ? left.offsetLeft + left.offsetWidth : 0, right: right ? Math.round(whole.width) - right.offsetLeft : 0 });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(workspace);
    return () => observer.disconnect();
  }, [inspecting, listHidden]);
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
    sum + (agent.name === "orchestrator" || agentNames.includes(agent.name as Station) ? agent.in_progress : 0), 0);
  const liveTasks = useMemo(() => pendingTasks(recent).length, [recent]);
  const activeTasks = Math.max(inProgress ?? 0, liveTasks);

  const states = useMemo(() => agentStates(allNodes, summaries, recent), [summaries, recent]);
  const language = useLocale((state) => state.language);
  // Each new summary also lets an old message lapse.
  const activities = useMemo(() => new Map(allNodes.map((node) => [node, currentActivity(recent, node)])), [recent, language, summary.dataUpdatedAt]);

  const previewNode = !selection ? hover : null;
  const previewStats = previewNode && previewNode !== "line_simulator"
    ? summary.data?.find((entry) => entry.name === previewNode)
    : undefined;
  const previewMeta = previewNode ? HIERARCHY_ORDER.find((entry) => entry.node === previewNode) : undefined;
  const previewParentName = previewStats?.parent
    ? (stationArt[previewStats.parent as MapAgent]?.label ?? previewStats.parent)
    : previewMeta?.parentLabel;
  const previewActivity = previewNode ? activities.get(previewNode) : null;
  const previewFreshness = previewStats?.last_seen
    ? formatDateTime(previewStats.last_seen)
    : summary.dataUpdatedAt
      ? formatDateTime(new Date(summary.dataUpdatedAt).toISOString())
      : t("Unknown");

  return <section ref={page} className="floor-workspace agent-workspace p5-page iso" data-theme={theme} data-inspecting={inspecting || undefined} data-list-hidden={listHidden || undefined} data-flat={flat || undefined}
    onKeyDown={(event) => {
      if (event.key === "Escape") {
        if (selection) { event.stopPropagation(); closeInspector(); }
        else if (hover) { event.stopPropagation(); cancelHoverClose(); setHover(null); }
      }
    }}>
    {flat ? <MapScene names={agentNames} summaries={summaries} live={recent} replay={motion}
      onStation={onStation} onTool={onTool} onRail={onRail} focus={focus} selection={selection} hover={hover} onHover={handleHover} />
      : <AgentWorldScene names={agentNames} summaries={summaries} live={recent} replay={motion} states={states} activities={activities} covered={covered} onLeave={closeInspector} onUnavailable={onUnavailable}
        onStation={onStation} onTool={onTool} onRail={onRail} focus={focus} selection={selection} hover={hover} onHover={handleHover} />}
    <aside ref={panel} className="floor-side" aria-label={t("Agent map")}>
      <header><h1>{t("Agent map")}</h1></header>
      <dl className="floor-numbers">
        <AgentNumber label={t("Messages / min")} value={rate} />
        <AgentNumber label={t("Tasks in progress")} value={summary.data || liveTasks ? activeTasks : "—"} />
        <AgentNumber label={t("Failures observed today")} value={failed} />
      </dl>
      <QueryNotice pending={summary.isPending} error={summary.isError} retry={() => void summary.refetch()} />
      <AgentList agents={HIERARCHY_ORDER} summaries={summaries} states={states} activities={activities}
        selected={selection?.name ?? null} onInspect={onNode} onHover={handleHover} />
    </aside>
    {!inspecting && !summary.isError && <PanelToggle hidden={listHidden} onChange={setListHiddenByUser} />}

    {previewNode && (
      <section
        className="agent-preview-card floor-panel"
        aria-label={t("{name} preview", { name: t(stationArt[previewNode].label) })}
        data-testid="agent-preview-card"
        data-node={previewNode}
        onPointerEnter={cancelHoverClose}
        onPointerLeave={() => handleHover(null)}
      >
        <header className="agent-preview-head">
          <div>
            <strong>{t(stationArt[previewNode].label)}</strong>
            {previewParentName ? (
              <span className="badge">{t("Part of {group}", { group: t(previewParentName) })}</span>
            ) : null}
          </div>
          <button type="button" className="icon-button" aria-label={t("Close details")} onClick={() => { cancelHoverClose(); setHover(null); }}>
            <Icon name="close" size={14} />
          </button>
        </header>
        <p className="agent-preview-scope">{t(previewStats?.job_scope ?? FALLBACK_SCOPES[previewNode])}</p>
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

    <div className="agent-legend">
      <div className="floor-legend">
        {["task", "result", "event", "failed"].map((kind) =>
          <span key={kind}><i className="p5-parcel-key" data-kind={kind} />{kind === "failed" ? t("Failed result") : t(kind[0].toUpperCase() + kind.slice(1))}</span>)}
        <span><i className="agent-ownership-key" />{t("Ownership")}</span>
      </div>
    </div>

    <details className="agent-replay"><summary><Icon name="history" size={16} />{t("Order replay and huddles")} <Icon name="chevron-down" size={14} /></summary>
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
