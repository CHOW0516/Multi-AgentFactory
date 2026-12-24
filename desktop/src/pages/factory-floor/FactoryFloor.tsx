import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { apiFetch, useLiveEvents } from "../../api/client";
import type { FloorSite, FloorLayout, FloorMachine, FloorOut, LiveEventDataMap, MachineOverview, MachineStatus } from "../../api/types";
import { useRole } from "../../components/roles";
import { Icon } from "../../shell/icons";
import { QueryNotice } from "../../figures/figure-ui";
import { useDemoEvents } from "../../figures/demo-events";
import { useGuide, type OrderGuide } from "../../global/guide/guide-store";
import { useThemeStore } from "../../theme/theme-store";
import { LoadingSkeleton } from "../../components/QueryState";
import { SceneSkeleton } from "../../components/SceneSkeleton";
import { FactoryCampus } from "./campus/FactoryCampus";
import type { CampusView } from "./campus/campus-view";
import { FloorScene, type CartArrival, type FocusRequest } from "./FloorScene";
import { MachineDrawer } from "./MachineDrawer";
import type { FloorEditor } from "./FloorEditor";
import { floorKey, issueDestination, overviewKey, statusNames, withMachineStatus } from "./model";
import { createRefresher } from "./refresh-scheduler";
import "./factory-floor.css";
import "./campus/campus.css";
import { useText } from "../../i18n/locale";
import { nameText } from "../../i18n/names";

/** Only people who edit need this code. */
const loadEditor = () => import("./FloorEditor");

const LIST_HIDDEN_KEY = "factory-floor-list-hidden";

const emptyMachines: FloorOut["machines"] = [];

/** Machines that need someone come first. */
const statusOrder: MachineStatus[] = ["down", "maintenance", "setup", "running", "idle"];

function FloorNumber({ label, value, to, tone }: { label: string; value: ReactNode; to: string; tone?: "warn" }) {
  return <Link to={to} className="floor-number" data-tone={tone}><dt>{label}</dt><dd>{value}</dd></Link>;
}

