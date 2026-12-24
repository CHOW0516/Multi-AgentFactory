import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { apiFetch } from "../../api/client";
import type { KpiTile as KpiTileData } from "../../api/types";
import { addDays, todayIso } from "../../components/format";
import { DatePicker } from "../../components/DatePicker";
import { KpiTile, type KpiTileEnhancement } from "../../components/KpiTile";
import { PageHeader } from "../../components/PageHeader";
import { QueryState } from "../../components/QueryState";
import { useCan, useCanSeePrices } from "../../components/roles";
import { AiImpactCard } from "./AiImpactCard";
import { ChartCard, type ChartDefinition } from "./ChartCard";
import { ON_TIME_TARGET, OnTimePicture } from "./OnTimePicture";
import { NeedsAttention } from "./NeedsAttention";
import { OperationalSnapshot } from "./OperationalSnapshot";
import { Icon } from "../../shell/icons";
import { useText } from "../../i18n/locale";

// Chart names agreed with P3 (see docs/requests/p4.md). A chart the backend lacks shows "No data".
export const CHARTS: ChartDefinition[] = [
  { name: "on_time_delivery", title: "On-time delivery (weekly)", kind: "line", unit: "%" },
  { name: "po_to_approval_hours", title: "PO received to approved", kind: "line", unit: "h" },
  { name: "machine_utilisation", title: "Machine utilisation", kind: "bar", unit: "%" },
  { name: "extraction_accuracy", title: "PO fields not corrected by people", kind: "line", unit: "%" },
  { name: "planned_vs_actual", title: "Planned vs actual run time", kind: "bar", unit: "h" },
  { name: "llm_cost_daily", title: "AI cost per day", kind: "bar", unit: "USD" },
  { name: "failed_workflows", title: "Failed workflows", kind: "bar", unit: "" },
];

export const ENERGY_CHARTS: ChartDefinition[] = [
  { name: "energy_daily", title: "Electricity per day", kind: "bar", unit: "kWh" },
  { name: "energy_cost_daily", title: "Electricity cost per day", kind: "bar", unit: "" },
];

const PRESETS = [{ days: 7, label: "7D" }, { days: 30, label: "30D" }, { days: 90, label: "90D" }];
const PRIMARY_KPIS = ["on_time_rate", "pending_approvals", "utilisation_today", "open_shortages"];

const REPORTS_KEY = "dashboard-reports";

