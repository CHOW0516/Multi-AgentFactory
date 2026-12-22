import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { apiFetch, useLiveEvents } from "../../api/client";
import type { FloorLayout, FloorOut, LiveEventDataMap, MachineOverview } from "../../api/types";
import { useCan, useRole } from "../../components/roles";
import { QueryNotice } from "../../figures/figure-ui";
import { useDemoEvents } from "../../figures/demo-events";
import { useGuide, type OrderGuide } from "../../global/guide/guide-store";
import { Icon } from "../../shell/icons";
import { useThemeStore } from "../../theme/theme-store";
import { ActiveOrders } from "./ActiveOrders";
import { FloorScene, type CartArrival, type FocusRequest } from "./FloorScene";
import { MachineCards } from "./MachineCards";
import { MachineDrawer } from "./MachineDrawer";
import { FloorEditor } from "./FloorEditor";
import { floorKey, issueDestination, overviewKey, withMachineStatus } from "./model";
import { createRefresher } from "./refresh-scheduler";
import "./factory-floor.css";
import { formatLocale, useLocale, useText } from "../../i18n/locale";

const emptyMachines: FloorOut["machines"] = [];

export function SceneMetric({ icon, label, value, to, tone }: {
  icon: string;
  label: string;
  value: ReactNode;
  to?: string;
  tone?: "ok" | "warn" | "danger";
}) {
  const inner = <>
    <span className="floor-tile-icon"><Icon name={icon} size={17} /></span>
    <div><dt>{label}</dt><dd>{value}</dd></div>
  </>;
  if (to) {
    return <Link to={to} className="floor-metric floor-panel floor-metric-link" data-tone={tone}>{inner}</Link>;
  }
  return <div className="floor-metric floor-panel" data-tone={tone}>{inner}</div>;
}

/** Today's date and the time, in the factory's time zone. */
function FloorClock() {
  const timeZone = useLocale((state) => state.timezone);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(timer);
  }, []);
  const show = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(formatLocale(), { timeZone, ...options }).format(now);
  return <p className="floor-clock">
    <span>{show({ day: "numeric", month: "short", year: "numeric" })}</span><span>{show({ hour: "2-digit", minute: "2-digit" })}</span>
  </p>;
}

