// Dashboard chart with headline summary readout, target reference lines, hover tooltip, legend, and table toggle.
import { ON_TIME_TARGET } from "./OnTimePicture";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine,
  ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps,
} from "recharts";
import type { ChartOut } from "../../api/types";
import { fetchOrNull } from "../../components/api-helpers";
import { formatNumber } from "../../components/format";
import { ErrorState, LoadingSkeleton } from "../../components/QueryState";
import { translate, useText } from "../../i18n/locale";

export interface ChartDefinition { name: string; title: string; kind: "line" | "bar"; unit: string }

const SERIES_COLORS = ["var(--chart-series-1)", "var(--chart-series-2)", "var(--chart-series-3)"];
const axisStyle = { fontSize: 11, fill: "var(--color-text-muted)" };

/** [{label, SeriesA: 1, SeriesB: 2}, ...] from the contract's series/points shape. */
export function chartRows(chart: ChartOut): Record<string, string | number>[] {
  const rows = new Map<string, Record<string, string | number>>();
  for (const series of chart.series) {
    for (const [label, value] of series.points) {
      const row = rows.get(label) ?? { label };
      row[series.name] = value;
      rows.set(label, row);
    }
  }
  return [...rows.values()];
}

/** The server names a series in English, sometimes in lower case ("on time delivery"). */
function seriesLabel(name: string): string {
  return translate(name.charAt(0).toUpperCase() + name.slice(1));
}

function summarizeChart(definition: ChartDefinition, chart: ChartOut | null | undefined) {
  if (!chart?.series.length) return null;
  if (definition.name === "energy_daily") {
    let total = 0;
    let idle = 0;
    for (const s of chart.series) {
      const sum = s.points.reduce((acc, [, v]) => acc + Number(v || 0), 0);
      total += sum;
      if (/no job|idle/i.test(s.name)) idle += sum;
    }
    const idlePct = total > 0 ? Math.round((idle / total) * 100) : 0;
    return {
      headline: `${formatNumber(total, 0)} kWh`,
      badge: idlePct > 0 ? translate("{percent}% idle waste", { percent: idlePct }) : null,
      badgeClass: idlePct >= 10 ? "badge-problem" : "badge-warn",
    };
  }
  const primary = chart.series[0];
  if (!primary?.points.length) return null;
  const values = primary.points.map(([, v]) => Number(v || 0));
  const avg = values.reduce((a, b) => a + b, 0) / values.length;
  return {
    headline: `${formatNumber(avg, definition.unit === "" ? 1 : 1)}${definition.unit ? ` ${definition.unit}` : ""}`,
    badge: definition.name === "on_time_delivery" ? translate("Target {percent}%", { percent: ON_TIME_TARGET }) : null,
    badgeClass: avg >= ON_TIME_TARGET ? "badge-ok" : "badge-warn",
  };
}

function ChartTooltip({ active, payload, label, unit }: Partial<TooltipContentProps<number, string>> & { unit: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="chart-tooltip">
      <div><strong>{label}</strong></div>
      {payload.map((entry) => (
        <div key={String(entry.dataKey)}>
          <span className="swatch" style={{ background: entry.color }} />{seriesLabel(String(entry.name))}: {formatNumber(entry.value as number, 1)} {unit}
        </div>
      ))}
    </div>
  );
}

