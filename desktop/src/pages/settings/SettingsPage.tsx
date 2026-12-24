import { Select } from "../../components/Select";
import { useCan } from "../../components/roles";
import { DatePicker } from "../../components/DatePicker";
import { TimePicker } from "../../components/TimePicker";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { apiFetch } from "../../api/client";
import type { AssignableRole, HolidayOut, MachineOut, SettingsOut, ShiftOut, UserOut } from "../../api/types";
import { Avatar } from "../../components/Avatar";
import { ConfirmDialog, Dialog } from "../../components/Dialog";
import { DataTable, type Column } from "../../components/DataTable";
import { formatDate, nameLabel } from "../../components/format";
import { PageHeader } from "../../components/PageHeader";
import { QueryState } from "../../components/QueryState";
import { errorText } from "../../components/server-text";
import { MachineStatusBadge } from "../../components/StatusBadge";
import { Link, useSearchParams } from "react-router-dom";
import { Icon } from "../../shell/icons";
import { useAuthStore } from "../../shell/auth-store";
import { useText } from "../../i18n/locale";
import { PreferencesTab, TeamApprovalsTab } from "./AccountSettings";
import { CompanyTab } from "./CompanyTab";
import { FactoryLocationTab } from "./FactoryLocation";
import { PermissionsTab } from "./PermissionsTab";
import { MailboxTab } from "./MailboxTab";
import { MemoriesTab } from "./MemoriesTab";
import { RowActions } from "./RowActions";
import { PlcTab } from "./PlcTab";
import { nameText } from "../../i18n/names";

type Tab = "company" | "preferences" | "approvals" | "factory" | "users" | "permissions" | "machines" | "plc" | "calendar" | "location" | "thresholds" | "energy" | "demo" | "mailbox" | "memories";
const ALL_TABS = new Set<Tab>(["company", "preferences", "approvals", "factory", "users", "permissions", "machines", "plc", "calendar", "location", "thresholds", "energy", "demo", "mailbox", "memories"]);
const TAB_ICONS: Record<Tab, string> = {
  company: "quotations", preferences: "settings", approvals: "approvals", factory: "factory", machines: "factory", plc: "line", calendar: "schedule", location: "home",
  energy: "bolt", users: "agents", permissions: "quality", thresholds: "filter", mailbox: "mail", demo: "play", memories: "history",
};
const ROLES: AssignableRole[] = ["manager", "sales", "planner", "store", "admin"];
// The server counts weekdays from 0 = Monday.
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function useSave(path: string, method: "POST" | "PATCH", invalidate: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: unknown) => apiFetch(path, { method, body }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: [invalidate] }),
  });
}

