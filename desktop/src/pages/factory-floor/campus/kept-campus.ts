// Building the 3D factory takes seconds, so it is built once and kept, picture and all, while other pages are open.
import type { CampusView } from "./campus-view";

type Handlers = Parameters<typeof import("./campus-view").createCampusView>[1];

interface KeptCampus {
  canvas: HTMLCanvasElement;
  view: CampusView;
  /** The page that shows the factory now. */
  handlers: Handlers;
  /** The visit whose opening was played last. */
  playedVisit: string | null;
  /** Its first picture is done. */
  drawn: boolean;
}

let kept: KeptCampus | null = null;

export const keptCampus = () => kept;

export function dropKeptCampus() {
  const campus = kept;
  kept = null;
  campus?.view.destroy();
}

export async function buildCampus(canvas: HTMLCanvasElement, handlers: Handlers, visit: string | null, stillWanted: () => boolean): Promise<KeptCampus | null> {
  const { createCampusView } = await import("./campus-view");
  if (!stillWanted()) return null;
  const view = createCampusView(canvas, {
    onSpots: (spots) => campus.handlers.onSpots(spots),
    onHover: (id) => campus.handlers.onHover(id),
    onPick: (id) => campus.handlers.onPick(id),
    onReady: () => { campus.drawn = true; campus.handlers.onReady(); },
  }, visit === null);
  const campus: KeptCampus = { canvas, view, handlers, playedVisit: visit, drawn: false };
  kept = campus;
  // The graphics card may drop a picture nobody looks at. The next visit then builds a new one.
  canvas.addEventListener("webglcontextlost", () => { if (kept === campus && !canvas.isConnected) dropKeptCampus(); });
  return campus;
}
