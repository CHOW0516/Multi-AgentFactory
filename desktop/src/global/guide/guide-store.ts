// Ping's guide: which order problem is being walked through, the current step, and where the mascot stands.
import { useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { apiFetch } from "../../api/client";
import { usePreferences } from "../../i18n/preferences";
import type { Point } from "../chat/ping-placement";

/** An empty path stays on the page the person is on. `missing` is said when the spot is not there. */
export interface GuideStep { path: string; text: string; target: string | null; ping_prompt: string | null; missing?: string }
export interface OrderGuide {
  order_id: string;
  order_number: string;
  code: string;
  title: string;
  fix: string;
  capability: string;
  owner: "person" | "system";
  steps: GuideStep[];
  glow: string[];
  link: string;
}
/** What Ping walks through: an order problem, or a guide from the Tutorials page (no order number). */
export type Walk = Pick<OrderGuide, "title" | "steps"> & Partial<OrderGuide>;
export type Gaze = "left" | "right" | "up" | "down";

interface GuideState {
  guide: Walk | null;
  index: number;
  mascotAt: Point | null;
  gaze: Gaze | null;
  pingPrompt: string | null;
  start(guide: Walk): void;
  next(): void;
  back(): void;
  stop(): void;
  placeMascot(point: Point | null, gaze: Gaze | null): void;
  askPing(prompt: string): void;
  takePingPrompt(): string | null;
}

export const useGuide = create<GuideState>((set, get) => ({
  guide: null,
  index: 0,
  mascotAt: null,
  gaze: null,
  pingPrompt: null,
  start: (guide) => set({ guide: guide.steps.length ? guide : null, index: 0 }),
  next: () => {
    const { guide, index } = get();
    if (!guide || index >= guide.steps.length - 1) set({ guide: null, index: 0, mascotAt: null, gaze: null });
    else set({ index: index + 1 });
  },
  back: () => set((state) => ({ index: Math.max(0, state.index - 1) })),
  stop: () => set({ guide: null, index: 0, mascotAt: null, gaze: null }),
  placeMascot: (point, gaze) => set({ mascotAt: point, gaze }),
  askPing: (prompt) => set({ pingPrompt: prompt, guide: null, index: 0, mascotAt: null, gaze: null }),
  takePingPrompt: () => {
    const prompt = get().pingPrompt;
    if (prompt) set({ pingPrompt: null });
    return prompt;
  },
}));

/** The element a guide step or glow points at (HTML or SVG). */
export function findSpot(target: string): Element | null {
  const selector = `[data-guide="${target.replace(/["\\]/g, "\\$&")}"]`;
  return Array.from(document.querySelectorAll(selector)).find((element) =>
    !element.closest("[hidden], [aria-hidden='true']") &&
    (typeof element.checkVisibility !== "function" || element.checkVisibility({ visibilityProperty: true }))) ?? null;
}

/** Orders stuck on something this user can fix (Ping's badge and "Needs you" list). */
export function useProblems() {
  return useQuery({
    queryKey: ["guide", "problems"],
    queryFn: ({ signal }) => apiFetch<OrderGuide[]>("/guide/problems", { signal }),
    refetchInterval: 60_000,
  });
}

/** Glow and badge shake, unless the user turned them off. */
export function useGuideEffects() {
  return usePreferences().data?.ping_guide ?? true;
}