export function FactoryFloor() {
  const t = useText();
  const client = useQueryClient();
  const role = useRole();
  const canSeeOrders = useCan("orders.view");
  const { search } = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const startGuide = useGuide((state) => state.start);
  const guidedMachine = useRef<string | null>(null);
  const deepLinkedMachine = useRef<string | null>(null);
  const [editing, setEditing] = useState(() => role === "admin" && new URLSearchParams(search).get("edit") === "floor");
  const [editingLayout, setEditingLayout] = useState<FloorLayout | null>(null);
  const layout = useQuery({ queryKey: ["floor-layout"], queryFn: ({ signal }) => apiFetch<FloorLayout>("/floor/layout", { signal }),
    enabled: editing && role === "admin", staleTime: 0, refetchOnWindowFocus: false });
  useEffect(() => {
    if (editing && !editingLayout && layout.data && !layout.isFetching && !layout.isError) setEditingLayout(layout.data);
  }, [editing, editingLayout, layout.data, layout.isFetching, layout.isError]);
  const theme = useThemeStore((state) => state.theme);
  const page = useRef<HTMLElement>(null);
  const restoreFocus = useRef<HTMLElement | SVGElement | null>(null);
  const floor = useQuery({ queryKey: floorKey, queryFn: ({ signal }) => apiFetch<FloorOut>("/floor", { signal }), refetchInterval: 30_000 });
  const [selected, setSelected] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [arrival, setArrival] = useState<CartArrival | null>(null);
  const [focus, setFocus] = useState<FocusRequest | null>(null);
  const machines = floor.data?.machines ?? emptyMachines;
  const machine = machines.find((machine) => machine.id === selected);
  const running = machines.filter((entry) => entry.status === "running").length;
  const machineParam = searchParams.get("machine");
  const wantsGuide = searchParams.get("guide") === "1";

  useEffect(() => {
    if (!machineParam || !machines.length) return;
    const match = machines.find((entry) => entry.id === machineParam || entry.code.toUpperCase() === machineParam.toUpperCase());
    if (!match) return;
    if (deepLinkedMachine.current !== `${match.id}:${wantsGuide}`) {
      deepLinkedMachine.current = `${match.id}:${wantsGuide}`;
      setSelected(match.id);
      setFocus({ id: match.id });
    }
    if (!wantsGuide || guidedMachine.current === match.code) return;
    guidedMachine.current = match.code;
    const next = new URLSearchParams(searchParams);
    next.delete("guide");
    setSearchParams(next, { replace: true });
    void apiFetch<OrderGuide | null>(`/machines/${encodeURIComponent(match.code)}/guide`)
      .then((guide) => { if (guide) startGuide(guide); })
      .catch(() => {});
  }, [machineParam, wantsGuide, machines, searchParams, setSearchParams, startGuide]);
  const inspect = useCallback((id: string) => {
    const trigger = document.activeElement;
    if ((trigger instanceof HTMLElement || trigger instanceof SVGElement) && trigger !== document.body &&
      !trigger.closest(".floor-inspector")) restoreFocus.current = trigger;
    setSelected(id);
    setFocus({ id });
  }, []);
  const closeInspector = () => {
    setSelected(null);
    requestAnimationFrame(() => {
      const trigger = restoreFocus.current;
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
      else page.current?.querySelector<SVGSVGElement>(".floor-model")?.focus({ preventScroll: true });
      restoreFocus.current = null;
    });
  };

  useDemoEvents();
  const floorRefresh = useMemo(() => createRefresher(client, floorKey), [client]);
  const rawRefreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const selectedRef = useRef<string | null>(selected);
  selectedRef.current = selected;
  useEffect(() => () => { floorRefresh.stop(); clearTimeout(rawRefreshTimer.current); }, [floorRefresh]);
  useLiveEvents(["machine_status_changed"], (event) => {
    const change = event.data as LiveEventDataMap["machine_status_changed"];
    client.setQueryData<FloorOut>(floorKey, (previous) => withMachineStatus(previous, change.machine_id, change.status));
    client.setQueryData<MachineOverview>(overviewKey(change.machine_id), (previous) =>
      previous && { ...previous, machine: { ...previous.machine, status: change.status } });
    floorRefresh.request();
    void client.invalidateQueries({ queryKey: overviewKey(change.machine_id) });
  });
  useLiveEvents(["approval_created", "order_state_changed"], floorRefresh.request);
  useLiveEvents(["notification"], (event) => {
    const notice = event.data as LiveEventDataMap["notification"];
    if (notice.kind === "plc_telemetry") {
      floorRefresh.request();
      if (selectedRef.current) void client.invalidateQueries({ queryKey: overviewKey(selectedRef.current) });
      void client.invalidateQueries({ queryKey: ["guide", "problems"] });
    }
  });
  useLiveEvents(["agent_message"], (event) => {
    const message = event.data as LiveEventDataMap["agent_message"];
    const destination = issueDestination(message, machines);
    if (destination) setArrival({ id: message.message_id, x: destination.floor_x, y: destination.floor_y });
    if (message.action === "event.machine.raw" && message.payload?.kind !== "power") {
      clearTimeout(rawRefreshTimer.current);
      rawRefreshTimer.current = setTimeout(() => {
        floorRefresh.request();
        if (selectedRef.current) void client.invalidateQueries({ queryKey: overviewKey(selectedRef.current) });
      }, 350);
    }
  });

  if (editing && role === "admin") {
    if (editingLayout) return <FloorEditor initial={editingLayout} liveMachines={machines} onClose={() => { setEditing(false); setEditingLayout(null); void floor.refetch(); }} />;
    return <section className="p5-page"><h1>{t("Edit floor")}</h1><QueryNotice pending={layout.isFetching} error={layout.isError} retry={() => void layout.refetch()} />
      <button className="button" type="button" onClick={() => setEditing(false)}>{t("Cancel")}</button></section>;
  }

  return <section ref={page} className="floor-workspace floor-home p5-page iso" data-theme={theme}
    data-inspecting={Boolean(machine) || undefined} onKeyDown={(event) => {
      if (event.key === "Escape" && machine) { event.stopPropagation(); closeInspector(); }
    }}>
    {floor.data && <FloorScene machines={machines} approvals={floor.data.pending_approvals} active={selected ?? hover}
      onInspect={inspect} onHover={setHover} arrival={arrival} focus={focus} inspecting={Boolean(machine)} layout={floor.data.layout} />}
    <header className="floor-overview">
      <FloorClock />
      <div className="floor-overview-title-row">
        <h1>{t("Factory floor")}</h1>
        {role === "admin" && <button type="button" className="button button-small floor-edit-toggle" aria-pressed="false" onClick={() => { setEditingLayout(null); setEditing(true); }}>{t("Edit floor")}</button>}
      </div>
      <dl className="floor-metrics">
        <SceneMetric icon="factory" label={t("Machines running")} value={floor.data ? <>{running}<span> / {machines.length}</span></> : "—"} to="/schedule" tone={machines.some((m) => m.status === "down") ? "danger" : "ok"} />
        <SceneMetric icon="orders" label={t("Orders in production")} value={floor.data?.orders_in_production ?? "—"} to="/orders?status=IN_PRODUCTION" />
        <SceneMetric icon="approvals" label={t("Pending approvals")} value={floor.data?.pending_approvals ?? "—"} to="/orders?needs_decision=1" tone={(floor.data?.pending_approvals ?? 0) > 0 ? "warn" : undefined} />
      </dl>
      <QueryNotice pending={floor.isPending} error={floor.isError} retry={() => void floor.refetch()} />
      {floor.data && machines.length === 0 && <p className="p5-notice">{t("No machines are registered.")}</p>}
    </header>
    {floor.data && !machine && canSeeOrders && <ActiveOrders machines={machines} />}
    {machines.length > 0 && <MachineCards machines={machines} onInspect={inspect} />}
    {machine && <MachineDrawer key={machine.id} machine={machine} machines={machines} onSelectMachine={inspect} onLocate={() => setFocus({ id: machine.id })} onClose={closeInspector} />}
  </section>;
}