export function DashboardsPage() {
  const t = useText();
  const canSeePrices = useCanSeePrices();
  const canOrders = useCan("orders.view");
  const canFloor = useCan("floor.view");
  const canMaterials = useCan("materials.view");
  const [range, setRange] = useState({ from: addDays(todayIso(), -30), to: todayIso() });
  const [diagnostics, setDiagnostics] = useState(false);
  // New people start with today's work only; the charts open on request and the choice is remembered.
  const [reports, setReports] = useState(() => localStorage.getItem(REPORTS_KEY) === "open");
  const showReports = (open: boolean) => { setReports(open); localStorage.setItem(REPORTS_KEY, open ? "open" : "closed"); };
  const rangeIsValid = Boolean(range.from && range.to && range.from <= range.to);
  const kpisQuery = useQuery({
    queryKey: ["dashboard", "kpis", range.from, range.to],
    queryFn: () => apiFetch<KpiTileData[]>(`/dashboard/kpis?from=${range.from}&to=${range.to}`),
    enabled: rangeIsValid,
    refetchInterval: 60_000,
  });
  const energyCharts = canSeePrices ? ENERGY_CHARTS : ENERGY_CHARTS.filter((chart) => chart.name !== "energy_cost_daily");
  const diagnosticCharts = canSeePrices ? CHARTS.slice(3) : CHARTS.slice(3).filter((chart) => chart.name !== "llm_cost_daily");

  function kpiMeta(tile: KpiTileData): KpiTileEnhancement {
    if (tile.key === "on_time_rate") {
      const ok = tile.value >= 90;
      const danger = tile.value > 0 && tile.value < 75;
      return {
        to: canOrders ? "/orders" : undefined,
        tone: danger ? "danger" : ok ? "ok" : "warn",
        badge: tile.value >= ON_TIME_TARGET ? t("On target") : t("Target {percent}%", { percent: ON_TIME_TARGET }),
        badgeClass: tile.value >= ON_TIME_TARGET ? "badge-ok" : "badge-warn",
        subtitle: t("Selected reporting period"),
      };
    }
    if (tile.key === "pending_approvals") {
      return {
        to: canOrders ? "/orders?needs_decision=1" : undefined,
        tone: tile.value > 0 ? "warn" : "ok",
        badge: tile.value > 0 ? t("Review") : t("Clear"),
        badgeClass: tile.value > 0 ? "badge-warn" : "badge-ok",
        subtitle: tile.value > 0 ? t("Orders awaiting plan sign-off") : t("No decisions waiting"),
      };
    }
    if (tile.key === "utilisation_today") {
      return {
        to: canFloor ? "/" : undefined,
        tone: tile.value >= 60 ? "ok" : "neutral",
        badge: t("Live"),
        badgeClass: "badge-agent",
        subtitle: t("Shop floor average today"),
      };
    }
    if (tile.key === "open_shortages") {
      return {
        to: canMaterials ? "/materials" : undefined,
        tone: tile.value > 0 ? "danger" : "ok",
        badge: tile.value > 0 ? t("Short") : t("Stocked"),
        badgeClass: tile.value > 0 ? "badge-problem" : "badge-ok",
        subtitle: tile.value > 0 ? t("Materials blocking open orders") : t("No active shortages"),
      };
    }
    return {};
  }

  return (
    <div className="stack dashboard-page">
      {/* Header + Global Timeframe Controls */}
      <PageHeader
        title={t("Dashboards")}
        subtitle={t("Live shop-floor health, triage queue, and delivery performance.")}
        actions={
          <div className="dashboard-range-inline" role="group" aria-label={t("Date range")}>
            <div className="range-presets" role="group" aria-label={t("Reporting period")}>
              {PRESETS.map((preset) => (
                <button
                  key={preset.days}
                  type="button"
                  className="button button-small"
                  aria-pressed={range.from === addDays(todayIso(), -preset.days) && range.to === todayIso()}
                  onClick={() => setRange({ from: addDays(todayIso(), -preset.days), to: todayIso() })}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <div className="field">
              <label htmlFor="dashboard-from">{t("From")}</label>
              <DatePicker id="dashboard-from" value={range.from} max={range.to} required onChange={(from) => setRange({ ...range, from })} />
            </div>
            <div className="field">
              <label htmlFor="dashboard-to">{t("To")}</label>
              <DatePicker id="dashboard-to" value={range.to} min={range.from} required onChange={(to) => setRange({ ...range, to })} />
            </div>
          </div>
        }
      />

      {!rangeIsValid ? (
        <p className="error-text">{t("“From” must be on or before “To”.")}</p>
      ) : (
        /* Tier 1 — Above-the-Fold Interactive KPI Strip */
        <QueryState query={kpisQuery} rows={2}>
          {(tiles) => {
            if (!tiles.length) return <p className="empty-state">{t("No KPIs yet.")}</p>;
            const ranked = [...tiles].sort((first, second) => {
              const rank = (key: string) => PRIMARY_KPIS.includes(key) ? PRIMARY_KPIS.indexOf(key) : PRIMARY_KPIS.length;
              return rank(first.key) - rank(second.key);
            });
            return (
              <section className="dashboard-summary" aria-label={t("Performance at a glance")}>
                <div className="grid-tiles">
                  {ranked.slice(0, 4).map((tile) => (
                    <KpiTile key={tile.key} tile={tile} meta={kpiMeta(tile)} />
                  ))}
                </div>
                {ranked.length > 4 && (
                  <details className="dashboard-extra-metrics inspector-more">
                    <summary>{t("More operational metrics")} <span>{ranked.length - 4}</span></summary>
                    <div className="grid-tiles">
                      {ranked.slice(4).map((tile) => <KpiTile key={tile.key} tile={tile} />)}
                    </div>
                  </details>
                )}
              </section>
            );
          }}
        </QueryState>
      )}

      {/* Tier 2 — Operational Triage Queue + Live Snapshot Bento Grid */}
      <div className="dashboard-today">
        {rangeIsValid ? <OnTimePicture range={range} /> : null}
        <NeedsAttention />
      </div>
      <OperationalSnapshot />
      <button type="button" className="dashboard-disclosure" aria-expanded={reports} aria-controls="dashboard-reports"
        data-testid="dashboard-reports-toggle" onClick={() => showReports(!reports)}>
        <span className="section-symbol"><Icon name="dashboards" size={18} /></span>
        <span><strong>{t("Reports and charts")}</strong><small>{t("Trends over time: delivery, machines, energy and AI. Not needed for today's work.")}</small></span>
        <Icon name={reports ? "chevron-up" : "chevron-down"} size={17} />
      </button>
      {reports ? <div id="dashboard-reports" className="stack">
      <AiImpactCard />

      {/* Tier 3 — Analytical Trends & Collapsible Workflow Diagnostics */}
      {rangeIsValid ? (
        <>
          <section className="dashboard-section" aria-labelledby="production-health">
            <header className="dashboard-section-heading">
              <span className="section-symbol"><Icon name="factory" size={17} /></span>
              <div>
                <h2 id="production-health">{t("Production & delivery")}</h2>
                <p>{t("Delivery reliability, approval speed and machine capacity.")}</p>
              </div>
            </header>
            <div className="grid-charts dashboard-primary">
              {CHARTS.slice(0, 3).map((definition) => <ChartCard key={definition.name} definition={definition} range={range} />)}
            </div>
          </section>

          <section className="dashboard-section" aria-labelledby="energy-heading">
            <header className="dashboard-section-heading">
              <span className="section-symbol"><Icon name="bolt" size={17} /></span>
              <div>
                <h2 id="energy-heading">{t("Energy")}</h2>
                <p>{t("Electricity in peak and off-peak hours, and power used while no job was running.")}</p>
              </div>
            </header>
            <div className="grid-charts">
              {energyCharts.map((definition) => <ChartCard key={definition.name} definition={definition} range={range} />)}
            </div>
          </section>

          <section className="dashboard-section dashboard-diagnostics" aria-labelledby="diagnostics-heading">
            <button
              type="button"
              className="dashboard-disclosure"
              aria-expanded={diagnostics}
              aria-controls="dashboard-diagnostics"
              onClick={() => setDiagnostics(!diagnostics)}
            >
              <span className="section-symbol"><Icon name="agents" size={17} /></span>
              <span>
                <strong id="diagnostics-heading">{t("Workflow diagnostics")}</strong>
                <small>{t("Extraction accuracy, run time, AI cost and workflow failures")}</small>
              </span>
              <span className="disclosure-count">{t("{count} reports", { count: diagnosticCharts.length })}</span>
              <Icon name={diagnostics ? "chevron-up" : "chevron-down"} size={17} />
            </button>
            {diagnostics && (
              <div id="dashboard-diagnostics" className="grid-charts">
                {diagnosticCharts.map((definition) => <ChartCard key={definition.name} definition={definition} range={range} />)}
              </div>
            )}
          </section>
        </>
      ) : null}
      </div> : null}
    </div>
  );
}