export function SettingsPage() {
  const role = useAuthStore((state) => state.user?.role);
  const canDecide = useCan("approvals.decide");
  const [searchParams] = useSearchParams();
  const requestedTab = searchParams.get("tab") as Tab | null;
  const [tab, setTab] = useState<Tab>(() => {
    if (requestedTab && ALL_TABS.has(requestedTab) && (role === "admin" || requestedTab === "preferences" || requestedTab === "approvals")) {
      return requestedTab;
    }
    return role === "admin" ? "users" : "preferences";
  });
  useEffect(() => {
    if (requestedTab && ALL_TABS.has(requestedTab) && (role === "admin" || requestedTab === "preferences" || requestedTab === "approvals")) {
      setTab(requestedTab);
    }
  }, [requestedTab, role]);
  const t = useText();
  const settingsQuery = useQuery({ queryKey: ["settings"], queryFn: () => apiFetch<SettingsOut>("/settings"), enabled: role === "admin" });
  const floorTabs: [Tab, string][] = [["machines", "Machines"], ["plc", "PLC"], ["calendar", "Shifts and holidays"], ["location", "Factory location"], ["energy", "Energy"]];
  const governanceTabs: [Tab, string][] = [["company", "Company details"], ["users", "Users"], ["permissions", "Permissions"], ["thresholds", "Business rules"], ["mailbox", "Mailbox"], ["memories", "What Ping remembers"]];
  if (settingsQuery.data?.app_mode === "demo") governanceTabs.push(["demo", "Demo"]);
  const factoryTabs = [...floorTabs, ...governanceTabs];
  const factory = role === "admin" && factoryTabs.some(([key]) => key === tab);

  return (
    <div>
      <PageHeader title={t("Settings")} subtitle={t("People, machines, working time and the rules the agents follow.")} />
      <div className="settings-shell">
        <nav className="settings-rail" role="tablist" aria-label={t("Settings sections")} aria-orientation="vertical">
          <div className="settings-rail-group">
            <span className="settings-rail-heading">{t("Account")}</span>
            <button type="button" role="tab" className="tab" aria-selected={tab === "preferences"} onClick={() => setTab("preferences")}><Icon name="settings" size={16} />{t("My preferences")}</button>
            {canDecide && <button type="button" role="tab" className="tab" aria-selected={tab === "approvals"} onClick={() => setTab("approvals")}><Icon name="approvals" size={16} />{t("Team approvals")}</button>}
          </div>
          {role === "admin" && (
            <>
              <div className="settings-rail-group">
                <span className="settings-rail-heading">{t("Shop floor & hardware")}</span>
                {floorTabs.map(([key, label]) => (
                  <button key={key} type="button" role="tab" className="tab" aria-selected={tab === key} onClick={() => setTab(key)}><Icon name={TAB_ICONS[key]} size={16} />{t(label)}</button>
                ))}
              </div>
              <div className="settings-rail-group">
                <span className="settings-rail-heading">{t("Governance & integrations")}</span>
                {governanceTabs.map(([key, label]) => (
                  <button key={key} type="button" role="tab" className="tab" aria-selected={tab === key} onClick={() => setTab(key)}><Icon name={TAB_ICONS[key]} size={16} />{t(label)}</button>
                ))}
              </div>
            </>
          )}
        </nav>
        <div className="settings-main">
          {tab === "preferences" && <PreferencesTab />}
          {canDecide && tab === "approvals" && <TeamApprovalsTab />}
          {factory && (
            <>
              {tab === "company" && <CompanyTab />}
              {tab === "users" && <UsersTab />}
              {tab === "permissions" && <PermissionsTab />}
              {tab === "mailbox" && <MailboxTab />}
              {tab === "memories" && <MemoriesTab />}
              {tab === "machines" && <MachinesTab />}
              {tab === "plc" && <PlcTab />}
              {tab === "calendar" && <CalendarTab />}
              {tab === "location" && <FactoryLocationTab />}
              {tab === "thresholds" && <QueryState query={settingsQuery}>{(settings) => <ThresholdsTab settings={settings} />}</QueryState>}
              {tab === "energy" && <QueryState query={settingsQuery}>{(settings) => <EnergyTab settings={settings} />}</QueryState>}
              {tab === "demo" && <DemoTab />}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function UsersTab() {
  const t = useText();
  const usersQuery = useQuery({ queryKey: ["users"], queryFn: () => apiFetch<UserOut[]>("/users") });
  const users = usersQuery.data ?? [];
  const managers = users.filter((user) => user.role === "manager" && user.is_active);
  const queryClient = useQueryClient();
  const updateUser = useMutation({
    mutationFn: ({ userId, change }: { userId: string; change: Partial<UserOut> }) => apiFetch(`/users/${userId}`, { method: "PATCH", body: change }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["users"] }),
  });
  const createUser = useSave("/users", "POST", "users");
  const [draft, setDraft] = useState({ name: "", email: "", role: "sales" as AssignableRole, password: "" });
  const [problem, setProblem] = useState<string | null>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft.name.trim() || !/^\S+@\S+\.\S+$/.test(draft.email)) { setProblem("Enter a name and a valid email."); return; }
    if (draft.password.length < 10) { setProblem("The first password needs at least 10 characters."); return; }
    setProblem(null);
    createUser.mutate({ ...draft, name: draft.name.trim(), email: draft.email.trim().toLowerCase() }, { onSuccess: () => setDraft({ name: "", email: "", role: "sales", password: "" }) });
  }

  const columns: Column<UserOut>[] = [
    { key: "name", header: "Name", render: (user) => <span className="person"><Avatar name={user.name} />{user.name}</span>, sortValue: (user) => user.name },
    { key: "email", header: "Email", render: (user) => user.email },
    { key: "role", header: "Role", render: (user) => (
      <Select aria-label={t("Role of {user}", { user: user.name })} className="inline-input" value={user.role}
        onChange={(event) => updateUser.mutate({ userId: user.id, change: { role: event.target.value as AssignableRole } })}>
        {user.role === "qc" && <option value="qc" disabled>{t("qc (retired)")}</option>}
        {ROLES.map((role) => <option key={role} value={role}>{nameLabel(role)}</option>)}
      </Select>
    ) },
    { key: "backup", header: "Backup approver", render: (user) => (user.role === "manager" ? (
      <Select aria-label={t("Backup approver for {user}", { user: user.name })} className="inline-input" value={user.backup_approver_id ?? ""}
        onChange={(event) => updateUser.mutate({ userId: user.id, change: { backup_approver_id: event.target.value || null } })}>
        <option value="">{t("None")}</option>
        {managers.filter((manager) => manager.id !== user.id).map((manager) => <option key={manager.id} value={manager.id}>{manager.name}</option>)}
      </Select>
    ) : <span className="muted">—</span>) },
    { key: "active", header: "Active", render: (user) => (
      <input type="checkbox" aria-label={t("{user} is active", { user: user.name })} checked={user.is_active}
        onChange={(event) => updateUser.mutate({ userId: user.id, change: { is_active: event.target.checked } })} />
    ) },
  ];

  return (
    <div className="stack">
      {updateUser.isError ? <p className="error-text" role="alert">{t("Could not update:")} {errorText(updateUser.error)}</p> : null}
      <DataTable columns={columns} rows={users} rowKey={(user) => user.id} isLoading={usersQuery.isPending} error={usersQuery.error}
        onRetry={() => void usersQuery.refetch()} caption={t("Users")} />
      <form className="card compact" onSubmit={submit} aria-label={t("Add a user")} noValidate>
        <h2 className="section-title">{t("Add a user")}</h2>
        <div className="grid-3">
          <div className="field"><label htmlFor="user-name">{t("Name")}</label><input id="user-name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></div>
          <div className="field"><label htmlFor="user-email">{t("Email")}</label><input id="user-email" type="email" value={draft.email} onChange={(event) => setDraft({ ...draft, email: event.target.value })} /></div>
          <div className="field"><label htmlFor="user-role">{t("Role")}</label>
            <Select id="user-role" value={draft.role} onChange={(event) => setDraft({ ...draft, role: event.target.value as AssignableRole })}>{ROLES.map((role) => <option key={role} value={role}>{nameLabel(role)}</option>)}</Select></div>
        </div>
        <div className="field" style={{ maxWidth: 320 }}><label htmlFor="user-password">{t("First password")}</label>
          <input id="user-password" type="password" autoComplete="new-password" value={draft.password} onChange={(event) => setDraft({ ...draft, password: event.target.value })} /></div>
        {problem ? <p className="error-text" role="alert">{t(problem)}</p> : null}
        {createUser.isError ? <p className="error-text" role="alert">{errorText(createUser.error)}</p> : null}
        <button type="submit" className="button button-primary" disabled={createUser.isPending}>{t("Add user")}</button>
      </form>
    </div>
  );
}

function MachinesTab() {
  const t = useText();
  const machinesQuery = useQuery({ queryKey: ["machines"], queryFn: () => apiFetch<MachineOut[]>("/machines") });
  const columns: Column<MachineOut>[] = [
    { key: "code", header: "Code", render: (machine) => <strong>{machine.code}</strong>, sortValue: (machine) => machine.code },
    { key: "name", header: "Name", render: (machine) => nameText(machine.name) },
    { key: "type", header: "Type", render: (machine) => nameLabel(machine.machine_type) },
    { key: "status", header: "Status", render: (machine) => <MachineStatusBadge status={machine.status} /> },
    { key: "power", header: "Power use (kW)", render: (machine) => <MachinePowerForm machine={machine} /> },
  ];

  return (
    <div className="stack">
      <div className="page-actions" style={{ justifyContent: "space-between" }}>
        <p className="small muted">{t("All registered machines, including machines currently off the floor. Leave power use empty for a machine you do not want energy costs for.")}</p>
        <Link className="button button-primary" to="/?edit=floor"><Icon name="factory" size={16} />{t("Edit floor layout")}<Icon name="chevron-right" size={16} /></Link>
      </div>
      <DataTable columns={columns} rows={machinesQuery.data} rowKey={(machine) => machine.id} isLoading={machinesQuery.isPending}
        error={machinesQuery.error} onRetry={() => void machinesQuery.refetch()} caption={t("Machines")} />
    </div>
  );
}

function MachinePowerForm({ machine }: { machine: MachineOut }) {
  const t = useText();
  const [running, setRunning] = useState(machine.running_kw ?? "");
  const [idle, setIdle] = useState(machine.idle_kw ?? "");
  const save = useSave(`/machines/${machine.id}/energy`, "PATCH", "machines");
  const toValue = (text: string) => (text.trim() === "" ? null : Number(text));
  const invalid = [running, idle].some((text) => text.trim() !== "" && (!Number.isFinite(Number(text)) || Number(text) < 0));
  const changed = running !== (machine.running_kw ?? "") || idle !== (machine.idle_kw ?? "");
  return (
    <form className="row small" aria-label={t("{machine} power use", { machine: machine.code })} onSubmit={(event) => {
      event.preventDefault();
      if (!invalid) save.mutate({ running_kw: toValue(running), idle_kw: toValue(idle) });
    }}>
      <input style={{ width: 72 }} inputMode="decimal" aria-label={t("{machine} running kW", { machine: machine.code })} placeholder={t("Running")}
        value={running} aria-invalid={invalid} onChange={(event) => setRunning(event.target.value)} />
      <input style={{ width: 72 }} inputMode="decimal" aria-label={t("{machine} idle kW", { machine: machine.code })} placeholder={t("Idle")}
        value={idle} aria-invalid={invalid} onChange={(event) => setIdle(event.target.value)} />
      {changed ? <button type="submit" className="button" disabled={save.isPending || invalid}>{t("Save")}</button> : null}
      {invalid ? <span className="error-text" role="alert">{t("Every value must be a number of 0 or more.")}</span>
        : save.isError ? <span className="error-text" role="alert">{errorText(save.error)}</span> : null}
    </form>
  );
}

function CalendarTab() {
  const t = useText();
  const shiftsQuery = useQuery({ queryKey: ["shifts"], queryFn: () => apiFetch<ShiftOut[]>("/shifts") });
  const holidaysQuery = useQuery({ queryKey: ["holidays"], queryFn: () => apiFetch<HolidayOut[]>("/holidays") });
  const [editedShift, setEditedShift] = useState<ShiftOut | null>(null);
  const [editedHoliday, setEditedHoliday] = useState<HolidayOut | null>(null);
  const closeShift = useCallback(() => setEditedShift(null), []);
  const closeHoliday = useCallback(() => setEditedHoliday(null), []);
  const shiftColumns: Column<ShiftOut>[] = [
    { key: "day", header: "Day", render: (row) => t(WEEKDAYS[row.weekday] ?? String(row.weekday)), sortValue: (row) => row.weekday * 10000 + Number(row.start_time.replace(":", "")) },
    { key: "name", header: "Shift", render: (row) => row.name },
    { key: "time", header: "Time", render: (row) => <>{row.start_time.slice(0, 5)}–{row.end_time.slice(0, 5)}
      {endsNextDay(row) ? <div className="small muted">{t("ends the next day")}</div> : null}</> },
    { key: "actions", header: "", render: (row) => {
      const name = `${t(WEEKDAYS[row.weekday] ?? "")} ${row.name}`;
      return <RowActions path={`/shifts/${row.id}`} invalidate="shifts" name={name} onEdit={() => setEditedShift(row)}
        title={t("Delete this shift?")} message={t("{name} will be deleted. New plans will not use these hours.", { name })} />;
    } },
  ];
  const holidayColumns: Column<HolidayOut>[] = [
    { key: "date", header: "Date", render: (row) => formatDate(row.holiday_date), sortValue: (row) => row.holiday_date },
    { key: "name", header: "Name", render: (row) => row.name },
    { key: "actions", header: "", render: (row) => (
      <RowActions path={`/holidays/${row.id}`} invalidate="holidays" name={row.name} onEdit={() => setEditedHoliday(row)}
        title={t("Delete this holiday?")} message={t("{name} will be deleted. New plans will treat this day as a working day.", { name: row.name })} />
    ) },
  ];
  return (
    <div className="grid-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 480px), 1fr))" }}>
      <section className="stack" aria-label={t("Shifts")}>
        <DataTable columns={shiftColumns} rows={shiftsQuery.data} rowKey={(row) => row.id} isLoading={shiftsQuery.isPending} error={shiftsQuery.error} onRetry={() => void shiftsQuery.refetch()} caption={t("Shifts")} />
        <div className="card compact"><ShiftForm /></div>
      </section>
      <section className="stack" aria-label={t("Holidays")}>
        <DataTable columns={holidayColumns} rows={holidaysQuery.data} rowKey={(row) => row.id} isLoading={holidaysQuery.isPending} error={holidaysQuery.error} onRetry={() => void holidaysQuery.refetch()} caption={t("Holidays")} />
        <div className="card compact"><HolidayForm /></div>
      </section>
      <Dialog open={editedShift !== null} title={t("Edit shift")} onClose={closeShift}>
        {editedShift ? <ShiftForm row={editedShift} onSaved={closeShift} /> : null}
      </Dialog>
      <Dialog open={editedHoliday !== null} title={t("Edit holiday")} onClose={closeHoliday}>
        {editedHoliday ? <HolidayForm row={editedHoliday} onSaved={closeHoliday} /> : null}
      </Dialog>
    </div>
  );
}

