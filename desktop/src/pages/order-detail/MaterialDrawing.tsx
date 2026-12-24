// The material itself, drawn as it lies in the store: the order's share is cut off, the rest is moved aside,
// and what is missing is only an outline.
import { useId, type CSSProperties, type ReactNode } from "react";

type Shape = "bar" | "plate" | "sheet" | "nut" | "ring" | "screw" | "tin";

const WIDTH = 560;
const CUT = 14; // the space between the two pieces
const DEPTH = { x: 18, y: 15 }; // how far the back edge of a plate sits behind its front edge
const PIECES = 14;

const METALS: [RegExp, string][] = [
  [/alumin/i, "#cfd6df"], [/stainless/i, "#b3bdc9"], [/brass/i, "#d8b255"], [/copper/i, "#cd8557"],
  [/pom|acetal|nylon/i, "#e6e3da"], [/nbr|rubber|o-ring|black/i, "#4a505a"], [/steel|spcc|s45c/i, "#8b95a3"],
];

export function shapeOf(name: string, unit: string): Shape {
  if (/o-ring|washer/i.test(name)) return "ring";
  if (/\bnuts?\b/i.test(name)) return "nut";
  if (/screw|bolt/i.test(name)) return "screw";
  if (/plate|busbar/i.test(name)) return "plate";
  if (/sheet/i.test(name) || unit === "sheet") return "sheet";
  return /\b(bar|rod|shaft|pin|tube)\b/i.test(name) ? "bar" : "tin";
}

function Piece({ shape, from, to, fill, missing }: { shape: Shape; from: number; to: number; fill: string; missing?: boolean }) {
  const line = missing ? "material-drawing-missing" : "material-drawing-solid";
  if (shape === "bar") {
    return (
      <g className={line}>
        <path d={`M${from + 8} 24H${to - 8}A8 20 0 0 1 ${to - 8} 64H${from + 8}A8 20 0 0 1 ${from + 8} 24Z`} fill={missing ? "none" : fill} />
        <ellipse cx={to - 8} cy={44} rx={8} ry={20} fill={missing ? "none" : "var(--metal)"} />
      </g>
    );
  }
  const top = 34, bottom = shape === "plate" ? 58 : 66;
  const right = to - DEPTH.x;
  const lines = shape === "sheet" && !missing ? [41, 47, 53, 59] : [];
  return (
    <g className={line}>
      <path d={`M${from} ${top}L${from + DEPTH.x} ${top - DEPTH.y}H${to}L${right} ${top}Z`} fill={missing ? "none" : "var(--metal-light)"} />
      <path d={`M${right} ${top}L${to} ${top - DEPTH.y}V${bottom - DEPTH.y}L${right} ${bottom}Z`} fill={missing ? "none" : "var(--metal-dark)"} />
      <path d={`M${from} ${top}H${right}V${bottom}H${from}Z`} fill={missing ? "none" : "var(--metal)"} />
      {lines.map((y) => <path key={y} d={`M${from} ${y}H${right}L${to} ${y - DEPTH.y}`} fill="none" />)}
    </g>
  );
}

function SmallPart({ shape, x, missing }: { shape: Shape; x: number; missing: boolean }) {
  const hexagon = (radius: number) => Array.from({ length: 6 }, (_, corner) =>
    `${x + radius * Math.cos((corner * Math.PI) / 3)},${44 + radius * Math.sin((corner * Math.PI) / 3)}`).join(" ");
  const fill = missing ? "none" : "var(--metal)";
  let part: ReactNode;
  if (shape === "nut") part = <><polygon points={hexagon(16)} fill={fill} /><circle cx={x} cy={44} r={8} className="material-drawing-hole" /></>;
  else if (shape === "ring") part = <><circle cx={x} cy={44} r={15} fill={fill} /><circle cx={x} cy={44} r={9.5} className="material-drawing-hole" /></>;
  else if (shape === "screw") part = <><circle cx={x} cy={44} r={15} fill={fill} /><polygon points={hexagon(7)} className="material-drawing-hole" /></>;
  else part = <>
    <path d={`M${x - 14} 30V60A14 5 0 0 0 ${x + 14} 60V30`} fill={fill} />
    <ellipse cx={x} cy={30} rx={14} ry={5} fill={missing ? "none" : "var(--metal-light)"} />
  </>;
  return <g className={missing ? "material-drawing-missing" : "material-drawing-solid"}>{part}</g>;
}

/** `share` is the order's part of the whole, 0 to 1. The rest is left over, or missing when `missing` is set. */
export function MaterialDrawing({ name, unit, share, missing }: { name: string; unit: string; share: number; missing: boolean }) {
  const gradient = useId();
  const shape = shapeOf(name, unit);
  const color = METALS.find(([pattern]) => pattern.test(name))?.[1] ?? "#a3adba";
  const long = shape === "bar" || shape === "plate" || shape === "sheet";
  const hasRest = share < 1;
  // A very small share must still be seen, and so must a very small rest.
  const cut = !hasRest ? WIDTH - 2 : share <= 0 ? 0 : Math.min(Math.max(share * WIDTH, 48), WIDTH - 62);
  const cutPieces = !hasRest ? PIECES : share <= 0 ? 0 : Math.min(Math.max(Math.round(share * PIECES), 1), PIECES - 1);
  const place = (index: number) => 18 + index * ((WIDTH - 36 - CUT) / (PIECES - 1)) + (index >= cutPieces ? CUT : 0);
  const pieces = Array.from({ length: PIECES }, (_, index) => index);
  return (
    <svg className="material-drawing" viewBox={`0 14 ${WIDTH} 56`} aria-hidden="true" data-shape={shape}
      style={{ "--metal": color } as CSSProperties}>
      <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="var(--metal-dark)" /><stop offset="0.28" stopColor="var(--metal-light)" />
        <stop offset="0.6" stopColor="var(--metal)" /><stop offset="1" stopColor="var(--metal-dark)" />
      </linearGradient>
      <g>
        {long ? cut > 0 ? <Piece shape={shape} from={1} to={cut} fill={`url(#${gradient})`} /> : null
          : pieces.slice(0, cutPieces).map((index) => <SmallPart key={index} shape={shape} x={place(index)} missing={false} />)}
      </g>
      {hasRest ? (
        <g className={missing ? undefined : "material-drawing-rest"}>
          {long ? <Piece shape={shape} from={cut > 0 ? cut + CUT : 1} to={WIDTH - 1} fill={`url(#${gradient})`} missing={missing} />
            : pieces.slice(cutPieces).map((index) => <SmallPart key={index} shape={shape} x={place(index)} missing={missing} />)}
        </g>
      ) : null}
    </svg>
  );
}
