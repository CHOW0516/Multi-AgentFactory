import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { PlcAdminMachine, PlcAdminOut, PlcProbeOut } from "../../api/types";
import { DataTable, type Column } from "../../components/DataTable";
import { Select } from "../../components/Select";
import { MachineStatusBadge } from "../../components/StatusBadge";
import { formatDateTime } from "../../figures/figure-ui";
import { useText } from "../../i18n/locale";
import { floorKey } from "../factory-floor/model";

const SOURCES: Array<{ value: "plc" | "simulator" | "manual"; label: string }> = [
  { value: "plc", label: "PLC" },
  { value: "simulator", label: "Simulator" },
  { value: "manual", label: "Manual" },
];

function TelemetryBadge({ machine }: { machine: PlcAdminMachine }) {
  const t = useText();
  if (machine.data_source !== "plc") return <span className="muted small">—</span>;
  const state = machine.telemetry.state;
  const label =
    state === "live" ? t("Live")
      : state === "stale" ? t("Stale")
      : state === "disconnected" ? t("Offline")
      : t("Waiting");
  const pillStyle =
    state === "live" ? { color: "#059669", background: "rgba(16, 185, 129, .14)", borderColor: "rgba(16, 185, 129, .35)" }
      : state === "stale" ? { color: "#b45309", background: "rgba(245, 158, 11, .16)", borderColor: "rgba(245, 158, 11, .45)" }
      : state === "disconnected" ? { color: "#dc2626", background: "rgba(239, 68, 68, .16)", borderColor: "rgba(239, 68, 68, .45)" }
      : { color: "var(--color-text-muted)", background: "var(--color-surface-muted)", borderColor: "var(--color-border)" };
  return (
    <div>
      <span
        data-testid={`plc-state-${machine.code}`}
        style={{
          display: "inline-block", fontSize: 11, fontWeight: 700, padding: "2px 7px",
          borderRadius: 999, border: "1px solid transparent", ...pillStyle,
        }}
      >
        {label}
      </span>
      {machine.telemetry.last_error ? (
        <div className="small error-text">{machine.telemetry.last_error}</div>
      ) : machine.telemetry.heartbeat_value !== null ? (
        <div className="small muted">HB #{machine.telemetry.heartbeat_value}</div>
      ) : null}
    </div>
  );
}

