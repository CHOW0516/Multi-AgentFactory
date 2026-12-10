// Spots that block an order pulse red with a small Ping pointer, so the user sees where to act.
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useText } from "../../i18n/locale";
import { findSpot, useGuide, useGuideEffects } from "./guide-store";
import "./guide.css";

type Spot = { target: string; top: number; left: number; width: number; height: number };

export function GlowSpots({ targets }: { targets: string[] }) {
  const t = useText();
  const touring = useGuide((state) => state.guide !== null);
  const enabled = useGuideEffects() && !touring && targets.length > 0;
  const [spots, setSpots] = useState<Spot[]>([]);
  const key = targets.join("|");

  useEffect(() => {
    if (!enabled) { setSpots([]); return; }
    const measure = () => {
      const found: Spot[] = [];
      for (const target of key.split("|")) {
        const element = findSpot(target);
        if (!element) continue;
        const rect = element.getBoundingClientRect();
        if (!rect.width && !rect.height) continue;
        found.push({ target, top: rect.top, left: rect.left, width: rect.width, height: rect.height });
      }
      setSpots((current) => JSON.stringify(current) === JSON.stringify(found) ? current : found);
    };
    measure();
    const timer = window.setInterval(measure, 400);
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
    };
  }, [enabled, key]);

  if (!enabled || !spots.length) return null;
  return createPortal(<>{spots.map((spot) => (
    <div key={spot.target} className="guide-glow" data-testid={`guide-glow-${spot.target}`} aria-hidden="true"
      style={{ top: spot.top - 4, left: spot.left - 4, width: spot.width + 8, height: spot.height + 8 }}>
      <span className="guide-glow-pointer" title={t("Ping: this needs you")}>!</span>
    </div>
  ))}</>, document.body);
}
