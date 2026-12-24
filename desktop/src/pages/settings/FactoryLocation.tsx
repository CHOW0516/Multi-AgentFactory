// Settings > Factory location: find the real building on the map, so that the factory floor shows its real surroundings.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { ApiError, apiFetch } from "../../api/client";
import type { FloorSite, SiteArea, SiteBuilding, SiteChoice, SitePlace, SiteRect } from "../../api/types";
import { ConfirmDialog } from "../../components/Dialog";
import { EmptyState, ErrorState, LoadingSkeleton, QueryState } from "../../components/QueryState";
import { errorText } from "../../components/server-text";
import { useText } from "../../i18n/locale";
import { Icon } from "../../shell/icons";
import { FIRST_VIEW, HALF, SiteMap, type MapView } from "./SiteMap";
import { onGlobe, streetSide } from "./site-map";
import "./factory-location.css";

const FARTHEST = 300; // metres: the server keeps what stands around this point, so the hall must be near it
const FEW = 5;
const KINDS: Record<SiteBuilding["kind"], string> = { industrial: "Industrial building", house: "House", tower: "Tower", other: "Building" };

/** `on` is the map it was chosen on; places are measured from the middle of that map. */
interface Choice { on: SiteArea; id: string | null; rect: SiteRect; front: SiteChoice["front"] }

/** The first answer of servers that hold the same map. One of them can hang or be full for hours, so the next is
 *  asked a second after a refusal or after five seconds of silence, twice around. */
async function askMap(urls: string[], request: RequestInit, signal?: AbortSignal): Promise<unknown> {
  const over = new AbortController();
  const stop = () => over.abort();
  const giveUp = setTimeout(stop, 30_000);
  signal?.addEventListener("abort", stop);
  let next: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise((resolve, reject) => {
      const tries = [...urls, ...urls];
      let open = 0;
      const ask = () => {
        const url = tries.shift();
        if (!url) { if (!open) reject(new Error("No map server answered")); return; }
        open += 1;
        clearTimeout(next);
        next = setTimeout(ask, 5000);
        fetch(url, { ...request, credentials: "omit", signal: over.signal }).then((response) => {
          if (!response.ok) throw new Error(`map server: ${response.status}`);
          return response.json();
        }).then(resolve, () => {
          open -= 1;
          clearTimeout(next);
          next = setTimeout(ask, 1000);
        });
      };
      over.signal.addEventListener("abort", () => reject(new Error("The map servers took too long")));
      ask();
    });
  } finally {
    clearTimeout(giveUp);
    clearTimeout(next);
    signal?.removeEventListener("abort", stop);
    stop(); // the slower servers need not go on
  }
}

/** The map services often turn away the shared address of our server, so they are asked from here and the server
 *  checks the answer. The server asks them itself only if that fails. */
async function viaHere<T>(path: string, body: object, ask: () => Promise<unknown>, signal?: AbortSignal): Promise<T> {
  let answer: unknown;
  try { answer = await ask(); } catch (error) { if (signal?.aborted) throw error; }
  if (answer) {
    try { return await apiFetch<T>(path, { method: "POST", body: { ...body, answer }, signal }); } catch (error) { if (signal?.aborted) throw error; }
  }
  return apiFetch<T>(path, { method: "POST", body, signal });
}

function searchPlaces(query: string, signal?: AbortSignal): Promise<SitePlace[]> {
  return viaHere("/floor/site/search", { query }, async () => {
    const { url } = await apiFetch<{ url: string | null }>("/floor/site/search/question", { method: "POST", body: { query }, signal });
    return url && askMap([url], {}, signal);
  }, signal);
}

function loadArea({ latitude, longitude }: { latitude: number; longitude: number }, signal?: AbortSignal): Promise<SiteArea> {
  const point = { latitude, longitude };
  return viaHere("/floor/site/area", point, async () => {
    const { urls, query } = await apiFetch<{ urls: string[]; query: string }>("/floor/site/question", { method: "POST", body: point, signal });
    return askMap(urls, { method: "POST", body: new URLSearchParams({ data: query }) }, signal);
  }, signal);
}

export function FactoryLocationTab() {
  const t = useText();
  const site = useQuery({ queryKey: ["floor-site"], queryFn: ({ signal }) => apiFetch<FloorSite | null>("/floor/site", { signal }), staleTime: Infinity });
  return <QueryState query={site}>{(current) => (
    <section className="card site-picker" aria-label={t("Factory location")}>
      <div>
        <h2>{t("Factory location")}</h2>
        <p className="muted">{t("Find your building on the map. The factory floor then shows the real streets and buildings around it.")}</p>
      </div>
      <Picker current={current} />
    </section>
  )}</QueryState>;
}

