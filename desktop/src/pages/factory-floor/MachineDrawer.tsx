import { Select } from "../../components/Select";
import { useCan } from "../../components/roles";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { FloorMachine, FloorOut, JobRef, MachineOverview, MachineStatus } from "../../api/types";
import { formatDateTime, percent, QueryNotice } from "../../figures/figure-ui";
import { Inspector } from "../../components/Inspector";
import { CompactList } from "../../components/CompactList";
import { errorText } from "../../components/server-text";
import { useChatPanel } from "../../components/chat-store";
import { Icon } from "../../shell/icons";
import { statusColor } from "../../theme/theme-store";
import { floorKey, overviewKey, statusNames, withMachineStatus } from "./model";
import { formatLocale, useLocale, useText } from "../../i18n/locale";
import { nameText } from "../../i18n/names";

/** "14:05" for today, with the date for an earlier day. */
function reportedAt(startAt: string): string {
  const start = new Date(startAt), timeZone = useLocale.getState().timezone;
  const day = (date: Date) => date.toLocaleDateString("en-CA", { timeZone });
  return day(start) === day(new Date())
    ? start.toLocaleTimeString(formatLocale(), { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }) : formatDateTime(startAt);
}

function Job({ job }: { job: JobRef }) {
  const t = useText();
  return (
    <>
      <Link className="ops-row-link mono" to={`/orders/${job.order_id}`}><strong>{job.order_number}</strong></Link>
      {" — "}
      {job.quantity} {t("parts")}
      <small>{formatDateTime(job.start_at)} – {formatDateTime(job.end_at)}</small>
    </>
  );
}

