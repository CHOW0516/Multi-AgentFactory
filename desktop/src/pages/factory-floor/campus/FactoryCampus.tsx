// The factory floor in 3D. Every machine also has a button behind the picture, for the keyboard, screen readers and Ping.
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { FloorMachine, FloorSite } from "../../../api/types";
import { SceneSkeleton } from "../../../components/SceneSkeleton";
import { useMotionVisibility } from "../../../figures/motion";
import { useText } from "../../../i18n/locale";
import { useThemeStore } from "../../../theme/theme-store";
import type { CartArrival, FocusRequest } from "../FloorScene";
import { statusNames } from "../model";
import type { CampusLayout, CampusView, Spot } from "./campus-view";
import { MapCredit } from "./MapCredit";
import { buildCampus, keptCampus } from "./kept-campus";
import { nameText } from "../../../i18n/names";

export function FactoryCampus({ machines, layout, site, active, onInspect, onHover, arrival, focus, inspecting, editing, onView, onLeave, covered, visit, onUnavailable }: {
  machines: FloorMachine[];
  layout?: CampusLayout;
  /** The real neighbourhood, null for the drawn one, undefined while it is still being read. */
  site: FloorSite | null | undefined;
  active: string | null;
  onInspect: (id: string) => void;
  onHover: (id: string | null) => void;
  arrival: CartArrival | null;
  focus: FocusRequest | null;
  /** A machine is open: the camera stands in front of it. */
  inspecting: boolean;
  /** "Edit floor" is open: it puts its own draft into this picture through the view it got from `onView`. */
  editing: boolean;
  onView: (view: CampusView) => void;
  onLeave: () => void;
  covered: { left: number; right: number };
  /** Changes each time Factory floor is pressed in the menu. Pressing it again while here plays the opening. Null when a link leads to one machine. */
  visit: string | null;
  onUnavailable: () => void;
}) {
  const t = useText();
  const help = useId();
  const pictureRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const spotsRef = useRef<HTMLDivElement>(null);
  const latest = useRef({ onInspect, onHover, onUnavailable });
  latest.current = { onInspect, onHover, onUnavailable };
  const lastSpots = useRef(new Map<string, Spot>());
  const playedVisit = useRef(visit);
  const [view, setView] = useState<CampusView | null>(null);
  const [drawn, setDrawn] = useState(Boolean(keptCampus()?.drawn));
  const [roofOpen, setRoofOpen] = useState(!keptCampus()); // going to another page closed it
  const { visible, reduced } = useMotionVisibility(pictureRef);
  const dark = useThemeStore((state) => state.theme) === "dark";

  function placeSpots() {
    // Read once: reading a size after each write makes the browser lay out the page again every time.
    const width = canvasRef.current?.clientWidth ?? 0;
    for (const element of spotsRef.current?.querySelectorAll<HTMLElement>("[data-spot]") ?? []) {
      const spot = lastSpots.current.get(element.dataset.spot!);
      const isLabel = element.dataset.kind === "label";
      // A label for something behind a panel would only show as a stray edge.
      element.hidden = !spot || (isLabel && (spot.labelLeft < covered.left || spot.labelLeft > width - covered.right));
      if (!spot || element.hidden) continue;
      if (isLabel) {
        element.style.transform = `translate(${spot.labelLeft}px, ${spot.labelTop}px) translate(-50%, -100%)`;
      } else {
        Object.assign(element.style, { transform: `translate(${spot.left}px, ${spot.top}px)`, width: `${spot.width}px`, height: `${spot.height}px` });
      }
    }
  }
  const placeLatest = useRef(placeSpots);
  placeLatest.current = placeSpots;

  useLayoutEffect(() => {
    let left = false;
    const handlers = {
      onSpots: (spots: Map<string, Spot>) => { lastSpots.current = spots; placeLatest.current(); },
      onHover: (id: string | null) => latest.current.onHover(id),
      onPick: (id: string) => latest.current.onInspect(id),
      onOpenRoof: () => setRoofOpen(true),
      onReady: () => setDrawn(true),
    };
    const kept = keptCampus();
    const canvas = kept?.canvas ?? document.createElement("canvas");
    canvas.className = "campus-canvas floor-model";
    canvas.tabIndex = 0;
    canvas.setAttribute("role", "img");
    canvas.setAttribute("data-live-canvas", "");
    canvasRef.current = canvas;
    pictureRef.current!.append(canvas);
    if (kept) {
      kept.handlers = handlers;
      setView(kept.view);
    } else {
      buildCampus(canvas, handlers, playedVisit.current, () => !left)
        .then((campus) => { if (campus) setView(campus.view); })
        .catch(() => { if (!left) latest.current.onUnavailable(); });
    }
    return () => {
      left = true;
      canvas.remove();
      if (keptCampus()?.canvas === canvas) keptCampus()!.view.pause();
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current!;
    canvas.setAttribute("aria-label", t("Interactive 3D factory floor"));
    canvas.setAttribute("aria-describedby", help);
    canvas.toggleAttribute("data-ready", drawn);
  }, [t, help, drawn]);
  useEffect(() => view?.setDark(dark), [view, dark]);
  useEffect(() => view?.setMotion(visible, reduced), [view, visible, reduced]);
  useEffect(() => view?.setCovered(covered.left, covered.right), [view, covered.left, covered.right]);
  useEffect(() => { if (site !== undefined && !editing) view?.setFloor(machines, layout, site); }, [view, machines, layout, site, editing]);
  useEffect(() => { if (view) onView(view); }, [view, onView]);
  useEffect(() => { if (editing) setRoofOpen(true); }, [editing]);
  useEffect(() => view?.setRoof(roofOpen), [view, roofOpen]);
  useEffect(() => {
    if (!view || editing || visit === playedVisit.current) return;
    playedVisit.current = visit;
    if (visit === null) return;
    setRoofOpen(true);
    view.playOpening();
  }, [view, visit, editing]);
  useEffect(() => { if (arrival) view?.deliverTo(arrival.x / 100 + 0.56); }, [view, arrival]);
  useEffect(() => {
    if (!focus || !view || editing) return;
    setRoofOpen(true);
    view.standBefore(focus.id);
  }, [view, focus]);
  useEffect(() => { if (!inspecting) view?.stepBack(); }, [view, inspecting]);
  useEffect(placeSpots); // labels that just appeared

  return <>
    <span className="sr-only" id={help}>{editing ? t("Click a palette item then a cell, or drag it onto the floor. Drag items to move. Arrows move the grid cursor; Enter places or moves the selected item. R rotates, Delete removes. Right-drag pans; scroll zooms.") : t("Drag to orbit. Hold right click and drag to pan. Scroll or pinch to zoom. On the keyboard, use the arrows, plus, minus, and Home.")}</span>
    <div ref={pictureRef} className="campus-picture" />
    <SceneSkeleton done={drawn} />
    {!editing && <div ref={spotsRef} className="campus-spots">
      {machines.map((machine) => {
        const plc = machine.telemetry?.source === "plc" && machine.telemetry.state !== "none" ? machine.telemetry.state : null;
        const pointedAt = active === machine.id;
        const stopped = machine.status === "down";
        return <div key={machine.id}>
          <button type="button" data-spot={machine.id} data-guide={`machine:${machine.code}`} className="campus-spot" data-active={pointedAt || undefined}
            aria-label={`${nameText(machine.name)}, ${t(statusNames[machine.status])}`} onClick={() => onInspect(machine.id)}
            onFocus={() => onHover(machine.id)} onBlur={() => onHover(null)} />
          {roofOpen && !inspecting && (pointedAt || stopped || plc) ? (
            <div className="campus-label" data-spot={machine.id} data-kind="label" data-status={machine.status} data-front={pointedAt || undefined} aria-hidden="true">
              {pointedAt || stopped ? <>
                <strong><i />{stopped ? t("{name} is down", { name: nameText(machine.name) }) : nameText(machine.name)}</strong>
                <span>{machine.current_order_number ?? t("No current order")} · {t("{count} parts", { count: machine.part_count })}</span>
              </> : null}
              {plc ? <span className="floor-plc-pill" data-plc-state={plc} data-testid={`plc-badge-${machine.code}`}>
                {plc === "live" ? "PLC" : plc === "stale" ? t("PLC Stale") : t("PLC Offline")}
              </span> : null}
            </div>
          ) : null}
        </div>;
      })}
    </div>}
    {site && <MapCredit />}
    <div className="campus-controls" role="group" aria-label={t("Camera controls")}>
      <button type="button" className="button" aria-label={t("Zoom in")} onClick={() => view?.zoom(1.25)}>+</button>
      <button type="button" className="button" aria-label={t("Zoom out")} onClick={() => view?.zoom(1 / 1.25)}>−</button>
      <button type="button" className="button" onClick={() => view?.turn(45)}>{t("Turn")}</button>
      <button type="button" className="button" onClick={() => (inspecting ? onLeave() : view?.reset())}>{t("Whole factory")}</button>
      {!inspecting && !editing && <button type="button" className="button" onClick={() => setRoofOpen(!roofOpen)}>{roofOpen ? t("Close roof") : t("Open roof")}</button>}
    </div>
  </>;
}
