import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import { useLiveEvents } from "../../api/client";
import { itemsOf } from "../../components/api-helpers";
import { useCan } from "../../components/roles";
import { Select } from "../../components/Select";
import {
  ASSISTANT_MIN_HEIGHT,
  ASSISTANT_MIN_WIDTH,
  DOCK_MIN_VIEWPORT,
  clampBounds,
  clampDockWidth,
  useAssistantDock,
  useChatPanel,
  type AssistantBounds,
  type AssistantPreset,
} from "../../components/chat-store";
import { useText } from "../../i18n/locale";
import { usePreferences } from "../../i18n/preferences";
import { useAuthStore } from "../../shell/auth-store";
import { Icon } from "../../shell/icons";
import { isForUser } from "../notifications";
import {
  AssistantFeed,
  isActionableNotification,
  useAssistantNotifications,
} from "./AssistantFeed";
import { ChatPanel } from "./ChatPanel";
import { QuickChat } from "./QuickChat";
import { useOpenPage } from "./open-page";
import { GuideOverlay } from "../guide/GuideOverlay";
import { threadUrl, useChatAccount, useChatLiveUpdates, useCreateThread, useThreads } from "./threads";
import "./chat.css";

const SNAP_EDGE_PX = 24;
const UNSNAP_DRAG_PX = 12;

type ResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
const FLOATING_EDGES: ResizeEdge[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches),
  );
  useEffect(() => {
    const query = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!query) return;
    const sync = () => setReduced(query.matches);
    sync();
    query.addEventListener?.("change", sync);
    return () => query.removeEventListener?.("change", sync);
  }, []);
  return reduced;
}

function workspaceMetrics() {
  const sidebar = document.querySelector<HTMLElement>(".shell-sidebar");
  const topbar = document.querySelector<HTMLElement>(".shell-topbar");
  const sidebarRight = sidebar ? Math.round(sidebar.getBoundingClientRect().right) : 0;
  const topbarBottom = topbar ? Math.round(topbar.getBoundingClientRect().bottom) : 61;
  return {
    left: Math.max(0, sidebarRight),
    right: window.innerWidth || 1280,
    top: Math.max(0, topbarBottom),
    height: window.innerHeight || 800,
  };
}

export default function ChatGlobal() {
  useChatLiveUpdates();
  const account = useChatAccount();
  return <AssistantWorkspace key={account ?? "guest"} />;
}

