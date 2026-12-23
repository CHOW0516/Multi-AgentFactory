// Shows the 3D Agent map. Each agent has a real button with its name and what it does now, for the mouse, the keyboard and screen readers.
import { useEffect, useId, useMemo, useRef, useState, type ComponentProps } from "react";
import { stationArt, type MapNode } from "../../../figures/agent-geometry";
import { useMotionVisibility } from "../../../figures/motion";
import { useText } from "../../../i18n/locale";
import { useThemeStore } from "../../../theme/theme-store";
import type { MapScene } from "../MapScene";
import { currentActivity, parcelFor, scheduleParcel, type ScheduledParcel } from "../model";
import type { Station } from "../../../figures/agent-geometry";
import type { AgentState, AgentWorld } from "./agent-world";
import "../../factory-floor/campus/campus.css";
import "./agent-world.css";

const MOST_WAITING = 96;
const INSPECTOR_SHARE = 380; // px, the panel of an open agent

export function AgentWorldScene({ names, summaries, live, replay, onStation, onTool, onRail, focus, selection, hover, onHover, onUnavailable }:
  ComponentProps<typeof MapScene> & { onUnavailable: () => void }) {
  const t = useText();
  const help = useId();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  const [world, setWorld] = useState<AgentWorld | null>(null);
  const { visible, reduced } = useMotionVisibility(canvasRef);
  const dark = useThemeStore((state) => state.theme) === "dark";
  const nodes: MapNode[] = ["orchestrator", ...names, "line_simulator"];

  const clock = useRef(0);
  const waiting = useRef<ScheduledParcel[]>([]);
  const lanes = useRef(new Map<Station, ScheduledParcel>());
  const seen = useRef(new Set<string>());

  const lastKind = useMemo(() => {
    const kinds = new Map<Station, ScheduledParcel["kind"]>();
    for (const message of live) {
      const parcel = parcelFor(message);
      if (parcel) kinds.set(parcel.link, parcel.kind);
    }
    return kinds;
  }, [live]);
  const states = useMemo(() => {
    const own = new Map(nodes.map((node): [MapNode, AgentState] => {
      const kind = lastKind.get(node as Station);
      const busy = kind === "task" || Boolean(summaries.find((summary) => summary.name === node)?.in_progress);
      return [node, kind === "failed" ? "failed" : busy ? "working" : "resting"];
    }));
    // While any agent works, the orchestrator is following that work.
    if ([...own.values()].includes("working")) own.set("orchestrator", "working");
    return own;
  }, [names, summaries, lastKind]);

  /** Runs the clock of the live messages or of the replay. */
  function parcelsAfter(milliseconds: number) {
    if (replay) {
      const before = replay.position.current ?? 0;
      const time = replay.playing ? Math.min(replay.end, before + milliseconds * replay.speed) : before;
      if (replay.playing) {
        replay.onTick(time);
        if (time >= replay.end) replay.onEnd();
      }
      return { parcels: replay.parcels, time };
    }
    clock.current += milliseconds;
    waiting.current = waiting.current.filter((parcel) => parcel.end + 250 >= clock.current);
    return { parcels: waiting.current, time: clock.current };
  }
  const pick = (node: MapNode) => (node === "line_simulator" ? onTool(node) : onStation(node));
  const latest = useRef({ parcelsAfter, pick, onRail, onHover, onUnavailable });
  latest.current = { parcelsAfter, pick, onRail, onHover, onUnavailable };

  useEffect(() => {
    for (const message of live) {
      if (seen.current.has(message.message_id)) continue;
      seen.current.add(message.message_id);
      const parcel = parcelFor(message);
      if (parcel && visible && !reduced && !replay && names.includes(parcel.link) && waiting.current.length < MOST_WAITING) {
        waiting.current.push(scheduleParcel(parcel, clock.current, lanes.current));
      }
    }
    if (seen.current.size > 2000) seen.current = new Set(live.map((message) => message.message_id));
    if (!visible || reduced || replay) {
      waiting.current = [];
      lanes.current.clear();
    }
  }, [live, names, reduced, replay, visible]);

  const namesKey = names.join();
  useEffect(() => {
    let current: AgentWorld | null = null;
    let left = false;
    import("./agent-world").then(({ createAgentWorld }) => {
      if (left || !canvasRef.current) return;
      current = createAgentWorld(canvasRef.current, names, {
        onSpots: (spots) => {
          for (const label of labelsRef.current?.querySelectorAll<HTMLElement>("[data-station]") ?? []) {
            const spot = spots.get(label.dataset.station as MapNode);
            label.style.visibility = spot ? "" : "hidden";
            if (spot) label.style.transform = `translate(${spot.left.toFixed(1)}px, ${spot.top.toFixed(1)}px) translate(-50%, -100%)`;
          }
        },
        onHover: (node, viaTouch) => latest.current.onHover(node, viaTouch),
        onPick: (node) => latest.current.pick(node),
        onPickPipe: (name) => latest.current.onRail(name),
        parcelsAfter: (milliseconds) => latest.current.parcelsAfter(milliseconds),
      });
      setWorld(current);
    }).catch(() => { if (!left) latest.current.onUnavailable(); });
    return () => {
      left = true;
      setWorld(null);
      current?.destroy();
    };
  }, [namesKey]);

  useEffect(() => world?.setDark(dark), [world, dark]);
  useEffect(() => world?.setMotion(visible, reduced), [world, visible, reduced]);
  useEffect(() => world?.setStates(states), [world, states]);
  useEffect(() => world?.setActive(selection?.name ?? hover), [world, selection, hover]);
  useEffect(() => world?.setCovered(selection ? INSPECTOR_SHARE : 0), [world, selection]);
  useEffect(() => { if (focus) world?.lookAt(focus.name); }, [world, focus]);
  useEffect(() => { if (!selection) world?.showAll(); }, [world, selection]);
  useEffect(() => world?.redraw(), [world, replay]);

  return <>
    <span className="sr-only" id={help}>{t("Drag to orbit. Hold right click and drag to pan. Scroll or pinch to zoom. Use arrows, plus, minus and Home on the keyboard.")}</span>
    <canvas ref={canvasRef} className="agent-world floor-model" tabIndex={0} role="img" data-ready={world ? "true" : undefined}
      aria-label={t("Interactive 3D agent map")} aria-describedby={help} />
    <div ref={labelsRef} className="agent-labels" data-ready={world ? "true" : undefined}>
      {nodes.map((node) => {
        const summary = summaries.find((entry) => entry.name === node);
        const state = states.get(node);
        const queued = summary?.queue_depth ? ` · ${t("{count} queued", { count: summary.queue_depth })}` : "";
        const doing = node === "line_simulator" ? t("Planning tool")
          : state === "failed" ? t("Last task failed")
            : state === "working" ? currentActivity(live, node) ?? t("Working") : t("Resting");
        return <button key={node} type="button" className="agent-label" data-station={node} data-testid={`agent-node-${node}`} data-state={state}
          data-active={(selection?.name ?? hover) === node || undefined} aria-pressed={selection?.name === node} onClick={() => pick(node)}
          onPointerEnter={(event) => onHover(node, event.pointerType === "touch")} onPointerLeave={(event) => { if (event.pointerType !== "touch") onHover(null); }}
          onFocus={() => onHover(node)} onBlur={() => onHover(null)}>
          <strong><i />{t(stationArt[node].label)}</strong><small>{doing}{queued}</small>
        </button>;
      })}
      {names.map((name) => <button key={name} type="button" className="sr-only" onClick={() => onRail(name)}>{t("Messages of {name}", { name: t(stationArt[name].label) })}</button>)}
    </div>
    <div className="campus-controls agent-controls" role="group" aria-label={t("Camera controls")}>
      <button type="button" className="button" aria-label={t("Zoom in")} onClick={() => world?.zoom(1.25)}>+</button>
      <button type="button" className="button" aria-label={t("Zoom out")} onClick={() => world?.zoom(1 / 1.25)}>−</button>
      <button type="button" className="button" onClick={() => world?.turn(45)}>{t("Turn")}</button>
      <button type="button" className="button" onClick={() => world?.showAll()}>{t("All agents")}</button>
    </div>
  </>;
}
