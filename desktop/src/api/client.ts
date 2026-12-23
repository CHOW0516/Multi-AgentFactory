// REST + WebSocket client used by every page (owned by P1).
//
//   apiFetch<T>("/orders")                       GET /api/orders with the JWT
//   apiFetch<T>("/orders/upload", { method: "POST", body: formData })
//   useLiveEvents(["machine_status_changed"], (event) => ...)
//   registerMock("GET", "/orders/:id", ({ params }) => ...)   inside any src/**/mocks.ts
//
// With VITE_USE_MOCKS=true every request is answered by a registered mock (404 if none),
// and emitMockEvent() feeds useLiveEvents instead of the real WebSocket.

import { onlineManager, QueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { translate } from "../i18n/locale";
import { useAuthStore } from "../shell/auth-store";
import type { LiveEvent, LiveEventType } from "./types";

// Screens hosted by the server at /app/ always talk to that same server, whatever address they were built with.
const SERVED_ORIGIN = typeof window !== "undefined" && /^https?:$/.test(window.location.protocol)
  && window.location.pathname.startsWith("/app/") ? window.location.origin : null;
export const API_BASE_URL: string = SERVED_ORIGIN
  ?? (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? "http://localhost:8000";
export const WS_URL: string = SERVED_ORIGIN ? SERVED_ORIGIN.replace(/^http/, "ws") + "/ws"
  : (import.meta.env.VITE_WS_URL as string | undefined) ?? "ws://localhost:8000/ws";
export const USE_MOCKS: boolean = import.meta.env.VITE_USE_MOCKS === "true";

export class ApiError extends Error {
  constructor(public status: number, public detail: unknown) {
    super(typeof detail === "string" && detail ? detail : translate(status >= 500
      ? "The server had a problem. Try again in a moment."
      : status === 422 ? "Some of the values are missing, too long or not allowed. Check them and try again."
      : "The server could not do this. Check what you entered and try again."));
  }
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (failureCount, error) => !(error instanceof ApiError && error.status < 500) && failureCount < 2,
      staleTime: 15_000,
      refetchOnWindowFocus: false,
    },
  },
});

// The next person on this computer must not see what the last one had open.
useAuthStore.subscribe(({ user }, previous) => {
  if (previous.user && previous.user.id !== user?.id) queryClient.clear();
});

// ---------------------------------------------------------------- mocks
type HttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
export interface MockRequest { params: Record<string, string>; query: URLSearchParams; body: unknown }
type MockHandler = (request: MockRequest) => unknown | Promise<unknown>;
interface MockRoute { method: HttpMethod; pattern: RegExp; keys: string[]; handler: MockHandler }

const mockRoutes: MockRoute[] = [];

export function registerMock(method: HttpMethod, path: string, handler: MockHandler): void {
  const keys: string[] = [];
  const pattern = new RegExp(
    "^" + path.replace(/\/:([A-Za-z_]+)/g, (_match, key: string) => { keys.push(key); return "/([^/]+)"; }) + "$",
  );
  mockRoutes.push({ method, pattern, keys, handler });
}

// Loaded lazily on the first mocked request. An eager glob would run every mocks.ts before
// this module finished initialising (mocks.ts imports registerMock from here).
let mocksLoading: Promise<unknown> | null = null;
function loadMocks(): Promise<unknown> {
  mocksLoading ??= Promise.all(Object.values(import.meta.glob("../**/mocks.ts")).map((load) => load()));
  return mocksLoading;
}

async function answerFromMock(method: HttpMethod, path: string, body: unknown): Promise<unknown> {
  await loadMocks();
  const [pathname, search = ""] = path.split("?");
  for (const route of mockRoutes) {
    const match = route.method === method ? route.pattern.exec(pathname) : null;
    if (!match) continue;
    const params = Object.fromEntries(route.keys.map((key, index) => [key, decodeURIComponent(match[index + 1])]));
    return route.handler({ params, query: new URLSearchParams(search), body });
  }
  throw new ApiError(404, `No mock for ${method} ${pathname}`);
}

// ---------------------------------------------------------------- fetch
export interface ApiFetchOptions { method?: HttpMethod; body?: unknown; signal?: AbortSignal }

