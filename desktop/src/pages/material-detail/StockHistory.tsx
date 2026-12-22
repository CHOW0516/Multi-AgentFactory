// Stock over time, worked back from today's stock through the movements we have.
import type { MaterialOut, StockMovementOut } from "../../api/types";
import { formatDate, formatNumber } from "../../components/format";
import { useText } from "../../i18n/locale";

const WIDTH = 600;
const HEIGHT = 120;

/** Stock level after each movement, oldest first. The first point is the level before the oldest movement. */
export function stockLevels(currentStock: number, movements: StockMovementOut[]): { at: number; level: number }[] {
  const newestFirst = [...movements].sort((first, second) => second.created_at.localeCompare(first.created_at));
  const points: { at: number; level: number }[] = [];
  let level = currentStock;
  for (const movement of newestFirst) {
    points.push({ at: Date.parse(movement.created_at), level });
    level -= Number(movement.quantity);
  }
  if (points.length) points.push({ at: points[points.length - 1].at, level });
  return points.reverse();
}

export function StockHistory({ material, movements }: { material: MaterialOut; movements: StockMovementOut[] }) {
  const t = useText();
  const points = stockLevels(Number(material.stock), movements);
  if (points.length < 3) return null;
  const to = Date.now();
  // Start a little early, so the level before the first movement shows as a line and not only a spike.
  const from = points[0].at - (to - points[0].at) * 0.04;
  const minimum = Number(material.min_stock);
  const top = Math.max(...points.map((point) => point.level), minimum) * 1.1 || 1;
  const x = (at: number) => ((at - from) / Math.max(1, to - from)) * WIDTH;
  const y = (level: number) => HEIGHT - (Math.max(0, level) / top) * HEIGHT;
  const line = points.map((point, index) => (index === 0 ? `M0,${y(point.level)}` : `H${x(point.at)}V${y(point.level)}`)).join("") + `H${WIDTH}`;
  return (
    <figure className="card compact stock-history">
      <figcaption>
        <h2 className="section-title">{t("Stock over time")}</h2>
        <span className="small muted">{t("Now")} <strong>{formatNumber(material.stock)} {material.unit}</strong></span>
      </figcaption>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img"
        aria-label={t("Stock went from {start} to {end} {unit}", { start: formatNumber(points[0].level), end: formatNumber(material.stock), unit: material.unit })}>
        <path className="stock-history-area" d={`${line}V${HEIGHT}H0Z`} />
        <path className="stock-history-line" d={line} />
        {minimum > 0 ? <line className="stock-history-minimum" x1="0" x2={WIDTH} y1={y(minimum)} y2={y(minimum)} /> : null}
      </svg>
      <div className="stock-history-axis small muted">
        <span>{formatDate(new Date(points[0].at).toISOString())}</span>
        {minimum > 0 ? <span className="stock-history-key"><i />{t("Minimum")} {formatNumber(minimum)}</span> : null}
        <span>{t("Today")}</span>
      </div>
    </figure>
  );
}
