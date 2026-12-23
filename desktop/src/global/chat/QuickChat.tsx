import { Icon } from "../../shell/icons";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { Link, useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { useGuide } from "../guide/guide-store";
import { usePingFlight } from "./ping3d/usePingFlight";
import { useCan } from "../../components/roles";
import { useChatPanel } from "../../components/chat-store";
import { useText } from "../../i18n/locale";
import { ChatPanel } from "./ChatPanel";
import { ConversationPreview, type ChatPreview } from "./ConversationPreview";
import { DurianPrincess, sendNodDuration } from "./DurianPrincess";
import { STAGE_NAMES, useOpenPage } from "./open-page";
import { pingPosition, pingWidth, placeComposer, readPingPosition, savePingPosition, viewportSize, type Point } from "./ping-placement";
import { threadUrl, useCreateThread, usePOChatNoticeUpdates, useThreads, type ChatThread } from "./threads";

const composerGaze = { left: "left", right: "right", above: "up", below: "down" } as const;

interface Launcher {
  launcher: RefObject<HTMLButtonElement>;
  onOpen: () => void;
}

export function QuickChat(props: Launcher) {
  const { pathname, search, state } = useLocation();
  const navigation = useNavigationType();
  const query = new URLSearchParams(search);
  const requestedThread = pathname === "/agent-chat" ? query.get("thread") : null;
  const screen = JSON.stringify([pathname, query.get("tab"), requestedThread]);
  const uploadedAt = navigation === "PUSH" && typeof state?.poUploadStartedAt === "number"
    ? state.poUploadStartedAt : undefined;
  const [open, setOpen] = useState(false);
  const panelOpen = useChatPanel((state) => state.open);
  useEffect(() => { if (panelOpen) setOpen(false); }, [panelOpen]);
  const [sessionStarted] = useState(Date.now);
  const [pending, setPending] = useState<ChatPreview[]>([]);
  const [watched, setWatched] = useState<Set<string>>(() => new Set());
  const seen = useRef(new Set<string>()).current;
  const onWatch = useCallback((id: string) => {
    setWatched((current) => current.has(id) ? current : new Set([...current, id]));
  }, []);
  return <PingScreen key={screen} {...props} open={open} setOpen={setOpen}
    requestedThread={requestedThread} since={Math.min(sessionStarted, uploadedAt ?? sessionStarted)}
    seen={seen} watched={watched} onWatch={onWatch} pending={pending} setPending={setPending} />;
}

function PingScreen({ launcher, onOpen, open, setOpen, requestedThread, since, seen, watched, onWatch, pending, setPending }: Launcher & {
  open: boolean;
  setOpen: (open: boolean) => void;
  requestedThread: string | null;
  since: number;
  seen: Set<string>;
  watched: Set<string>;
  onWatch: (id: string) => void;
  pending: ChatPreview[];
  setPending: Dispatch<SetStateAction<ChatPreview[]>>;
}) {
  const t = useText();
  const navigate = useNavigate();
  const openPage = useOpenPage();
  const canSeeOrders = useCan("orders.view");
  const orderId = canSeeOrders ? openPage?.order_id : undefined;
  const inbox = useThreads(Boolean(orderId || requestedThread));
  const orderInbox = useThreads(true);
  const { mutateAsync: create } = useCreateThread();
  const [selected, setSelected] = useState<ChatThread | null>();
  const [error, setError] = useState<"open" | "new" | null>(null);
  const [newPending, setNewPending] = useState(false);
  const [retry, setRetry] = useState(0);
  const generation = useRef(0);
  const defaultStarted = useRef(false);
  const startingNew = useRef(false);
  const draft = useRef<Promise<ChatThread> | null>(null);
  const draftGeneration = useRef(0);
  const [prompt, setPrompt] = useState<{ message: string; request_id: string }>();
  const [listening, setListening] = useState(false);
  const [sending, setSending] = useState(false);
  const sendTimer = useRef<number>();
  const [viewport, setViewport] = useState(viewportSize);
  const [position, setPosition] = useState(readPingPosition);
  const [composerHeight, setComposerHeight] = useState(180);
  const panel = useRef<HTMLElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const guideAt = useGuide((state) => state.mascotAt);
  const guideStep = useGuide((state) => state.index);
  const [movedFromGuide, setMovedFromGuide] = useState<Point | null>(null);
  const guideGaze = useGuide((state) => state.gaze);
  const pingPrompt = useGuide((state) => state.pingPrompt);
  const takePingPrompt = useGuide((state) => state.takePingPrompt);
  const stopGuide = useGuide((state) => state.stop);
  const followingGuide = guideAt !== null && guideAt !== movedFromGuide;
  const ping = pingPosition(followingGuide ? guideAt : position, viewport);
  const land = usePingFlight(area, ping, followingGuide ? `step ${guideStep}` : guideAt ? null : "home");
  const placement = placeComposer(ping, viewport, composerHeight);
  const openOrder = orderId ? inbox.data?.find((thread) => thread.order_id === orderId) : undefined;
  const openStage = openPage?.stage && STAGE_NAMES[openPage.stage];
  usePOChatNoticeUpdates(true);

  useEffect(() => {
    if (error || defaultStarted.current || startingNew.current || selected !== undefined || inbox.isPending) return;
    const threads = inbox.data ?? [];
    const requested = requestedThread && threads.find((thread) => thread.id === requestedThread);
    if (requested) {
      setSelected(requested);
      return;
    }
    if (!orderId) {
      const latest = threads.filter((thread) => thread.kind === "private" && !thread.archived)
        .sort((first, second) => Date.parse(second.last_message_at ?? second.updated_at)
          - Date.parse(first.last_message_at ?? first.updated_at))[0];
      if (latest) setSelected(latest);
      else if (open && !inbox.isError) setSelected(null);
      return;
    }
    const known = threads.find((thread) => thread.order_id === orderId && !thread.archived);
    if (known) {
      setSelected(known);
      return;
    }
    if (!open) return;
    defaultStarted.current = true;
    const version = generation.current;
    void create(orderId).then((thread) => {
      if (generation.current === version) setSelected(thread);
    }).catch(() => {
      if (generation.current === version) setError("open");
    });
  }, [create, error, inbox.data, inbox.isError, inbox.isPending, open, orderId, requestedThread, retry, selected]);

  useEffect(() => {
    const resize = () => setViewport(viewportSize());
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      window.clearTimeout(sendTimer.current);
    };
  }, []);

  useLayoutEffect(() => {
    const element = panel.current;
    if (!element) return;
    const measure = () => setComposerHeight(element.getBoundingClientRect().height);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open]);

  useEffect(() => {
    if (!pingPrompt) return;
    const message = takePingPrompt();
    if (!message) return;
    onOpen();
    setOpen(true);
    setPrompt({ message, request_id: crypto.randomUUID() });
  }, [onOpen, pingPrompt, setOpen, takePingPrompt]);

  function movePing(point: Point, dropped: boolean) {
    land();
    const next = pingPosition(point, viewportSize());
    if (followingGuide) setMovedFromGuide(guideAt);
    setPosition(next);
    if (dropped) savePingPosition(next);
  }

  function dismiss() {
    setOpen(false);
    setListening(false);
    setPrompt(undefined);
    launcher.current?.focus();
  }

  function activate() {
    if (guideAt) stopGuide();
    if (open) { dismiss(); return; }
    showConversation();
  }

  function showConversation() {
    if (open) {
      panel.current?.querySelector("textarea")?.focus();
      return;
    }
    onOpen();
    setOpen(true);
  }

  async function newChat() {
    if (startingNew.current) return;
    if (guideAt) stopGuide();
    startingNew.current = true;
    const version = ++generation.current;
    setNewPending(true);
    setListening(false);
    setError(null);
    setPrompt(undefined);
    onOpen();
    setOpen(true);
    try {
      const thread = await create(undefined);
      if (version === generation.current) {
        setSelected(thread);
      }
    } catch {
      if (version === generation.current) setError("new");
    } finally {
      startingNew.current = false;
      setNewPending(false);
    }
  }

  async function getDraftThread() {
    if (!draft.current) {
      draftGeneration.current = generation.current;
      draft.current = create(undefined).catch((failure: unknown) => {
        draft.current = null;
        throw failure;
      });
    }
    return (await draft.current).id;
  }

  function openDraftThread() {
    void draft.current?.then((thread) => {
      if (draftGeneration.current === generation.current) setSelected((current) => current ?? thread);
    });
  }

  function nod() {
    setListening(false);
    setSending(true);
    window.clearTimeout(sendTimer.current);
    sendTimer.current = window.setTimeout(() => setSending(false), sendNodDuration);
  }

  function retryOpen() {
    if (error === "new") {
      void newChat();
      return;
    }
    if (inbox.isError) void inbox.refetch();
    setError(null);
    defaultStarted.current = false;
    setRetry((value) => value + 1);
  }

  return <div ref={area} className={`ping-launcher-area${guideAt ? " ping-guiding" : ""}`} style={{ left: ping.x, top: ping.y }}
    data-tooltip-side={ping.y < 42 ? "below" : "above"}
    data-tooltip-align={ping.x < 32 ? "left" : viewport.width - ping.x < pingWidth + 32 ? "right" : undefined}>
    <DurianPrincess launcher={launcher} expanded={open}
      listenDirection={guideGaze ?? (open && listening ? composerGaze[placement.side] : undefined)}
      sending={sending} guideAt={followingGuide ? guideAt : null} notice={open ? null : pending[0]?.shownAt}
      onActivate={activate} onMove={movePing} />
    <ConversationPreview selected={selected} threads={orderInbox.data ?? inbox.data ?? []} ping={ping} viewport={viewport}
      since={since} seen={seen} watched={watched} onWatch={onWatch} pending={pending} setPending={setPending} open={open}
      onOpen={(thread) => {
        generation.current += 1;
        setError(null);
        setSelected(thread);
        if (guideAt) stopGuide();
        showConversation();
      }}
      onNavigate={(link) => {
        if (guideAt) stopGuide();
        navigate(link);
      }} />
    {open && <section id="ping-quick-chat" ref={panel} className="ping-quick-chat" aria-label={t("Chat with Ping")}
      style={{ left: placement.x - ping.x, top: placement.y - ping.y, width: placement.width }} data-side={placement.side}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          dismiss();
        }
      }}>
      <header className="ping-quick-header">
        <h2>{t("Chat with Ping")}</h2>
        <button type="button" className="button button-small" onClick={() => void newChat()}
          disabled={newPending}>{t("New chat")}</button>
        <button className="icon-button" type="button" onClick={dismiss} aria-label={t("Close composer")}><Icon name="close" size={16} /></button>
      </header>
      {(openPage || selected) && <p className="ping-open-page small muted">
        {openOrder?.order_number ? t("Looking at {order}", { order: openOrder.order_number }) : openPage && t(openPage.title)}
        {openStage ? ` · ${t(openStage)}` : ""}
        {selected && <Link className="ping-history-link" to={threadUrl(selected.id)} onClick={(event) => {
          dismiss();
          if (orderId && selected.order_id === orderId && !selected.archived && !event.ctrlKey && !event.metaKey) {
            event.preventDefault();
            useChatPanel.getState().openChat({ id: orderId });
          }
        }}>{t("View chat history")}</Link>}
      </p>}
      {(error || inbox.isError && selected === undefined) && <div className="ping-open-page" role="alert">
        {t("Could not open the conversation.")} <button type="button" className="button button-small"
          onClick={retryOpen}>{t("Retry")}</button>
      </div>}
      {!error && (newPending || selected === undefined) && <p className="ping-open-page muted" role="status">{t("Opening conversation…")}</p>}
      {!newPending && selected !== undefined &&
        <ChatPanel key={selected?.id ?? "draft"} threadId={selected?.id ?? null}
          standalone compactUpdates includeNotices={Boolean(selected?.order_id)} orderId={selected?.order_id} readOnly={selected?.archived} onNavigate={dismiss} prompt={prompt}
          quick={{ getThread: getDraftThread, onThreadOpened: openDraftThread, onDraftChange: setListening, onSend: nod }} />}
    </section>}
  </div>;
}
