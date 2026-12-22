import type { CSSProperties } from "react";
import { Link } from "react-router-dom";
import type { KpiTile as KpiTileData } from "../api/types";
import { formatNumber } from "./format";
import { Icon } from "../shell/icons";
import { useText } from "../i18n/locale";

// Small counts are drawn as dots; larger ones are easier to read as a number alone.
const MAX_DOTS = 12;

export interface KpiTileEnhancement {
  to?: string;
  tone?: "ok" | "warn" | "danger" | "neutral";
  badge?: string;
  badgeClass?: string;
  subtitle?: string;
}

export function KpiTile({ tile, meta }: { tile: KpiTileData; meta?: KpiTileEnhancement }) {
  const t = useText();
  const decimals = Number.isInteger(tile.value) ? 0 : Math.abs(tile.value) < 1 ? 2 : 1;

  const content = (
    <>
      <div className="kpi-tile-head">
        <span className="kpi-label">{t(tile.label)}</span>
        {meta?.badge ? <span className={`badge ${meta.badgeClass ?? ""}`}>{meta.badge}</span> : null}
      </div>
      <div className="kpi-body">
        <div>
          <div className="kpi-value">
            {formatNumber(tile.value, decimals)}
            {tile.unit ? <span className="kpi-unit"> {tile.unit}</span> : null}
          </div>
          {tile.trend !== null ? (
            <div className={`kpi-trend ${tile.trend >= 0 ? "up" : "down"}`}>
              <Icon name={tile.trend >= 0 ? "chevron-up" : "chevron-down"} size={13} />
              <span>{formatNumber(Math.abs(tile.trend), 1)} {t("vs last period")}</span>
            </div>
          ) : meta?.subtitle ? (
            <div className="kpi-sub">{meta.subtitle}</div>
          ) : null}
        </div>
        {tile.unit === "%" ? (
          <span className="kpi-ring" style={{ "--share": `${Math.min(100, Math.max(0, tile.value))}%` } as CSSProperties} aria-hidden="true" />
        ) : meta?.to && tile.value > 0 && tile.value <= MAX_DOTS && Number.isInteger(tile.value) ? (
          <span className="kpi-dots" aria-hidden="true">{Array.from({ length: tile.value }, (_, index) => <i key={index} />)}</span>
        ) : meta?.to ? <Icon name="chevron-right" size={15} /> : null}
      </div>
    </>
  );

  if (meta?.to) {
    return (
      <Link className="card kpi-tile kpi-tile-link" to={meta.to} data-tone={meta.tone}>
        {content}
      </Link>
    );
  }

  return (
    <div className="card kpi-tile" data-tone={meta?.tone}>
      {content}
    </div>
  );
}