const endsNextDay = (shift: { start_time: string; end_time: string }) => shift.end_time.slice(0, 5) < shift.start_time.slice(0, 5);

/** Adds a shift, or changes `row`. */
function ShiftForm({ row, onSaved }: { row?: ShiftOut; onSaved?: () => void }) {
  const t = useText();
  const save = useSave(row ? `/shifts/${row.id}` : "/shifts", row ? "PATCH" : "POST", "shifts");
  const [shift, setShift] = useState({
    name: row?.name ?? "Day", weekday: String(row?.weekday ?? 0),
    start_time: row?.start_time.slice(0, 5) ?? "08:00", end_time: row?.end_time.slice(0, 5) ?? "17:00",
  });
  const id = row ? "shift-edit" : "shift";
  const noLength = shift.start_time === shift.end_time;
  return (
    <form aria-label={t(row ? "Edit shift" : "Add a shift")} onSubmit={(event) => {
      event.preventDefault();
      if (!noLength) save.mutate({ ...shift, name: shift.name.trim(), weekday: Number(shift.weekday) }, { onSuccess: onSaved });
    }}>
      <div className="grid-2">
        <div className="field"><label htmlFor={`${id}-day`}>{t("Day")}</label><Select id={`${id}-day`} value={shift.weekday} onChange={(event) => setShift({ ...shift, weekday: event.target.value })}>
          {WEEKDAYS.map((day, index) => <option key={day} value={index}>{t(day)}</option>)}</Select></div>
        <div className="field"><label htmlFor={`${id}-name`}>{t("Name")}</label><input id={`${id}-name`} value={shift.name} maxLength={60} onChange={(event) => setShift({ ...shift, name: event.target.value })} /></div>
        <div className="field"><label htmlFor={`${id}-start`}>{t("Start")}</label><TimePicker id={`${id}-start`} value={shift.start_time} required onChange={(start_time) => setShift({ ...shift, start_time })} /></div>
        <div className="field"><label htmlFor={`${id}-end`}>{t("End")}</label><TimePicker id={`${id}-end`} value={shift.end_time} required onChange={(end_time) => setShift({ ...shift, end_time })} />
          {endsNextDay(shift) ? <p className="small muted" role="status">{t("ends the next day")}</p> : null}</div>
      </div>
      {noLength ? <p className="error-text">{t("Start and end must be different.")}</p> : null}
      {save.isError ? <p className="error-text" role="alert">{t("Could not save:")} {errorText(save.error)}</p> : null}
      <button type="submit" className="button" disabled={save.isPending || noLength || !shift.name.trim()}>{t(row ? "Save changes" : "Add shift")}</button>
    </form>
  );
}

