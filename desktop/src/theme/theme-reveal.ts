import { flushSync } from "react-dom";
import { useThemeStore, type ThemeName } from "./theme-store";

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
  root.dataset.revealing = "true";
  const reveal = document.startViewTransition(change);
  reveal.ready.then(() => root.animate(
    { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${reach}px at ${x}px ${y}px)`] },
    { duration: 1100, easing: "cubic-bezier(0.45, 0, 0.2, 1)", pseudoElement: "::view-transition-new(root)" },
  )).catch(() => { /* Skipped, for example in a hidden window. The theme has still changed. */ })
    .finally(() => { delete root.dataset.revealing; });
  return reveal.updateCallbackDone;
}