function AssistantWorkspace() {
  const t = useText();
  const navigate = useNavigate();
  const onAgentChatPage = useLocation().pathname === "/agent-chat";
  const page = useOpenPage();
  const canSeeOrders = useCan("orders.view");
  const pageOrder = canSeeOrders ? page?.order_id : undefined;
  const queryClient = useQueryClient();
  const userId = useAuthStore((state) => state.user?.id);
  const showMascot = usePreferences().data?.show_ping_mascot ?? true;
  const reducedMotion = usePrefersReducedMotion();

  const {
    open,
    orderId,
    threadId,
    mode: savedMode,
    orderPanelId,
    openChat,
    bounds,
    dockWidth,
    viewportWidth,
    working,
    chatError,
    acknowledgedIds,
    liveAttentionPending,
    pulseNonce,
    pendingPrompt,
    requestPrompt,
    minimizeChat,
    closeChat,
    selectThread,
    setMode,
    setBounds,
    setDockWidth,
    syncViewport,
    applyPreset,
    acknowledgeNotifications,
    triggerAttentionPulse,
  } = useChatPanel();

  const canViewEmail = useCan("email.view");
  const dock = useAssistantDock();
  const mode = dock.side === "right" ? "dock-right" : savedMode;
  const orderPanel = Boolean(orderPanelId && orderPanelId === pageOrder);
  useEffect(() => {
    if (orderPanelId && orderPanelId !== pageOrder) closeChat();
  }, [orderPanelId, pageOrder, closeChat]);
  const isBottomSheet = viewportWidth < DOCK_MIN_VIEWPORT;

  const launcherRef = useRef<HTMLButtonElement>(null);
  const pingLauncherRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const wasOpenRef = useRef(false);
  const suppressLauncherFocusRef = useRef(false);

  const [menuOpen, setMenuOpen] = useState(false);
  const [dragBounds, setDragBounds] = useState<AssistantBounds | null>(null);
  const [snapCandidate, setSnapCandidate] = useState<"dock-left" | "dock-right" | null>(null);
  const [dragging, setDragging] = useState(false);
  const threads = useThreads(orderPanel);
  const inbox = threads.data ?? [];
  const selected = orderPanel
    ? inbox.find((thread) => thread.order_id === pageOrder && !thread.archived)
    : inbox.find((thread) => thread.id === threadId) ?? inbox.find((thread) => thread.unread) ?? inbox[0];
  const unreadThreads = inbox.filter((thread) => thread.unread).length;

  const notificationsQuery = useAssistantNotifications();
  const notifications = itemsOf(notificationsQuery.data);
  const unacknowledgedActionable = notifications.filter(
    (item) => !item.read_at && isActionableNotification(item) && !acknowledgedIds.includes(item.id),
  );
  const seenUnackRef = useRef<Set<string>>(new Set());
  const [arrivalPulse, setArrivalPulse] = useState(0);

  useEffect(() => {
    let hasNew = false;
    for (const item of unacknowledgedActionable) {
      if (!seenUnackRef.current.has(item.id)) {
        seenUnackRef.current.add(item.id);
        hasNew = true;
      }
    }
    if (hasNew) setArrivalPulse((count) => count + 1);
  }, [unacknowledgedActionable]);

  useLiveEvents(["notification"], (event) => {
    if (!isForUser(event, userId)) return;
    void queryClient.invalidateQueries({ queryKey: ["notifications"] });
    void queryClient.invalidateQueries({ queryKey: ["guide"] });
    const actionableFlag = (event.data as { actionable?: boolean }).actionable;
    if (actionableFlag !== false) {
      triggerAttentionPulse();
    }
  });

  const creation = useCreateThread((thread, id) => {
    const state = useChatPanel.getState();
    if (state.open && state.orderId === (id ?? null)) selectThread(thread.id);
  });
  const create = creation.mutate;

  useEffect(() => {
    const onResize = () => syncViewport(window.innerWidth, window.innerHeight);
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [syncViewport]);

  useEffect(() => {
    if (open) {
      titleRef.current?.focus();
    } else if (wasOpenRef.current) {
      if (suppressLauncherFocusRef.current) {
        suppressLauncherFocusRef.current = false;
      } else {
        launcherRef.current?.focus();
      }
    }
    wasOpenRef.current = open;
  }, [open]);

  useEffect(() => {
    if (!open || !orderId) return;
    if (selected?.order_id === orderId && !selected.archived) selectThread(selected.id);
    else create(orderId);
  }, [create, open, orderId, selectThread, selected?.id, selected?.order_id, selected?.archived]);

  useEffect(() => {
    if (open && !orderId && selected && threadId !== selected.id) selectThread(selected.id);
  }, [open, orderId, selected, selectThread, threadId]);

  useEffect(() => {
    if (open && pendingPrompt && !selected && !orderId && !threads.isPending && !creation.isPending) {
      create(undefined);
    }
  }, [create, creation.isPending, open, orderId, pendingPrompt, selected, threads.isPending]);

  useEffect(() => {
    if (!menuOpen) return;
    const onOutside = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node) && !menuButtonRef.current?.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, [menuOpen]);

  // Global keyboard shortcuts: Ctrl+Shift+A toggle, Alt+Shift+Left/Right dock.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.isComposing) return;
      if (event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && event.key.toLowerCase() === "a") {
        event.preventDefault();
        const state = useChatPanel.getState();
        if (state.open) {
          state.minimizeChat();
          setMenuOpen(false);
        } else {
          state.openChat(pageOrder ? { id: pageOrder } : undefined);
        }
        return;
      }
      if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey) {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          const currentWidth = window.innerWidth || useChatPanel.getState().viewportWidth;
          if (currentWidth < DOCK_MIN_VIEWPORT) return;
          event.preventDefault();
          const state = useChatPanel.getState();
          state.setMode(event.key === "ArrowLeft" ? "dock-left" : "dock-right");
          if (!state.open) state.openChat(pageOrder ? { id: pageOrder } : undefined);
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pageOrder]);

  function handleMinimize() {
    setMenuOpen(false);
    minimizeChat();
  }

  function openAgentChat() {
    if (pageOrder) {
      if (open && orderPanel && selected?.order_id === pageOrder) handleMinimize();
      else openChat({ id: pageOrder });
      return;
    }
    if (open) {
      suppressLauncherFocusRef.current = true;
      handleMinimize();
    }
    if (!onAgentChatPage) navigate(open && selected ? threadUrl(selected.id) : "/agent-chat");
  }

  function handleClose() {
    setMenuOpen(false);
    closeChat();
  }

  function handlePingOpen() {
    if (open) {
      suppressLauncherFocusRef.current = true;
      handleMinimize();
    }
  }

  function handleNavigate() {
    if (!orderPanel && (isBottomSheet || mode === "floating")) {
      handleMinimize();
    }
  }

  function startTitleDrag(event: ReactPointerEvent<HTMLElement>) {
    if (isBottomSheet || event.button !== 0) return;
    if ((event.target as HTMLElement).closest("button, a, select, input, [role='menu']")) return;
    event.preventDefault();

    const startX = event.clientX;
    const startY = event.clientY;
    const wasDocked = mode !== "floating";
    const startRect = bounds;
    let activeFloating = !wasDocked;
    let currentRect = startRect;
    let currentSnap: "dock-left" | "dock-right" | null = null;

    setDragging(true);

    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!activeFloating) {
        if (Math.hypot(dx, dy) < UNSNAP_DRAG_PX) return;
        activeFloating = true;
        currentRect = clampBounds({
          ...startRect,
          x: moveEvent.clientX - Math.round(startRect.width / 2),
          y: moveEvent.clientY - 20,
        });
      } else {
        const metrics = workspaceMetrics();
        currentRect = clampBounds({
          ...startRect,
          x: wasDocked ? moveEvent.clientX - Math.round(startRect.width / 2) : startRect.x + dx,
          y: wasDocked ? moveEvent.clientY - 20 : startRect.y + dy,
        }, metrics.right, metrics.height);
      }

      const metrics = workspaceMetrics();
      if (metrics.right >= DOCK_MIN_VIEWPORT) {
        if (moveEvent.clientX - metrics.left <= SNAP_EDGE_PX || currentRect.x - metrics.left <= SNAP_EDGE_PX) {
          currentSnap = "dock-left";
        } else if (
          metrics.right - moveEvent.clientX <= SNAP_EDGE_PX
          || metrics.right - (currentRect.x + currentRect.width) <= SNAP_EDGE_PX
        ) {
          currentSnap = "dock-right";
        } else {
          currentSnap = null;
        }
      } else {
        currentSnap = null;
      }

      setDragBounds(currentRect);
      setSnapCandidate(currentSnap);
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setDragging(false);
      setDragBounds(null);
      setSnapCandidate(null);
      if (currentSnap) {
        setMode(currentSnap);
      } else if (activeFloating) {
        if (wasDocked) setMode("floating");
        setBounds(currentRect);
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  function startResize(edge: ResizeEdge, event: ReactPointerEvent<HTMLDivElement>) {
    if (isBottomSheet || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    const startX = event.clientX;
    const startY = event.clientY;
    const startBounds = bounds;
    const startDockWidth = dock.width || dockWidth;
    let latestRect: typeof startBounds | null = null;

    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (mode === "dock-left") {
        setDockWidth(startDockWidth + dx);
        return;
      }
      if (mode === "dock-right") {
        setDockWidth(startDockWidth - dx);
        return;
      }
      let { x, y, width, height } = startBounds;
      if (edge.includes("e")) width = Math.max(ASSISTANT_MIN_WIDTH, startBounds.width + dx);
      if (edge.includes("s")) height = Math.max(ASSISTANT_MIN_HEIGHT, startBounds.height + dy);
      if (edge.includes("w")) {
        const nextWidth = Math.max(ASSISTANT_MIN_WIDTH, startBounds.width - dx);
        x = startBounds.x + (startBounds.width - nextWidth);
        width = nextWidth;
      }
      if (edge.includes("n")) {
        const nextHeight = Math.max(ASSISTANT_MIN_HEIGHT, startBounds.height - dy);
        y = startBounds.y + (startBounds.height - nextHeight);
        height = nextHeight;
      }
      latestRect = clampBounds({ x, y, width, height });
      setDragBounds(latestRect);
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setDragBounds(null);
      if (latestRect) setBounds(latestRect);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  }

  const isWorking = working || creation.isPending;
  const hasError = chatError || threads.isError || creation.isError || notificationsQuery.isError;
  const attentionCount = unacknowledgedActionable.length;
  const hasAttention = attentionCount > 0 || liveAttentionPending;

  const orbState: "idle" | "working" | "attention" | "error" = isWorking
    ? "working"
    : hasError
      ? "error"
      : hasAttention
        ? "attention"
        : "idle";

  const isPulsing = orbState === "attention" && !reducedMotion;
  const pulseKey = `${pulseNonce}-${arrivalPulse}`;

  const pillLabel = orbState === "working"
    ? t("Ping, working")
    : orbState === "error"
      ? t("Ping, error")
      : hasAttention
        ? t("Ping, {count} new actionable items", { count: Math.max(1, attentionCount) })
        : unreadThreads > 0
          ? t("Ping, unread conversations {count}", { count: unreadThreads })
          : t("Ping");

  const activeBounds = dragBounds ?? bounds;
  const isDocked = dock.side !== null && !dragBounds;
  const [dockSlot, setDockSlot] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => {
    setDockSlot(isDocked ? document.getElementById("assistant-dock-slot") : null);
  }, [isDocked, open, dock.side]);

  const portalTarget = isDocked && dockSlot ? dockSlot : document.body;

  const silhouetteStyle = snapCandidate ? (() => {
    const metrics = workspaceMetrics();
    const width = clampDockWidth(dockWidth, metrics.right);
    return {
      top: metrics.top,
      height: Math.max(ASSISTANT_MIN_HEIGHT, metrics.height - metrics.top),
      width,
      left: snapCandidate === "dock-left" ? metrics.left : Math.max(metrics.left, metrics.right - width),
    };
  })() : null;

  const windowClass = [
    "assistant-window",
    isDocked ? `is-docked is-${dock.side}` : isBottomSheet ? "is-sheet" : "is-floating",
    dragging ? "is-dragging" : "",
  ].filter(Boolean).join(" ");

  const windowStyle = !isBottomSheet && !isDocked ? {
    left: activeBounds.x,
    top: activeBounds.y,
    width: activeBounds.width,
    height: activeBounds.height,
  } : undefined;

  const presets: { id: AssistantPreset; label: string }[] = [
    { id: "compact", label: t("Compact") },
    { id: "standard", label: t("Standard") },
    { id: "wide", label: t("Wide") },
  ];

  const windowNode = open ? (
    <>
      {isBottomSheet && !isDocked ? (
        <div className="assistant-sheet-scrim" aria-hidden="true" onClick={handleMinimize} />
      ) : null}
      <aside
        id="assistant-window"
        className={windowClass}
        style={windowStyle}
        data-mode={dock.side === "bottom" ? "dock-bottom" : isBottomSheet ? "sheet" : mode}
        data-reduced-motion={reducedMotion ? "true" : undefined}
        aria-labelledby="assistant-window-title"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.stopPropagation();
            if (menuOpen) {
              setMenuOpen(false);
              menuButtonRef.current?.focus();
            } else {
              handleMinimize();
            }
          }
        }}
      >
        <header
          className="assistant-header"
          onPointerDown={startTitleDrag}
          data-draggable={!isBottomSheet || undefined}
        >
          <div className="assistant-header-title">
            <span className="assistant-orb" data-state={orbState} aria-hidden="true">
              <span className="assistant-orb-core" />
            </span>
            <h2 id="assistant-window-title" ref={titleRef} tabIndex={-1}>{t("Ping")}{orderPanel && selected?.order_number ? ` · ${selected.order_number}` : ""}</h2>
          </div>

          <div className="assistant-header-actions">
            <div className="assistant-menu-wrap">
              <button
                ref={menuButtonRef}
                type="button"
                className="icon-button assistant-icon-btn"
                aria-label={t("Window options")}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((current) => !current)}
              >
                <Icon name="sidebar" size={16} />
              </button>
              {menuOpen ? (
                <div ref={menuRef} className="assistant-menu card" role="menu" aria-label={t("Window options")}>
                  {!isBottomSheet ? (
                    <>
                      <button type="button" role="menuitemradio" aria-checked={mode === "dock-left"}
                        onClick={() => { setMode("dock-left"); setMenuOpen(false); }}>
                        <span>{t("Dock left")}</span><kbd>Alt+Shift+←</kbd>
                      </button>
                      <button type="button" role="menuitemradio" aria-checked={mode === "dock-right"}
                        onClick={() => { setMode("dock-right"); setMenuOpen(false); }}>
                        <span>{t("Dock right")}</span><kbd>Alt+Shift+→</kbd>
                      </button>
                      <button type="button" role="menuitemradio" aria-checked={mode === "floating"}
                        onClick={() => { setMode("floating"); setMenuOpen(false); }}>
                        <span>{t("Float")}</span>
                      </button>
                      <hr />
                      <div className="assistant-menu-heading">{t("Size")}</div>
                      {presets.map((preset) => (
                        <button key={preset.id} type="button" role="menuitem"
                          onClick={() => { applyPreset(preset.id); setMenuOpen(false); }}>
                          <span>{preset.label}</span>
                        </button>
                      ))}
                      <hr />
                    </>
                  ) : null}
                  <button type="button" role="menuitem" onClick={handleMinimize}>
                    <span>{t("Minimize")}</span><kbd>Esc</kbd>
                  </button>
                  <button type="button" role="menuitem" onClick={handleClose}>
                    <span>{t("Close")}</span>
                  </button>
                </div>
              ) : null}
            </div>
            <button
              type="button"
              className="icon-button assistant-icon-btn"
              aria-label={t("Minimize Ping")}
              data-tooltip={t("Minimize")}
              onClick={handleMinimize}
            >
              <Icon name="minus" size={16} />
            </button>
            <button
              type="button"
              className="icon-button assistant-icon-btn"
              aria-label={t("Close Ping")}
              data-tooltip={t("Close")}
              onClick={handleClose}
            >
              <Icon name="close" size={16} />
            </button>
          </div>
        </header>

        {!orderPanel && <AssistantFeed
          notifications={notifications}
          isError={notificationsQuery.isError}
          onNavigate={handleNavigate}
          onAcknowledge={acknowledgeNotifications}
        />}

        {orderId || creation.isPending ? (
          <div className="chat-widget-notice">
            {creation.isError ? (
              <>
                <p role="alert">{t("Could not open the conversation.")}</p>
                <button type="button" className="button" onClick={() => create(orderId ?? undefined)}>{t("Retry")}</button>
              </>
            ) : (
              <p role="status">{t("Opening conversation…")}</p>
            )}
          </div>
        ) : (
          <div className="assistant-chat-section">
            {!orderPanel && <div className="chat-widget-tools">
              <Select
                aria-label={t("Conversation")}
                value={selected?.id ?? ""}
                onChange={(event) => selectThread(event.target.value)}
              >
                {!inbox.length && <option value="">{t("No conversations")}</option>}
                {(["po", "private"] as const).map((kind) => {
                  const group = inbox.filter((thread) => thread.kind === kind);
                  return group.length > 0 && (
                    <optgroup key={kind} label={t(kind === "po" ? "PO chats" : "My chats")}>
                      {group.map((thread) => (
                        <option key={thread.id} value={thread.id}>
                          {thread.title ?? t("New chat")}{thread.unread ? ` · ${t("Unread")}` : ""}
                        </option>
                      ))}
                    </optgroup>
                  );
                })}
              </Select>
              {canViewEmail && (
                <button
                  type="button"
                  className="button button-small"
                  onClick={() => requestPrompt(t("Summarize my recent important emails"))}
                >
                  {t("Email summary")}
                </button>
              )}
              <button type="button" className="button button-small" onClick={() => create(undefined)}>
                {t("New chat")}
              </button>
            </div>}
            {creation.isError ? <p className="chat-widget-notice" role="alert">{t("Could not open the conversation.")}</p> : null}
            {threads.isError ? <p className="chat-widget-notice" role="alert">{t("Could not load conversations.")}</p> : null}
            {selected ? (
              <ChatPanel key={selected.id} threadId={selected.id} onNavigate={handleNavigate}
                includeNotices={orderPanel && selected.kind === "po"} orderId={selected.order_id} readOnly={selected.archived} />
            ) : (
              <div className="assistant-chat-empty">
                <p className="muted small">{t("Start a new chat to ask about orders, machines, stock, or schedule.")}</p>
              </div>
            )}
          </div>
        )}

        {!isBottomSheet && !isDocked ? FLOATING_EDGES.map((edge) => (
          <div
            key={edge}
            className={`assistant-resize-handle is-${edge}`}
            onPointerDown={(event) => startResize(edge, event)}
            aria-hidden="true"
          />
        )) : null}
        {!isBottomSheet && isDocked ? (
          <div
            className={`assistant-resize-handle is-dock-${dock.side === "left" ? "e" : "w"}`}
            onPointerDown={(event) => startResize(dock.side === "left" ? "e" : "w", event)}
            aria-hidden="true"
          />
        ) : null}
      </aside>
    </>
  ) : null;

  return (
    <>
      <button
        ref={launcherRef}
        type="button"
        className="assistant-pill"
        data-state={orbState}
        data-pulsing={isPulsing ? "true" : undefined}
        data-reduced-motion={reducedMotion ? "true" : undefined}
        aria-current={onAgentChatPage ? "page" : undefined}
        aria-label={pillLabel}
        data-tooltip={t(pageOrder ? "Ask Ping" : "Agent Chat")}
        onClick={openAgentChat}
      >
        <span className="assistant-ai-badge" data-state={orbState} aria-hidden="true">
          {isPulsing ? <span key={pulseKey} className="assistant-orb-pulse" /> : null}
          <Icon name="sparkles" size={13} />
        </span>
        <span className="assistant-pill-label" aria-hidden="true">{t("Ask Ping")}</span>
        {orbState === "working" ? <span className="assistant-ai-bars" data-state={orbState} aria-hidden="true">
          <i /><i /><i />
        </span> : null}
        {hasAttention ? (
          <span className="assistant-pill-dot" aria-hidden="true" />
        ) : unreadThreads > 0 ? (
          <span className="assistant-pill-count" aria-hidden="true">{unreadThreads > 99 ? "99+" : unreadThreads}</span>
        ) : null}
      </button>

      {windowNode ? createPortal(windowNode, portalTarget) : null}

      {snapCandidate && silhouetteStyle ? createPortal(
        <div
          className="assistant-dock-silhouette"
          data-testid="assistant-dock-silhouette"
          data-side={snapCandidate}
          data-reduced-motion={reducedMotion ? "true" : undefined}
          style={silhouetteStyle}
          aria-hidden="true"
        />,
        document.body,
      ) : null}

      {showMascot ? createPortal(<QuickChat launcher={pingLauncherRef} onOpen={handlePingOpen} />, document.body) : null}
      <GuideOverlay />
    </>
  );
}
