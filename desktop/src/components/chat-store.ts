import { create } from "zustand";
import { useAuthStore } from "../shell/auth-store";

export type AssistantMode = "floating" | "dock-left" | "dock-right";
export type AssistantPreset = "compact" | "standard" | "wide";

export interface AssistantBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const ASSISTANT_MIN_WIDTH = 360;
export const ASSISTANT_MIN_HEIGHT = 420;
export const DOCK_MIN_VIEWPORT = 900;
const TOPBAR_HEIGHT = 61;
const EDGE_MARGIN = 12;

const FLOATING_PRESETS: Record<AssistantPreset, { width: number; height: number }> = {
  compact: { width: 360, height: 480 },
  standard: { width: 440, height: 580 },
  wide: { width: 560, height: 680 },
};

const DOCK_PRESETS: Record<AssistantPreset, number> = {
  compact: 360,
  standard: 420,
  wide: 520,
};

function viewportSize() {
  if (typeof window === "undefined") return { width: 1280, height: 800 };
  return { width: window.innerWidth || 1280, height: window.innerHeight || 800 };
}

export function clampDockWidth(width: number, viewportWidth = viewportSize().width): number {
  const max = Math.max(ASSISTANT_MIN_WIDTH, Math.min(680, viewportWidth - 380));
  return Math.round(Math.min(max, Math.max(ASSISTANT_MIN_WIDTH, width)));
}

export function clampBounds(
  bounds: AssistantBounds,
  viewportWidth = viewportSize().width,
  viewportHeight = viewportSize().height,
): AssistantBounds {
  const maxWidth = Math.max(ASSISTANT_MIN_WIDTH, viewportWidth - EDGE_MARGIN * 2);
  const maxHeight = Math.max(ASSISTANT_MIN_HEIGHT, viewportHeight - TOPBAR_HEIGHT - EDGE_MARGIN * 2);
  const width = Math.round(Math.min(maxWidth, Math.max(ASSISTANT_MIN_WIDTH, bounds.width)));
  const height = Math.round(Math.min(maxHeight, Math.max(ASSISTANT_MIN_HEIGHT, bounds.height)));
  const minX = EDGE_MARGIN;
  const maxX = Math.max(minX, viewportWidth - width - EDGE_MARGIN);
  const minY = TOPBAR_HEIGHT + EDGE_MARGIN;
  const maxY = Math.max(minY, viewportHeight - height - EDGE_MARGIN);
  const x = Math.round(Math.min(maxX, Math.max(minX, bounds.x)));
  const y = Math.round(Math.min(maxY, Math.max(minY, bounds.y)));
  return { x, y, width, height };
}

function defaultBounds(): AssistantBounds {
  const { width: vw, height: vh } = viewportSize();
  const width = 420;
  const height = 560;
  return clampBounds({
    x: Math.round((vw - width) / 2),
    y: TOPBAR_HEIGHT + 20,
    width,
    height,
  }, vw, vh);
}

interface PersistedLayout {
  mode: AssistantMode;
  bounds: AssistantBounds;
  dockWidth: number;
}

function storageKey(userId: string | undefined) {
  return `factory-assistant-layout:${userId ?? "guest"}`;
}

function loadLayout(userId: string | undefined): PersistedLayout {
  const fallback: PersistedLayout = { mode: "floating", bounds: defaultBounds(), dockWidth: 400 };
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedLayout>;
    const mode: AssistantMode = parsed.mode === "dock-left" || parsed.mode === "dock-right" ? parsed.mode : "floating";
    const bounds = parsed.bounds && typeof parsed.bounds.x === "number" && typeof parsed.bounds.y === "number"
      && typeof parsed.bounds.width === "number" && typeof parsed.bounds.height === "number"
      ? clampBounds(parsed.bounds)
      : fallback.bounds;
    const dockWidth = typeof parsed.dockWidth === "number" ? clampDockWidth(parsed.dockWidth) : fallback.dockWidth;
    return { mode, bounds, dockWidth };
  } catch {
    return fallback;
  }
}

function saveLayout(userId: string | undefined, layout: PersistedLayout) {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(layout));
  } catch {
    /* Storage unavailable. */
  }
}

interface ChatPanelState {
  open: boolean;
  orderPanelId: string | null;
  orderId: string | null;
  threadId: string | null;
  mode: AssistantMode;
  bounds: AssistantBounds;
  dockWidth: number;
  viewportWidth: number;
  working: boolean;
  chatError: boolean;
  acknowledgedIds: string[];
  liveAttentionPending: boolean;
  pulseNonce: number;
  pendingPrompt: string | null;
  openChat(order?: { id: string }): void;
  requestPrompt(prompt: string): void;
  consumePrompt(): string | null;
  minimizeChat(): void;
  closeChat(): void;
  toggleChat(): void;
  selectThread(threadId: string): void;
  setMode(mode: AssistantMode): void;
  setBounds(bounds: AssistantBounds): void;
  setDockWidth(width: number): void;
  syncViewport(width: number, height: number): void;
  applyPreset(preset: AssistantPreset): void;
  setWorking(working: boolean): void;
  setChatError(error: boolean): void;
  acknowledgeNotifications(ids: string[]): void;
  triggerAttentionPulse(): void;
}

