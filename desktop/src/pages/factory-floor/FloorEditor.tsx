import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { useBlocker } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { FloorCatalogItem, FloorDocument, FloorLayout, FloorMachine, FloorOut, FloorSite, LayoutMachine, MachineOut } from "../../api/types";
import { ConfirmDialog } from "../../components/Dialog";
import { Icon } from "../../shell/icons";
import { useThemeStore } from "../../theme/theme-store";
import { ROADSIDE } from "./campus/hall";
import { createEditMode, type EditMode, type EditReports } from "./campus/edit-mode";
import type { CampusView } from "./campus/campus-view";
import { FloorScene, type FloorSceneEditing } from "./FloorScene";
import { draftReducer, footprint, isMachine, layoutProblems, newItem, placementProblems, removeItem, replaceItem, sameDocument, startDraft, wallRun, type FloorItem } from "./editor-model";
import { floorKey, statusNames } from "./model";
import { errorText } from "../../components/server-text";
import { useText } from "../../i18n/locale";
import { nameText } from "../../i18n/names";

type Cell = [number, number];
type Armed = { entry: FloorCatalogItem; existing?: LayoutMachine; item: FloorItem };
type Gesture = { item: FloorItem; start: Cell; offset: Cell; wall: boolean };
const textTarget = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest("input, textarea, select, [contenteditable=true], [role=combobox]"));
const arrows: Record<string, Cell> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const DRAG_STARTS = 6; // pixels

function HistoryIcon({ redo = false }: { redo?: boolean }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
    style={redo ? { transform: "scaleX(-1)" } : undefined}><path d="M8.5 14 4 9.5 8.5 5M4 9.5h10a5 5 0 0 1 0 10h-3" /></svg>;
}

/** Drawn when it is scrolled into sight, from the real 3D model. */
function ItemPicture({ mode, item }: { mode: EditMode; item: FloorItem }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const dark = useThemeStore((state) => state.theme) === "dark";
  const latest = useRef(item);
  latest.current = item;
  const look = isMachine(item) ? item.machine_type : item.kind;
  useEffect(() => {
    const watch = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      watch.disconnect();
      mode.picture(latest.current, canvas.current!, dark);
    }, { rootMargin: "120px" });
    watch.observe(canvas.current!);
    return () => watch.disconnect();
  }, [mode, look, dark]);
  return <canvas ref={canvas} className="floor-palette-picture" aria-hidden="true" />;
}

/** Press it and then a cell, or drag it onto the floor. */
function PaletteItem({ item, label, title, note, pressed, disabled, mode, onArm, onDisarm }: {
  item: FloorItem; label: string; title: string; note: string; pressed: boolean; disabled: boolean; mode: EditMode | null; onArm: () => void; onDisarm: () => void;
}) {
  const from = useRef<{ x: number; y: number; dragging: boolean } | null>(null);
  const dragged = useRef(false);
  return <button className="floor-palette-item" type="button" draggable={!disabled && !mode} disabled={disabled} aria-label={label} aria-pressed={pressed}
    onClick={() => { if (dragged.current) dragged.current = false; else if (pressed) onDisarm(); else onArm(); }}
    onDragStart={(event) => { onArm(); event.dataTransfer.setData("text/plain", item.id); event.dataTransfer.effectAllowed = "copy"; }}
    {...(mode && {
      onPointerDown: (event) => { dragged.current = false; from.current = event.button === 0 ? { x: event.clientX, y: event.clientY, dragging: false } : null; },
      onPointerMove: (event) => {
        const start = from.current;
        if (!start) return;
        if (!start.dragging) {
          if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < DRAG_STARTS) return;
          start.dragging = dragged.current = true;
          event.currentTarget.setPointerCapture(event.pointerId);
          onArm();
        }
        mode.carry(event.nativeEvent, false);
      },
      onPointerUp: (event) => {
        if (from.current?.dragging && !mode.carry(event.nativeEvent, true)) onDisarm();
        from.current = null;
      },
      onPointerCancel: () => { if (from.current?.dragging) onDisarm(); from.current = null; },
    } satisfies React.ButtonHTMLAttributes<HTMLButtonElement>)}>
    {mode && <ItemPicture mode={mode} item={item} />}
    <span className="floor-palette-name">{title}</span><small>{note}</small>
  </button>;
}