export function PlcTab() {
  const t = useText();
  const client = useQueryClient();
  const plcQuery = useQuery({
    queryKey: ["admin", "plc"],
    queryFn: () => apiFetch<PlcAdminOut>("/admin/plc"),
    refetchInterval: 10_000,
  });
  const invalidateAll = () => {
    void client.invalidateQueries({ queryKey: ["admin", "plc"] });
    void client.invalidateQueries({ queryKey: ["machines"] });
    void client.invalidateQueries({ queryKey: floorKey });
    void client.invalidateQueries({ queryKey: ["guide", "problems"] });
  };
  const probe = useMutation({
    mutationFn: () => apiFetch<PlcProbeOut>("/admin/plc/probe", { method: "POST" }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ["admin", "plc"] }),
  });
  const setSource = useMutation({
    mutationFn: ({ id, data_source }: { id: string; data_source: "plc" | "simulator" | "manual" }) =>
      apiFetch(`/admin/plc/machines/${id}/source`, { method: "PATCH", body: { data_source } }),
    onSuccess: invalidateAll,
  });
  const bulkSource = useMutation({
    mutationFn: (data_source: "plc" | "simulator") =>
      apiFetch<{ updated: number; data_source: string; machine_codes: string[] }>("/admin/plc/bulk-source", {
        method: "POST",
        body: { data_source },
      }),
    onSuccess: invalidateAll,
  });

  const data = plcQuery.data;
  const columns: Column<PlcAdminMachine>[] = [
    {
      key: "code", header: "Machine", sortValue: (m) => m.code,
      render: (m) => <><strong>{m.code}</strong><div className="small muted">{m.name}</div></>,
    },
    {
      key: "channel", header: "Channel", sortValue: (m) => m.channel ?? 99,
      render: (m) => m.channel !== null ? <code>Ch {m.channel}</code> : <span className="muted">—</span>,
    },
    { key: "telemetry", header: "Telemetry", render: (m) => <TelemetryBadge machine={m} /> },
    {
      key: "power", header: "Power",
      render: (m) => m.latest_power_kw !== null ? <span>{m.latest_power_kw.toFixed(2)} kW</span> : <span className="muted">—</span>,
    },
    {
      key: "status", header: "Status",
      render: (m) => (
        <div>
          <MachineStatusBadge status={m.status} />
          {m.open_breakdown?.note ? <div className="small muted">{m.open_breakdown.note}</div> : null}
        </div>
      ),
    },
    {
      key: "source", header: "Telemetry source",
      render: (m) => (
        <Select
          aria-label={t("Telemetry source for {machine}", { machine: m.code })}
          className="inline-input"
          value={m.data_source}
          disabled={setSource.isPending || bulkSource.isPending}
          onChange={(event) => setSource.mutate({ id: m.id, data_source: event.target.value as "plc" | "simulator" | "manual" })}
        >
          {SOURCES.map((option) => <option key={option.value} value={option.value}>{t(option.label)}</option>)}
        </Select>
      ),
    },
    {
      key: "floor", header: "",
      render: (m) => <Link className="button button-small" to={`/?machine=${encodeURIComponent(m.code)}`}>{t("Floor")}</Link>,
    },
  ];

  return (
    <div className="stack" data-testid="plc-settings-tab">
      <div className="card compact stack">
        <div className="page-actions" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
          <div>
            <h2 className="section-title" style={{ marginBottom: 4 }}>{t("OpenPLC Modbus TCP connection")}</h2>
            {data ? (
              <p className="small muted" style={{ margin: 0 }}>
                <code>{data.config.host}:{data.config.port}</code> · Unit {data.config.unit_id} · Poll {data.config.poll_seconds}s · Stale &gt; {data.config.heartbeat_seconds}s
                {data.config.mapping_loaded
                  ? ` · ${t("Mapping loaded")}`
                  : ` · ${t("Mapping file not mounted in API")} (${data.config.mapping_file})`}
              </p>
            ) : null}
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="button button-primary"
              data-guide="plc-probe"
              data-testid="plc-probe-btn"
              disabled={probe.isPending}
              onClick={() => probe.mutate()}
            >
              {probe.isPending ? t("Probing OpenPLC…") : t("Test connection (Probe)")}
            </button>
          </div>
        </div>

        {data ? (
          <div className="grid-3" style={{ gap: 10 }}>
            <div className="card compact" style={{ margin: 0 }}>
              <div className="small muted">{t("PLC feeds")}</div>
              <div>
                <strong>{data.summary.live}</strong> {t("live")} · <strong>{data.summary.stale}</strong> {t("stale")} · <strong>{data.summary.disconnected}</strong> {t("offline")}
              </div>
              <div className="small muted">
                {data.summary.plc_machines} PLC / {data.summary.simulator_machines} {t("simulator")} / {data.summary.manual_machines} {t("manual")}
              </div>
            </div>
            <div className="card compact" style={{ margin: 0 }}>
              <div className="small muted">{t("PLC adapter")}</div>
              <div><strong>{data.adapter.events_today}</strong> {t("events today")}</div>
              <div className="small muted">
                {data.adapter.last_seen ? `${t("Last seen")} ${formatDateTime(data.adapter.last_seen)}` : t("No PLC messages yet")}
              </div>
            </div>
            <div className="card compact" style={{ margin: 0 }}>
              <div className="small muted">{t("Adapter outbox")}</div>
              <div>
                <strong>{data.adapter.pending_outbox}</strong> {t("pending")} · <strong>{data.adapter.rejected_outbox}</strong> {t("rejected")}
              </div>
              <div className="small muted">{t("Read-only FC03 (%QW0–%QW63)")}</div>
            </div>
          </div>
        ) : null}

        {probe.isError ? <p className="error-text" role="alert">{t("Probe failed:")} {probe.error.message}</p> : null}
        {probe.data ? (
          <div className="stack" data-testid="plc-probe-result">
            <p className={probe.data.ok ? "small" : "error-text"} role="status" style={{ margin: 0 }}>
              <strong>{probe.data.ok ? t("OpenPLC probe succeeded") : t("OpenPLC probe reported issues")}</strong>
              {" — "}
              <code>{probe.data.host}:{probe.data.port}</code>
              {probe.data.error ? ` (${probe.data.error})` : ""}
            </p>
            {probe.data.channels.length > 0 ? (
              <div style={{ overflowX: "auto" }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>{t("Ch")}</th>
                      <th>{t("Machine")}</th>
                      <th>{t("Proto")}</th>
                      <th>{t("Status")}</th>
                      <th>{t("Fault")}</th>
                      <th>{t("Power")}</th>
                      <th>{t("Heartbeat")}</th>
                      <th>{t("Count")}</th>
                      <th>{t("Check")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {probe.data.channels.map((ch) => (
                      <tr key={ch.channel}>
                        <td><code>{ch.channel}</code></td>
                        <td>{ch.machine_code ?? "—"}</td>
                        <td>{ch.protocol_version ? `v${ch.protocol_version}` : "—"}</td>
                        <td>{ch.status ?? "—"}</td>
                        <td>{ch.fault_code ? `#${ch.fault_code} ${ch.fault_label ?? ""}` : "—"}</td>
                        <td>{ch.power_kw !== null ? `${ch.power_kw.toFixed(2)} kW` : "—"}</td>
                        <td>{ch.heartbeat !== null ? `${ch.heartbeat}${ch.heartbeat_advanced ? " ↑" : " (stuck)"}` : "—"}</td>
                        <td>{ch.counter !== null ? ch.counter.toLocaleString() : "—"}</td>
                        <td>{ch.ok ? t("OK") : <span className="error-text">{ch.error ?? t("Failed")}</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="page-actions" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <p className="small muted" style={{ margin: 0 }}>
          {t("Switch machines between OpenPLC Modbus telemetry and the built-in simulator. Stale or disconnected PLC feeds never trigger machine breakdowns.")}
        </p>
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="button" disabled={bulkSource.isPending} onClick={() => bulkSource.mutate("plc")}>
            {t("Switch mapped to PLC")}
          </button>
          <button type="button" className="button" disabled={bulkSource.isPending} onClick={() => bulkSource.mutate("simulator")}>
            {t("Switch all to Simulator")}
          </button>
        </div>
      </div>

      {setSource.isError ? <p className="error-text" role="alert">{setSource.error.message}</p> : null}
      {bulkSource.isError ? <p className="error-text" role="alert">{bulkSource.error.message}</p> : null}

      <DataTable
        columns={columns}
        rows={data?.machines}
        rowKey={(m) => m.id}
        isLoading={plcQuery.isPending}
        error={plcQuery.error}
        onRetry={() => void plcQuery.refetch()}
        caption={t("PLC machine telemetry")}
      />
    </div>
  );
}
