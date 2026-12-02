import { memo, useEffect, useId, useMemo, useRef, type MutableRefObject } from "react";
import type { AgentSummary } from "../../api/types";
import { createMapArt, type MapAgent, type MapNode, type Station, type ToolNode } from "../../figures/agent-geometry";
import { compareDepth } from "../../figures/geometry";
import { useFigureFrames, useMotionVisibility } from "../../figures/motion";
import { activateOnKey } from "../../figures/figure-ui";
import { CameraControls } from "../../figures/CameraControls";
import { floorProjection, floorViewport, inspectorOffset, locateInView, projectionAngles, type FloorView } from "../factory-floor/floor-camera";
import { useFloorCamera } from "../factory-floor/use-floor-camera";
import { iso } from "../../iso/iso-kit";
import type { Selection } from "./model";
import { parcelFor, scheduleParcel, type Message, type ScheduledParcel } from "./model";
import { translate } from "../../i18n/locale";

type MapArt = ReturnType<typeof createMapArt>;
const poolSize = 48;
const maxLiveQueue = poolSize * 2;
const parcelShapes = {
  task: "M-6-3 1-6 7-3 0 1Z M-6-3V3L0 6V1Z M0 1 7-3V3L0 6Z",
  result: "M-7-2 2-6 7-4-2 0Z M-7-2v4l5 2V0Z M-2 0l9-4v4l-9 4Z",
  event: "M0-6 7-1 0 5-7-1Z",
  failed: "M-7-3 0-6 7-3 7 3 0 6-7 3Z",
};

function paintParcel(path: SVGPathElement, parcel: ScheduledParcel, time: number, reduced: boolean, railArt: MapArt["railArt"]) {
  const fraction = Math.max(0, Math.min(1, (time - parcel.start) / (parcel.end - parcel.start)));
  const stationEnd = parcel.outbound ? 1 : 0;
  const slide = parcel.kind === "failed" ? Math.max(0, (fraction - .2) / .8) : fraction;
  const moving = parcel.outbound ? slide : 1 - slide;
  const sample = railArt[parcel.link].sample(reduced ? (parcel.kind === "failed" ? 1 : stationEnd) : moving);
  const shake = !reduced && parcel.kind === "failed" && fraction < .2 ?
    Math.sin((time - parcel.start) / 19) * Math.sin(fraction / .2 * Math.PI) * 2 : 0;
  path.setAttribute("transform", `translate(${sample[0] + shake} ${sample[1]})`);
  path.setAttribute("opacity", String(reduced ? .92 : Math.max(0, Math.min(1, fraction * 12, (parcel.end + 250 - time) / 180))));
  if (path.getAttribute("data-parcel") !== parcel.id) {
    path.setAttribute("d", parcelShapes[parcel.kind]);
    path.setAttribute("data-parcel", parcel.id);
    path.setAttribute("data-testid", "agent-token");
    path.setAttribute("data-rail", parcel.link);
    path.setAttribute("data-kind", parcel.kind);
  }
}

function clearParcel(node: SVGPathElement) {
  if (node.hasAttribute("data-parcel")) {
    node.setAttribute("opacity", "0");
    node.removeAttribute("data-parcel");
    node.removeAttribute("data-testid");
  }
}

const Ground = memo(function Ground({ names, art, activeNode }: { names: Station[]; art: MapArt; activeNode: MapNode | null }) {
  const { roomArt, ducts, railArt, bayPaths, ownershipPaths } = art;
  const showDemo = names.includes("simulator");
  return (
    <g aria-hidden="true">
      <g dangerouslySetInnerHTML={{ __html: roomArt }} />
      {bayPaths.filter((bay) => !bay.external || showDemo).map((bay) => {
        const bayActive = activeNode !== null && bay.members.includes(activeNode);
        return (
          <g key={bay.id} className="agent-bay-group" data-bay={bay.id} data-bay-active={bayActive || undefined} data-external={bay.external || undefined}>
            <path className={bay.external ? "p5-bay agent-bay-external" : "p5-bay agent-bay"} d={bay.d} />
            <text className="agent-bay-label" x={bay.labelAt[0]} y={bay.labelAt[1]}>{translate(bay.label)}</text>
          </g>
        );
      })}
      <g className="agent-ownership-layer">
        {ownershipPaths.map((link) => {
          const highlighted = activeNode === link.parent || activeNode === link.child;
          return (
            <g key={`${link.parent}-${link.child}`} data-ownership-active={highlighted || undefined}>
              <path className="agent-ownership-line" d={link.d} />
              <circle className="agent-ownership-dot" cx={link.start[0]} cy={link.start[1]} r="2.2" />
              <circle className="agent-ownership-dot" cx={link.end[0]} cy={link.end[1]} r="2.2" />
            </g>
          );
        })}
      </g>
      <g dangerouslySetInnerHTML={{ __html: ducts(names) + names.map((name) => railArt[name].art).join("") }} />
    </g>
  );
});