export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const method = options.method ?? "GET";
  if (USE_MOCKS) return (await answerFromMock(method, path, options.body)) as T;

  const headers: Record<string, string> = {};
  const token = useAuthStore.getState().token;
  if (token) headers.Authorization = `Bearer ${token}`;
  let body: BodyInit | undefined;
  if (options.body instanceof FormData) {
    body = options.body;
  } else if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }

  const response = await fetch(`${API_BASE_URL}/api${path}`, { method, headers, body, signal: options.signal }).catch((error: unknown) => {
    // The browser's own text is "Failed to fetch". A cancelled request keeps its own error.
    throw error instanceof TypeError ? new Error(translate("Cannot reach the server. Check that it is running."), { cause: error }) : error;
  });
  if (response.status === 401 && token && token === useAuthStore.getState().token) useAuthStore.getState().logout(true);
  if (!response.ok) {
    let detail: unknown;
    try { detail = (await response.json()).detail; } catch { /* body was not JSON */ }
    throw new ApiError(response.status, detail);
  }
  if (response.status === 204) return undefined as T;
  const contentType = response.headers.get("content-type") ?? "";
  return (contentType.includes("application/json") ? await response.json() : await response.blob()) as T;
}

/** Fetch with the normal authorization header. Keep credentials out of URLs and access logs. */
export async function downloadFile(path: string, name: string): Promise<void> {
  const file = await apiFetch<Blob>(path);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

// ---------------------------------------------------------------- live events
type LiveListener = (event: LiveEvent) => void;
const liveListeners = new Set<LiveListener>();
let socket: WebSocket | null = null;
let socketToken: string | null = null;
let reconnectDelayMs = 1000;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let resyncOnOpen = false;
let silenceTimer: ReturnType<typeof setTimeout> | undefined;
/** The server sends something at least every 20 s. After sleep or a network change a dead connection stays "open" without a sound. */
const MAX_SILENCE_MS = 50_000;

export type LiveConnectionStatus = "demo" | "disconnected" | "connecting" | "reconnecting" | "recovering" | "live" | "stale";
let connectionStatus: LiveConnectionStatus = USE_MOCKS ? "demo" : "disconnected";
const connectionListeners = new Set<() => void>();

function setConnectionStatus(next: LiveConnectionStatus): void {
  if (next === connectionStatus) return;
  connectionStatus = next;
  connectionListeners.forEach((listener) => listener());
}

function subscribeConnection(listener: () => void): () => void {
  connectionListeners.add(listener);
  return () => connectionListeners.delete(listener);
}

export function useLiveConnectionStatus(): LiveConnectionStatus {
  return useSyncExternalStore(subscribeConnection, () => connectionStatus);
}

async function resyncLiveQueries(current: WebSocket | null): Promise<boolean> {
  const token = socketToken;
  if (current && (socket !== current || token !== useAuthStore.getState().token)) return false;
  if (current) setConnectionStatus("recovering");
  try {
    await queryClient.invalidateQueries({ refetchType: "active" }, { throwOnError: true });
    const refreshed = onlineManager.isOnline() && !queryClient.getQueryCache().findAll({ type: "active" })
      .some((query) => query.state.fetchStatus === "paused");
    if (current && socket === current && token === useAuthStore.getState().token) setConnectionStatus(refreshed ? "live" : "stale");
    return refreshed;
  } catch {
    if (current && socket === current && token === useAuthStore.getState().token) setConnectionStatus("stale");
    return false;
  }
}

// HTTP reads can still succeed while the live event connection is reconnecting.
export function refreshAppData(): Promise<boolean> {
  return resyncLiveQueries(socket?.readyState === WebSocket.OPEN ? socket : null);
}

export function retryLiveSync(): void {
  if (socket?.readyState === WebSocket.OPEN && connectionStatus !== "recovering") void resyncLiveQueries(socket);
}

function dispatchLiveEvent(event: LiveEvent): void {
  liveListeners.forEach((listener) => listener(event));
}

/** Mock mode only: push an event to every useLiveEvents listener (used by mock event generators). */
export function emitMockEvent(event: LiveEvent): void {
  dispatchLiveEvent(event);
}

function connectSocket(): void {
  if (USE_MOCKS || liveListeners.size === 0) return;
  const token = useAuthStore.getState().token;
  if (!token) return;
  if (socket && socketToken === token) return;
  if (socket) disconnectLiveEvents();
  clearTimeout(reconnectTimer);
  reconnectTimer = undefined;
  const current = new WebSocket(WS_URL, ["factory-v1", "bearer." + token]);
  socket = current;
  socketToken = token;
  let opened = false;
  const heard = () => {
    clearTimeout(silenceTimer);
    silenceTimer = setTimeout(() => {
      const closed = current.onclose;
      current.close();
      closed?.call(current, { code: 1006 } as CloseEvent);
    }, MAX_SILENCE_MS);
  };
  heard();
  setConnectionStatus(resyncOnOpen ? "reconnecting" : "connecting");
  current.onopen = () => {
    if (socket !== current || token !== useAuthStore.getState().token || opened) return;
    opened = true;
    heard();
    reconnectDelayMs = 1000;
    if (resyncOnOpen) void resyncLiveQueries(current);
    else setConnectionStatus("live");
    resyncOnOpen = true;
  };
  current.onmessage = (message) => {
    if (socket !== current || token !== useAuthStore.getState().token) return;
    heard();
    try {
      const event = JSON.parse(message.data as string) as LiveEvent | { type: "heartbeat" };
      if (event.type !== "heartbeat") dispatchLiveEvent(event as LiveEvent);
    } catch { /* ignore malformed frames */ }
  };
  current.onclose = async (event) => {
    if (socket !== current || token !== useAuthStore.getState().token) return;
    clearTimeout(silenceTimer);
    resyncOnOpen = true;
    setConnectionStatus("reconnecting");
    if (event.code === 1008) {
      disconnectLiveEvents();
      useAuthStore.getState().logout(true);
      return;
    }
    // A rejected handshake appears as 1006 in browsers, hiding the server's auth close code.
    if (!opened && event.code === 1006) {
      try {
        await apiFetch("/auth/me", { signal: AbortSignal.timeout(10_000) });
      } catch (error) {
        if (socket !== current || token !== useAuthStore.getState().token) return;
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          disconnectLiveEvents();
          useAuthStore.getState().logout(true);
          return;
        }
      }
      if (socket !== current || token !== useAuthStore.getState().token) return;
    }
    socket = null;
    socketToken = null;
    if (liveListeners.size === 0) return;
    reconnectTimer = setTimeout(() => { reconnectTimer = undefined; connectSocket(); }, reconnectDelayMs);
    reconnectDelayMs = Math.min(reconnectDelayMs * 2, 30_000);
  };
}

