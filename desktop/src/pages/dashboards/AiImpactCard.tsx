import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../../api/client";
import type { AiImpactOut } from "../../api/types";
import { useCanSeePrices } from "../../components/roles";
import { useText } from "../../i18n/locale";
import { Icon } from "../../shell/icons";

const TRACK_RECORD = [
  ["finish_dates", "Orders finished by the planned date"],
  ["plans_followed", "Recommended plans that people approved"],
  ["po_fields", "PO fields nobody had to correct"],
] as const;

export function AiImpactCard() {
  const t = useText();
  const canSeePrices = useCanSeePrices();
  const impact = useQuery({
    queryKey: ["dashboard", "ai-impact"],
    queryFn: () => apiFetch<AiImpactOut>("/dashboard/ai-impact"),
    refetchInterval: 60_000,
    retry: false,
  });

  if (impact.isError || !impact.data) return null;
  const data = impact.data;

  return (
    <section className="dashboard-section" aria-labelledby="ai-impact-heading" data-testid="ai-impact-card">
      <header className="dashboard-section-heading">
        <span className="section-symbol"><Icon name="agents" size={18} /></span>
        <div>
          <h2 id="ai-impact-heading">{t("AI reliability & adaptive scheduling")}</h2>
          <p>{t("Live PLC learning, autonomous auto-ripple shifts, verified huddles, and Ping efficiency.")}</p>
        </div>
      </header>
      {data.track_record ? (
        <div className="grid-tiles" style={{ marginBottom: "var(--space-4)" }} data-testid="agent-track-record">
          {TRACK_RECORD.map(([key, label]) => {
            const [right, total] = data.track_record![key];
            return (
              <article key={key} className="card compact kpi-tile">
                <span className="kpi-label">{t(label)}</span>
                <div className="kpi-value">{total ? `${Math.round((right / total) * 100)}%` : "—"}</div>
                <small className="kpi-sub">{total
                  ? t("{right} of {total} in 90 days", { right, total }) : t("No results yet")}</small>
              </article>
            );
          })}
        </div>
      ) : null}
      <div className="grid-tiles">
        <article className="card compact kpi-tile">
          <span className="kpi-label">{t("Auto-rippled shifts")}</span>
          <div className="kpi-value">{data.auto_rippled_shifts}</div>
          <small className="kpi-sub">{t("Absorbed without manager interruption")}</small>
        </article>
        <article className="card compact kpi-tile" data-tone={data.plc_drift_alerts > 0 ? "warn" : "ok"}>
          <span className="kpi-label">{t("PLC speed profiles")}</span>
          <div className="kpi-value">{data.plc_profiles_learned}</div>
          <small className="kpi-sub">
            {data.plc_drift_alerts > 0
              ? t("{count} drift alert(s) active", { count: data.plc_drift_alerts })
              : t("All calibrated within tolerance")}
          </small>
        </article>
        <article className="card compact kpi-tile">
          <span className="kpi-label">{t("Verified huddles")}</span>
          <div className="kpi-value">{data.verified_huddles}</div>
          <small className="kpi-sub">
            {data.huddles_resolved_conflicts > 0
              ? t("{count} conflict(s) resolved in Round 2", { count: data.huddles_resolved_conflicts })
              : t("CP-SAT joint feasibility checked")}
          </small>
        </article>
        <article className="card compact kpi-tile">
          <span className="kpi-label">{t("Ping turns & memory")}</span>
          <div className="kpi-value">{data.chat_turns_total}</div>
          <small className="kpi-sub">
            {t("{memories} cited memories", { memories: data.factory_memories_count })}
            {canSeePrices && data.avg_cost_per_turn_usd !== null
              ? ` · $${data.avg_cost_per_turn_usd.toFixed(3)}/turn`
              : ""}
          </small>
        </article>
      </div>
    </section>
  );
}