const StationUnit = memo(function StationUnit({ name, stats, failed, active, onInspect, art, selected, onHover }: {
  art: MapArt; selected: boolean; name: MapAgent; stats?: AgentSummary; failed: boolean; active: boolean;
  onInspect: (name: MapAgent) => void;
  onHover: (name: MapNode | null, viaTouch?: boolean) => void;
}) {
  const item = art.stationArt[name];
  const show = () => onInspect(name);
  const counter = stats ? `${stats.queue_depth} | ${stats.in_progress}` : "— | —";
  const plateLabel = item.plateLabel ?? item.label;
  return (
    <g
      transform={item.transform}
      className="p5-scene-target p5-station"
      data-station={name}
      data-testid={`agent-node-${name}`}
      data-active={selected || undefined}
      aria-pressed={selected}
      data-failed={failed || undefined}
      data-working={active || undefined}
      role="button"
      tabIndex={0}
      aria-label={`${item.label} station`}
      onClick={show}
      onKeyDown={(event) => activateOnKey(event, show)}
      onPointerEnter={(event) => onHover(name, event.pointerType === "touch")}
      onPointerLeave={(event) => { if (event.pointerType !== "touch") onHover(null); }}
      onFocus={() => onHover(name)}
      onBlur={() => onHover(null)}
    >
      <g dangerouslySetInnerHTML={{ __html: item.body }} />
      <g transform={item.plate} aria-hidden="true">
        <rect className="p5-station-plate" width={name === "orchestrator" ? 75 : 58} height="11" rx="1.3" />
        <circle className="p5-station-lamp" cx="4.5" cy="5.5" r="1.7" />
        <text className="p5-display-text" x="8.5" y="7.5" fontSize="6.1">{plateLabel}</text>
        <rect className="p5-station-plate" x="77" width="31" height="11" rx="1.3" />
        <text className="p5-display-text" x="80" y="7.5" fontSize={Math.min(6.4, 40 / counter.length)}>{counter}</text>
      </g>
    </g>
  );
});

const ToolUnit = memo(function ToolUnit({ name, art, selected, onInspect, onHover }: {
  name: ToolNode; art: MapArt; selected: boolean;
  onInspect: (name: ToolNode) => void;
  onHover: (name: MapNode | null, viaTouch?: boolean) => void;
}) {
  const item = art.stationArt[name];
  const show = () => onInspect(name);
  return (
    <g
      transform={item.transform}
      className="p5-scene-target p5-station p5-tool-node"
      data-station={name}
      data-testid={`agent-node-${name}`}
      data-active={selected || undefined}
      aria-pressed={selected}
      role="button"
      tabIndex={0}
      aria-label={translate("Line simulator tool")}
      onClick={show}
      onKeyDown={(event) => activateOnKey(event, show)}
      onPointerEnter={(event) => onHover(name, event.pointerType === "touch")}
      onPointerLeave={(event) => { if (event.pointerType !== "touch") onHover(null); }}
      onFocus={() => onHover(name)}
      onBlur={() => onHover(null)}
    >
      <g dangerouslySetInnerHTML={{ __html: item.body }} />
      <g transform={item.plate} aria-hidden="true">
        <rect className="p5-station-plate p5-tool-plate" width="58" height="11" rx="1.3" />
        <text className="p5-display-text" x="5" y="7.5" fontSize="6.1">{item.plateLabel ?? item.label}</text>
        <rect className="p5-station-plate p5-tool-plate" x="62" width="26" height="11" rx="1.3" />
        <text className="p5-display-text" x="66" y="7.5" fontSize="5.8">TOOL</text>
      </g>
    </g>
  );
});

const ParcelPool = memo(function ParcelPool({ groupRef }: { groupRef: MutableRefObject<SVGGElement | null> }) {
  return <g ref={groupRef} aria-hidden="true" pointerEvents="none">
    {Array.from({ length: poolSize }, (_, index) => <path key={index} className="p5-parcel" opacity="0" />)}
  </g>;
});

export type ReplayMotion = {
  parcels: ScheduledParcel[]; playing: boolean; speed: 1 | 4; end: number; position: MutableRefObject<number>;
  onTick: (position: number) => void; onEnd: () => void;
};