const Palette = memo(function Palette({ catalog, unplaced, armed, disabled, mode, onArm, onDisarm }: {
  catalog: FloorCatalogItem[]; unplaced: MachineOut[]; armed: string | null; disabled: boolean; mode: EditMode | null;
  onArm: (entry: FloorCatalogItem, existing?: LayoutMachine) => void; onDisarm: () => void;
}) {
  const t = useText();
  const samples = useMemo(() => new Map(catalog.map((entry) => [entry, newItem(entry, [], { x: 0, y: 0 })])), [catalog]);
  return <>
    {unplaced.length > 0 && <section><h3>{t("Unplaced machines")}</h3><div className="floor-palette-items">{unplaced.map((machine) => {
      const entry = catalog.find((part) => part.category === "Machines" && part.kind === machine.machine_type) ??
        { kind: machine.machine_type, label: machine.machine_type, category: "Machines" as const, width: 12, height: 9, solid: true, resizable: false };
      const existing: LayoutMachine = { id: machine.id, code: machine.code, name: machine.name, machine_type: machine.machine_type, x: 0, y: 0, rotation: 0 };
      return <PaletteItem key={machine.id} item={existing} label={t("Place {name}", { name: machine.code })} title={machine.code} note={nameText(machine.name)}
        pressed={armed === machine.id} disabled={disabled} mode={mode} onArm={() => onArm(entry, existing)} onDisarm={onDisarm} />;
    })}</div></section>}
    {(["Machines", "Structure", "Furniture", "Markings"] as const).map((category) => <section key={category}>
      <h3>{t(category)}</h3><div className="floor-palette-items">{catalog.filter((entry) => entry.category === category).map((entry) =>
        <PaletteItem key={entry.kind} item={samples.get(entry)!} label={t("Add {name}", { name: t(entry.label) })} title={t(entry.label)} note={t("{size} cells", { size: `${entry.width} × ${entry.height}` })}
          pressed={armed === entry.kind} disabled={disabled} mode={mode} onArm={() => onArm(entry)} onDisarm={onDisarm} />)}</div>
    </section>)}
  </>;
});

/** Every item on the floor as a button behind the picture, for the keyboard and screen readers. */
const ItemButtons = memo(function ItemButtons({ items, machines, selected, onSelect, onFocus }: {
  items: FloorItem[]; machines: FloorMachine[]; selected: string | null; onSelect: (id: string) => void; onFocus: (id: string | null) => void;
}) {
  const t = useText();
  const statuses = new Map(machines.map((machine) => [machine.id, machine.status]));
  return <div className="campus-spots" role="group" aria-label={t("Items on the floor")}>
    {items.map((item) => <button key={item.id} type="button" className="campus-spot floor-item-button" data-floor-item={item.id} aria-pressed={selected === item.id}
      aria-label={isMachine(item) ? `${nameText(item.name)}, ${t(statusNames[statuses.get(item.id) ?? "idle"])}` : nameText(item.name)}
      onClick={() => onSelect(item.id)} onFocus={() => onFocus(item.id)} onBlur={() => onFocus(null)} />)}
  </div>;
});

