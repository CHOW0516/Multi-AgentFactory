// Shown where a 3D picture is about to appear: a quiet drawing of a hall, which fades into the real one.
import { useEffect, useState } from "react";
import "./SceneSkeleton.css";

const FADE = 420; // ms, as in SceneSkeleton.css
const BLOCKS = [[1, 1, 2, 1, 1.1], [4.4, 1, 1.4, 1, 0.8], [7, 1, 2.2, 1, 1.3], [1, 3.6, 1.4, 1.2, 0.7], [4, 3.6, 2.4, 1.2, 1], [7.8, 3.6, 1.4, 1.2, 0.9]];

const at = (x: number, y: number, up = 0) => `${(x - y) * 26},${(x + y) * 15 - up * 30}`;
const face = (...corners: string[]) => `M${corners.join("L")}Z`;

export function SceneSkeleton({ done = false }: { done?: boolean }) {
  const [gone, setGone] = useState(done);
  useEffect(() => {
    if (!done) { setGone(false); return; }
    const timer = window.setTimeout(() => setGone(true), FADE);
    return () => window.clearTimeout(timer);
  }, [done]);
  if (gone) return null;
  return <div className="scene-skeleton" data-done={done || undefined} aria-hidden="true">
    <svg viewBox="-170 -40 440 290">
      <path className="scene-skeleton-ground" d={face(at(0, 0), at(10, 0), at(10, 6), at(0, 6))} />
      {BLOCKS.map(([x, y, width, depth, height], index) => {
        const [right, front] = [x + width, y + depth];
        return <g key={index} style={{ animationDelay: `${index * 110}ms` }}>
          <path className="scene-skeleton-side" d={face(at(x, front), at(right, front), at(right, front, height), at(x, front, height))} />
          <path className="scene-skeleton-end" d={face(at(right, front), at(right, y), at(right, y, height), at(right, front, height))} />
          <path className="scene-skeleton-top" d={face(at(x, y, height), at(right, y, height), at(right, front, height), at(x, front, height))} />
        </g>;
      })}
    </svg>
  </div>;
}