export function ChartCard({ definition, range }: { definition: ChartDefinition; range: { from: string; to: string } }) {
  const t = useText();
  const [showTable, setShowTable] = useState(false);
  const chartQuery = useQuery({
    queryKey: ["dashboard", "chart", definition.name, range.from, range.to],
    queryFn: () => fetchOrNull<ChartOut>(`/dashboard/charts/${definition.name}?from=${range.from}&to=${range.to}`),
  });
  const chart = chartQuery.data;
  const rows = chart ? chartRows(chart) : [];
  const seriesNames = chart?.series.map((series) => series.name) ?? [];
  const summary = rows.length > 0 ? summarizeChart(definition, chart) : null;
  const stackEnergy = definition.name === "energy_daily";

  return (
    <section className="card compact chart-card" aria-label={definition.title}>
      <header>
        <div>
          <h2>{t(definition.title)}</h2>
          {summary ? (
            <div className="chart-header-meta">
              <span>{definition.name === "energy_daily" ? t("Total") : t("Avg")}: <strong>{summary.headline}</strong></span>
              {summary.badge ? <span className={`badge ${summary.badgeClass}`}>{summary.badge}</span> : null}
            </div>
          ) : null}
        </div>
        {rows.length > 0 ? (
          <button type="button" className="link-button small" onClick={() => setShowTable(!showTable)} aria-pressed={showTable}>
            {showTable ? t("Show chart") : t("Show table")}
          </button>
        ) : null}
      </header>
      {seriesNames.length > 1 ? (
        <div className="chart-legend">
          {seriesNames.map((name, index) => (
            <span key={name}><i style={{ background: SERIES_COLORS[index % SERIES_COLORS.length] }} />{seriesLabel(name)}</span>
          ))}
        </div>
      ) : null}
      {chartQuery.isPending ? <LoadingSkeleton rows={5} /> : null}
      {chartQuery.isError ? <ErrorState stale={rows.length > 0} error={chartQuery.error} onRetry={() => void chartQuery.refetch()} /> : null}
      {chartQuery.isSuccess && rows.length === 0 ? <p className="empty-state">{t("No data for this period.")}</p> : null}
      {rows.length > 0 && showTable ? (
        <table className="field-table">
          <thead>
            <tr>
              <th>{definition.kind === "bar" && definition.name === "machine_utilisation" ? t("Machine") : t("Period")}</th>
              {seriesNames.map((name) => <th key={name} className="align-right">{seriesLabel(name)} {definition.unit ? `(${definition.unit})` : ""}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={String(row.label)}>
                <td>{row.label}</td>
                {seriesNames.map((name) => <td key={name} className="align-right">{formatNumber(row[name] as number, 1)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {rows.length > 0 && !showTable ? (
        <div className="chart-area">
          <ResponsiveContainer width="100%" height="100%">
            {definition.kind === "line" ? (
              <LineChart data={rows} margin={{ top: 8, right: 12, bottom: 0, left: -12 }}>
                <CartesianGrid vertical={false} stroke="var(--chart-grid)" strokeDasharray="3 3" />
                <XAxis dataKey="label" tick={axisStyle} tickLine={false} axisLine={{ stroke: "var(--chart-grid)" }} />
                <YAxis tick={axisStyle} tickLine={false} axisLine={false} width={44} allowDecimals={definition.unit !== ""} />
                <Tooltip content={<ChartTooltip unit={definition.unit} />} cursor={{ stroke: "var(--color-text-muted)", strokeWidth: 1 }} />
                {definition.name === "on_time_delivery" ? (
                  <ReferenceLine y={ON_TIME_TARGET} stroke="var(--color-warning)" strokeDasharray="4 4" strokeWidth={1.25} />
                ) : null}
                {seriesNames.map((name, index) => (
                  <Line
                    key={name}
                    type="monotone"
                    dataKey={name}
                    stroke={SERIES_COLORS[index % SERIES_COLORS.length]}
                    strokeWidth={2.2}
                    dot={false}
                    activeDot={{ r: 4, stroke: "var(--color-surface)", strokeWidth: 2 }}
                    isAnimationActive={false}
                  />
                ))}
              </LineChart>
            ) : (
              <BarChart data={rows} margin={{ top: 8, right: 12, bottom: 0, left: -12 }} barGap={2}>
                <CartesianGrid vertical={false} stroke="var(--chart-grid)" strokeDasharray="3 3" />
                <XAxis dataKey="label" tick={axisStyle} tickLine={false} axisLine={{ stroke: "var(--chart-grid)" }} />
                <YAxis tick={axisStyle} tickLine={false} axisLine={false} width={44} allowDecimals={definition.unit !== ""} />
                <Tooltip content={<ChartTooltip unit={definition.unit} />} cursor={{ fill: "var(--color-surface-muted)" }} />
                {seriesNames.map((name, index) => (
                  <Bar
                    key={name}
                    dataKey={name}
                    stackId={stackEnergy ? "energy" : undefined}
                    fill={SERIES_COLORS[index % SERIES_COLORS.length]}
                    radius={stackEnergy ? [2, 2, 0, 0] : [4, 4, 0, 0]}
                    maxBarSize={28}
                    isAnimationActive={false}
                  />
                ))}
              </BarChart>
            )}
          </ResponsiveContainer>
        </div>
      ) : null}
    </section>
  );
}