/** Adds a holiday, or changes `row`. */
function HolidayForm({ row, onSaved }: { row?: HolidayOut; onSaved?: () => void }) {
  const t = useText();
  const save = useSave(row ? `/holidays/${row.id}` : "/holidays", row ? "PATCH" : "POST", "holidays");
  const [holiday, setHoliday] = useState({ holiday_date: row?.holiday_date ?? "", name: row?.name ?? "" });
  const id = row ? "holiday-edit" : "holiday";
  return (
    <form aria-label={t(row ? "Edit holiday" : "Add a holiday")} onSubmit={(event) => {
      event.preventDefault();
      if (holiday.holiday_date && holiday.name.trim()) save.mutate(holiday, { onSuccess: onSaved ?? (() => setHoliday({ holiday_date: "", name: "" })) });
    }}>
      <div className="grid-2">
        <div className="field"><label htmlFor={`${id}-date`}>{t("Date")}</label><DatePicker id={`${id}-date`} value={holiday.holiday_date} required onChange={(holiday_date) => setHoliday({ ...holiday, holiday_date })} /></div>
        <div className="field"><label htmlFor={`${id}-name`}>{t("Name")}</label><input id={`${id}-name`} value={holiday.name} maxLength={120} onChange={(event) => setHoliday({ ...holiday, name: event.target.value })} /></div>
      </div>
      {save.isError ? <p className="error-text" role="alert">{t("Could not save:")} {errorText(save.error)}</p> : null}
      <button type="submit" className="button" disabled={save.isPending || !holiday.holiday_date || !holiday.name.trim()}>{t(row ? "Save changes" : "Add holiday")}</button>
    </form>
  );
}