export function FloorEditor({ initial, liveMachines, onClose, campus }: {
  initial: FloorLayout; liveMachines: FloorMachine[]; onClose(): void;
  /** The live 3D factory to edit in, with a null view while it is still being built. Without it the drawn floor is used. */
  campus?: { view: CampusView | null; site: FloorSite | null | undefined };
}) {
  const t = useText();
  const [state, dispatch] = useReducer(draftReducer, initial, startDraft);
  const [catalog, setCatalog] = useState(initial.catalog);
  const root = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [ghost, setGhost] = useState<FloorItem | null>(null);
  const [armed, setArmedState] = useState<Armed | null>(null);
  const armedRef = useRef<Armed | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const [cursor, setCursor] = useState<Cell>([20, 30]);
  const [byKeys, setByKeys] = useState(false); // the arrow keys moved the cursor last
  const [problem, setProblem] = useState("");
  const [exitRequested, setExitRequested] = useState(false);
  const [leaveAction, setLeaveAction] = useState<(() => void) | null>(null);
  const [mode, setMode] = useState<EditMode | null>(null);
  const theme = useThemeStore((s) => s.theme);
  const client = useQueryClient();
  const allMachines = useQuery({ queryKey: ["machines"], queryFn: ({ signal }) => apiFetch<MachineOut[]>("/machines", { signal }) });
  const doc = state.present;
  const dirty = useMemo(() => !sameDocument(doc, state.saved), [doc, state.saved]);
  // Compares every item with every other, so only when the draft itself changes.
  const errors = useMemo(() => layoutProblems(doc, catalog), [doc, catalog, t]);
  const items = useMemo<FloorItem[]>(() => [...doc.machines, ...doc.decor], [doc]);
  const item = items.find((part) => part.id === selected);
  const ghostProblem = useMemo(() => (ghost ? placementProblems(doc, ghost, catalog)[0] ?? null : null), [doc, ghost, catalog]);
  const setArmed = (value: Armed | null) => { armedRef.current = value; setArmedState(value); };
  const sceneMachines = useMemo<FloorMachine[]>(() => placedMachines(doc, liveMachines), [doc, liveMachines]);
  const save = useMutation({
    mutationFn: () => apiFetch<FloorLayout>("/floor/layout", { method: "PUT", body: { ...doc, revision: state.revision } }),
    onSuccess: (layout) => {
      dispatch({ type: "saved", layout });
      setCatalog(layout.catalog);
      client.setQueryData(["floor-layout"], layout);
      // The page behind shows the saved floor at once, not first the old one.
      client.setQueryData<FloorOut>(floorKey, (floor) => floor && { ...floor, layout, machines: placedMachines(layout, floor.machines) });
      void client.invalidateQueries({ queryKey: floorKey });
      void client.invalidateQueries({ queryKey: ["machines"] });
      void client.invalidateQueries({ queryKey: ["p5", "machine"] });
      setProblem("");
    },
  });
  const blocker = useBlocker(dirty || save.isPending);

  useEffect(() => {
    if (!dirty && !save.isPending) return;
    const unload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    const logout = (event: Event) => {
      event.preventDefault();
      if (save.isPending) { setProblem(t("Wait for the save to finish before leaving.")); return; }
      setLeaveAction(() => (event as CustomEvent<{ proceed(): void }>).detail.proceed);
    };
    window.addEventListener("beforeunload", unload);
    window.addEventListener("workspace-leave", logout);
    return () => { window.removeEventListener("beforeunload", unload); window.removeEventListener("workspace-leave", logout); };
  }, [dirty, save.isPending, t]);

  useEffect(() => {
    if (blocker.state === "blocked" && !dirty && !save.isPending) blocker.proceed();
  }, [blocker, dirty, save.isPending]);

  const cancelGesture = () => { gesture.current = null; setGhost(null); };
  const commit = (next: FloorDocument) => { dispatch({ type: "commit", document: next }); setProblem(""); save.reset(); };
  const updateItem = (next: FloorItem) => {
    const invalid = placementProblems(doc, next, catalog);
    if (invalid.length) { setProblem(invalid[0]); return false; }
    commit(replaceItem(doc, next));
    return true;
  };
  const arm = (entry: FloorCatalogItem, existing?: LayoutMachine) => {
    cancelGesture();
    const next = existing ? { ...existing, x: cursor[0], y: cursor[1] } : newItem(entry, [...doc.machines, ...(allMachines.data ?? [])], { x: cursor[0], y: cursor[1] });
    setArmed({ entry, existing, item: next }); setGhost(next); setSelected(null); setProblem("");
    root.current?.parentElement?.querySelector<HTMLElement | SVGSVGElement>(".floor-model")?.focus({ preventScroll: true });
  };
  const disarm = () => { cancelGesture(); setArmed(null); };
  const atCell = (cell: Cell, moving = gesture.current): FloorItem | null => {
    if (moving) return moving.wall && !isMachine(moving.item) ? wallRun(moving.item, moving.start, cell) :
      { ...moving.item, x: cell[0] - moving.offset[0], y: cell[1] - moving.offset[1] };
    return armedRef.current ? { ...armedRef.current.item, x: cell[0], y: cell[1] } : null;
  };
  const place = (next: FloorItem | null) => {
    if (!next) return;
    if (updateItem(next)) { setSelected(next.id); setArmed(null); setGhost(null); }
  };
  const rotate = () => {
    const next = ghost ?? item;
    if (!next || save.isPending) return;
    const rotated = { ...next, rotation: ((next.rotation + 90) % 360) as FloorItem["rotation"] };
    if (armedRef.current) { setArmed({ ...armedRef.current, item: rotated }); setGhost(rotated); }
    else if (!gesture.current) updateItem(rotated);
  };
  const remove = () => { if (item && !save.isPending) { commit(removeItem(doc, item.id)); setSelected(null); cancelGesture(); } };
  const history = (type: "undo" | "redo") => { if (!save.isPending) { cancelGesture(); setArmed(null); setProblem(""); save.reset(); dispatch({ type }); } };
  const keyDown = (event: KeyboardEvent) => {
    if (textTarget(event.target) || save.isPending) return;
    const key = event.key.toLowerCase();
    if ((event.ctrlKey || event.metaKey) && (key === "z" || key === "y")) {
      event.preventDefault(); history(key === "y" || event.shiftKey ? "redo" : "undo");
    } else if (!event.ctrlKey && !event.metaKey && !event.altKey) {
      if (key === "r") { event.preventDefault(); rotate(); }
      if (key === "delete" || key === "backspace") { event.preventDefault(); remove(); }
      if (key === "escape") { if (ghost || armed) disarm(); else setSelected(null); }
      // The 3D picture and the buttons behind it. The drawn floor reports its own keys.
      const target = event.target as Element;
      if (campus && (target.matches(".floor-model") || (target.matches("[data-floor-item]") && (byKeys || arrows[event.key])))) sceneKey(event);
    }
  };
  const sceneKey = (event: Pick<KeyboardEvent, "key" | "preventDefault">) => {
    if (arrows[event.key]) {
      event.preventDefault();
      const [dx, dy] = arrows[event.key];
      const next: Cell = [Math.max(0, Math.min(doc.columns - 1, cursor[0] + dx)), Math.max(0, Math.min(doc.rows - 1, cursor[1] + dy))];
      setCursor(next); setGhost(atCell(next)); setByKeys(true);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      place(atCell(cursor) ?? (item ? { ...item, x: cursor[0], y: cursor[1] } : null));
    }
  };
  const sceneEditor: FloorSceneEditing = {
    selected, ghost, cursor, disabled: save.isPending, valid: !ghostProblem,
    onDown(cell, id) {
      setCursor(cell); setByKeys(false);
      const target = items.find((entry) => entry.id === id);
      if (armedRef.current) {
        const next = atCell(cell)!;
        gesture.current = { item: next, start: cell, offset: [0, 0], wall: !isMachine(next) && next.kind === "wall" };
        setGhost(next);
      } else if (target) {
        setArmed(null); setSelected(target.id);
        gesture.current = { item: target, start: cell, offset: [cell[0] - target.x, cell[1] - target.y], wall: false };
        setGhost(target);
      } else { setSelected(null); cancelGesture(); }
    },
    onMove(cell) { setCursor(cell); setByKeys(false); setGhost(atCell(cell)); },
    onUp(cell) { if (gesture.current) { const next = atCell(cell); gesture.current = null; place(next); if (!armedRef.current) setGhost(null); } },
    onDrop(cell) { place(atCell(cell)); },
    onCancel: cancelGesture,
    onKeyDown(event) { if (event.target === event.currentTarget && !save.isPending) sceneKey(event); },
  };
  const leave = () => { if (save.isPending) return; if (dirty) setExitRequested(true); else onClose(); };
  const unplaced = useMemo(() => (allMachines.data ?? []).filter((machine) => !doc.machines.some((placed) => placed.id === machine.id)), [allMachines.data, doc.machines]);
  const select = (id: string) => {
    if (save.isPending) return;
    const chosen = items.find((part) => part.id === id);
    if (chosen) setCursor([chosen.x, chosen.y]); // the arrow keys start where it stands
    setSelected(id); setByKeys(false); setArmed(null); cancelGesture();
  };

  // What the picture and the palette call; they are not drawn again for a new function.
  const latest = useRef({ ...sceneEditor, keyDown, arm, disarm, select });
  latest.current = { ...sceneEditor, keyDown, arm, disarm, select };
  const onArm = useCallback((entry: FloorCatalogItem, existing?: LayoutMachine) => latest.current.arm(entry, existing), []);
  const onDisarm = useCallback(() => latest.current.disarm(), []);
  const onSelect = useCallback((id: string) => latest.current.select(id), []);
  useEffect(() => {
    const page = root.current!.parentElement!; // the picture lies beside this element
    const listen = (event: KeyboardEvent) => latest.current.keyDown(event);
    page.addEventListener("keydown", listen);
    return () => page.removeEventListener("keydown", listen);
  }, []);

  // ---- the live 3D factory ----
  const bar = useRef<HTMLDivElement>(null);
  const tag = useRef<HTMLParagraphElement>(null);
  const side = useRef<HTMLElement>(null);
  const focused = useRef<string | null>(null);
  const placeBeside = useRef<EditReports["onDrawing"]>(() => undefined);
  placeBeside.current = (outlineOf) => {
    const page = root.current?.parentElement;
    if (!page) return;
    const [width, height] = [page.clientWidth, page.clientHeight];
    const covered = side.current && side.current.offsetWidth < width * 0.6 ? side.current.offsetLeft + side.current.offsetWidth : 0;
    const panel = root.current!.querySelector<HTMLElement>(".floor-editor-item");
    const beside = (element: HTMLElement | null, id: string | null | undefined) => {
      const outline = id ? outlineOf(id) : null;
      if (!element) return;
      element.toggleAttribute("data-shown", Boolean(outline));
      if (!outline) return;
      const [half, tall] = [element.offsetWidth / 2, element.offsetHeight];
      const y = Math.max(tall + 10, Math.min(height - 70, outline.top - 12));
      const end = panel && y > panel.offsetTop && y - tall < panel.offsetTop + panel.offsetHeight ? panel.offsetLeft : width;
      const x = Math.max(covered + half + 10, Math.min(end - half - 10, (outline.left + outline.right) / 2));
      element.style.transform = `translate(${Math.round(x - half)}px, ${Math.round(y - tall)}px)`;
    };
    beside(bar.current, ghost ? null : selected);
    beside(tag.current, ghostProblem ? ghost?.id : null);
    const ring = focused.current && root.current!.querySelector<HTMLElement>(`[data-floor-item="${CSS.escape(focused.current)}"]`);
    const outline = ring && outlineOf(focused.current!);
    if (ring && outline) Object.assign(ring.style, { transform: `translate(${outline.left}px, ${outline.top}px)`, width: `${outline.right - outline.left}px`, height: `${outline.bottom - outline.top}px` });
  };
  const view = campus?.view;
  const site = campus?.site;
  useLayoutEffect(() => {
    if (!view) return;
    view.setEditor((stage) => {
      const next = createEditMode(stage, {
        onDown: (cell, id) => latest.current.onDown(cell, id), onMove: (cell) => latest.current.onMove(cell), onUp: (cell) => latest.current.onUp(cell),
        onDrop: (cell) => latest.current.onDrop(cell), onCancel: () => latest.current.onCancel(), onDrawing: (outlineOf) => placeBeside.current(outlineOf),
      });
      setMode(next);
      return next;
    });
    return () => { view.setEditor(null); setMode(null); };
  }, [view]);
  // The floor first, so that a dropped item settles where it now belongs.
  useLayoutEffect(() => { if (mode && site !== undefined) view?.setFloor(sceneMachines, { ...doc, catalog }, site); }, [mode, view, sceneMachines, doc, catalog, site]);
  useLayoutEffect(() => mode?.show({
    selected, ghost, fits: !ghostProblem, armed: armed?.item ?? null, cursor: byKeys && !ghost ? cursor : null, disabled: save.isPending, dark: theme === "dark",
  }), [mode, selected, ghost, ghostProblem, armed, byKeys, cursor, save.isPending, theme]);
  const onFocusItem = useCallback((id: string | null) => {
    if (id === null && focused.current) root.current?.querySelector<HTMLElement>(`[data-floor-item="${CSS.escape(focused.current)}"]`)?.removeAttribute("style");
    focused.current = id;
    mode?.redraw(); // puts the ring in place
  }, [mode]);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (campus) heading.current?.focus({ preventScroll: true }); }, []); // the button that was pressed is gone

  let notice: ReactNode = t("Drag an item to move it, or the floor to turn the view. Right-drag pans, scrolling zooms.");
  if (!campus) notice = t("R rotates · Delete removes · Ctrl/Cmd+Z undoes · Right-drag pans · Alt+arrows orbit");
  if (byKeys && !armed) notice = t("Column {column}, row {row}", { column: cursor[0] + 1, row: cursor[1] + 1 });
  if (armed) notice = !isMachine(armed.item) && armed.item.kind === "wall" ? t("Drag along the floor to draw the wall.") : t("Placing {name}. Click a cell or use arrows and Enter.", { name: t(armed.entry.label) });
  if (ghost && ghostProblem) notice = ghostProblem;
  if (problem) notice = problem;
  if (save.isError) notice = t("Save failed: {error} Your draft is still open.", { error: errorText(save.error) });
  const failed = save.isError || Boolean(problem);

  return <div ref={root} className="floor-editor" role="region" aria-label={t("Floor editor")}>
    {campus
      ? <ItemButtons items={items} machines={liveMachines} selected={selected} onSelect={onSelect} onFocus={onFocusItem} />
      : <FloorScene machines={sceneMachines} approvals={0} active={selected} onInspect={select} onHover={() => undefined}
          arrival={null} layout={{ ...doc, catalog }} editor={sceneEditor} />}
    <aside ref={side} className="floor-side floor-editor-side" aria-label={t("Item palette")}>
      <header>
        <div><h1 ref={heading} tabIndex={-1}>{t("Edit floor")}</h1>
          <span className="floor-editor-state" role="status" data-dirty={dirty || undefined}>{save.isPending ? t("Saving…") : dirty ? t("Unsaved changes") : t("All changes saved")}</span></div>
        <div className="floor-editor-history">
          <button className="icon-button" type="button" disabled={!state.past.length || save.isPending} onClick={() => history("undo")} aria-label={t("Undo")} data-tooltip={`${t("Undo")} · Ctrl+Z`}><HistoryIcon /></button>
          <button className="icon-button" type="button" disabled={!state.future.length || save.isPending} onClick={() => history("redo")} aria-label={t("Redo")} data-tooltip={`${t("Redo")} · Ctrl+Y`}><HistoryIcon redo /></button>
        </div>
      </header>
      <div className="floor-palette">
        <Palette catalog={catalog} unplaced={unplaced} armed={armed ? armed.existing?.id ?? armed.entry.kind : null} disabled={save.isPending} mode={mode} onArm={onArm} onDisarm={onDisarm} />
        {allMachines.isError && <p role="alert" className="error-text">{t("Could not load unplaced machines.")} <button type="button" className="button button-small" onClick={() => void allMachines.refetch()}>{t("Retry")}</button></p>}
        <FloorSize key={`${doc.columns}/${doc.rows}`} doc={doc} disabled={save.isPending} onResize={(next) => {
          const invalid = layoutProblems(next, catalog).filter((error) => error.startsWith(t("Outside the floor: {name}", { name: "" })) || error === t("Floor dimensions must be 1–10,000 cells."));
          if (invalid.length) setProblem(t("Resize blocked. {reason}", { reason: invalid[0] })); else commit(next);
        }} />
      </div>
      {errors.length > 0 && <details className="floor-editor-issues" role="alert"><summary>{t(errors.length === 1 ? "1 layout issue to resolve before Save" : "{count} layout issues to resolve before Save", { count: errors.length })}</summary><ul>{errors.slice(0, 12).map((error, i) => <li key={i}>{error}</li>)}</ul></details>}
      <footer>
        <button className="button button-primary" type="button" disabled={!dirty || errors.length > 0 || save.isPending || Boolean(ghost)} onClick={() => save.mutate()}>{t("Save")}</button>
        <button className="button" type="button" disabled={save.isPending} onClick={() => { dispatch({ type: "cancel" }); onClose(); }}>{t("Cancel")}</button>
        <button className="button" type="button" disabled={save.isPending} onClick={leave}>{t("Exit edit mode")}</button>
      </footer>
    </aside>
    {item && <ItemProperties key={item.id} item={item} catalog={catalog} disabled={save.isPending} status={liveMachines.find((machine) => machine.id === item.id)?.status ?? "idle"}
      onChange={updateItem} onClose={() => setSelected(null)}>
      {!campus && <div className="floor-editor-actions">
        <button className="button button-small" type="button" disabled={save.isPending} onClick={rotate}>{t("Rotate 90°")}</button>
        <button className="button button-small" type="button" disabled={save.isPending} onClick={remove}>{t("Remove")}</button>
      </div>}
      {campus && !isMachine(item) && ROADSIDE.includes(item.kind) && <p className="floor-editor-hint">{t("Outside the hall this shows only while you edit. The surroundings are drawn separately.")}</p>}
    </ItemProperties>}
    {campus && <>
      <div ref={bar} className="floor-item-bar" role="group" aria-label={t("Selected item")}>
        <button type="button" disabled={save.isPending || !item} onClick={rotate} aria-label={t("Rotate 90°")} data-tooltip={`${t("Rotate 90°")} · R`}><Icon name="rotate-right" size={17} /><span>{t("Rotate")}</span></button>
        <button type="button" data-tone="danger" disabled={save.isPending || !item} onClick={remove} aria-label={t("Remove")} data-tooltip={`${t("Remove")} · Delete`}><Icon name="close" size={16} /><span>{t("Remove")}</span></button>
      </div>
      <p ref={tag} className="floor-item-tag" aria-hidden="true">{ghostProblem}</p>
    </>}
    <div className="floor-editor-notice" role={failed ? "alert" : "status"} data-tone={failed || ghostProblem ? "danger" : undefined}>
      <p>{notice}</p>
      {armed && <>
        {(isMachine(armed.item) || armed.item.kind !== "wall") && <button type="button" className="button button-small" onClick={rotate}>{t("Rotate 90°")}</button>}
        <button type="button" className="button button-small" onClick={disarm}>{t("Stop placing")}</button>
      </>}
    </div>
    <ConfirmDialog open={!save.isPending && (exitRequested || blocker.state === "blocked" || Boolean(leaveAction))}
      title={t("Discard unsaved floor changes?")} message={t("Your draft will be discarded. The last saved layout will be kept.")} confirmLabel={t("Discard changes")} danger
      onClose={() => { setExitRequested(false); setLeaveAction(null); if (blocker.state === "blocked") blocker.reset(); }}
      onConfirm={() => { if (blocker.state === "blocked") blocker.proceed(); else { onClose(); leaveAction?.(); } }} />
  </div>;
}

