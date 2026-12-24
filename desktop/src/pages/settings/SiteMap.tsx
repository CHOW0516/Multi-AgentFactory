// A flat map drawn from our own data: no picture is loaded from anywhere. Moving it only changes one transform.
import { memo, useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { SiteArea, SitePoint, SiteRect } from "../../api/types";
import { useText } from "../../i18n/locale";
import { MapCreditLink } from "../factory-floor/campus/MapCredit";
import { frontSide, rectBetween, rectCorners } from "./site-map";

/** `glide` moves there softly instead of at once. */
export interface MapView { x: number; z: number; zoom: number; glide?: boolean }
export const FIRST_VIEW: MapView = { x: 0, z: 0, zoom: 2.4 };
export const HALF = 300; // metres from the middle to the edge of the longer side, at zoom 1

const path = (points: SitePoint[]) => `M${points.map(([x, z]) => `${x} ${z}`).join("L")}`;
const outline = (points: SitePoint[]) => `${path(points)}Z`;

/** Everything on the map that never changes. Buildings carry their number, so one listener serves them all. */
const Shapes = memo(function Shapes({ area }: { area: SiteArea }) {
  const grounds = (kind: string) => area.grounds.filter((ground) => ground.kind === kind).map((ground) => outline(ground.outline)).join("");
  const roads = (kind: string) => area.roads.filter((road) => road.kind === kind).map((road) => path(road.line)).join("");
  return (
    <>
      {["green", "trees", "water", "parking"].map((kind) => <path key={kind} className={`site-${kind}`} d={grounds(kind)} />)}
      {["path", "rail", "street", "main"].map((kind) => <path key={kind} className={`site-road site-${kind}`} d={roads(kind)} />)}
      {area.buildings.map((building, index) => <path key={building.id} className="site-building" data-building={index} d={outline(building.outline)} />)}
    </>
  );
});

export function SiteMap({ area, view, onView, rect, outline: chosen, front, hinted, drawing, onPick, onDraw }: {
  area: SiteArea; view: MapView; onView: (view: MapView) => void;
  /** The chosen place of the hall, and its outline when it is a building of the map. */
  rect: SiteRect | null; outline: SitePoint[] | null; front: number; hinted: SitePoint[] | null;
  drawing: boolean; onPick: (index: number) => void; onDraw: (rect: SiteRect) => void;
}) {
  const t = useText();
  const svgRef = useRef<SVGSVGElement>(null);
  const press = useRef<{ x: number; y: number; view: MapView; from: SitePoint; moved: boolean } | null>(null);
  const [box, setBox] = useState<SiteRect | null>(null);

  const zoomTo = useCallback((from: MapView, zoom: number, around: SitePoint = [from.x, from.z]): MapView => {
    const next = Math.min(14, Math.max(1, zoom));
    const share = from.zoom / next;
    return keepNear({ x: around[0] + (from.x - around[0]) * share, z: around[1] + (from.z - around[1]) * share, zoom: next });
  }, []);
  function keepNear(next: MapView): MapView {
    const clamp = (value: number) => Math.min(area.radius, Math.max(-area.radius, value));
    return { ...next, x: clamp(next.x), z: clamp(next.z) };
  }
  /** Metres for one pixel, and the middle of the picture. */
  function measure(zoom: number) {
    const place = svgRef.current!.getBoundingClientRect();
    return { metres: (HALF * 2) / Math.max(place.width, place.height, 1) / zoom, x: place.left + place.width / 2, y: place.top + place.height / 2 };
  }
  const pointAt = (event: { clientX: number; clientY: number }, from = view): SitePoint => {
    const { metres, x, y } = measure(from.zoom);
    return [from.x + (event.clientX - x) * metres, from.z + (event.clientY - y) * metres];
  };

  const latest = useRef({ view, onView, pointAt });
  latest.current = { view, onView, pointAt };
  useEffect(() => {
    const svg = svgRef.current!;
    const wheel = (event: WheelEvent) => { // React's own wheel listener cannot stop the page from scrolling
      event.preventDefault();
      const now = latest.current;
      now.onView(zoomTo(now.view, now.view.zoom * Math.exp(-event.deltaY * (event.deltaMode ? 0.05 : 0.0015)), now.pointAt(event)));
    };
    svg.addEventListener("wheel", wheel, { passive: false });
    return () => svg.removeEventListener("wheel", wheel);
  }, [zoomTo]);

  function down(event: ReactPointerEvent<SVGSVGElement>) {
    if (event.button !== 0) return;
    press.current = { x: event.clientX, y: event.clientY, view, from: pointAt(event), moved: false };
  }
  function move(event: ReactPointerEvent<SVGSVGElement>) {
    const start = press.current;
    if (!start) return;
    if (!start.moved) {
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < 4) return;
      start.moved = true;
      svgRef.current!.setPointerCapture?.(event.pointerId);
    }
    if (drawing) { setBox(rectBetween(start.from, pointAt(event))); return; }
    const { metres } = measure(start.view.zoom);
    onView(keepNear({ zoom: start.view.zoom, x: start.view.x - (event.clientX - start.x) * metres, z: start.view.z - (event.clientY - start.y) * metres }));
  }
  function up(event: ReactPointerEvent<SVGSVGElement>) {
    const start = press.current;
    press.current = null;
    setBox(null);
    if (!start || event.type === "pointercancel") return;
    if (start.moved) { if (drawing) onDraw(rectBetween(start.from, pointAt(event))); return; }
    const building = !drawing && event.target instanceof Element ? event.target.closest("[data-building]") : null;
    if (building) onPick(Number(building.getAttribute("data-building")));
  }
  function key(event: KeyboardEvent) {
    const step = 60 / view.zoom;
    const moves: Record<string, SitePoint> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (moves[event.key]) onView(keepNear({ ...view, x: view.x + moves[event.key][0], z: view.z + moves[event.key][1] }));
    else if (event.key === "+" || event.key === "=") onView(zoomTo(view, view.zoom * 1.4));
    else if (event.key === "-") onView(zoomTo(view, view.zoom / 1.4));
    else if (event.key === "Enter" && drawing) onDraw({ x: view.x, z: view.z, width: 40, depth: 30, angle: 0 });
    else return;
    event.preventDefault();
  }

  const shown = box ?? rect;
  return (
    <div className="site-map" data-drawing={drawing || undefined}>
      <svg ref={svgRef} viewBox={`${-HALF} ${-HALF} ${HALF * 2} ${HALF * 2}`} preserveAspectRatio="xMidYMid slice" tabIndex={0} role="group"
        aria-label={t("Map of the buildings. Arrow keys move it, plus and minus zoom.")}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key}>
        <g className="site-moving" data-glide={view.glide || undefined} style={{ transform: `scale(${view.zoom}) translate(${-view.x}px, ${-view.z}px)` }}>
          <Shapes area={area} />
          {hinted && <path className="site-hinted" d={outline(hinted)} />}
          {shown && <path className="site-chosen" d={outline(box || !chosen ? rectCorners(shown) : chosen)} />}
          {rect && !box && <Front rect={rect} front={front} size={1 / view.zoom} />}
        </g>
      </svg>
      <div className="site-map-zoom">
        <button type="button" className="button" aria-label={t("Zoom in")} onClick={() => onView({ ...zoomTo(view, view.zoom * 1.5), glide: true })}>+</button>
        <button type="button" className="button" aria-label={t("Zoom out")} onClick={() => onView({ ...zoomTo(view, view.zoom / 1.5), glide: true })}>−</button>
      </div>
      <span className="site-map-credit"><MapCreditLink /></span>
    </div>
  );
}

/** The front edge of the hall and an arrow pointing out of it. */
function Front({ rect, front, size }: { rect: SiteRect; front: number; size: number }) {
  const { x: fx, z: fz, shortSide } = frontSide(rect.angle, front);
  const [out, half] = shortSide ? [rect.width / 2, rect.depth / 2] : [rect.depth / 2, rect.width / 2];
  const at = (forwards: number, aside: number): SitePoint => [rect.x + fx * forwards - fz * aside, rect.z + fz * forwards + fx * aside];
  const [start, tip, wing] = [out + 5 * size, out + 38 * size, 11 * size];
  return (
    <g className="site-front" data-testid="site-front">
      <path d={path([at(out, -half), at(out, half)])} />
      <path d={path([at(start, 0), at(tip - 2 * size, 0)])} />
      <path className="site-front-tip" d={outline([at(tip, 0), at(tip - wing * 1.3, wing), at(tip - wing * 1.3, -wing)])} />
    </g>
  );
}
