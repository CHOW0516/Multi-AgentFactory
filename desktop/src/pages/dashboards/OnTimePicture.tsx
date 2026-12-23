import { useQuery } from "@tanstack/react-query";
import {
  CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps,
} from "recharts";
import type { ChartOut } from "../../api/types";
import { fetchOrNull } from "../../components/api-helpers";
import { formatDate, formatNumber } from "../../components/format";
import { QueryState } from "../../components/QueryState";
import { useText } from "../../i18n/locale";
import { Icon } from "../../shell/icons";
import "./on-time.css";

const WEEKS_SHOWN = 13;
/** Percent of orders to deliver on time. The server sends no target. */
export const ON_TIME_TARGET = 95;
const axisStyle = { fontSize: 11, fill: "var(--color-text-muted)" };

/** Lowest value on the scale: the ten below everything drawn, so small changes stay visible. */
export function scaleStart(values: number[]): number {
  return Math.max(0, Math.ceil(Math.min(...values) / 10) * 10 - 10);
}

function weekLabel(week: string): string {
  return /^\d{4}-\d\d-\d\d$/.test(week) ? formatDate(week).replace(/^\d{4}年| \d{4}$/, "") : week;
}

function WeekReadout({ active, payload, label }: Partial<TooltipContentProps<number, string>>) {
  if (!active || !payload?.length) return null;
  return <div className="chart-tooltip"><strong>{formatNumber(payload[0].value as number, 1)}%</strong> {label}</div>;
}

export function OnTimePicture({ range, target = ON_TIME_TARGET }: { range: { from: string; to: string }; target?: number | null }) {
  const t = useText();
  const query = useQuery({
    queryKey: ["dashboard", "chart", "on_time_delivery", range.from, range.to],
    queryFn: () => fetchOrNull<ChartOut>(`/dashboard/charts/on_time_delivery?from=${range.from}&to=${range.to}`),
  });
  return (
    <section className="card on-time-picture" aria-labelledby="on-time-heading">
      <h2 id="on-time-heading">{t("Delivered on time")}</h2>
      <QueryState query={query}>
        {(chart) => {
          const weeks = (chart?.series[0]?.points ?? []).slice(-WEEKS_SHOWN)
            .map(([week, percent]) => ({ week: weekLabel(week), percent }));
          const latest = weeks.at(-1);
          if (!latest) return <p className="empty-state">{t("No deliveries in this period.")}</p>;
          const before = weeks.at(-2);
          // Compared as shown, so the change always matches the two rounded figures.
          const change = before ? Math.round(latest.percent) - Math.round(before.percent) : 0;
          const start = scaleStart([...weeks.map((week) => week.percent), target ?? 100]);
          return <>
            <p>{t("Latest week: {week}", { week: latest.week })}</p>
            <div className="on-time-now">
              <strong>{Math.round(latest.percent)}%</strong>
              {before ? (
                <span className={`kpi-trend ${change > 0 ? "up" : change < 0 ? "down" : ""}`}>
                  {change ? <Icon name={change > 0 ? "chevron-up" : "chevron-down"} size={13} /> : null}
                  {t(change > 0 ? "Up {points} pt from {week}" : change < 0 ? "Down {points} pt from {week}" : "Same as {week}",
                    { points: Math.abs(change), week: before.week })}
                </span>
              ) : null}
            </div>
            <div className="on-time-chart">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={weeks} margin={{ top: 8, right: 4, bottom: 0, left: 0 }}
                  aria-label={weeks.map(({ week, percent }) => `${week}: ${Math.round(percent)}%`).join(", ")}>
                  <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
                  <XAxis dataKey="week" tick={axisStyle} tickLine={false} axisLine={false} tickMargin={8} minTickGap={12} padding={{ left: 20, right: 24 }} />
                  <YAxis domain={[start, 100]} tickCount={3} tickFormatter={(value) => `${value}%`} tick={axisStyle} tickLine={false} axisLine={false} width={40} />
                  <Tooltip content={<WeekReadout />} cursor={{ stroke: "var(--color-border-strong)", strokeWidth: 1 }} isAnimationActive={false} />
                  {target !== null ? <ReferenceLine y={target} stroke="var(--color-text-muted)" strokeDasharray="4 4" strokeWidth={1} /> : null}
                  <Line type="linear" dataKey="percent" stroke="var(--chart-series-1)" strokeWidth={2} isAnimationActive={false}
                    dot={({ cx, cy, index }) => (
                      <circle key={index} cx={cx} cy={cy} r={index === weeks.length - 1 ? 5 : 2.5} fill="var(--chart-series-1)"
                        stroke="var(--color-surface)" strokeWidth={index === weeks.length - 1 ? 2 : 0} />
                    )}
                    activeDot={{ r: 5, stroke: "var(--color-surface)", strokeWidth: 2 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
            <div className="on-time-key">
              {target !== null ? <span><i />{t("Target {percent}%", { percent: target })}</span> : null}
              {start > 0 ? <span>{t("Scale starts at {percent}%", { percent: start })}</span> : null}
            </div>
          </>;
        }}
      </QueryState>
    </section>
  );
}
