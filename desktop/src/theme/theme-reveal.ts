import { flushSync } from "react-dom";
import { useThemeStore, type ThemeName } from "./theme-store";

const DURATION = 800; // ms; the 3D scenes change their light over about the same time
// Drawn above the page, so they need their own layer to stay above a live picture.
const MOST_COVERS = 5;
const LABELS = ".campus-label, .agent-label";
const FLOATING = ".assistant-window.is-floating, .assistant-window.is-sheet, .ping-launcher-area";

interface Layer { element: HTMLElement; kind: "live" | "cover"; name: string }

/**
 * While the browser shows the change, the old page is a still picture, so everything in it would freeze.
 * Ping and the 3D pictures get their own layer, which stays live. So does everything that lies on top of them.
 */
function layersAbovePage(): Layer[] {
  const page = document.querySelector(".shell-content")?.getBoundingClientRect();
  const layers: Omit<Layer, "name">[] = [];
  for (const picture of document.querySelectorAll<HTMLElement>("[data-live-canvas]")) {
    const box = picture.getBoundingClientRect();
    // A picture that is partly scrolled away would be drawn over the bars around the page.
    if (!page || !box.width || box.top < page.top - 1 || box.bottom > page.bottom + 1) continue;
    const covers: HTMLElement[] = [];
    for (let next = picture.nextElementSibling; next; next = next.nextElementSibling) {
      // A second layer as large as the picture halves the frame rate, so only the labels in it get one.
      const holder = next.clientWidth >= picture.clientWidth && next.clientHeight >= picture.clientHeight;
      covers.push(...(holder ? next.querySelectorAll<HTMLElement>(LABELS) : [next as HTMLElement]));
    }
    const shown = covers.filter((element) => element.offsetParent);
    if (shown.length > MOST_COVERS) continue; // too many layers would make the whole change stutter
    layers.push({ element: picture, kind: "live" }, ...shown.map((element) => ({ element, kind: "cover" as const })));
  }
  for (const element of document.querySelectorAll<HTMLElement>(FLOATING)) {
    layers.push({ element, kind: element.matches(".ping-launcher-area") ? "live" : "cover" });
  }
  return layers.map((layer, index) => ({ ...layer, name: `reveal-${index}` }));
}

/**
 * Changes the theme as a circle that spreads from `from` until it covers the window. Resolves once the theme
 * has changed: setting it again before that would spoil the picture of the old one.
 */
export function revealTheme(theme: ThemeName, from: Element): Promise<void> {
  const change = () => flushSync(() => useThemeStore.getState().setTheme(theme));
  const root = document.documentElement;
  if (!document.startViewTransition || window.matchMedia("(prefers-reduced-motion: reduce)").matches) { change(); return Promise.resolve(); }
  const box = from.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2;
  const reach = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
  const layers = layersAbovePage();
  const covers = layers.filter((layer) => layer.kind === "cover").map(({ element, name }) => ({ name, box: element.getBoundingClientRect() }));
  for (const { element, kind, name } of layers) {
    element.style.setProperty("view-transition-name", name);
    element.style.setProperty("view-transition-class", kind);
    if (kind === "cover") element.style.setProperty("backdrop-filter", "none"); // blurring a moving picture costs the most
  }
  root.dataset.revealing = "true";
  const reveal = document.startViewTransition(change);
  const spread = (name: string, left: number, top: number) => root.animate(
    { clipPath: [`circle(0px at ${x - left}px ${y - top}px)`, `circle(${reach}px at ${x - left}px ${y - top}px)`] },
    { duration: DURATION, easing: "cubic-bezier(0.45, 0, 0.2, 1)", pseudoElement: `::view-transition-new(${name})` },
  );
  reveal.ready.then(() => {
    spread("root", 0, 0);
    for (const cover of covers) spread(cover.name, cover.box.left, cover.box.top);
  }).catch(() => { /* Skipped, for example in a hidden window. The theme has still changed. */ })
    .finally(() => { delete root.dataset.revealing; });
  void reveal.finished.finally(() => {
    for (const { element, name } of layers) {
      element.style.removeProperty("backdrop-filter");
      if (element.style.getPropertyValue("view-transition-name") !== name) continue; // a page change has taken over
      element.style.removeProperty("view-transition-name");
      element.style.removeProperty("view-transition-class");
    }
  });
  return reveal.updateCallbackDone;
}
