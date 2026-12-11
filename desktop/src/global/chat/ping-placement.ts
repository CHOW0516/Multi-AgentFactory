export type Point = { x: number; y: number };
export type Size = { width: number; height: number };
type Bounds = Point & Size;
type Side = "right" | "left" | "below" | "above";

export const pingWidth = 88;
export const pingHeight = 72;
export const composerWidth = 330;
const margin = 8;
const gap = 10;
const positionKey = "factory-ping-position";

export function viewportSize(): Size {
  return { width: document.documentElement.clientWidth || window.innerWidth, height: window.innerHeight };
}

function insideViewport(value: number, available: number, size: number) {
  const padding = Math.min(margin, Math.max(0, (available - size) / 2));
  return Math.min(Math.max(value, padding), Math.max(padding, available - size - padding));
}

export function pingPosition(point: Point | null, viewport: Size): Point {
  return {
    x: insideViewport(point?.x ?? 16, viewport.width, pingWidth),
    y: insideViewport(point?.y ?? viewport.height - pingHeight - 16, viewport.height, pingHeight),
  };
}

export function readPingPosition(): Point | null {
  try {
    const saved: Point | null = JSON.parse(localStorage.getItem(positionKey) ?? "null");
    return saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) ? saved : null;
  } catch { return null; }
}

export function savePingPosition(point: Point) {
  try { localStorage.setItem(positionKey, JSON.stringify(point)); }
  catch { /* The current placement still works when browser storage is unavailable. */ }
}

export function placeComposer(ping: Point, viewport: Size, height: number): Point & { side: Side; width: number } {
  const width = Math.min(composerWidth, Math.max(0, viewport.width - margin * 2));
  const right = ping.x + pingWidth + gap;
  const left = ping.x - gap - width;
  const below = ping.y + pingHeight + gap;
  const above = ping.y - gap - height;
  const sideY = insideViewport(ping.y + (pingHeight - height) / 2, viewport.height, height);
  const verticalX = insideViewport(ping.x + (pingWidth - width) / 2, viewport.width, width);
  if (right + width + margin <= viewport.width) return { x: right, y: sideY, width, side: "right" };
  if (left >= margin) return { x: left, y: sideY, width, side: "left" };
  if (below + height + margin <= viewport.height) return { x: verticalX, y: below, width, side: "below" };
  if (above >= margin) return { x: verticalX, y: above, width, side: "above" };
  const spaceLeft = ping.x - gap - margin;
  const spaceRight = viewport.width - right - margin;
  if (Math.max(spaceLeft, spaceRight) >= 200) {
    const useRight = spaceRight >= spaceLeft;
    const fittedWidth = Math.min(width, useRight ? spaceRight : spaceLeft);
    return { x: useRight ? right : ping.x - gap - fittedWidth, y: sideY, width: fittedWidth, side: useRight ? "right" : "left" };
  }
  const useBelow = viewport.height - below >= ping.y - gap;
  return {
    x: verticalX, y: insideViewport(useBelow ? below : above, viewport.height, height), width,
    side: useBelow ? "below" : "above",
  };
}

export function placeNotifications(ping: Point, viewport: Size, size: Size, composer?: Bounds) {
  const centerX = ping.x + pingWidth / 2;
  const centerY = ping.y + pingHeight / 2;
  const x = insideViewport(centerX - size.width / 2, viewport.width, size.width);
  const y = insideViewport(centerY - size.height / 2, viewport.height, size.height);
  const placements = [
    { x: ping.x + pingWidth + gap, y, side: "right" },
    { x: ping.x - gap - size.width, y, side: "left" },
    { x, y: ping.y - gap - size.height, side: "above" },
    { x, y: ping.y + pingHeight + gap, side: "below" },
  ] as const;
  const fits = placements.filter((point) =>
    point.x >= margin && point.x + size.width <= viewport.width - margin
    && point.y >= margin && point.y + size.height <= viewport.height - margin);
  const selected = fits.find((point) => !composer
    || point.x + size.width <= composer.x || point.x >= composer.x + composer.width
    || point.y + size.height <= composer.y || point.y >= composer.y + composer.height)
    ?? fits[0] ?? placements[viewport.height - centerY >= centerY ? 3 : 2];
  const left = insideViewport(selected.x, viewport.width, size.width);
  const top = insideViewport(selected.y, viewport.height, size.height);
  const alongEdge = selected.side === "left" || selected.side === "right";
  const tail = insideViewport(alongEdge ? centerY - top - 5 : centerX - left - 5,
    alongEdge ? size.height : size.width, 10);
  return { left: left - ping.x, top: top - ping.y, side: selected.side, tail };
}