/** Default framing leaves room under top KPI tiles and above bottom overlays at 1280×800 and 1440×900. */
export const agentMapInitialView: FloorView = { azimuth: 53, elevation: 38, zoom: 0.78, x: -72, y: 28 };

export const MapScene = memo(function MapScene({ names, summaries, live, replay, onStation, onTool, onRail, focus, selection, hover, onHover }: {
  focus: Selection | null; selection: Selection | null; names: Station[]; summaries: AgentSummary[]; live: Message[]; replay: ReplayMotion | null;
  onStation: (name: MapAgent) => void; onTool: (name: ToolNode) => void; onRail: (name: Station) => void;
  hover: MapNode | null; onHover: (name: MapNode | null, viaTouch?: boolean) => void;
}) {
  const scene = useRef<SVGSVGElement>(null);
  const hint = useId();
  const controls = useFloorCamera(scene, agentMapInitialView);
  const { view } = controls;
  const [azimuth, elevation] = projectionAngles(view);
  const camera = useMemo(() => floorProjection(azimuth, elevation), [azimuth, elevation]);
  const art = useMemo(() => createMapArt(camera, controls.lowDetail ? "motion" : "full"), [camera, controls.lowDetail]);
  const { stationArt, railArt } = art;
  const lastFocus = useRef<Selection | null>(null);
  useEffect(() => {
    if (!focus || focus === lastFocus.current || !scene.current) return;
    lastFocus.current = focus;
    controls.animate(locateInView(view, stationArt[focus.name].depthPoint, camera, inspectorOffset(scene.current)));
  }, [focus, controls, view, stationArt, camera]);
  const parcelGroup = useRef<SVGGElement | null>(null);
  const parcels = useRef<SVGPathElement[]>([]);
  useEffect(() => {
    parcels.current = parcelGroup.current ? Array.from(parcelGroup.current.children) as SVGPathElement[] : [];
  }, []);
  const liveClock = useRef(0);
  const liveQueue = useRef<ScheduledParcel[]>([]);
  const liveLanes = useRef(new Map<Station, ScheduledParcel>());
  const seen = useRef(new Set<string>());
  const renderedActivity = useRef(new Map<Station, string>());
  const { visible, reduced } = useMotionVisibility(scene);
  const sorted = useMemo(() => (["orchestrator", "line_simulator", ...names] as MapNode[])
    .sort((left, right) => compareDepth(camera, stationArt[left].depthPoint, stationArt[right].depthPoint)), [names, camera, stationArt]);
  const recent = useMemo(() => {
    const byStation = new Map<Station, ScheduledParcel["kind"]>();
    for (const message of live) {
      const parcel = parcelFor(message);
      if (parcel) byStation.set(parcel.link, parcel.kind);
    }
    return byStation;
  }, [live]);

  useEffect(() => {
    for (const message of live) {
      if (seen.current.has(message.message_id)) continue;
      seen.current.add(message.message_id);
      if (seen.current.size > 2000) {
        const oldest = seen.current.values().next().value;
        if (oldest !== undefined) seen.current.delete(oldest);
      }
      const parcel = parcelFor(message);
      if (parcel && visible && !reduced && !replay && names.includes(parcel.link) && liveQueue.current.length < maxLiveQueue) {
        liveQueue.current.push(scheduleParcel(parcel, liveClock.current, liveLanes.current));
      }
    }
    if (!visible || reduced || replay) {
      liveQueue.current = [];
      liveLanes.current.clear();
    }
  }, [live, names, reduced, replay, visible]);

  function paint(queue: ScheduledParcel[], time: number, staticPose: boolean) {
    const onTrack = queue.filter((parcel) => names.includes(parcel.link) && parcel.start <= time && parcel.end + 250 >= time);
    parcels.current.forEach((path, index) => {
      if (onTrack[index]) paintParcel(path, onTrack[index], time, staticPose, railArt);
      else clearParcel(path);
    });
    const activity = new Map<Station, string>();
    if (replay) {
      for (const parcel of onTrack) activity.set(parcel.link, parcel.kind);
    }
    for (const name of names) {
      const next = activity.get(name);
      if (renderedActivity.current.get(name) === next) continue;
      const station = scene.current?.querySelector(`[data-station="${name}"]`);
      if (next) station?.setAttribute("data-replay-state", next);
      else station?.removeAttribute("data-replay-state");
    }
    renderedActivity.current = activity;
  }

  const replayRefresh = useRef(0);
  useFigureFrames(visible && (!reduced || Boolean(replay?.playing)), (_, delta) => {
    if (replay) {
      const previous = replay.position.current ?? 0;
      const next = replay.playing ? Math.min(replay.end, previous + delta * replay.speed) : previous;
      if (replay.playing) replay.onTick(next);
      if (!reduced || Math.floor(next / 200) !== replayRefresh.current || next === replay.end) {
        paint(replay.parcels, next, reduced);
        replayRefresh.current = Math.floor(next / 200);
      }
      if (replay.playing && next >= replay.end) replay.onEnd();
    } else {
      liveClock.current += delta;
      const time = liveClock.current;
      liveQueue.current = liveQueue.current.filter((parcel) => parcel.end + 250 >= time);
      paint(liveQueue.current, time, false);
    }
  });

  useEffect(() => {
    if (replay) {
      paint(replay.parcels, replay.position.current ?? 0, reduced);
    } else if (reduced) {
      let latest = undefined;
      for (let index = live.length - 1; index >= 0; index--) {
        const parcel = parcelFor(live[index]);
        if (parcel && names.includes(parcel.link)) {
          latest = parcel;
          break;
        }
      }
      paint(latest ? [{ ...latest, start: 0, end: 1100 }] : [], 1100, true);
    } else if (!visible) {
      parcels.current.forEach(clearParcel);
    }
  }, [live, names, reduced, replay, visible, railArt]);

  const matrix = `translate(${floorViewport.x + view.x} ${floorViewport.y + view.y}) scale(${view.zoom}) translate(${-floorViewport.x} ${-floorViewport.y})`;
  const activeNode: MapNode | null = selection?.name ?? hover;
  const highlightedStation = activeNode ? stationArt[activeNode] : null;
  const marker = highlightedStation && iso([highlightedStation.depthPoint[0], highlightedStation.depthPoint[1], 100], camera);
  const markerStatus = activeNode === "line_simulator"
    ? "maintenance"
    : activeNode && recent.get(activeNode as Station) === "failed"
      ? "down"
      : activeNode && (recent.get(activeNode as Station) === "task" || summaries.find((s) => s.name === activeNode)?.in_progress)
        ? "running"
        : "idle";

  return <>
    <span className="sr-only" id={hint}>{translate("Drag to orbit. Hold right click and drag to pan. Scroll or pinch to zoom. Use arrows, plus, minus and Home on the keyboard.")}</span>
    <div className="floor-viewport" data-moving={controls.moving || undefined}><svg ref={scene} className="iso-svg p5-scene floor-model"
    data-detail={controls.lowDetail ? "motion" : "full"}
    data-azimuth={azimuth} data-elevation={elevation} data-zoom={view.zoom.toFixed(2)}
    viewBox={`0 0 ${floorViewport.width} ${floorViewport.height}`} aria-label={translate("Interactive isometric agent control room")} role="group" tabIndex={0}
    aria-describedby={hint} {...controls.handlers} onClickCapture={(event) => {
      if (!controls.moved.current || event.detail === 0) return;
      event.stopPropagation(); controls.moved.current = false;
    }}>
    <g transform={matrix}>
    <Ground names={names} art={art} activeNode={activeNode} />
    {names.map((name) => <path key={name} className="p5-rail-hit" d={railArt[name].hit} role="button" tabIndex={0}
      aria-label={`${stationArt[name].label} rail`} onClick={() => onRail(name)}
      onKeyDown={(event) => activateOnKey(event, () => onRail(name))} />)}
    <ParcelPool groupRef={parcelGroup} />
    {sorted.map((name) => {
      if (name === "line_simulator") {
        return <ToolUnit key={name} name={name} art={art} selected={activeNode === name} onInspect={onTool} onHover={onHover} />;
      }
      const stats = summaries.find((summary) => summary.name === name);
      const kind = recent.get(name as Station);
      const failed = !replay && kind === "failed";
      return <StationUnit key={name} name={name} stats={stats} failed={failed} active={!replay && (kind === "task" || Boolean(stats?.in_progress))}
        onInspect={onStation} art={art} selected={activeNode === name} onHover={onHover} />;
    })}
    {marker && highlightedStation && <g className="floor-marker" data-status={markerStatus} transform={`translate(${marker.join(" ")}) scale(${1 / view.zoom})`} aria-hidden="true" pointerEvents="none">
      <rect x="-76" y="-27" width="152" height="25" rx="7" />
      <path d="M-4-2 0 3 4-2Z" />
      <circle cx="-63" cy="-14.5" r="3.5" />
      <text x="6" y="-10.5" textAnchor="middle" textLength={highlightedStation.label.length > 14 ? 118 : undefined}
        lengthAdjust="spacingAndGlyphs">{highlightedStation.label}</text>
    </g>}
    </g>
  </svg></div><CameraControls controls={controls} /></>;
});