const initialLayout = loadLayout(useAuthStore.getState().user?.id);

export const useChatPanel = create<ChatPanelState>((set, get) => {
  const persist = () => {
    const { mode, bounds, dockWidth } = get();
    saveLayout(useAuthStore.getState().user?.id, { mode, bounds, dockWidth });
  };

  return {
    open: false,
    orderPanelId: null,
    orderId: null,
    threadId: null,
    mode: initialLayout.mode,
    bounds: initialLayout.bounds,
    dockWidth: initialLayout.dockWidth,
    viewportWidth: viewportSize().width,
    working: false,
    chatError: false,
    acknowledgedIds: [],
    liveAttentionPending: false,
    pulseNonce: 0,
    pendingPrompt: null,
    openChat(order) {
      set(order ? { open: true, orderId: order.id, orderPanelId: order.id } : { open: true });
    },
    requestPrompt(prompt) {
      set({ open: true, pendingPrompt: prompt });
    },
    consumePrompt() {
      const prompt = get().pendingPrompt;
      if (prompt) set({ pendingPrompt: null });
      return prompt;
    },
    minimizeChat() {
      set({ open: false });
    },
    closeChat() {
      set({ open: false, orderId: null, orderPanelId: null });
    },
    toggleChat() {
      set((state) => ({ open: !state.open }));
    },
    selectThread(threadId) {
      set({ threadId, orderId: null });
    },
    setMode(mode) {
      set(mode === "floating" ? { mode, orderPanelId: null } : { mode });
      persist();
    },
    setBounds(bounds) {
      set({ bounds: clampBounds(bounds) });
      persist();
    },
    setDockWidth(width) {
      set({ dockWidth: clampDockWidth(width) });
      persist();
    },
    syncViewport(width, height) {
      set((state) => ({
        viewportWidth: width,
        bounds: clampBounds(state.bounds, width, height),
        dockWidth: clampDockWidth(state.dockWidth, width),
      }));
    },
    applyPreset(preset) {
      const { mode, bounds, viewportWidth } = get();
      if ((mode === "floating" && !get().orderPanelId) || viewportWidth < DOCK_MIN_VIEWPORT) {
        const size = FLOATING_PRESETS[preset];
        set({ bounds: clampBounds({ ...bounds, width: size.width, height: size.height }) });
      } else {
        set({ dockWidth: clampDockWidth(DOCK_PRESETS[preset], viewportWidth) });
      }
      persist();
    },
    setWorking(working) {
      set({ working });
    },
    setChatError(chatError) {
      set({ chatError });
    },
    acknowledgeNotifications(ids) {
      set((state) => {
        const merged = new Set(state.acknowledgedIds);
        for (const id of ids) merged.add(id);
        return { acknowledgedIds: [...merged], liveAttentionPending: false };
      });
    },
    triggerAttentionPulse() {
      set((state) => ({ liveAttentionPending: true, pulseNonce: state.pulseNonce + 1 }));
    },
  };
});

export function useAssistantDock(): { side: "left" | "right" | "bottom" | null; width: number } {
  const open = useChatPanel((state) => state.open);
  const mode = useChatPanel((state) => state.mode);
  const dockWidth = useChatPanel((state) => state.dockWidth);
  const viewportWidth = useChatPanel((state) => state.viewportWidth);
  const orderPanel = useChatPanel((state) => state.orderPanelId);
  // Order conversations share the workspace without changing the saved layout elsewhere.
  if (open && orderPanel) {
    if (viewportWidth < DOCK_MIN_VIEWPORT) return { side: "bottom", width: 0 };
    const width = Math.min(clampDockWidth(dockWidth, viewportWidth), Math.floor(viewportWidth * 0.4));
    return { side: mode === "dock-left" ? "left" : "right", width };
  }
  if (!open || viewportWidth < DOCK_MIN_VIEWPORT || mode === "floating") {
    return { side: null, width: 0 };
  }
  return { side: mode === "dock-left" ? "left" : "right", width: clampDockWidth(dockWidth, viewportWidth) };
}

useAuthStore.subscribe(({ user }, previous) => {
  if (user?.id !== previous.user?.id || user?.role !== previous.user?.role) {
    const layout = loadLayout(user?.id);
    useChatPanel.setState({
      open: false,
      orderPanelId: null,
      orderId: null,
      threadId: null,
      mode: layout.mode,
      bounds: layout.bounds,
      dockWidth: layout.dockWidth,
      working: false,
      chatError: false,
      acknowledgedIds: [],
      liveAttentionPending: false,
      pulseNonce: 0,
    });
  }
});