const placedMachines = (doc: FloorDocument, live: FloorMachine[]): FloorMachine[] => doc.machines.map((machine) => ({
  status: "idle", current_order_number: null, part_count: 0, utilisation_today: 0,
  ...live.find((known) => known.id === machine.id), ...machine,
  floor_x: doc.origin_x + machine.x * 10, floor_y: doc.origin_y + machine.y * 10,
}));

function FloorSize({ doc, disabled, onResize }: { doc: FloorDocument; disabled: boolean; onResize: (next: FloorDocument) => void }) {
  const t = useText();
  return <details className="floor-size"><summary>{t("Floor size")}<span>{t("{size} cells", { size: `${doc.columns} × ${doc.rows}` })}</span></summary>
    <form onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      onResize({ ...doc, columns: Number(fields.get("columns")), rows: Number(fields.get("rows")) });
    }}>
      <div className="grid-2">
        <div className="field"><label htmlFor="floor-columns">{t("Width (cells)")}</label><input id="floor-columns" name="columns" type="number" required min={1} max={10000} step={1} defaultValue={doc.columns} disabled={disabled} /></div>
        <div className="field"><label htmlFor="floor-rows">{t("Depth (cells)")}</label><input id="floor-rows" name="rows" type="number" required min={1} max={10000} step={1} defaultValue={doc.rows} disabled={disabled} /></div>
      </div>
      <button className="button button-small" disabled={disabled}>{t("Resize floor")}</button>
    </form>
  </details>;
}

