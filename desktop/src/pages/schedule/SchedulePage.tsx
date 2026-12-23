import { Select } from "../../components/Select";
import { DatePicker } from "../../components/DatePicker";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { MachineOut, ScheduleOut, SettingsOut } from "../../api/types";
import { Drawer } from "../../components/Dialog";
import { addDays, formatNumber, nameLabel } from "../../components/format";
import { PageHeader } from "../../components/PageHeader";
import { EmptyState, QueryState } from "../../components/QueryState";
import { Icon } from "../../shell/icons";
import { bookingLabels, calendarDayFormatter, collectBookings, dayInZone, dayRange, defaultTimezone, type Booking } from "./calendar";
import { ScheduleCalendar } from "./ScheduleCalendar";
import "./schedule.css";
import { formatLocale, useText } from "../../i18n/locale";
import { nameText } from "../../i18n/names";

function useClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const read = () => setNow(Date.now());
    const timer = window.setInterval(read, 5000);
    document.addEventListener("visibilitychange", read);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", read);
    };
  }, []);
  return now;
}

function BookingDetails({ selection, timeZone, onClose }: {
  selection: { booking: Booking; machine: MachineOut } | null; timeZone: string; onClose: () => void;
}) {
  const t = useText();
  const locale = formatLocale();
  const dateTime = useMemo(() => new Intl.DateTimeFormat(locale, {
    timeZone, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }), [locale, timeZone]);
  if (!selection) return null;
  const { booking, machine } = selection;

  return <Drawer open title={booking.title} onClose={onClose}>
    <span className="schedule-detail-status" data-tone={booking.tone}>{t(bookingLabels[booking.tone])}</span>
    <dl className="schedule-details">
      <div><dt>{t("Machine")}</dt><dd>{machine.code} · {nameText(machine.name)}</dd></div>
      <div><dt>{t("Starts")}</dt><dd>{dateTime.format(booking.start)}</dd></div>
      <div><dt>{t("Ends")}</dt><dd>{Number.isFinite(booking.end) ? dateTime.format(booking.end) : t("Ongoing")}</dd></div>
      {"slot" in booking && <>
        <div><dt>{t("Routing step")}</dt><dd>{booking.slot.routing_step}</dd></div>
        <div><dt>{t("Quantity")}</dt><dd>{formatNumber(booking.slot.quantity)} {t("pieces")}</dd></div>
        <div><dt>{t("Overtime")}</dt><dd>{booking.slot.is_overtime ? t("Yes") : t("No")}</dd></div>
      </>}
      <div><dt>{t("Time zone")}</dt><dd>{timeZone.replaceAll("_", " ")}</dd></div>
    </dl>
    {"slot" in booking && <Link className="button button-primary" to={`/orders/${booking.slot.order_id}`}>{t("Open order")} <Icon name="chevron-right" size={15} /></Link>}
  </Drawer>;
}