export function disconnectLiveEvents(): void {
  clearTimeout(silenceTimer);
  clearTimeout(reconnectTimer);
  reconnectTimer = undefined;
  const previous = socket;
  socket = null;
  socketToken = null;
  if (previous) {
    previous.onopen = previous.onmessage = previous.onclose = null;
    previous.close();
  }
  if (!useAuthStore.getState().token) resyncOnOpen = false;
  reconnectDelayMs = 1000;
  setConnectionStatus(USE_MOCKS ? "demo" : "disconnected");
}

/** Calls `handler` for live events of the given types. One shared WebSocket serves every listener. */
export function useLiveEvents<T extends LiveEventType>(types: T[], handler: (event: LiveEvent<T>) => void): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  const typesKey = types.join(",");
  const token = useAuthStore((state) => state.token);

  useEffect(() => {
    const wanted = new Set<string>(typesKey.split(","));
    const listener: LiveListener = (event) => {
      if (wanted.has(event.type)) handlerRef.current(event as LiveEvent<T>);
    };
    liveListeners.add(listener);
    connectSocket();
    return () => {
      liveListeners.delete(listener);
      if (liveListeners.size === 0) disconnectLiveEvents();
    };
  }, [typesKey, token]);
}

/** Test hook: run the mock router directly. */
export const __answerFromMockForTests = answerFromMock;