function ItemProperties({ item, catalog, disabled, status, onChange, onClose, children }: {
  item: FloorItem; catalog: FloorCatalogItem[]; disabled: boolean; status: FloorMachine["status"]; onChange: (next: FloorItem) => boolean; onClose: () => void; children: ReactNode;
}) {
  const t = useText();
  const entry = catalog.find((part) => part.kind === (isMachine(item) ? item.machine_type : item.kind) && (part.category === "Machines") === isMachine(item));
  const [columns, rows] = footprint({ ...item, rotation: 0 }, catalog);
  return <aside className="floor-editor-item" aria-label={t("Layout properties")}>
    <header><div><small>{t(entry?.label ?? (isMachine(item) ? item.machine_type : item.kind))}</small><h2>{t("Selected item")}</h2></div>
      <button type="button" className="icon-button" onClick={onClose} aria-label={t("Close")}><Icon name="close" /></button></header>
    <div className="field"><label htmlFor="floor-item-name">{t("Name")}</label><input key={item.name} id="floor-item-name" defaultValue={item.name} maxLength={120} disabled={disabled}
      onBlur={(e) => { if (!onChange({ ...item, name: e.target.value.trim() })) e.target.value = item.name; }} /></div>
    {isMachine(item) && <>
      <div className="field"><label htmlFor="floor-machine-code">{t("Machine code")}</label><input key={item.code} id="floor-machine-code" defaultValue={item.code} maxLength={30} disabled={disabled}
        onBlur={(e) => { if (!onChange({ ...item, code: e.target.value.trim() })) e.target.value = item.code; }} /></div>
      <div className="field"><label htmlFor="floor-machine-type">{t("Machine type")}</label><input key={item.machine_type} id="floor-machine-type" list="floor-machine-types" defaultValue={item.machine_type} maxLength={40} disabled={disabled}
        onBlur={(e) => { if (!onChange({ ...item, machine_type: e.target.value.trim() })) e.target.value = item.machine_type; }} />
        <datalist id="floor-machine-types">{catalog.filter((e) => e.category === "Machines").map((e) => <option key={e.kind} value={e.kind} />)}</datalist></div>
    </>}
    {!isMachine(item) && entry?.resizable && <div className="grid-2">{(["width", "height"] as const).filter((axis) => item.kind !== "wall" || axis === "width").map((axis) =>
      <div className="field" key={axis}><label htmlFor={`floor-item-${axis}`}>{axis === "width" && item.kind === "wall" ? t("Wall length") : axis === "width" ? t("Width") : t("Depth")} {t("(cells)")}</label>
        <input key={item[axis]} id={`floor-item-${axis}`} type="number" min={1} max={10000} defaultValue={item[axis]} disabled={disabled}
          onBlur={(e) => { if (!onChange({ ...item, [axis]: Number(e.target.value) })) e.target.value = String(item[axis]); }} /></div>)}</div>}
    <ul className="floor-item-facts">
      <li>{t("Size: {size}", { size: t("{size} cells", { size: `${columns} × ${rows}` }) })}</li>
      <li>{t("Rotation:")} {item.rotation}°</li>
      {isMachine(item) && <li>{t("Production status:")} {t(statusNames[status])}</li>}
    </ul>
    {children}
    {isMachine(item) && <p className="floor-editor-hint">{t("Removing this item leaves its production record and history intact.")}</p>}
    <details><summary>{t("Details")}</summary>
      <p className="floor-editor-hint">{t("Column {column}, row {row}", { column: item.x + 1, row: item.y + 1 })}</p>
      <p className="floor-editor-hint">{t("Type:")} {isMachine(item) ? item.machine_type : item.kind}</p>
      <p className="floor-editor-hint">ID <code className="floor-item-id">{item.id}</code></p></details>
  </aside>;
}
