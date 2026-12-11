import { Select } from "../../components/Select";
import { useCan } from "../../components/roles";
import { useChatPanel } from "../../components/chat-store";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { apiFetch } from "../../api/client";
import type { FloorMachine, FloorOut, JobRef, MachineOverview, MachineStatus } from "../../api/types";
import { formatDateTime, percent, QueryNotice } from "../../figures/figure-ui";
import { Inspector } from "../../components/Inspector";
import { CompactList } from "../../components/CompactList";
import { floorKey, overviewKey, statusNames, withMachineStatus } from "./model";
import { useText } from "../../i18n/locale";

function Job({ job }: { job: JobRef }) {
  const t = useText();
  return <><strong>{job.order_number}</strong> · {job.quantity} {t("parts")}
    <small>{formatDateTime(job.start_at)} – {formatDateTime(job.end_at)}</small></>;
}

export function MachineDrawer({ machine, onClose, onLocate }: { machine: FloorMachine; onClose: () => void; onLocate: () => void }) {
  const t = useText();
  const client = useQueryClient();
  const canOperate = useCan("machines.report");
  const requestPrompt = useChatPanel((state) => state.requestPrompt);
  const path = `/machines/${encodeURIComponent(machine.id)}`;
  const details = useQuery({
    queryKey: overviewKey(machine.id), queryFn: ({ signal }) => apiFetch<MachineOverview>(`${path}/overview`, { signal }),
  });
  const [action, setAction] = useState<"status" | "breakdown" | null>(null);
  const [status, setStatus] = useState(machine.status);
  const [note, setNote] = useState("");
  const [hours, setHours] = useState("");
  const [saved, setSaved] = useState(false);
  const statusId = useId();
  const update = useMutation({
    mutationFn: (command: { action: "status" | "breakdown"; status: MachineStatus; note: string; hours: string }) =>
      apiFetch(`${path}/${command.action}`, { method: "POST", body: command.action === "status" ? { status: command.status } :
        { note: command.note.trim() || null, expected_hours: command.hours === "" ? null : Number(command.hours) } }),
    onSuccess: (_, command) => {
      const nextStatus = command.action === "status" ? command.status : "down";
      client.setQueryData<FloorOut>(floorKey, (previous) => withMachineStatus(previous, machine.id, nextStatus));
      client.setQueryData<MachineOverview>(overviewKey(machine.id), (previous) =>
        previous && { ...previous, machine: { ...previous.machine, status: nextStatus } });
      void client.invalidateQueries({ queryKey: floorKey });
      void client.invalidateQueries({ queryKey: overviewKey(machine.id) });
      setAction(null);
      setSaved(true);
    },
  });
  const current = details.data;
  const currentStatus = current?.machine.status ?? machine.status;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (action && !update.isPending) update.mutate({ action, status, note, hours });
  }

  return <Inspector title={machine.name} code={machine.code} icon="factory" onLocate={onLocate} onClose={onClose} testId="machine-drawer">
    <div className="floor-inspector-state">
      <span className="floor-status" data-status={currentStatus}><i />{statusNames[currentStatus]}</span>
      {machine.telemetry?.source === "plc" && machine.telemetry.state !== "none" && (
        <span className="floor-plc-pill" data-plc-state={machine.telemetry.state} data-testid="drawer-plc-badge">
          {machine.telemetry.state === "live" ? t("PLC Live") : machine.telemetry.state === "stale" ? t("PLC Stale") : t("PLC Offline")}
        </span>
      )}
      <span>{machine.current_order_number ?? "No active order"}</span>
    </div>
    {machine.telemetry?.source === "plc" && (machine.telemetry.state === "stale" || machine.telemetry.state === "disconnected") && (
      <p className="p5-notice" role="status" data-testid="telemetry-notice" data-guide="telemetry-notice">
        {t(machine.telemetry.state === "stale"
          ? "PLC data is stale: the status above may be out of date."
          : "PLC connection lost: the status above is the last known value, not a breakdown.")}
        {machine.telemetry.last_ok_at && <small> {t("Last reading {time}", { time: formatDateTime(machine.telemetry.last_ok_at) })}</small>}
      </p>
    )}
    <QueryNotice pending={details.isPending} error={details.isError} retry={() => void details.refetch()} />
    {current && <>
      <dl className="floor-inspector-metrics">
        <div><dt>{t("Utilisation today")}</dt><dd>{percent(current.utilisation_today)}</dd>
          <progress max={1} value={current.utilisation_today} aria-label={t("Machine utilisation")} /></div>
        <div><dt>{t("Parts recorded")}</dt><dd>{machine.part_count.toLocaleString()}</dd></div>
      </dl>
      {current.performance && current.performance.sample_count > 0 && (
        <section className="card compact stack" data-testid="machine-plc-performance" aria-label={t("PLC speed and human-error profile")}>
          <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
            <h3 style={{ margin: 0 }}>{t("PLC speed & setup profile")}</h3>
            {current.performance.drift_alert && <span className="badge badge-warn">{t("Drift alert")}</span>}
          </div>
          <dl className="floor-inspector-metrics">
            <div>
              <dt>{t("Effective cycle speed")}</dt>
              <dd>{current.performance.speed_ratio.toFixed(2)}×</dd>
            </div>
            <div>
              <dt>{t("Avg setup overrun")}</dt>
              <dd>+{current.performance.setup_overrun_minutes.toFixed(0)} min <small className="muted">(P80 +{current.performance.setup_p80_minutes.toFixed(0)}m)</small></dd>
            </div>
            <div>
              <dt>{t("Micro-stop rate")}</dt>
              <dd>{(current.performance.micro_stop_rate * 100).toFixed(1)}%</dd>
            </div>
            <div>
              <dt>{t("Learned from")}</dt>
              <dd>{t("{count} jobs", { count: current.performance.sample_count })}</dd>
            </div>
          </dl>
          {current.performance.summary && <p className="small muted" style={{ margin: 0 }}>{current.performance.summary}</p>}
          {current.performance.drift_alert && (
            <button
              type="button"
              className="button button-small"
              onClick={() => requestPrompt(t("Check PLC speed drift on {code} and prepare a routing calibration if needed.", { code: machine.code }))}
            >
              {t("Ask Ping to calibrate routing")}
            </button>
          )}
        </section>
      )}
      <section><h3>{t("Current job")}</h3><p className="floor-current-job">{current.current_job ? <Job job={current.current_job} /> : t("No current job")}</p></section>
      <section><h3>{t("Next jobs")}</h3><CompactList items={current.next_jobs} label={t("jobs")} empty="No jobs scheduled."
        itemKey={(job) => `${job.order_id}-${job.start_at}`} render={(job) => <Job job={job} />} /></section>
      <section><h3>{t("Recent events")}</h3><CompactList items={current.recent_events} label={t("events")} empty="No recent events."
        itemKey={(entry) => entry.id} render={(entry) => <><strong>{entry.event_type.replaceAll("_", " ")}</strong> · {entry.value}<small>{formatDateTime(entry.happened_at)}</small></>} /></section>
      <details className="inspector-more inspector-section"><summary>{t("Maintenance history")} <span>{current.maintenance_history.length}</span></summary>
        <CompactList items={current.maintenance_history} label={t("records")} empty="No maintenance recorded."
          itemKey={(entry) => `${entry.start_at}-${entry.maintenance_type}`} render={(entry) => <><strong>{entry.maintenance_type}</strong>{entry.note ? ` · ${entry.note}` : ""}<small>{formatDateTime(entry.start_at)}{entry.end_at ? ` – ${formatDateTime(entry.end_at)}` : " · Ongoing"}</small></>} />
      </details>
    </>}
    {canOperate && <section>
      <div className="p5-actions">
        <button className="button" disabled={update.isPending} onClick={() => { setStatus(currentStatus); setAction("status"); update.reset(); setSaved(false); }}>{t("Set status")}</button>
        <button className="button" disabled={update.isPending} onClick={() => { setNote(""); setHours(""); setAction("breakdown"); update.reset(); setSaved(false); }}>{t("Log breakdown")}</button>
      </div>
      {saved && <p className="p5-notice" role="status">{t("Machine updated.")}</p>}
      {action && <form className="p5-edit" onSubmit={submit}>
        {action === "status" ? <div className="p5-replay-field"><label htmlFor={statusId}>{t("Status")}</label>
          <Select id={statusId} value={status} onChange={(event) => setStatus(event.target.value as MachineStatus)}>
            {Object.entries(statusNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Select></div> : <>
          <label>{t("Breakdown note")}<textarea value={note} onChange={(event) => setNote(event.target.value)} rows={3} /></label>
          <label>{t("Estimated downtime (hours)")}<input type="number" min="0.25" step="0.25" value={hours} onChange={(event) => setHours(event.target.value)} /></label>
        </>}
        {update.isError && <p className="error-text" role="alert">{update.error.message}</p>}
        <button className="button button-primary" disabled={update.isPending} type="submit">{update.isPending ? t("Saving…") : t("Save")}</button>
      </form>}
    </section>}
  </Inspector>;
}
