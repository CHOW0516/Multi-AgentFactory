import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import { useChatPanel } from "../../../components/chat-store";
import { controlReaction, pageReaction, pokeReaction } from "./life";
import type { PingEngine } from "./engine";

/** Shown once per section, the first time someone opens it. */
const TIPS: Record<string, string> = {
  "": "Click a machine to see what it is doing.",
  dashboards: "Start with the urgent ones at the top.",
  orders: "Click an order to see which stage it is at.",
  mailbox: "Purchase orders that arrive by email show up here.",
  schedule: "The orange line is now. Red blocks are breakdowns.",
  materials: "Red bars are low stock.",
  quotations: "I check every PO against its quotation.",
  "line-simulator": "Try any idea here. The real floor does not change.",
  "agent-map": "These are my teammates. Click one to see its work.",
  history: "Everything people and agents did is written down here.",
  settings: "You can turn me off under My preferences.",
};
const metKey = "factory-ping-met";
const readMet = (): string[] => {
  try { const met: unknown = JSON.parse(localStorage.getItem(metKey) ?? "[]"); return Array.isArray(met) ? met : []; }
  catch { return []; }
};

// Kept outside React: Ping's button is rebuilt on every page, Ping carries on
let ready: PingEngine | null = null;
let failed = false;
let lastPage: string | null = null;
let pokes: number[] = [];

/** Ping in 3D once it is up, for the code that moves the button around. */
export const livePing = () => ready;

/** Clicked. Keeps count, because the fifth click in a row does not feel like the first. */
export function pokePing() {
  pokes = [...pokes.filter((at) => Date.now() - at < 4000), Date.now()];
  const { seconds, ...reaction } = pokeReaction(pokes.length);
  ready?.react(reaction, seconds);
}
let deliberate = 0;  // when the user last pressed a button that saves or sends

export function useLivePing({ stage, dragging, expanded, sending, gaze, notice }: {
  stage: RefObject<HTMLSpanElement>;
  dragging: boolean;
  expanded: boolean;
  sending: boolean;
  gaze?: "left" | "right" | "up" | "down";
  /** Changes when a new message pops up. */
  notice: unknown;
}) {
  const [engine, setEngine] = useState(failed ? null : ready);
  const [tip, setTip] = useState<string | null>(null);
  const page = useLocation().pathname.split("/")[1] ?? "";
  const working = useChatPanel((state) => state.working);
  const client = useQueryClient();
  const firstNotice = useRef(notice);

  useEffect(() => {
    if (engine || failed || typeof WebGL2RenderingContext === "undefined") return;
    let gone = false;
    void import("./engine").then(({ pingEngine }) => {
      ready = pingEngine();
      failed = !ready;
      if (!gone) setEngine(ready);
    }).catch(() => { failed = true; });
    return () => { gone = true; };
  }, [engine]);

  useLayoutEffect(() => {
    if (engine && stage.current) return engine.attach(stage.current, () => { failed = true; setEngine(null); });
  }, [engine, stage]);

  useLayoutEffect(() => engine?.set({ dragging }), [engine, dragging]);
  useEffect(() => { if (dragging || expanded) setTip(null); }, [dragging, expanded]);
  useLayoutEffect(() => engine?.set({ working }), [engine, working]);
  useLayoutEffect(() => engine?.set({ gaze: gaze ?? null }), [engine, gaze]);
  useEffect(() => { if (sending) engine?.react({ act: "nod", mood: "happy" }, 1.2); }, [engine, sending]);
  useEffect(() => { if (expanded && Date.now() - (pokes.at(-1) ?? 0) > 400) engine?.react({ act: "greet", mood: "happy" }, 1.6); }, [engine, expanded]);
  useEffect(() => {
    if (notice && notice !== firstNotice.current) engine?.react({ act: "cheer", mood: "excited" }, 3.5);
    firstNotice.current = notice;
  }, [engine, notice]);

  // A new section: its own entrance, and once ever a tip
  useEffect(() => {
    if (!engine || page === lastPage) return;
    engine.react(lastPage === null ? { act: "greet", mood: "happy" } : pageReaction(`/${page}`));
    lastPage = page;
  }, [engine, page]);
  useEffect(() => {
    const text = TIPS[page], met = readMet();
    if (!engine || !text || met.includes(page)) return;
    const talk = Math.min(4200, Math.max(1300, text.length * 42));
    const timers = [
      window.setTimeout(() => {
        try { localStorage.setItem(metKey, JSON.stringify([...met, page])); } catch { /* The tip shows again next time. */ }
        setTip(text);
        engine.set({ talking: true });
      }, 1100),
      window.setTimeout(() => engine.set({ talking: false }), 1100 + talk),
      window.setTimeout(() => setTip(null), 1100 + talk + 3200),
    ];
    return () => { timers.forEach(window.clearTimeout); engine.set({ talking: false }); };
  }, [engine, page]);

  // What the user picks, and how it turns out
  useEffect(() => {
    if (!engine) return;
    function picked(event: MouseEvent) {
      const target = event.target;
      if (!(target instanceof Element) || target.closest(".ping-launcher-area")) return;
      if (event.detail) engine!.look({ x: event.clientX, y: event.clientY });
      if (target.closest(".button-primary, .button-danger, [type=submit]")) deliberate = Date.now();
      const reaction = controlReaction(target);
      if (reaction) engine!.react(reaction, 1.6);
    }
    function focused(event: FocusEvent) {
      if (!(event.target instanceof HTMLElement) || !event.target.matches("input:not([type=checkbox], [type=radio]), textarea")) return;
      const box = event.target.getBoundingClientRect();
      engine!.look({ x: box.left + Math.min(120, box.width / 2), y: box.top + box.height / 2 }, 4);
    }
    document.addEventListener("click", picked, true);
    document.addEventListener("focusin", focused);
    const unsubscribe = client.getMutationCache().subscribe((event) => {
      if (event.type !== "updated" || Date.now() - deliberate > 10_000) return;
      if (event.action.type === "success") { deliberate = 0; engine.react({ act: "cheer", mood: "happy" }, 2.6); }
      else if (event.action.type === "error") { deliberate = 0; engine.react({ act: "shake", mood: "worried" }, 3.5); }
    });
    return () => {
      document.removeEventListener("click", picked, true);
      document.removeEventListener("focusin", focused);
      unsubscribe();
    };
  }, [client, engine]);

  return { engine, tip };
}