function Picker({ current }: { current: FloorSite | null }) {
  const t = useText();
  const cache = useQueryClient();
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [place, setPlace] = useState<(SitePlace & { nearby?: boolean }) | null>(null);
  const [view, setView] = useState<MapView>(FIRST_VIEW);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const [problem, setProblem] = useState("");
  const [removing, setRemoving] = useState(false);

  const search = useQuery({
    queryKey: ["site-search", query], enabled: query !== "", retry: false, staleTime: Infinity,
    queryFn: ({ signal }) => searchPlaces(query, signal),
  });
  const loading = useQuery({
    queryKey: ["site-area", place?.latitude, place?.longitude], enabled: place !== null, retry: false, staleTime: Infinity, placeholderData: place?.nearby ? keepPreviousData : undefined,
    queryFn: ({ signal }) => loadArea(place!, signal),
  });
  const area = place ? loading.data : undefined;
  const waiting = loading.isFetching;

  // The same building on a newly loaded map has the same number but lies somewhere else on it.
  const again = choice?.id ? area?.buildings.find((building) => building.id === choice.id) : undefined;
  const chosen: Choice | null = !choice || !area ? null : choice.on === area ? choice : again ? { ...choice, on: area, rect: again.rect } : null;
  const building = chosen?.id ? area?.buildings.find(({ id }) => id === chosen.id) : undefined;

  const saved = (next: FloorSite | null) => cache.setQueryData(["floor-site"], next);
  const save = useMutation({
    mutationFn: async (body: SiteChoice) => {
      const put = () => apiFetch<FloorSite>("/floor/site", { method: "PUT", body });
      try { return await put(); } catch (error) {
        if (!(error instanceof ApiError && error.status === 503)) throw error;
        await loadArea(body); // the server restarted and forgot the map
        return await put();
      }
    },
    onSuccess: saved,
  });
  const remove = useMutation({
    mutationFn: () => apiFetch("/floor/site", { method: "DELETE" }),
    onSuccess: () => { saved(null); save.reset(); },
  });

  function find(event: FormEvent) {
    event.preventDefault();
    const wanted = text.trim();
    if (wanted.length < 2) return;
    setPlace(null);
    setChoice(null);
    if (wanted === query && search.isError) void search.refetch();
    setQuery(wanted);
  }
  function show(next: SitePlace & { nearby?: boolean }) {
    setPlace(next);
    setView({ ...FIRST_VIEW, zoom: place ? view.zoom : FIRST_VIEW.zoom });
    setDrawing(false);
    setProblem("");
    save.reset();
  }
  /** Load the map around a point of the current one. */
  const lookAround = (x: number, z: number) => show({ label: place!.label, nearby: true, ...onGlobe(area!, x, z) });
  function pick(index: number) {
    const { id, rect } = area!.buildings[index];
    setProblem("");
    save.reset();
    setChoice({ on: area!, id, rect, front: streetSide(area!, rect) });
    const far = Math.hypot(rect.x, rect.z) > FARTHEST;
    if (far) lookAround(rect.x, rect.z);
    // Close enough to see the whole building and the arrow at its front
    setView((now) => ({ x: far ? 0 : rect.x, z: far ? 0 : rect.z, zoom: Math.min(now.zoom, HALF / Math.hypot(rect.width, rect.depth)), glide: !far }));
  }
  function draw(rect: SiteRect) {
    if (rect.width < 8 || rect.depth < 8 || rect.width > 600 || rect.depth > 600) { setProblem(t("Drag a box between 8 and 600 metres on each side.")); return; }
    if (Math.hypot(rect.x, rect.z) > FARTHEST) { setProblem(t("This is too far from the middle of the map. Press Search around here first.")); return; }
    setProblem("");
    save.reset();
    setDrawing(false);
    setChoice({ on: area!, id: null, rect, front: streetSide(area!, rect) });
  }
  function submit() {
    if (!chosen || !place || !area) return;
    const size = (value: number) => Math.min(600, Math.max(8, value));
    save.mutate({
      label: place.label.slice(0, 200), latitude: area.latitude, longitude: area.longitude, building_id: chosen.id, front: chosen.front,
      rect: { ...chosen.rect, width: size(chosen.rect.width), depth: size(chosen.rect.depth) },
    });
  }

  const name = (one: { kind: SiteBuilding["kind"]; rect: SiteRect }) => `${t(KINDS[one.kind] ?? KINDS.other)}, ${Math.round(one.rect.width)} × ${Math.round(one.rect.depth)} m`;
  const near = area ? area.buildings.map((one, index) => ({ one, index, away: Math.hypot(one.rect.x - view.x, one.rect.z - view.z) })).sort((a, b) => a.away - b.away).slice(0, 6) : [];
  const failed = save.error ?? remove.error;

  return (
    <>
      {current && (
        <div className="site-now">
          <div><span className="muted small">{t("The factory floor shows")}</span><strong>{current.label}</strong></div>
          <Link className="button" to="/">{t("See it on the factory floor")}</Link>
          <button type="button" className="button" disabled={remove.isPending || save.isPending} onClick={() => setRemoving(true)}>{t("Use the drawn scenery")}</button>
        </div>
      )}
      <form className="site-search" role="search" onSubmit={find}>
        <div className="field">
          <label htmlFor="site-query">{t("Address or coordinates")}</label>
          <input id="site-query" type="search" value={text} maxLength={200} autoComplete="off" placeholder={t("Search an address, or paste coordinates")} aria-describedby="site-privacy"
            onChange={(event) => setText(event.target.value)} />
        </div>
        <button type="submit" className="button button-primary" disabled={text.trim().length < 2 || search.isFetching}>{search.isFetching ? t("Searching…") : t("Search")}</button>
        <p id="site-privacy" className="muted small">{t("The place you search for is sent to OpenStreetMap.")}</p>
      </form>

      {!place && search.isError && <ErrorState error={search.error} onRetry={() => void search.refetch()} />}
      {!place && search.isFetching && <LoadingSkeleton rows={3} />}
      {!place && !search.isFetching && search.data && (search.data.length
        ? <ul className="site-places" aria-label={t("Results")}>
            {search.data.map((found) => (
              <li key={`${found.latitude},${found.longitude},${found.label}`}>
                <button type="button" onClick={() => show(found)}><span>{found.label}</span><Icon name="chevron-right" size={16} /></button>
              </li>
            ))}
          </ul>
        : <EmptyState>{t("Nothing found. Try the street and town, or paste coordinates such as 3.0555, 101.5320.")}</EmptyState>)}

      {place && loading.isError && !waiting && <ErrorState error={loading.error} onRetry={() => void loading.refetch()} />}
      {place && !area && waiting && <div className="site-map site-map-empty" aria-busy="true"><p className="muted" role="status">{t("Loading the map. This can take some seconds…")}</p></div>}
      {place && area && !(loading.isError && !waiting) && (
        <div className="site-choose">
          <div className="site-map-frame" data-waiting={waiting || undefined}>
            <SiteMap area={area} view={view} onView={setView} drawing={drawing} onPick={pick} onDraw={draw} front={chosen?.front ?? 0}
              rect={chosen?.rect ?? null} outline={building?.outline ?? null} hinted={area.buildings.find(({ id }) => id === hint)?.outline ?? null} />
            {waiting && <p className="site-map-wait" role="status">{t("Loading the map. This can take some seconds…")}</p>}
            {!waiting && Math.hypot(view.x, view.z) > 60 && (
              <button type="button" className="button site-map-here" onClick={() => lookAround(view.x, view.z)}><Icon name="search" size={15} />{t("Search around here")}</button>
            )}
          </div>
          <div className="site-steps">
            {!chosen || drawing ? (
              <>
                <h3>{drawing ? t("Draw your building") : t("Choose your building")}</h3>
                <p className="muted small">{drawing
                  ? t("Drag a box over the place where your building stands. With the keyboard, move the map and press Enter.")
                  : area.buildings.length < FEW
                    ? t("Few buildings are mapped here. Draw your own, and the streets around it still show.")
                    : t("Click it on the map, or choose from the ones nearest to the middle.")}</p>
                {!drawing && near.length > 0 && (
                  <ul className="site-places" aria-label={t("Buildings near the middle")}>
                    {near.map(({ one, index, away }) => (
                      <li key={one.id}>
                        <button type="button" onClick={() => { setHint(null); pick(index); }} onMouseEnter={() => setHint(one.id)} onMouseLeave={() => setHint(null)}
                          onFocus={() => setHint(one.id)} onBlur={() => setHint(null)}>
                          <span>{name(one)}</span><span className="muted small">{Math.round(away)} m</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <button type="button" className="button" onClick={() => { setDrawing(!drawing); setProblem(""); }}>{drawing ? t("Cancel") : t("My building is not on the map")}</button>
              </>
            ) : (
              <>
                <h3>{t("Which side is the front?")}</h3>
                <p className="site-picked"><strong>{building ? name({ ...building, rect: chosen.rect }) : `${t("Your own box")}, ${Math.round(chosen.rect.width)} × ${Math.round(chosen.rect.depth)} m`}</strong></p>
                <p className="muted small">{t("The arrow points out of the front. On the factory floor this side faces you.")}</p>
                <button type="button" className="button" onClick={() => { save.reset(); setChoice({ ...chosen, front: ((chosen.front + 1) % 4) as Choice["front"] }); }}>
                  <Icon name="rotate-right" size={15} />{t("Turn front")}
                </button>
                <div className="row">
                  <button type="button" className="button button-primary" disabled={save.isPending || waiting} onClick={submit}>{save.isPending ? t("Saving…") : t("Save")}</button>
                  <button type="button" className="button" disabled={save.isPending} onClick={() => { save.reset(); setChoice(null); }}>{t("Choose another building")}</button>
                </div>
              </>
            )}
            {problem && <p className="error-text" role="alert">{problem}</p>}
            {save.isSuccess && <p className="site-done" role="status">{t("Saved. The factory floor now shows this place.")}</p>}
          </div>
        </div>
      )}
      {failed && <p className="error-text" role="alert">{errorText(failed)}</p>}
      <ConfirmDialog open={removing} title={t("Use the drawn scenery?")} confirmLabel={t("Use the drawn scenery")}
        message={<p>{t("The real surroundings will be removed for everyone. To get them back, choose the building again.")}</p>}
        onConfirm={() => { setRemoving(false); remove.mutate(); }} onClose={() => setRemoving(false)} />
    </>
  );
}
