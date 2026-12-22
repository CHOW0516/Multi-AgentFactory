// One material's stock as a bar: held for orders, then free, with a mark where free stock reaches its minimum.
import type { MaterialOut } from "../api/types";
import { useText } from "../i18n/locale";
import { formatNumber } from "./format";

export type StockLevel = "low" | "tight" | "good";

export function stockLevel(material: MaterialOut): StockLevel {
  const free = Number(material.available);
  const minimum = Number(material.min_stock);
  if (free < minimum) return "low";
  return minimum > 0 && free < minimum * 1.25 ? "tight" : "good";
}

export function StockBar({ material }: { material: MaterialOut }) {
  const t = useText();
  const held = Math.max(0, Number(material.held));
  const free = Math.max(0, Number(material.available));
  const minimum = Math.max(0, Number(material.min_stock));
  // A little room after the longest value keeps the minimum mark inside the bar.
  const scale = Math.max(held + free, held + minimum) * 1.05 || 1;
  const percent = (value: number) => `${(value / scale) * 100}%`;
  return (
    <span className="stock-bar-cell">
      <span className="stock-bar" data-level={stockLevel(material)} aria-hidden="true">
        <i className="stock-bar-held" style={{ width: percent(held) }} />
        <i className="stock-bar-free" style={{ width: percent(free) }} />
        {minimum > 0 ? <b style={{ left: percent(held + minimum) }} /> : null}
      </span>
      <span className="stock-bar-numbers">
        <strong className={stockLevel(material) === "low" ? "mismatch" : undefined}>{formatNumber(material.available)} {t("free")}</strong>
        <span>{formatNumber(material.held)} {t("held")}</span>
        <span>{t("min")} {formatNumber(material.min_stock)}</span>
      </span>
    </span>
  );
}
