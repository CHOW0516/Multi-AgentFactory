// Moving between pages as moving through one space. Pages in the sidebar lie above each other like floors.
// A detail page lies in front of its list: it grows out of the row you clicked, and shrinks back into it.
// The movement itself is in theme/travel.css.
import { NavigationType, type createHashRouter } from "react-router-dom";

type Router = ReturnType<typeof createHashRouter>;
export type Travel = "in" | "out" | "up" | "down";

const OPENERS = "tr.clickable, .attention-item, .fleet-tile, .kpi-tile-link, a, button";
const CHECK_EVERY = 500; // ms, about as long as one movement in travel.css

const depthOf = (path: string) => Math.max(1, path.split("/").filter(Boolean).length);
const sectionOf = (path: string) => `/${path.split("/")[1] ?? ""}`;

export function travelBetween(from: string, to: string, wentBack: boolean, sections: string[]): Travel {
  const deeper = depthOf(to) - depthOf(from);
  if (deeper > 0 && !wentBack) return "in";
  if (deeper < 0 && (wentBack || sectionOf(from) === sectionOf(to))) return "out";
  return sections.indexOf(sectionOf(to)) < sections.indexOf(sectionOf(from)) ? "up" : "down";
}

let clicked: { element: HTMLElement; at: number } | null = null;
let travel: Travel | null = null;
let cleanUp: number | undefined;
const openedFrom = new Map<string, string>(); // detail page -> the text that names its row

const pageElement = () => document.querySelector<HTMLElement>(".shell-content");
const nameOfRow = (element: HTMLElement) => (element instanceof HTMLTableRowElement ? element.cells[0] : element)?.textContent ?? "";
const setLayer = (element: HTMLElement | null | undefined, layer: "page" | "opened" | "") => {
  if (element) element.style.setProperty("view-transition-name", layer);
};

function clearLayers() {
  window.clearTimeout(cleanUp);
  document.querySelectorAll<HTMLElement>('[style*="view-transition-name"]').forEach((element) => setLayer(element, ""));
  delete document.documentElement.dataset.travel;
  travel = null;
}

function clearLayersWhenStill() {
  window.clearTimeout(cleanUp);
  cleanUp = window.setTimeout(() => {
    const moving = document.getAnimations().some(({ effect }) =>
      effect instanceof KeyframeEffect && effect.pseudoElement?.startsWith("::view-transition"));
    if (moving) clearLayersWhenStill();
    else clearLayers();
  }, CHECK_EVERY);
}

function leavePage(from: string, to: string, wentBack: boolean) {
  clearLayers();
  const page = pageElement();
  if (!page) return;
  const sections = [...document.querySelectorAll(".shell-nav a")].map((link) => (link.getAttribute("href") ?? "").replace("#", ""));
  travel = travelBetween(from, to, wentBack, sections);
  document.documentElement.dataset.travel = travel;
  setLayer(page, travel === "out" ? "opened" : "page");
  if (travel === "in" && clicked?.element.isConnected && performance.now() - clicked.at < 1000 && page.contains(clicked.element)) {
    openedFrom.set(to, nameOfRow(clicked.element));
    setLayer(clicked.element, "opened");
  }
}

/** Called when the new page is in the document, before the browser takes its picture. */
export function arriveOnPage(from: string) {
  if (!travel) return;
  const page = pageElement();
  setLayer(page, travel === "in" ? "opened" : "page");
  const rowName = travel === "out" ? openedFrom.get(from) : undefined;
  if (rowName && page) {
    const view = page.getBoundingClientRect();
    const row = [...page.querySelectorAll<HTMLElement>(OPENERS)].find((element) => nameOfRow(element) === rowName);
    const box = row?.getBoundingClientRect();
    if (box && box.top < view.bottom && box.bottom > view.top) setLayer(row, "opened");
  }
  clearLayersWhenStill();
}

export function startPageTravel(router: Router) {
  const still = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  document.addEventListener("click", (event) => {
    const element = event.target instanceof Element ? event.target.closest<HTMLElement>(OPENERS) : null;
    clicked = element ? { element: element.closest<HTMLElement>("tr.clickable") ?? element, at: performance.now() } : null;
  }, { capture: true, passive: true });

  // The router tells its screen part about each change through subscribe. Page changes are marked there as a view
  // transition, for links, navigate() and Back alike. Tab and filter changes keep the same path and do not travel.
  // flushSync swaps the page at once, so the window never freezes while a page is still loading.
  const subscribe = router.subscribe.bind(router);
  router.subscribe = (listener) => {
    let current = router.state.location;
    return subscribe((state, change) => {
      const from = current;
      current = state.location;
      // A replaced address is a redirect, not a step the user took.
      const travels = from.pathname !== current.pathname && state.historyAction !== NavigationType.Replace;
      if (!travels || still?.matches || !pageElement()) return listener(state, change);
      leavePage(from.pathname, current.pathname, state.historyAction === NavigationType.Pop);
      listener(state, { ...change, flushSync: true, viewTransitionOpts: { currentLocation: from, nextLocation: current } });
    });
  };
}