function ThresholdsTab({ settings }: { settings: SettingsOut }) {
  const t = useText();
  const [values, setValues] = useState<Record<string, string>>(Object.fromEntries(Object.entries(settings.values)
    .filter(([key]) => !key.startsWith("energy_")).map(([key, value]) => [key, String(value)])));
  const save = useSave("/settings", "PATCH", "settings");
  const invalid = Object.entries(values).filter(([, value]) => value.trim() === "" || !Number.isFinite(Number(value)) || Number(value) < 0).map(([key]) => key);
  return (
    <form className="card compact" style={{ maxWidth: 640 }} aria-label={t("Business rules")} onSubmit={(event) => {
      event.preventDefault();
      if (invalid.length === 0) save.mutate({ values: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, Number(value)])) });
    }}>
      <p className="small muted">{t("Changes apply to new work right away. Currency")} {settings.currency}{t(", time zone")} {settings.timezone}.</p>
      {Object.keys(values).sort().map((key) => (
        <div className="field" key={key}>
          <label htmlFor={`setting-${key}`}>{nameLabel(key)}</label>
          <input id={`setting-${key}`} inputMode="decimal" value={values[key]} aria-invalid={invalid.includes(key)}
            onChange={(event) => setValues({ ...values, [key]: event.target.value })} />
        </div>
      ))}
      {invalid.length > 0 ? <p className="error-text">{t("Every value must be a number of 0 or more.")}</p> : null}
      {save.isSuccess ? <p className="small inline-icon inline-icon-ok" role="status"><Icon name="check" size={13} /> {t("Saved.")}</p> : null}
      {save.isError ? <p className="error-text" role="alert">{t("Could not save:")} {errorText(save.error)}</p> : null}
      <button type="submit" className="button button-primary" disabled={save.isPending || invalid.length > 0}>{t("Save rules")}</button>
    </form>
  );
}

