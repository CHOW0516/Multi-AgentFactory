import "./line-simulator.css";
// Line simulator: build your own machine line on a canvas and watch orders flow through it.
// A sandbox: nothing here changes real machines, orders or the schedule. No AI is used.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "../../api/client";
import type { MachineOut, OrderDetail, OrderLineOut, PlanOptionOut, RoutingStepOut } from "../../api/types";
import { ConfirmDialog, Dialog } from "../../components/Dialog";
import { formatDate } from "../../components/format";
import { PageHeader } from "../../components/PageHeader";
import { Select } from "../../components/Select";
import { Icon } from "../../shell/icons";
import {
  MACHINE_TYPES, formatSimTime, queueAt, simulate, stateAt, unreachableBlocks, validateDesign,
  MAX_SIM_DAYS, type DesignProblem, type LineDesign, type MachineState, type SimulationResult,
} from "./engine";
import { LineCanvas, type PlaybackView, type Selection } from "./LineCanvas";
import {
  designFromMachines, designFromOrder, freeSpot, makeBlock, newDesign, paletteLabel,
  CANVAS_WIDTH, CANVAS_HEIGHT, type CanvasBounds, type PaletteItem, type SimLineOut, type SimLineSummary,
} from "./model";
import { JobsPanel, ResultsPanel, SettingsPanel } from "./Panels";
import { errorText } from "../../components/server-text";
import { useText } from "../../i18n/locale";
import { useBlocker, useSearchParams } from "react-router-dom";

const PALETTE: PaletteItem[] = ["source", ...MACHINE_TYPES.map((info) => info.type), "sink"];
const SPEEDS = [
  { value: 60, label: "1 min per second" },
  { value: 600, label: "10 min per second" },
  { value: 3600, label: "1 hour per second" },
  { value: 21_600, label: "6 hours per second" },
  { value: 86_400, label: "1 day per second" },
];
const DOT_SECONDS = 0.6;       // how long (real time) a dot takes to travel a link
const MAX_DOTS = 80;
const MAX_NEW_DOTS_PER_FRAME = 12;
const MAX_BLOCKS = 100; // the server saves no more

type Tab = "settings" | "jobs" | "results";
interface OrderSource { order: OrderDetail; line: OrderLineOut; planFinish: string | null }
interface Dot { id: number; from: string; to: string; jobIndex: number; bornAt: number }
interface Confirm { title: string; message: string; confirmLabel: string; danger?: boolean; run: () => void }