export function SchedulePage() {
  const t = useText();
  const now = useClock();
  const settingsQuery = useQuery({
    queryKey: ["settings"], queryFn: ({ signal }) => apiFetch<SettingsOut>("/settings", { signal }),
  });
  const timeZone = settingsQuery.data?.timezone ?? defaultTimezone;
  const dateFormatter = useMemo(() => calendarDayFormatter(timeZone), [timeZone]);
  const today = dayInZone(now, dateFormatter);
  const [picked, setPicked] = useState<string | null>(null);
  const [jump, setJump] = useState(0);
  const [machineType, setMachineType] = useState("");
  const [selection, setSelection] = useState<{ booking: Booking; machine: MachineOut } | null>(null);
  const close = useCallback(() => setSelection(null), []);
  const date = picked ?? today;
  const { start, end } = useMemo(() => dayRange(date, dateFormatter), [date, dateFormatter]);
  const scheduleQuery = useQuery({
    queryKey: ["schedule", start, end], enabled: !settingsQuery.isPending && end > start,
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ from: new Date(start).toISOString(), to: new Date(end).toISOString() });
      return apiFetch<ScheduleOut>(`/schedule?${params}`, { signal });
    },
    refetchInterval: date === today ? 30_000 : false,
  });
  const machinesQuery = useQuery({
    queryKey: ["machines"], queryFn: ({ signal }) => apiFetch<MachineOut[]>("/machines", { signal }),
  });
  const machineTypes = [...new Set((machinesQuery.data ?? []).map((machine) => machine.machine_type))].sort();
  const bookings = useMemo(() => scheduleQuery.data ? collectBookings(scheduleQuery.data) : [], [scheduleQuery.data]);
  const daySummary = useMemo(() => {
    let jobs = 0;
    let overtime = 0;
    let downtime = 0;
    for (const b of bookings) {
      if ("slot" in b) {
        jobs++;
        if (b.slot.is_overtime) overtime++;
      } else {
        downtime++;
      }
    }
    return { jobs, overtime, downtime };
  }, [bookings]);

  function selectDay(day: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day))) return;
    setPicked(day);
    close();
  }

  return <section className="schedule-page">
    <PageHeader title={t("Schedule")} subtitle={t("Machine bookings and downtime")} />
    <div className="schedule-workspace">
      <div className="schedule-toolbar">
        <div className="schedule-day-controls" role="group" aria-label={t("Schedule date")}>
          <div className="schedule-arrows">
            <button type="button" className="icon-button" aria-label={t("Previous day")} data-tooltip={t("Previous day")} onClick={() => selectDay(addDays(date, -1))}>
              <Icon name="chevron-left" size={17} />
            </button>
            <button type="button" className="icon-button" aria-label={t("Next day")} data-tooltip={t("Next day")} onClick={() => selectDay(addDays(date, 1))}>
              <Icon name="chevron-right" size={17} />
            </button>
          </div>
          <div className="schedule-date">
            <DatePicker aria-label={t("Date")} value={date} required onChange={selectDay} />
          </div>
          <button className="button" type="button" data-tooltip={t("Go to today and the current time")} onClick={() => {
            setPicked(null);
            setJump((value) => value + 1);
            close();
          }}>{t("Today")}</button>
        </div>
        <div className="schedule-toolbar-end">
          <span className="schedule-zone" data-tooltip={timeZone}><Icon name="clock" size={15} />{timeZone.replaceAll("_", " ").split("/").at(-1)}</span>
          <label className="schedule-filter"><span className="sr-only">{t("Machine type")}</span>
            <Select value={machineType} onChange={(event) => { setMachineType(event.target.value); close(); }}>
              <option value="">{t("All machine types")}</option>
              {machineTypes.map((type) => <option key={type} value={type}>{nameLabel(type)}</option>)}
            </Select>
          </label>
        </div>
      </div>
      <div className="schedule-legend" aria-label={t("Booking statuses")}>
        {Object.entries(bookingLabels).map(([tone, label]) => <span key={tone} data-tone={tone}><i />{t(label)}</span>)}
        {scheduleQuery.data ? (
          <span className="schedule-day-stats">
            <span className="badge">{daySummary.jobs} {t("jobs")}</span>
            {daySummary.overtime > 0 ? <span className="badge badge-warn">{daySummary.overtime} {t("OT")}</span> : null}
            {daySummary.downtime > 0 ? <span className="badge badge-problem">{daySummary.downtime} {t("downtime")}</span> : null}
          </span>
        ) : null}
      </div>
      {end <= start ? <EmptyState>{t("This date has no local hours in the factory time zone.")}</EmptyState> : (
        <QueryState query={machinesQuery}>
          {(allMachines) => {
            const machines = allMachines.filter((machine) => !machineType || machine.machine_type === machineType);
            return machines.length ? <QueryState query={scheduleQuery}>
              {() => <ScheduleCalendar key={`${date}:${timeZone}`} machines={machines} bookings={bookings}
                start={start} end={end} now={now} timeZone={timeZone} jump={jump} onSelect={(booking, machine) => setSelection({ booking, machine })} />}
            </QueryState> : <EmptyState>{t("No machines match this view.")}</EmptyState>;
          }}
        </QueryState>
      )}
    </div>
    <BookingDetails selection={selection} timeZone={timeZone} onClose={close} />
  </section>;
}
