import "./components.css";
// Modal dialog and a slide-in drawer. Escape closes both; focus moves into them when they open.
import { useEffect, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { Icon } from "../shell/icons";
import { useText } from "../i18n/locale";

const FOCUSABLE = "a[href], button, input, textarea, select, summary, [tabindex]";
type TextField = HTMLInputElement | HTMLTextAreaElement;

/** Escape and a press outside are easy to do by accident: with typed text in the panel they ask first. */
function usePanel(open: boolean, onClose: () => void) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [asking, setAsking] = useState(false);
  const before = useRef(new Map<TextField, string>()); // what each text field held when it first got the focus
  const last = useRef<TextField | null>(null);
  const leave = useRef(onClose);
  leave.current = () => {
    const typed = [...before.current].some(([field, value]) => field.isConnected && field.value !== value);
    if (asking) keep(); // a second Escape goes back to the form
    else if (typed) setAsking(true);
    else onClose();
  };
  function keep() {
    setAsking(false);
    last.current?.focus();
  }
  // Only when it opens: a new onClose on every render must not take the focus out of the field someone is typing in.
  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    panel?.querySelector<HTMLElement>("input, textarea, select, button")?.focus();
    function onKey(event: KeyboardEvent) {
      if (!panel || [...document.querySelectorAll("[aria-modal=true]")].at(-1) !== panel) return; // another dialog is on top
      if (event.key === "Escape") leave.current();
      const nowhere = document.activeElement === document.body; // after a click on an empty part of the panel
      if (event.key !== "Tab" || !(nowhere || panel.contains(document.activeElement))) return;
      const stops = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)]
        .filter((stop) => stop.tabIndex >= 0 && !stop.matches(":disabled") && stop.checkVisibility?.() !== false);
      const [from, to] = event.shiftKey ? [stops[0], stops.at(-1)] : [stops.at(-1), stops[0]];
      if (nowhere || document.activeElement === from) { event.preventDefault(); to?.focus(); }
    }
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      before.current.clear();
      setAsking(false);
      previousFocus?.focus?.();
    };
  }, [open]);
  function onFocus({ target }: FocusEvent) {
    const isText = target instanceof HTMLTextAreaElement
      || (target instanceof HTMLInputElement && !["file", "checkbox", "radio"].includes(target.type));
    if (!isText) return;
    last.current = target;
    if (!before.current.has(target)) before.current.set(target, target.value);
  }
  return { panelRef, onFocus, leave: () => leave.current(), question: asking ? <UnsavedQuestion onKeep={keep} onDiscard={onClose} /> : null };
}

function UnsavedQuestion({ onKeep, onDiscard }: { onKeep: () => void; onDiscard: () => void }) {
  const t = useText();
  return (
    <div className="banner banner-warning row" role="alert">
      <span>{t("What you typed is not saved yet.")}</span>
      <button type="button" className="button button-small button-primary" autoFocus onClick={onKeep}>{t("Keep editing")}</button>
      <button type="button" className="button button-small" onClick={onDiscard}>{t("Discard")}</button>
    </div>
  );
}

export function Dialog({ open, title, onClose, children, footer, testId }: {
  open: boolean; title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; testId?: string;
}) {
  const { panelRef, onFocus, leave, question } = usePanel(open, onClose);
  if (!open) return null;
  return (
    <div className="overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) leave(); }}>
      <div className="dialog card" role="dialog" aria-modal="true" aria-label={title} ref={panelRef} onFocus={onFocus} data-testid={testId}>
        <h2>{title}</h2>
        {question}
        <div className="dialog-body">{children}</div>
        {footer ? <div className="dialog-footer">{footer}</div> : null}
      </div>
    </div>
  );
}

export function ConfirmDialog({ open, title, message, confirmLabel = "Confirm", danger, onConfirm, onClose }: {
  open: boolean; title: string; message: ReactNode; confirmLabel?: string; danger?: boolean;
  onConfirm: () => void; onClose: () => void;
}) {
  const t = useText();
  return (
    <Dialog open={open} title={title} onClose={onClose} footer={
      <>
        <button type="button" className="button" onClick={onClose}>{t("Cancel")}</button>
        <button type="button" className={danger ? "button button-danger" : "button button-primary"} onClick={onConfirm}>
          {confirmLabel}
        </button>
      </>
    }>
      {message}
    </Dialog>
  );
}

export function Drawer({ open, title, onClose, children, testId, wide }: {
  open: boolean; title: string; onClose: () => void; children: ReactNode; testId?: string; wide?: boolean;
}) {
  const t = useText();
  const { panelRef, onFocus, leave, question } = usePanel(open, onClose);
  if (!open) return null;
  return (
    <div className="overlay overlay-drawer" onMouseDown={(event) => { if (event.target === event.currentTarget) leave(); }}>
      <aside className={`drawer${wide ? " drawer-wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}
        ref={panelRef} onFocus={onFocus} data-testid={testId}>
        <div className="drawer-header">
          <h2>{title}</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label={t("Close")}><Icon name="close" size={17} /></button>
        </div>
        <div className="drawer-body">{question}{children}</div>
      </aside>
    </div>
  );
}