export function LineSimulatorPage() {
  const t = useText();
  const queryClient = useQueryClient();
  const [lineId, setLineId] = useState<string | null>(null);
  const [name, setName] = useState("New line");
  const [design, setDesign] = useState<LineDesign>(newDesign);
  const [dirty, setDirty] = useState(false);
  const [selection, setSelection] = useState<Selection>(null);
  const [tab, setTab] = useState<Tab>("settings");
  const [problems, setProblems] = useState<DesignProblem[]>([]);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [orderSource, setOrderSource] = useState<OrderSource | null>(null);
  const [canvasSession, setCanvasSession] = useState(0);
  const viewport = useRef<CanvasBounds>({ x: 0, y: 0, width: CANVAS_WIDTH, height: CANVAS_HEIGHT });
  const trackViewport = useCallback((bounds: CanvasBounds) => { viewport.current = bounds; }, []);

  // playback
  const [result, setResult] = useState<SimulationResult | null>(null);
  const [clock, setClock] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(600);
  const [dots, setDots] = useState<Dot[]>([]);
  const moveIndex = useRef(0);
  const nextDotId = useRef(0);

  const linesQuery = useQuery({ queryKey: ["sim-lines"], queryFn: () => apiFetch<SimLineSummary[]>("/sim-lines") });

  /** Every design change goes through here: it marks unsaved and drops an old result. */
  function changeDesign(next: LineDesign) {
    setDesign(next);
    setDirty(true);
    if (result) stopPlayback();
    if (problems.length) setProblems(validateDesign(next));
  }

  function stopPlayback() {
    setResult(null);
    setPlaying(false);
    setClock(0);
    setDots([]);
    moveIndex.current = 0;
  }

  function loadDesign(nextDesign: LineDesign, nextName: string, nextId: string | null) {
    setCanvasSession((session) => session + 1);
    stopPlayback();
    setDesign(nextDesign);
    setName(nextName);
    setLineId(nextId);
    setDirty(false);
    setSelection(null);
    setProblems([]);
    setTab("settings");
    setOrderSource(null);
  }

  /** Ask before throwing away unsaved changes. */
  function guardUnsaved(run: () => void) {
    if (!dirty) { run(); return; }
    setConfirm({ title: "Discard changes?", message: t("This line has changes that are not saved."), confirmLabel: "Discard", danger: true, run });
  }

  // Leaving the page, logging out or closing the window asks too.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  const [logOut, setLogOut] = useState<(() => void) | null>(null);
  useEffect(() => {
    if (!dirty) return;
    const unload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    const leave = (event: Event) => {
      event.preventDefault();
      setLogOut(() => (event as CustomEvent<{ proceed(): void }>).detail.proceed);
    };
    window.addEventListener("beforeunload", unload);
    window.addEventListener("workspace-leave", leave);
    return () => { window.removeEventListener("beforeunload", unload); window.removeEventListener("workspace-leave", leave); };
  }, [dirty]);

  const save = useMutation({
    onMutate: () => setMessage(null),
    mutationFn: ({ asNew }: { asNew: boolean }) => {
      const body = { name: name.trim() || "Untitled line", design };
      return lineId && !asNew
        ? apiFetch<SimLineOut>(`/sim-lines/${lineId}`, { method: "PUT", body })
        : apiFetch<SimLineOut>("/sim-lines", { method: "POST", body });
    },
    onSuccess: (saved) => {
      setLineId(saved.id);
      setName(saved.name);
      setDirty(false);
      setMessage(t("Saved \"{name}\".", { name: saved.name }));
      void queryClient.invalidateQueries({ queryKey: ["sim-lines"] });
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => apiFetch<void>(`/sim-lines/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      loadDesign(newDesign(), "New line", null);
      setMessage(t("Line deleted."));
      void queryClient.invalidateQueries({ queryKey: ["sim-lines"] });
    },
  });

  const open = useMutation({
    mutationFn: (id: string) => apiFetch<SimLineOut>(`/sim-lines/${id}`),
    onSuccess: (line) => { loadDesign(line.design, line.name, line.id); setMessage(null); },
  });

  // Opened from the assistant: /line-simulator?line=<scenario id>&autorun=1 loads the scenario and runs it.
  const [search, setSearch] = useSearchParams();
  const autorunLine = useRef<string | null>(null);
  useEffect(() => {
    const orderId = search.get("order");
    if (orderId) {
      guardUnsaved(() => fromOrder.mutate({ orderId }));
      setSearch({}, { replace: true });
      return;
    }
    const requested = search.get("line");
    if (!requested) return;
    const autorun = search.get("autorun") === "1";
    guardUnsaved(() => {
      autorunLine.current = autorun ? requested : null;
      open.mutate(requested, {
        onSuccess: () => setMessage(t("Scenario from Ping. Simulated results only: the live schedule and machines are not changed.")),
      });
    });
    setSearch({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);
  useEffect(() => {
    if (autorunLine.current && lineId === autorunLine.current) {
      autorunLine.current = null;
      run();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lineId, design]);

  // Opened from an order: /line-simulator?order=<id> builds the line from the part's real route and runs it.
  const runOrderLine = useRef(false);
  const fromOrder = useMutation({
    mutationFn: async ({ orderId, orderLineId }: { orderId: string; orderLineId?: string }) => {
      const order = await apiFetch<OrderDetail>(`/orders/${orderId}`);
      const line = order.lines.find((entry) => orderLineId ? entry.id === orderLineId : entry.part_id);
      if (!line?.part_id) throw new Error(t("This order has no known part yet."));
      const [steps, machines, plans] = await Promise.all([
        apiFetch<RoutingStepOut[]>(`/parts/${line.part_id}/routing`),
        apiFetch<MachineOut[]>("/machines"),
        // Only used to pick the same machines as the plan, so the line also opens without it.
        apiFetch<PlanOptionOut[]>(`/orders/${orderId}/plan-options`).catch(() => []),
      ]);
      if (steps.length === 0) throw new Error(t("This part has no machine steps yet."));
      const plan = plans.find((option) => option.status === "chosen" || option.status === "locked") ?? plans.find((option) => option.is_recommended);
      const longest = MAX_SIM_DAYS * 24;
      const hoursLeft = order.due_date ? (new Date(`${order.due_date}T23:59:59`).getTime() - Date.now()) / 3_600_000 : longest;
      const dueHour = Math.min(longest, Math.max(0, Math.floor(hoursLeft)));
      return { order, line, planFinish: plan?.finish_date ?? null, design: designFromOrder({ line, steps, machines, plannedCodes: Object.keys(plan?.machine_load ?? {}), dueHour }) };
    },
    onSuccess: ({ order, line, planFinish, design: orderDesign }) => {
      runOrderLine.current = true;
      loadDesign(orderDesign, [order.order_number, line.part_number_text].filter(Boolean).join(" · "), null);
      setOrderSource({ order, line, planFinish });
      setMessage(null);
    },
  });
  useEffect(() => {
    if (!runOrderLine.current) return;
    runOrderLine.current = false;
    run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [design]);

  const fromFactory = useMutation({
    mutationFn: () => apiFetch<MachineOut[]>("/machines"),
    onSuccess: (machines) => {
      loadDesign(designFromMachines(machines), "My factory", null);
      setDirty(true);
      setMessage(t("Added {count} machines from your factory. Link them to build the line.", { count: machines.length }));
    },
  });

  function addBlock(item: PaletteItem, x?: number, y?: number) {
    if (design.blocks.length >= MAX_BLOCKS) {
      setMessage(t("A line can have at most {count} blocks. Remove one to add another.", { count: MAX_BLOCKS }));
      return;
    }
    const spot = x === undefined || y === undefined ? freeSpot(design, viewport.current) : { x, y };
    const block = makeBlock(design, item, spot.x, spot.y);
    changeDesign({ ...design, blocks: [...design.blocks, block] });
    setSelection({ kind: "block", id: block.id });
    setTab("settings");
  }

  function run() {
    const found = validateDesign(design);
    setProblems(found);
    if (found.length) { setTab("settings"); setSelection(null); return; }
    const simulated = simulate(design);
    moveIndex.current = 0;
    setDots([]);
    setClock(0);
    setResult(simulated);
    setPlaying(true);
    setTab("results");
  }

  // Animation loop: move the clock forward and spawn dots for parts that moved.
  const latest = useRef({ clock, speed, result, dots });
  latest.current = { clock, speed, result, dots };
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    let lastTime = performance.now();
    const tick = (now: number) => {
      const state = latest.current;
      const current = state.result;
      if (!current) return;
      const realSeconds = Math.min(0.1, (now - lastTime) / 1000);
      lastTime = now;
      const nextClock = Math.min(current.endSeconds, state.clock + realSeconds * state.speed);

      const alive = state.dots.filter((dot) => (now - dot.bornAt) / 1000 < DOT_SECONDS);
      let spawned = 0;
      while (moveIndex.current < current.moves.length && current.moves[moveIndex.current].time <= nextClock) {
        const move = current.moves[moveIndex.current++];
        if (alive.length < MAX_DOTS && spawned < MAX_NEW_DOTS_PER_FRAME) {
          alive.push({ id: nextDotId.current++, from: move.from, to: move.to, jobIndex: move.jobIndex, bornAt: now });
          spawned++;
        }
      }
      setClock(nextClock);
      setDots(alive);
      if (nextClock >= current.endSeconds && alive.length === 0) { setPlaying(false); return; }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  function skipToEnd() {
    if (!result) return;
    setPlaying(false);
    setClock(result.endSeconds);
    moveIndex.current = result.moves.length;
    setDots([]);
  }

  function restart() {
    if (!result) return;
    moveIndex.current = 0;
    setDots([]);
    setClock(0);
    setPlaying(true);
  }

  const sinkTimes = useMemo(() => {
    const times: Record<string, number[]> = {};
    for (const move of result?.moves ?? []) {
      if (design.blocks.find((block) => block.id === move.to)?.kind === "sink") (times[move.to] ??= []).push(move.time);
    }
    return times;
  }, [result, design]);

  const playback: PlaybackView | null = useMemo(() => {
    if (!result) return null;
    const states: Record<string, MachineState> = {};
    const queues: Record<string, number> = {};
    for (const machine of result.machines) {
      states[machine.blockId] = stateAt(machine.periods, clock);
      queues[machine.blockId] = queueAt(machine.queueChanges, clock);
    }
    const shipped: Record<string, number> = {};
    for (const [sinkId, times] of Object.entries(sinkTimes)) {
      shipped[sinkId] = countUpTo(times, clock);
    }
    const now = performance.now();
    return {
      states, queues, shipped,
      bottleneckId: clock >= result.endSeconds ? result.bottleneckId : null,
      dots: dots.map((dot) => ({ ...dot, progress: Math.min(1, (now - dot.bornAt) / 1000 / DOT_SECONDS) })),
    };
  }, [result, clock, dots, sinkTimes]);

  const unreachableNames = useMemo(
    () => result ? unreachableBlocks(design).map((block) => block.name) : [], [result, design]);
  const lines = linesQuery.data ?? [];

  return (
    <div className="ls-page">
      <PageHeader title={t("Line simulator")}
        subtitle={t("Build your own machine line and see how orders flow through it. This is a sandbox: it does not change real machines, orders or the schedule.")}
        actions={<>
          <Select aria-label={t("Open a saved line")} className="ls-select" value=""
            onChange={(event) => { const id = event.target.value; if (id) guardUnsaved(() => open.mutate(id)); }}>
            <option value="">{lines.length ? t("Open saved line…") : t("No saved lines")}</option>
            {lines.map((line) => <option key={line.id} value={line.id}>{line.name}</option>)}
          </Select>
          <button type="button" className="button" onClick={() => guardUnsaved(() => { loadDesign(newDesign(), "New line", null); setMessage(null); })}>{t("New")}</button>
          <button type="button" className="button" disabled={fromFactory.isPending}
            onClick={() => guardUnsaved(() => fromFactory.mutate())}>{t("Start from my factory")}</button>
        </>} />

      <div className="ls-toolbar card compact">
        <input aria-label={t("Line name")} className="inline-input ls-name" value={name} maxLength={120}
          onChange={(event) => { setName(event.target.value); setDirty(true); }} />
        {dirty ? <span className="badge badge-warn">{t("Not saved")}</span> : null}
        <button type="button" className="button" disabled={save.isPending} onClick={() => save.mutate({ asNew: false })}>{t("Save")}</button>
        {lineId ? <button type="button" className="button" disabled={save.isPending} onClick={() => save.mutate({ asNew: true })}>{t("Save as new")}</button> : null}
        {lineId ? (
          <button type="button" className="button" onClick={() => setConfirm({
            title: "Delete line?", message: t("\"{name}\" will be deleted for everyone.", { name }), confirmLabel: "Delete", danger: true,
            run: () => remove.mutate(lineId),
          })}>{t("Delete")}</button>
        ) : null}
        <span className="ls-toolbar-gap" />
        <button type="button" className="button button-primary" onClick={run} data-testid="line-run">
          <Icon name="play" size={14} />{t("Run")}
        </button>
        {result ? (
          <>
            <button type="button" className="button" onClick={() => playing ? setPlaying(false) : clock >= result.endSeconds ? restart() : setPlaying(true)}>
              {playing ? t("Pause") : clock >= result.endSeconds ? t("Replay") : t("Play")}
            </button>
            <button type="button" className="button" onClick={skipToEnd} disabled={clock >= result.endSeconds}>{t("Skip to end")}</button>
          </>
        ) : null}
        <Select aria-label={t("Speed")} className="ls-select" value={speed} onChange={(event) => setSpeed(Number(event.target.value))}>
          {SPEEDS.map((option) => <option key={option.value} value={option.value}>{t(option.label)}</option>)}
        </Select>
        <span className="ls-clock mono" aria-live="off" data-testid="line-clock">{formatSimTime(clock)}</span>
      </div>

      {message ? <p className="small muted" role="status" style={{ margin: "0 0 8px" }}>{message}</p> : null}
      {orderSource ? (
        <div className="banner ls-order" role="status" data-testid="line-order">
          <span>{t("Built from order {number}. The order and its plan do not change.", { number: orderSource.order.order_number })}{" "}
            {t("Machines here run 24 hours a day with no other orders, so the real finish is later.")}{" "}
            {orderSource.planFinish ? <strong>{t("The order's plan finishes on {date}.", { date: formatDate(orderSource.planFinish) })}</strong> : null}</span>
          {orderSource.order.lines.filter((line) => line.part_id).length > 1 ? (
            <Select aria-label={t("Part")} className="ls-select" value={orderSource.line.id} disabled={fromOrder.isPending}
              onChange={(event) => {
                const orderLineId = event.target.value;
                guardUnsaved(() => fromOrder.mutate({ orderId: orderSource.order.id, orderLineId }));
              }}>
              {orderSource.order.lines.filter((line) => line.part_id).map((line) =>
                <option key={line.id} value={line.id}>{line.line_number}. {line.part_number_text}</option>)}
            </Select>
          ) : null}
        </div>
      ) : null}
      {fromOrder.isPending ? <p className="small muted" role="status">{t("Building the line from the order…")}</p> : null}
      {fromOrder.isError ? <p className="error-text" role="alert">{t("Could not build the line from the order:")} {errorText(fromOrder.error)}</p> : null}
      {save.isError ? <p className="error-text" role="alert">{t("Could not save:")} {errorText(save.error)}</p> : null}
      {open.isError ? <p className="error-text" role="alert">{t("Could not open the line:")} {errorText(open.error)}</p> : null}
      {fromFactory.isError ? <p className="error-text" role="alert">{t("Could not load machines:")} {errorText(fromFactory.error)}</p> : null}
      {remove.isError ? <p className="error-text" role="alert">{t("Could not delete:")} {errorText(remove.error)}</p> : null}

      <div className="ls-layout">
        <aside className="ls-palette card compact" aria-label={t("Blocks you can add")}>
          <h2 className="section-title">{t("Add")}</h2>
          {PALETTE.map((item) => (
            <button key={item} type="button" className="ls-palette-item" draggable
              onDragStart={(event) => { event.dataTransfer.setData("application/x-line-block", item); event.dataTransfer.effectAllowed = "copy"; }}
              onClick={() => addBlock(item)}>
              <span className={`ls-palette-mark ls-palette-${item === "source" || item === "sink" ? item : "machine"}`} aria-hidden="true" />
              {t(paletteLabel(item))}
            </button>
          ))}
          <p className="small muted ls-legend">
            <span><i className="ls-state-running" /> {t("Running")}</span>
            <span><i className="ls-state-setup" /> {t("Setup")}</span>
            <span><i className="ls-state-idle" /> {t("Idle")}</span>
            <span><i className="ls-state-down" /> {t("Down")}</span>
          </p>
        </aside>

        <div className="ls-canvas-wrap card">
          <LineCanvas key={canvasSession} design={design} onChange={changeDesign} selection={selection} playback={playback}
            onViewportChange={trackViewport}
            onSelect={(next) => { setSelection(next); if (next) setTab("settings"); }}
            onDropItem={(item, x, y) => addBlock(item, x, y)} />
        </div>

        <aside className="ls-side card compact" aria-label={t("Line details")}>
          <div className="tabs" role="tablist" aria-label={t("Line details")}>
            {(["settings", "jobs", "results"] as Tab[]).map((key) => (
              <button key={key} type="button" role="tab" className="tab" aria-selected={tab === key} onClick={() => setTab(key)}>
                {key === "settings" ? t("Settings") : key === "jobs" ? t("Jobs ({count})", { count: design.jobs.length }) : t("Results")}
              </button>
            ))}
          </div>
          {tab === "settings" ? (
            <SettingsPanel design={design} selection={selection} onChange={changeDesign} onSelect={setSelection} problems={problems} />
          ) : tab === "jobs" ? (
            <JobsPanel design={design} onChange={changeDesign} />
          ) : (
            <ResultsPanel result={result} design={design} unreachableNames={unreachableNames} showDue={!orderSource} />
          )}
        </aside>
      </div>

      <Dialog open={confirm !== null} title={confirm ? t(confirm.title) : ""} onClose={() => setConfirm(null)}
        footer={<>
          <button type="button" className="button" onClick={() => setConfirm(null)}>{t("Cancel")}</button>
          <button type="button" className={`button ${confirm?.danger ? "button-danger" : "button-primary"}`}
            onClick={() => { const action = confirm?.run; setConfirm(null); action?.(); }}>{confirm ? t(confirm.confirmLabel) : null}</button>
        </>}>
        <p>{confirm?.message}</p>
      </Dialog>
      <ConfirmDialog open={blocker.state === "blocked" || logOut !== null} title={t("Discard changes?")}
        message={t("This line has changes that are not saved.")} confirmLabel={t("Discard changes")} danger
        onClose={() => { setLogOut(null); if (blocker.state === "blocked") blocker.reset(); }}
        onConfirm={() => { if (blocker.state === "blocked") blocker.proceed(); else logOut?.(); }} />
    </div>
  );
}

/** How many sorted times are at or before `limit`. */
function countUpTo(times: number[], limit: number): number {
  let low = 0, high = times.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (times[middle] <= limit) low = middle + 1;
    else high = middle;
  }
  return low;
}
