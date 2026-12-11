import { useEffect, useRef, useState, type PointerEvent as ButtonPointerEvent, type RefObject } from "react";
import { useText } from "../../i18n/locale";
import { pingHeight, pingWidth, type Point } from "./ping-placement";
import idle from "./sprites/idle.png";
import blink from "./sprites/blink.png";
import left from "./sprites/left.png";
import right from "./sprites/right.png";
import up from "./sprites/up.png";
import down from "./sprites/down.png";
import nod from "./sprites/nod.png";

const sprites = { idle, blink, left, right, up, down, nod };
const pointerRange = 124;
const dragThreshold = 10;  // a shaky click on a touchpad still opens Ping

type Drag = { pointer: number; start: Point; origin: Point; droppedAt: Point | null };
type Gaze = "left" | "right" | "up" | "down";

export const sendNodDuration = 320;

export function DurianPrincess({ launcher, expanded, listenDirection, sending, onActivate, onMove }: {
  launcher: RefObject<HTMLButtonElement>;
  expanded: boolean;
  listenDirection?: Gaze;
  sending: boolean;
  onActivate: () => void;
  onMove: (point: Point, dropped: boolean) => void;
}) {
  const t = useText();
  const [direction, setDirection] = useState<Gaze | null>(null);
  const [blinking, setBlinking] = useState(false);
  const [nodding, setNodding] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);
  const blinkTimer = useRef(0);
  const gesture = useRef<Drag | null>(null);
  const suppressPointerClick = useRef(false);

  useEffect(() => {
    for (const url of Object.values(sprites)) new Image().src = url;
    const preference = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!preference) return;
    const update = () => setReducedMotion(preference.matches);
    update();
    preference.addEventListener("change", update);
    return () => preference.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    if (dragging || reducedMotion) return;
    function look(event: PointerEvent) {
      if (event.pointerType === "touch" || !launcher.current) return;
      const box = launcher.current.getBoundingClientRect();
      const dx = event.clientX - (box.left + box.width / 2);
      const dy = event.clientY - (box.top + box.height * 0.31);
      const distance = Math.hypot(dx, dy);
      if (distance < 10 || distance > pointerRange) setDirection(null);
      else if (Math.abs(dx) >= Math.abs(dy)) setDirection(dx < 0 ? "left" : "right");
      else setDirection(dy < 0 ? "up" : "down");
    }
    const reset = () => setDirection(null);
    window.addEventListener("pointermove", look, { passive: true });
    window.addEventListener("blur", reset);
    document.documentElement.addEventListener("pointerleave", reset);
    return () => {
      window.removeEventListener("pointermove", look);
      window.removeEventListener("blur", reset);
      document.documentElement.removeEventListener("pointerleave", reset);
    };
  }, [dragging, launcher, reducedMotion]);

  useEffect(() => {
    if (expanded || dragging || reducedMotion) {
      setBlinking(false);
      return;
    }
    const nextBlink = window.setInterval(blinkOnce, 4800);
    return () => { window.clearInterval(nextBlink); window.clearTimeout(blinkTimer.current); };
  }, [dragging, expanded, reducedMotion]);

  useEffect(() => {
    if (!sending || reducedMotion) return;
    setNodding(true);
    const timer = window.setTimeout(() => setNodding(false), 190);
    return () => { window.clearTimeout(timer); setNodding(false); };
  }, [reducedMotion, sending]);

  function blinkOnce() {
    if (document.visibilityState === "hidden") return;
    window.clearTimeout(blinkTimer.current);
    setBlinking(true);
    blinkTimer.current = window.setTimeout(() => setBlinking(false), 140);
  }

  function resetPose() {
    window.clearTimeout(blinkTimer.current);
    setDirection(null);
    setBlinking(false);
  }

  function press(event: ButtonPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || !event.isPrimary || gesture.current) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    gesture.current = {
      pointer: event.pointerId, start: { x: event.clientX, y: event.clientY },
      origin: { x: bounds.left, y: bounds.top }, droppedAt: null,
    };
    suppressPointerClick.current = false;
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function move(event: ButtonPointerEvent<HTMLButtonElement>) {
    const drag = gesture.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    const dx = event.clientX - drag.start.x;
    const dy = event.clientY - drag.start.y;
    if (!drag.droppedAt) {
      if (Math.hypot(dx, dy) <= dragThreshold) return;
      resetPose();
      setDragging(true);
    }
    drag.droppedAt = { x: drag.origin.x + dx, y: drag.origin.y + dy };
    onMove(drag.droppedAt, false);
  }

  function release(event: ButtonPointerEvent<HTMLButtonElement>) {
    const drag = gesture.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    gesture.current = null;
    suppressPointerClick.current = true;
    const released = event.type === "pointerup";
    const dx = event.clientX - drag.start.x;
    const dy = event.clientY - drag.start.y;
    const droppedAt = released && (drag.droppedAt || Math.hypot(dx, dy) > dragThreshold)
      ? { x: drag.origin.x + dx, y: drag.origin.y + dy } : drag.droppedAt;
    if (droppedAt) {
      onMove(droppedAt, true);
      setDragging(false);
    } else if (released) {
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.clientX >= bounds.left && event.clientX <= bounds.right
        && event.clientY >= bounds.top && event.clientY <= bounds.bottom) activate();
    }
  }

  function activate() {
    resetPose();
    onActivate();
  }

  const resting = dragging || reducedMotion;
  const frame = resting ? "idle" : sending ? (nodding ? "nod" : "idle")
    : !expanded && blinking ? "blink" : direction ?? listenDirection ?? "idle";

  return <button ref={launcher} className="ping-launcher" type="button" aria-expanded={expanded}
    style={{ width: pingWidth, height: pingHeight }}
    aria-controls={expanded ? "ping-quick-chat" : undefined} aria-label={t("Chat with Ping")}
    data-dragging={dragging || undefined} data-hopping={!resting && !expanded && !sending || undefined}
    onFocus={() => { if (!expanded && !resting) blinkOnce(); }}
    onPointerDown={press} onPointerMove={move} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}
    onClick={(event) => {
      // Pointer up already handled the gesture. Native keyboard and assistive clicks still activate.
      if (suppressPointerClick.current && (event.detail !== 0 || (event.nativeEvent as PointerEvent).pointerType)) return;
      activate();
    }}>
    <img src={sprites[frame]} width={pingWidth} height={pingHeight} alt="" draggable={false} data-frame={frame} />
    {!expanded && <span className="ping-tooltip" aria-hidden="true">{t("Chat with Ping")}</span>}
  </button>;
}