function MachineList({ machines, selected, onInspect, onHover }: {
  machines: FloorMachine[];
  selected: string | null;
  onInspect: (id: string) => void;
  onHover: (id: string | null) => void;
}) {
  const t = useText();
  const [filter, setFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<MachineStatus | null>(null);
  const search = filter.trim().toLowerCase();
  const shown = machines
    .filter((machine) => (!statusFilter || machine.status === statusFilter)
      && `${machine.code} ${machine.name} ${nameText(machine.name)} ${machine.current_order_number ?? ""} ${t(statusNames[machine.status])}`.toLowerCase().includes(search))
    .sort((left, right) => statusOrder.indexOf(left.status) - statusOrder.indexOf(right.status) || left.code.localeCompare(right.code));
  return <section className="floor-machines" aria-label={t("Machines on the floor")}>
    <div className="floor-filters" role="group" aria-label={t("Machine status legend")}>
      {statusOrder.map((status) => {
        const count = machines.filter((machine) => machine.status === status).length;
        return <button key={status} type="button" className="floor-filter-chip" data-status={status} disabled={count === 0 && statusFilter !== status}
          aria-pressed={statusFilter === status} onClick={() => setStatusFilter(statusFilter === status ? null : status)}>
          <i /><span>{t(statusNames[status])}</span><b>{count}</b>
        </button>;
      })}
    </div>
    <input type="search" className="floor-find" value={filter} aria-label={t("Find a machine")} placeholder={t("Find a machine")}
      onChange={(event) => setFilter(event.target.value)} />
    <ul className="floor-machine-list" data-guide="machine-list">
      {shown.map((machine) => <li key={machine.id}>
        <button type="button" aria-pressed={machine.id === selected} onClick={() => onInspect(machine.id)}
          onPointerEnter={() => onHover(machine.id)} onPointerLeave={() => onHover(null)}>
          <span><strong>{nameText(machine.name)}</strong><small>{machine.code} · {machine.current_order_number ?? t("No current order")}</small></span>
          {machine.telemetry?.source === "plc" && machine.telemetry.state !== "none" && (
            <span className="floor-plc-pill" data-plc-state={machine.telemetry.state}>
              {machine.telemetry.state === "live" ? "PLC" : machine.telemetry.state === "stale" ? t("Stale") : t("Offline")}
            </span>
          )}
          <span className="floor-status" data-status={machine.status}>{t(statusNames[machine.status])}</span>
        </button>
      </li>)}
      {shown.length === 0 && <li className="floor-list-empty">{t("No matching machines.")}</li>}
    </ul>
  </section>;
}

export function FactoryFloor() {
  const t = useText();
  const client = useQueryClient();
  const role = useRole();
  const { search, key: visitKey } = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const startGuide = useGuide((state) => state.start);
  const guidedMachine = useRef<string | null>(null);
  const deepLinkedMachine = useRef<string | null>(null);
  const [editing, setEditing] = useState(() => role === "admin" && new URLSearchParams(search).get("edit") === "floor");
  const [editingLayout, setEditingLayout] = useState<FloorLayout | null>(null);
  const site = useQuery({ queryKey: ["floor-site"], queryFn: ({ signal }) => apiFetch<FloorSite | null>("/floor/site", { signal }), staleTime: Infinity });
  const layout = useQuery({ queryKey: ["floor-layout"], queryFn: ({ signal }) => apiFetch<FloorLayout>("/floor/layout", { signal }),
    enabled: editing && role === "admin", staleTime: 0, refetchOnWindowFocus: false });
  useEffect(() => {
    if (editing && !editingLayout && layout.data && !layout.isFetching && !layout.isError) setEditingLayout(layout.data);
  }, [editing, editingLayout, layout.data, layout.isFetching, layout.isError]);
  const [Editor, setEditor] = useState<typeof FloorEditor | null>(null);
  const [editorMissing, setEditorMissing] = useState(false);
  const openEditor = () => { setEditorMissing(false); loadEditor().then((code) => setEditor(() => code.FloorEditor), () => setEditorMissing(true)); };
  useEffect(() => { if (editing && role === "admin") openEditor(); }, [editing, role]);
  const editor = editing && role === "admin" && editingLayout && Editor ? { Editor, layout: editingLayout } : null;
  const [campusView, setCampusView] = useState<CampusView | null>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const theme = useThemeStore((state) => state.theme);
  const page = useRef<HTMLElement>(null);
  const restoreFocus = useRef<HTMLElement | SVGElement | null>(null);
  const floor = useQuery({ queryKey: floorKey, queryFn: ({ signal }) => apiFetch<FloorOut>("/floor", { signal }), refetchInterval: 30_000,
    gcTime: Infinity }); // kept like the 3D factory, so both are there at once after a long time on other pages
  const [selected, setSelected] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [listHiddenByUser, setListHiddenByUser] = useState(() => localStorage.getItem(LIST_HIDDEN_KEY) === "true");
  const guidePointsAtList = useGuide((state) => state.guide?.steps[state.index]?.target === "machine-list");
  const [covered, setCovered] = useState({ left: 0, right: 0 });
  const [drawnFloor, setDrawnFloor] = useState(typeof WebGL2RenderingContext === "undefined"); // no 3D on this computer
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
  // Pressing Factory floor in the menu while already here starts the page afresh.
  useEffect(() => { if (!search) { setSelected(null); setFocus(null); setEditing(false); setEditingLayout(null); } }, [search, visitKey]);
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
      else page.current?.querySelector<HTMLElement | SVGSVGElement>(".floor-model")?.focus({ preventScroll: true });
      restoreFocus.current = null;
    });
  };

  // The hall stays centred in what the panels leave free.
  const inspecting = Boolean(machine) && !editor;
  const cannotEdit = editing && role === "admin" && (layout.isError || editorMissing);
  // Error messages and Ping's guide are in the list, so it stays open for them.
  const listNeeded = floor.isError || cannotEdit || guidePointsAtList;
  const listHidden = listHiddenByUser && !listNeeded && !editor;
  const toggleList = () => {
    setListHiddenByUser(!listHidden);
    localStorage.setItem(LIST_HIDDEN_KEY, String(!listHidden));
  };
  const hasFloor = Boolean(floor.data);
  useEffect(() => {
    const workspace = page.current;
    if (!workspace || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const whole = workspace.getBoundingClientRect();
      // Offsets, because both panels may still be sliding. The list is folded away while a machine is open.
      const beside = (element: HTMLElement | null) => (element && element.offsetWidth < whole.width * 0.6 ? element : null);
      const left = inspecting || listHidden ? null : beside(workspace.querySelector<HTMLElement>(".floor-side"));
      const right = beside(workspace.querySelector<HTMLElement>(".floor-inspector"));
      setCovered({ left: left ? left.offsetLeft + left.offsetWidth : 0, right: right ? Math.round(whole.width) - right.offsetLeft : 0 });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(workspace);
    return () => observer.disconnect();
  }, [inspecting, listHidden, hasFloor, Boolean(editor)]);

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

  const closeEditor = () => {
    setEditing(false);
    setEditingLayout(null);
    void floor.refetch();
    requestAnimationFrame(() => editButton.current?.focus({ preventScroll: true }));
  };

  return <section ref={page} className="floor-workspace p5-page iso" data-theme={theme}
    data-inspecting={inspecting || undefined} data-list-hidden={listHidden || undefined} onKeyDown={(event) => {
      if (event.key === "Escape" && machine) { event.stopPropagation(); closeInspector(); }
    }}>
    {floor.isPending && !editor && <SceneSkeleton />}
    {floor.data && (drawnFloor
      ? !editor && <FloorScene machines={machines} approvals={floor.data.pending_approvals} active={selected ?? hover}
          onInspect={inspect} onHover={setHover} arrival={arrival} focus={focus} inspecting={inspecting} layout={floor.data.layout} />
      : <FactoryCampus machines={machines} site={site.isError ? null : site.data} active={hover ?? selected} onInspect={inspect} onHover={setHover} arrival={arrival} focus={focus}
          inspecting={inspecting} editing={Boolean(editor)} onView={setCampusView} onLeave={closeInspector} covered={covered} visit={search ? null : visitKey} layout={floor.data.layout} onUnavailable={() => setDrawnFloor(true)} />)}
    {editor ? <editor.Editor initial={editor.layout} liveMachines={machines} onClose={closeEditor}
      campus={drawnFloor ? undefined : { view: campusView, site: site.isError ? null : site.data }} />
    : <aside className="floor-side" aria-label={t("Factory floor")}>
      <header>
        <h1>{t("Factory floor")}</h1>
        {role === "admin" && <button ref={editButton} type="button" className="button button-small" disabled={editing && !cannotEdit} onPointerEnter={() => void loadEditor().catch(() => undefined)}
          onClick={() => { setSelected(null); setEditingLayout(null); setEditing(true); if (layout.isError) void layout.refetch(); if (editorMissing) openEditor(); }}>{t("Edit floor")}</button>}
      </header>
      {cannotEdit && <div><QueryNotice pending={false} error retry={() => { if (layout.isError) void layout.refetch(); if (editorMissing) openEditor(); }} />
        <button className="button button-small" type="button" onClick={() => setEditing(false)}>{t("Cancel")}</button></div>}
      <dl className="floor-numbers">
        <FloorNumber label={t("Machines running")} value={floor.data ? <>{running}<span> / {machines.length}</span></> : "—"} to="/schedule" />
        <FloorNumber label={t("Orders in production")} value={floor.data?.orders_in_production ?? "—"} to="/orders?status=IN_PRODUCTION" />
        <FloorNumber label={t("Pending approvals")} value={floor.data?.pending_approvals ?? "—"} to="/orders?needs_decision=1" tone={(floor.data?.pending_approvals ?? 0) > 0 ? "warn" : undefined} />
      </dl>
      {floor.isPending && <LoadingSkeleton rows={7} />}
      <QueryNotice pending={false} error={floor.isError} retry={() => void floor.refetch()} />
      {floor.data && machines.length === 0 && <p className="p5-notice">{t("No machines are registered.")}</p>}
      {machines.length > 0 && <MachineList machines={machines} selected={selected} onInspect={inspect} onHover={setHover} />}
    </aside>}
    {!editor && !inspecting && !listNeeded && <button type="button" className="floor-side-toggle" aria-expanded={!listHidden}
      aria-label={listHidden ? t("Show panel") : t("Hide panel")} data-tooltip={listHidden ? t("Show panel") : t("Hide panel")} onClick={toggleList}>
      <Icon name={listHidden ? "chevron-right" : "chevron-left"} size={16} />
    </button>}
    {machine && !editor && <MachineDrawer key={machine.id} machine={machine} machines={machines} onSelectMachine={inspect} onLocate={() => setFocus({ id: machine.id })} onClose={closeInspector} />}
  </section>;
}