const toClock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const toMinutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));

function EnergyTab({ settings }: { settings: SettingsOut }) {
  const t = useText();
  const values = settings.values;
  const [draft, setDraft] = useState({
    enabled: values.energy_enabled !== 0,
    figuresConfirmed: values.energy_figures_confirmed === 1,
    peakStart: toClock(values.energy_peak_start_minute ?? 840),
    peakEnd: toClock(values.energy_peak_end_minute ?? 1320),
    peakWeekends: values.energy_peak_weekends === 1,
    peakHolidays: values.energy_peak_holidays === 1,
    peakRate: String(values.energy_peak_rate ?? ""),
    offpeakRate: String(values.energy_offpeak_rate ?? ""),
    heavyKw: String(values.energy_heavy_machine_kw ?? ""),
    idleMinutes: String(values.energy_idle_alert_minutes ?? ""),
    warmupMinutes: String(values.energy_warmup_minutes ?? ""),
    abnormalPercent: String(values.energy_abnormal_percent ?? ""),
    abnormalMinutes: String(values.energy_abnormal_minutes ?? ""),
  });
  const save = useSave("/settings", "PATCH", "settings");
  const numbers = [draft.peakRate, draft.offpeakRate, draft.heavyKw, draft.warmupMinutes];
  const atLeastOne = [draft.idleMinutes, draft.abnormalPercent, draft.abnormalMinutes];
  const bad = (text: string, low: number) => text.trim() === "" || !Number.isFinite(Number(text)) || Number(text) < low;
  const invalid = numbers.some((text) => bad(text, 0)) || atLeastOne.some((text) => bad(text, 1));
  const crossesMidnight = draft.peakEnd < draft.peakStart;
  return (
    <form className="card compact" style={{ maxWidth: 640 }} aria-label={t("Energy")} onSubmit={(event) => {
      event.preventDefault();
      if (invalid) return;
      save.mutate({ values: {
        energy_enabled: draft.enabled ? 1 : 0,
        energy_peak_start_minute: toMinutes(draft.peakStart),
        energy_peak_end_minute: toMinutes(draft.peakEnd),
        energy_peak_weekends: draft.peakWeekends ? 1 : 0,
        energy_peak_holidays: draft.peakHolidays ? 1 : 0,
        energy_peak_rate: Number(draft.peakRate),
        energy_offpeak_rate: Number(draft.offpeakRate),
        energy_heavy_machine_kw: Number(draft.heavyKw),
        energy_idle_alert_minutes: Number(draft.idleMinutes),
        energy_warmup_minutes: Number(draft.warmupMinutes),
        energy_abnormal_percent: Number(draft.abnormalPercent),
        energy_abnormal_minutes: Number(draft.abnormalMinutes),
        energy_figures_confirmed: draft.figuresConfirmed ? 1 : 0,
      } });
    }}>
      <p className="small muted">{t("Use the times and rates on your electricity bill. The planner uses them for the electricity cost of each plan, and offers a \"Cheaper energy\" plan that keeps heavy machines out of peak hours when the due date allows. Times are in")} {settings.timezone}.</p>
      {values.energy_figures_confirmed !== 1 ? <p className="small" role="note">{t("Until you tick the box below, electricity costs are rough estimates and the planner does not recommend a plan for its electricity saving.")}</p> : null}
      <label className="row small"><input type="checkbox" checked={draft.enabled} onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })} />{t("Energy features on")}</label>
      <div className="grid-2">
        <div className="field"><label htmlFor="energy-peak-start">{t("Peak starts")}</label><TimePicker id="energy-peak-start" value={draft.peakStart} required onChange={(peakStart) => setDraft({ ...draft, peakStart })} /></div>
        <div className="field"><label htmlFor="energy-peak-end">{t("Peak ends")}</label><TimePicker id="energy-peak-end" value={draft.peakEnd} required onChange={(peakEnd) => setDraft({ ...draft, peakEnd })} /></div>
      </div>
      {draft.peakStart === draft.peakEnd ? <p className="small muted">{t("Same start and end means there is no peak time.")}</p> : null}
      {crossesMidnight ? <p className="small muted">{t("Peak runs past midnight into the next morning.")}</p> : null}
      <label className="row small"><input type="checkbox" checked={draft.peakWeekends} onChange={(event) => setDraft({ ...draft, peakWeekends: event.target.checked })} />{t("Saturday and Sunday have peak hours too")}</label>
      <label className="row small"><input type="checkbox" checked={draft.peakHolidays} onChange={(event) => setDraft({ ...draft, peakHolidays: event.target.checked })} />{t("Public holidays have peak hours too")}</label>
      <div className="grid-2">
        <div className="field"><label htmlFor="energy-peak-rate">{t("Peak rate (")}{settings.currency} {t("per kWh)")}</label><input id="energy-peak-rate" inputMode="decimal" value={draft.peakRate} onChange={(event) => setDraft({ ...draft, peakRate: event.target.value })} /></div>
        <div className="field"><label htmlFor="energy-offpeak-rate">{t("Off-peak rate (")}{settings.currency} {t("per kWh)")}</label><input id="energy-offpeak-rate" inputMode="decimal" value={draft.offpeakRate} onChange={(event) => setDraft({ ...draft, offpeakRate: event.target.value })} /></div>
      </div>
      <div className="field"><label htmlFor="energy-heavy-kw">{t("Heavy machine from (kW)")}</label><input id="energy-heavy-kw" inputMode="decimal" value={draft.heavyKw} onChange={(event) => setDraft({ ...draft, heavyKw: event.target.value })} /></div>
      <p className="small muted">{t("Set each machine's power use on the Machines tab.")}</p>
      <label className="row small"><input type="checkbox" checked={draft.figuresConfirmed} onChange={(event) => setDraft({ ...draft, figuresConfirmed: event.target.checked })} />{t("These are our real figures: the rates are from our electricity bill and the kW on the Machines tab are from our machines")}</label>
      <h3 className="section-title">{t("Waste alerts")}</h3>
      <p className="small muted">{t("Shown in Needs attention on Dashboards and in the morning briefing.")}</p>
      <div className="grid-2">
        <div className="field"><label htmlFor="energy-idle-minutes">{t("Idle but switched on for (minutes)")}</label><input id="energy-idle-minutes" inputMode="numeric" value={draft.idleMinutes} onChange={(event) => setDraft({ ...draft, idleMinutes: event.target.value })} /></div>
        <div className="field"><label htmlFor="energy-warmup-minutes">{t("No alert this long before a job (warm-up, minutes)")}</label><input id="energy-warmup-minutes" inputMode="numeric" value={draft.warmupMinutes} onChange={(event) => setDraft({ ...draft, warmupMinutes: event.target.value })} /></div>
        <div className="field"><label htmlFor="energy-abnormal-percent">{t("Power above normal by (%)")}</label><input id="energy-abnormal-percent" inputMode="numeric" value={draft.abnormalPercent} onChange={(event) => setDraft({ ...draft, abnormalPercent: event.target.value })} /></div>
        <div className="field"><label htmlFor="energy-abnormal-minutes">{t("...for at least (minutes)")}</label><input id="energy-abnormal-minutes" inputMode="numeric" value={draft.abnormalMinutes} onChange={(event) => setDraft({ ...draft, abnormalMinutes: event.target.value })} /></div>
      </div>
      {invalid ? <p className="error-text">{t("Rates, kW and warm-up must be 0 or more; the other alert values must be 1 or more.")}</p> : null}
      {save.isSuccess ? <p className="small inline-icon inline-icon-ok" role="status"><Icon name="check" size={13} /> {t("Saved.")}</p> : null}
      {save.isError ? <p className="error-text" role="alert">{t("Could not save:")} {errorText(save.error)}</p> : null}
      <button type="submit" className="button button-primary" disabled={save.isPending || invalid}>{t("Save energy settings")}</button>
    </form>
  );
}

