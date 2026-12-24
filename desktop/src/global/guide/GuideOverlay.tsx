// Ping walks the user to the spot that needs them: the page dims, the spot glows, Ping stands beside it
// and a bubble explains the step. Clicking the highlighted button moves on to the next step.
import { Icon } from "../../shell/icons";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { useText } from "../../i18n/locale";
import { usePreferences } from "../../i18n/preferences";
import { pingHeight, pingWidth } from "../chat/ping-placement";
import { findSpot, useGuide, type Gaze } from "./guide-store";
import "./guide.css";
import { serverText } from "../../components/server-text";

const SPOT_PADDING = 6;
const BUBBLE_WIDTH = 320;
const FIND_FOR_MILLISECONDS = 4000;

type Box = { top: number; left: number; width: number; height: number };

function sameBox(first: Box | null, second: Box | null) {
  return first === second || (first !== null && second !== null && first.top === second.top
    && first.left === second.left && first.width === second.width && first.height === second.height);
}

/** Where Ping stands beside the spot, and which way it looks. */
function mascotPlace(box: Box): { point: { x: number; y: number }; gaze: Gaze } {
  const y = box.top + box.height / 2 - pingHeight / 2;
  if (box.left >= pingWidth + 24) return { point: { x: box.left - pingWidth - 14, y }, gaze: "right" };
  return { point: { x: box.left + box.width + 14, y }, gaze: "left" };
}

function bubblePlace(box: Box | null) {
  const width = Math.min(BUBBLE_WIDTH, window.innerWidth - 16);
  if (!box) return { left: (window.innerWidth - width) / 2, top: window.innerHeight / 3, width };
  const left = Math.min(Math.max(8, box.left), window.innerWidth - width - 8);
  const below = box.top + box.height + SPOT_PADDING + 12;
  return below + 160 < window.innerHeight
    ? { left, top: below, width }
    : { left, top: Math.max(8, box.top - SPOT_PADDING - 12 - 170), width };
}

function onPage(path: string, location: { pathname: string; search: string }) {
  if (!path) return true;
  const [pathname, search = ""] = path.split("?");
  if (pathname !== location.pathname) return false;
  const wanted = new URLSearchParams(search);
  const current = new URLSearchParams(location.search);
  for (const key of ["stage", "tab", "machine", "status", "upload"]) {
    const value = wanted.get(key);
    if (value && current.get(key) !== value) return false;
  }
  return true;
}

export function GuideOverlay() {
  const t = useText();
  const navigate = useNavigate();
  const location = useLocation();
  const { guide, index, next, back, stop, placeMascot, askPing } = useGuide();
  const mascotShown = usePreferences().data?.show_ping_mascot ?? true;
  const [box, setBox] = useState<Box | null>(null);
  const [searching, setSearching] = useState(true);
  const boxRef = useRef<Box | null>(null);
  const step = guide?.steps[index] ?? null;

  const locationRef = useRef(location);
  locationRef.current = location;
  // Go to the step's page first (once per step, so the user can still leave).
  useEffect(() => {
    if (step && !onPage(step.path, locationRef.current)) navigate(step.path);
  }, [step, navigate]);

  // Find the spot, bring it into view, and follow it while the page moves.
  useEffect(() => {
    boxRef.current = null;
    setBox(null);
    setSearching(Boolean(step?.target));
    if (!step?.target) {
      placeMascot(null, null);
      return;
    }
    const target = step.target;
    const began = Date.now();
    let scrolled: Element | null = null;
    let clicked: Element | null = null;
    // Pressing the highlighted button is the step: move on. Typing in a highlighted field is not.
    let advanceTimer: number | undefined;
    const advance = () => {
      window.clearTimeout(advanceTimer);
      advanceTimer = window.setTimeout(next, 250);
    };
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const timer = window.setInterval(() => {
      if (!onPage(step.path, locationRef.current)) return;
      const element = findSpot(target);
      if (!element) {
        if (clicked) clicked.removeEventListener("click", advance);
        clicked = null;
        scrolled = null;
        if (boxRef.current) {
          boxRef.current = null;
          setBox(null);
          placeMascot(null, null);
        }
        if (Date.now() - began > FIND_FOR_MILLISECONDS) setSearching(false);
        return;
      }
      if (scrolled !== element) {
        const tall = element.getBoundingClientRect().height > window.innerHeight * 0.7; // a long list: its start is already in view
        if (!tall && "scrollIntoView" in element && typeof element.scrollIntoView === "function") {
          element.scrollIntoView({ block: "center", behavior: reducedMotion ? "auto" : "smooth" });
        }
        scrolled = element;
      }
      if (element !== clicked && !target.startsWith("field:")) {
        clicked?.removeEventListener("click", advance);
        element.addEventListener("click", advance);
        clicked = element;
      }
      const rect = element.getBoundingClientRect();
      const found = { top: rect.top, left: rect.left, width: rect.width, height: rect.height };
      if (!sameBox(found, boxRef.current)) {
        boxRef.current = found;
        setBox(found);
        const place = mascotPlace(found);
        placeMascot(place.point, place.gaze);
      }
      setSearching(false);
    }, 150);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(advanceTimer);
      clicked?.removeEventListener("click", advance);
    };
  }, [step, placeMascot, next]);

  useEffect(() => {
    if (!guide) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") stop(); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [guide, stop]);

  if (!guide || !step) return null;
  const last = index === guide.steps.length - 1;
  const bubble = bubblePlace(box);
  return createPortal(<>
    {box ? <div className="guide-spot" aria-hidden="true" style={{
      top: box.top - SPOT_PADDING, left: box.left - SPOT_PADDING,
      width: box.width + SPOT_PADDING * 2, height: box.height + SPOT_PADDING * 2,
    }} /> : <div className="guide-dim" aria-hidden="true" />}
    <section className="guide-bubble" role="dialog" aria-label={t("Ping guide")} data-testid="guide-bubble"
      style={{ left: bubble.left, top: bubble.top, width: bubble.width }}>
      <div className="guide-bubble-head">
        <strong>{guide.order_number ? `${guide.order_number} · ` : null}{t(guide.title)}</strong>
        <button type="button" className="icon-button" aria-label={t("Close guide")} onClick={stop}><Icon name="close" size={16} /></button>
      </div>
      <span className="small muted">{t("Step {current} of {total}", { current: index + 1, total: guide.steps.length })}</span>
      <p>{serverText(step.text)}</p>
      {step.target && !box && !searching ? <p className="small muted">{t(step.missing ?? "Ping can't see this spot on the page right now.")}</p> : null}
      <div className="guide-bubble-actions">
        {step.ping_prompt && mascotShown ? <button type="button" className="button button-small"
          onClick={() => askPing(step.ping_prompt as string)}>{t("Ask Ping to do it")}</button> : null}
        <span className="guide-spacer" />
        {index > 0 ? <button type="button" className="button button-small" onClick={back}>{t("Back")}</button> : null}
        <button type="button" className="button button-primary button-small" onClick={next}>{t(last ? "Done" : "Next")}</button>
      </div>
    </section>
  </>, document.body);
}