function PowerSparkline({ readings }: { readings: number[] }) {
  if (readings.length < 2) return null;
  const min = Math.min(...readings);
  const max = Math.max(...readings);
  const span = Math.max(0.1, max - min);
  const pts = readings.map((val, idx) => {
    const x = (idx / (readings.length - 1)) * 220;
    const y = 32 - ((val - min) / span) * 26;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  return (
    <svg viewBox="0 0 220 36" className="floor-power-spark" aria-hidden="true">
      <polyline fill="none" stroke="var(--color-agent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" points={pts} />
    </svg>
  );
}

export function MachineDrawer({
  machine,
  machines = [],
  onSelectMachine,
  onClose,
  onLocate,
}: {
  machine: FloorMachine;
  machines?: FloorMachine[];
  onSelectMachine?: (id: string) => void;
  onClose: () => void;
  onLocate: () => void;
}) {
  const t = useText();
  const client = useQueryClient();
  const canOperate = useCan("machines.report");
  const requestPrompt = useChatPanel((state) => state.requestPrompt);
  const path = `/machines/${encodeURIComponent(machine.id)}`;
  const details = useQuery({
    queryKey: overviewKey(machine.id),
    queryFn: ({ signal }) => apiFetch<MachineOverview>(`${path}/overview`, { signal }),
  });
  const [action, setAction] = useState<"status" | "breakdown" | "output" | null>(null);
  const [status, setStatus] = useState(machine.status);
  const [note, setNote] = useState("");
  const [hours, setHours] = useState("");
  const [made, setMade] = useState("");
  const [saved, setSaved] = useState(false);
  const statusId = useId();
  const update = useMutation({
    mutationFn: (command: { action: "status" | "breakdown" | "output"; status: MachineStatus; note: string; hours: string; made: string }) =>
      apiFetch(`${path}/${command.action}`, {
        method: "POST",
        body: command.action === "status"
          ? { status: command.status }
          : command.action === "output"
          ? { count: Number(command.made) }
          : { note: command.note.trim() || null, expected_hours: command.hours === "" ? null : Number(command.hours) },
      }),
    onSuccess: (_, command) => {
      if (command.action !== "output") {
        const nextStatus = command.action === "status" ? command.status : "down";
        client.setQueryData<FloorOut>(floorKey, (previous) => withMachineStatus(previous, machine.id, nextStatus));
        client.setQueryData<MachineOverview>(overviewKey(machine.id), (previous) =>
          previous && { ...previous, machine: { ...previous.machine, status: nextStatus } });
      }
      void client.invalidateQueries({ queryKey: floorKey });
      void client.invalidateQueries({ queryKey: overviewKey(machine.id) });
      setAction(null);
      setSaved(true);
    },
  });

  const current = details.data;
  const currentStatus = current?.machine.status ?? machine.status;

  // Derive real power readings from recorded machine events (no fabricated telemetry).
  const powerReadings = useMemo(() => {
    const events = current?.recent_events ?? [];
    return events
      .filter((entry) => /power/i.test(entry.event_type))
      .map((entry) => Number.parseFloat(entry.value))
      .filter((val) => Number.isFinite(val))
      .reverse();
  }, [current?.recent_events]);
  const latestPower = powerReadings.length > 0 ? powerReadings[powerReadings.length - 1] : null;
  const perf = current?.performance;
  const openBreakdown = current?.maintenance_history.find((entry) => entry.maintenance_type === "breakdown"
    && new Date(entry.start_at).getTime() <= Date.now() && (!entry.end_at || new Date(entry.end_at).getTime() > Date.now()));

  function submit(event: FormEvent) {
    event.preventDefault();
    if (action && !update.isPending) update.mutate({ action, status, note, hours, made });
  }

  return (
    <Inspector title={nameText(machine.name)} code={machine.code} icon="factory" onLocate={onLocate} onClose={onClose} testId="machine-drawer">
      {/* Quick Machine Switcher Strip */}
      {machines.length > 1 && onSelectMachine ? (
        <div className="floor-switcher" role="group" aria-label={t("Switch machine")}>
          {machines.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className="floor-switcher-pill"
              aria-pressed={entry.id === machine.id}
              onClick={() => onSelectMachine(entry.id)}
            >
              <span className="status-dot" style={{ background: statusColor(entry.status) }} aria-hidden="true" />
              <span>{entry.code}</span>
            </button>
          ))}
        </div>
      ) : null}

      <div className="floor-inspector-state">
        <span className="floor-status" data-status={currentStatus}><i />{statusNames[currentStatus]}</span>
        {machine.telemetry?.source === "plc" && machine.telemetry.state !== "none" && (
          <span className="floor-plc-pill" data-plc-state={machine.telemetry.state} data-testid="drawer-plc-badge">
            {machine.telemetry.state === "live" ? t("PLC Live") : machine.telemetry.state === "stale" ? t("PLC Stale") : t("PLC Offline")}
          </span>
        )}
        <span className="mono">{machine.current_order_number ?? t("No active order")}</span>
      </div>

      {/* Elevated Quick Actions */}
      {canOperate && (
        <section className="floor-inspector-quick-ops">
          <div className="p5-actions">
            <button type="button" className="button button-small" disabled={update.isPending}
              onClick={() => { setStatus(currentStatus); setAction(action === "status" ? null : "status"); update.reset(); setSaved(false); }}>
              {t("Set status")}
            </button>
            <button type="button" className="button button-small" data-guide="log-breakdown" disabled={update.isPending}
              onClick={() => { setNote(""); setHours(""); setAction(action === "breakdown" ? null : "breakdown"); update.reset(); setSaved(false); }}>
              {t(openBreakdown ? "Update breakdown" : "Log breakdown")}
            </button>
            {current?.current_job && machine.telemetry?.source !== "plc" ? (
              <button type="button" className="button button-small" disabled={update.isPending}
                onClick={() => { setMade(""); setAction(action === "output" ? null : "output"); update.reset(); setSaved(false); }}>
                {t("Report output")}
              </button>
            ) : null}
          </div>
          {openBreakdown && <p className="p5-notice" role="status">{t("Breakdown already reported at {time}", { time: reportedAt(openBreakdown.start_at) })}</p>}
          {saved && <p className="p5-notice" role="status">{t("Machine updated.")}</p>}
          {action && (
            <form className="p5-edit" data-guide={`field:${action}-form`} onSubmit={submit}>
              {action === "status" ? (
                <div className="p5-replay-field">
                  <label htmlFor={statusId}>{t("Status")}</label>
                  <Select id={statusId} value={status} onChange={(event) => setStatus(event.target.value as MachineStatus)}>
                    {Object.entries(statusNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </Select>
                </div>
              ) : action === "output" ? (
                <label>{t("Total made so far for this job")}<input type="number" min="0" step="1" required value={made} onChange={(event) => setMade(event.target.value)} /></label>
              ) : (
                <>
                  {current?.current_job && machine.telemetry?.source !== "plc" ? (
                    <p className="small muted">{t("Report the output first if some pieces are finished. The new plan then makes only the rest.")}</p>
                  ) : null}
                  <label>{t("Breakdown note")}<textarea value={note} onChange={(event) => setNote(event.target.value)} rows={3} /></label>
                  <label>{t("Estimated downtime (hours)")}<input type="number" min="0.25" step="0.25" value={hours} onChange={(event) => setHours(event.target.value)} /></label>
                </>
              )}
              {update.isError && <p className="error-text" role="alert">{errorText(update.error)}</p>}
              <button className="button button-primary button-small" disabled={update.isPending} type="submit">
                {update.isPending ? t("Saving…") : t("Save")}
              </button>
            </form>
          )}
        </section>
      )}

      {machine.telemetry?.source === "plc" && (machine.telemetry.state === "stale" || machine.telemetry.state === "disconnected") && (
        <p className="p5-notice floor-telemetry-alert" role="status" data-testid="telemetry-notice" data-guide="telemetry-notice">
          {t(machine.telemetry.state === "stale"
            ? "PLC data is stale: the status above may be out of date."
            : "PLC connection lost: the status above is the last known value, not a breakdown.")}
          {machine.telemetry.last_ok_at && <small> {t("Last reading {time}", { time: formatDateTime(machine.telemetry.last_ok_at) })}</small>}
        </p>
      )}

      <QueryNotice pending={details.isPending} error={details.isError} retry={() => void details.refetch()} />

      {current && (
        <>
          <dl className="floor-inspector-metrics">
            <div>
              <dt>{t("Utilisation today")}</dt>
              <dd>{percent(current.utilisation_today / 100)}</dd>
              <progress max={100} value={current.utilisation_today} aria-label={t("Machine utilisation")} />
            </div>
            <div>
              <dt>{t("Parts recorded")}</dt>
              <dd>{machine.part_count.toLocaleString()}</dd>
            </div>
          </dl>

          {latestPower !== null && (
            <div className="floor-power-card">
              <div className="floor-power-head">
                <span className="inline-icon"><Icon name="bolt" size={14} />{t("Live power draw")}</span>
                <strong className="mono">{latestPower.toFixed(2)} kW</strong>
              </div>
              <PowerSparkline readings={powerReadings} />
            </div>
          )}

          {perf && perf.sample_count > 0 && (
            <section className="floor-perf-card" data-testid="machine-plc-performance" aria-label={t("PLC performance profile")}>
              <div className="floor-power-head">
                <span className="inline-icon"><Icon name="agents" size={14} />{t("PLC speed & setup profile")}</span>
                {perf.drift_alert ? <span className="badge badge-warn">{t("Drift alert")}</span> : <span className="badge badge-ok">{t("On spec")}</span>}
              </div>
              <dl className="floor-inspector-metrics" style={{ margin: "6px 0 4px" }}>
                <div>
                  <dt>{t("Observed speed")}</dt>
                  <dd className="mono">{`${perf.speed_ratio.toFixed(2)}×`}</dd>
                </div>
                <div>
                  <dt>{t("Setup overrun")}</dt>
                  <dd className="mono">{`${perf.setup_overrun_minutes >= 0 ? "+" : ""}${perf.setup_overrun_minutes.toFixed(1)}m`}</dd>
                </div>
              </dl>
              {perf.summary ? <small style={{ marginBottom: 6 }}>{perf.summary}</small> : null}
              {perf.drift_alert ? (
                <button
                  type="button"
                  className="button button-small"
                  onClick={() => requestPrompt(t("Calibrate routing cycle and setup time for {machine} based on its learned PLC profile.", { machine: machine.code }))}
                >
                  {t("Ask Ping to calibrate routing")}
                </button>
              ) : null}
            </section>
          )}

          <section>
            <h3>{t("Current job")}</h3>
            <p className="floor-current-job">{current.current_job ? <Job job={current.current_job} /> : t("No current job")}</p>
          </section>
          <section>
            <h3>{t("Next jobs")}</h3>
            <CompactList items={current.next_jobs} label={t("jobs")} empty={t("No jobs scheduled.")}
              itemKey={(job) => `${job.order_id}-${job.start_at}`} render={(job) => <Job job={job} />} />
          </section>
          <section>
            <h3>{t("Recent events")}</h3>
            <CompactList items={current.recent_events} label={t("events")} empty={t("No recent events.")}
              itemKey={(entry) => entry.id} render={(entry) => <><strong>{entry.event_type.replaceAll("_", " ")}</strong> · {entry.value}<small>{formatDateTime(entry.happened_at)}</small></>} />
          </section>
          <details className="inspector-more inspector-section">
            <summary>{t("Maintenance history")} <span>{current.maintenance_history.length}</span></summary>
            <CompactList items={current.maintenance_history} label={t("records")} empty={t("No maintenance recorded.")}
              itemKey={(entry) => `${entry.start_at}-${entry.maintenance_type}`} render={(entry) => <><strong>{entry.maintenance_type}</strong>{entry.note ? ` · ${entry.note}` : ""}<small>{formatDateTime(entry.start_at)}{entry.end_at ? ` – ${formatDateTime(entry.end_at)}` : " · Ongoing"}</small></>} />
          </details>
        </>
      )}
    </Inspector>
  );
}