function DemoTab() {
  const t = useText();
  const [confirming, setConfirming] = useState(false);
  const queryClient = useQueryClient();
  const reset = useMutation({ mutationFn: () => apiFetch("/demo/reset", { method: "POST" }), onSuccess: () => void queryClient.invalidateQueries() });
  return (
    <div className="card compact" style={{ maxWidth: 560 }}>
      <h2 className="section-title">{t("Reset demo data")}</h2>
      <p className="small">{t("Deletes every order, approval and stock movement and loads the demo factory again. Everyone, including you, must log in again afterwards. Only possible in demo mode.")}</p>
      {reset.isSuccess ? <p className="small inline-icon inline-icon-ok" role="status"><Icon name="check" size={13} /> {t("Demo data was reset.")}</p> : null}
      {reset.isError ? <p className="error-text" role="alert">{t("Could not reset:")} {errorText(reset.error)}</p> : null}
      <button type="button" className="button button-danger" disabled={reset.isPending} onClick={() => setConfirming(true)}>{t("Reset demo data")}</button>
      <ConfirmDialog open={confirming} title={t("Reset all demo data?")} danger confirmLabel={t("Reset")} onClose={() => setConfirming(false)}
        message={t("All current demo orders and changes are lost. This cannot be undone.")}
        onConfirm={() => { setConfirming(false); reset.mutate(); }} />
    </div>
  );
}
