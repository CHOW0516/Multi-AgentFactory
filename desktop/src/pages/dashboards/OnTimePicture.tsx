import { useQuery } from "@tanstack/react-query";
import type { ChartOut } from "../../api/types";
import { fetchOrNull } from "../../components/api-helpers";
import { formatDate } from "../../components/format";
import { QueryState } from "../../components/QueryState";
import { useText } from "../../i18n/locale";
import { SolidPicture } from "../../solid/SolidPicture";

const WEEKS_SHOWN = 7;

export function OnTimePicture({ range }: { range: { from: string; to: string } }) {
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
            .map(([week, percent]): [string, number] => [/^\d{4}-\d\d-\d\d$/.test(week) ? formatDate(week).replace(/ \d{4}$/, "") : week, percent]);
          if (!weeks.length) return <p className="empty-state">{t("No deliveries in this period.")}</p>;
          return <>
            <p>{t("By week. Blue is the latest week.")}</p>
            <SolidPicture label={weeks.map(([week, percent]) => `${week}: ${Math.round(percent)}%`).join(", ")} contents={JSON.stringify(weeks)}
              build={() => import("../../solid/percent-bars").then(({ percentBars }) => percentBars(weeks))} />
          </>;
        }}
      </QueryState>
    </section>
  );
}
