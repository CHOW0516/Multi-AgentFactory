import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { apiFetch, disconnectLiveEvents, queryClient, useLiveEvents } from "../../src/api/client";
import { useAuthStore } from "../../src/shell/auth-store";
import ConnectionStatus from "../../src/global/connection-status";
import { TooltipLayer } from "../../src/components/TooltipLayer";

class FakeWebSocket {
  static OPEN = 1;
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  constructor(public url: string, public protocols?: string[]) { FakeWebSocket.instances.push(this); }
  open() { this.readyState = 1; this.onopen?.(new Event("open")); }
  close() { this.readyState = 2; }
  finishClose(code = 1006) { this.readyState = 3; this.onclose?.({ code } as CloseEvent); }
}

function Listener({ onEvent = () => {} }: { onEvent?: () => void }) {
  useLiveEvents(["machine_status_changed"], onEvent);
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ id: "user" })));
  useAuthStore.setState({ token: "first-token", user: null, ready: true });
  queryClient.setDefaultOptions({ queries: { retry: false, staleTime: Infinity, gcTime: Infinity } });
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ token: null, user: null });
  disconnectLiveEvents();
  queryClient.clear();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("ignores a delayed old close and old messages after listener replacement", async () => {
  const first = render(<Listener />);
  const old = FakeWebSocket.instances[0];
  act(() => old.open());
  const delayedClose = old.onclose!;
  const delayedMessage = old.onmessage!;
  first.unmount();
  const onEvent = vi.fn();
  render(<Listener onEvent={onEvent} />);
  const current = FakeWebSocket.instances[1];
  act(() => current.open());
  await act(async () => {
    delayedClose({ code: 1006 } as CloseEvent);
    delayedMessage({ data: JSON.stringify({ type: "machine_status_changed", data: {}, at: "now" }) } as MessageEvent);
    await vi.advanceTimersByTimeAsync(31_000);
  });
  expect(FakeWebSocket.instances).toHaveLength(2);
  expect(current.readyState).toBe(FakeWebSocket.OPEN);
  expect(onEvent).not.toHaveBeenCalled();
});

it("keeps one current connection through StrictMode effect replay", async () => {
  render(<StrictMode><Listener /></StrictMode>);
  expect(FakeWebSocket.instances).toHaveLength(2);
  await act(async () => {
    FakeWebSocket.instances[0].finishClose();
    FakeWebSocket.instances[1].open();
    await vi.advanceTimersByTimeAsync(31_000);
  });
  expect(FakeWebSocket.instances).toHaveLength(2);
});

it("refreshes open data once while disconnected and leaves the current draft in place", async () => {
  let finish!: (value: string) => void;
  const load = vi.fn(() => new Promise<string>((resolve) => { finish = resolve; }));
  queryClient.setQueryData(["orders", "repeat"], "old");
  function View() {
    useQuery({ queryKey: ["orders", "repeat"], queryFn: load });
    return <><ConnectionStatus /><input aria-label="Draft" /></>;
  }
  render(<QueryClientProvider client={queryClient}><View /></QueryClientProvider>);
  const button = screen.getByRole("button", { name: "Refresh app data" });
  fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "reuse drawing" } });
  fireEvent.click(button);
  expect(button).toBeDisabled();
  fireEvent.click(button);
  expect(load).toHaveBeenCalledOnce();
  await act(async () => finish("fresh"));
  expect(queryClient.getQueryData(["orders", "repeat"])).toBe("fresh");
  expect(screen.getByLabelText("Draft")).toHaveValue("reuse drawing");
  expect(screen.getByRole("status")).toHaveTextContent("Live disconnected");
  expect(button).toHaveAttribute("data-tooltip", "Data refreshed");
  act(() => vi.advanceTimersByTime(2000));
  expect(button).toHaveAttribute("data-tooltip", "Refresh app data");
  load.mockRejectedValueOnce(new Error("No service"));
  await act(async () => { fireEvent.click(button); });
  expect(button).toHaveAttribute("data-result", "failed");
  expect(button).toBeEnabled();
  expect(queryClient.getQueryData(["orders", "repeat"])).toBe("fresh");
});

it("refreshes active floor and open-inspector queries after reconnect", async () => {
  const floor = vi.fn(async () => "new floor");
  const inspector = vi.fn(async () => "new inspector");
  const inactive = vi.fn(async () => "unused");
  queryClient.setQueryData(["p5", "floor"], "old floor");
  queryClient.setQueryData(["p5", "machine", "one"], "old inspector");
  queryClient.setQueryData(["inactive"], "old inactive");
  queryClient.setQueryDefaults(["inactive"], { queryFn: inactive });
  function Queries() {
    useQuery({ queryKey: ["p5", "floor"], queryFn: floor });
    useQuery({ queryKey: ["p5", "machine", "one"], queryFn: inspector });
    return <Listener />;
  }
  render(<QueryClientProvider client={queryClient}><Queries /></QueryClientProvider>);
  await act(async () => FakeWebSocket.instances[0].open());
  expect(floor).not.toHaveBeenCalled();
  await act(async () => {
    FakeWebSocket.instances[0].finishClose();
    await vi.advanceTimersByTimeAsync(1000);
    FakeWebSocket.instances[1].open();
  });
  expect(floor).toHaveBeenCalledOnce();
  expect(inspector).toHaveBeenCalledOnce();
  expect(inactive).not.toHaveBeenCalled();
  expect(queryClient.getQueryData(["p5", "floor"])).toBe("new floor");
});

it("stops retrying and logs out on a terminal authentication close", async () => {
  render(<Listener />);
  act(() => FakeWebSocket.instances[0].open());
  await act(async () => {
    FakeWebSocket.instances[0].finishClose(1008);
    await vi.advanceTimersByTimeAsync(120_000);
  });
  expect(useAuthStore.getState().token).toBeNull();
  expect(FakeWebSocket.instances).toHaveLength(1);
});

it("switches tokens without allowing old callbacks to deliver or log out the new session", async () => {
  const onEvent = vi.fn();
  render(<Listener onEvent={onEvent} />);
  const old = FakeWebSocket.instances[0];
  const delayedClose = old.onclose!;
  const delayedOpen = old.onopen!;
  const delayedMessage = old.onmessage!;
  act(() => useAuthStore.setState({ token: "second-token" }));
  expect(old.readyState).toBe(2);
  expect(FakeWebSocket.instances[1].url).not.toContain("second-token");
  expect(FakeWebSocket.instances[1].protocols).toEqual(["factory-v1", "bearer.second-token"]);
  await act(async () => {
    delayedOpen(new Event("open"));
    delayedClose({ code: 1008 } as CloseEvent);
    delayedMessage({ data: JSON.stringify({ type: "machine_status_changed", data: {}, at: "now" }) } as MessageEvent);
    await vi.advanceTimersByTimeAsync(31_000);
  });
  expect(useAuthStore.getState().token).toBe("second-token");
  expect(FakeWebSocket.instances).toHaveLength(2);
  expect(onEvent).not.toHaveBeenCalled();
});

it.each([401, 403])("stops a rejected-handshake loop when REST confirms authentication failure (%s)", async (status) => {
  vi.mocked(fetch).mockResolvedValue(Response.json({ detail: "unauthorized" }, { status }));
  render(<Listener />);
  await act(async () => {
    FakeWebSocket.instances[0].finishClose(1006);
    await vi.advanceTimersByTimeAsync(120_000);
  });
  expect(fetch).toHaveBeenCalledOnce();
  expect(vi.mocked(fetch).mock.calls[0][0]).toContain("/api/auth/me");
  expect(useAuthStore.getState().token).toBeNull();
  expect(FakeWebSocket.instances).toHaveLength(1);
});

it("does not let an old authentication check log out a replacement session", async () => {
  let respond!: (response: Response) => void;
  vi.mocked(fetch).mockImplementationOnce(() => new Promise((resolve) => { respond = resolve; }));
  render(<Listener />);
  act(() => FakeWebSocket.instances[0].finishClose());
  act(() => useAuthStore.setState({ token: "second-token" }));
  await act(async () => {
    respond(Response.json({ detail: "expired old token" }, { status: 401 }));
    await vi.advanceTimersByTimeAsync(31_000);
  });
  expect(useAuthStore.getState().token).toBe("second-token");
  expect(FakeWebSocket.instances).toHaveLength(2);
});

it("retries network handshake failures with backoff and cancels retries on unmount", async () => {
  vi.mocked(fetch).mockRejectedValue(new TypeError("offline"));
  const view = render(<Listener />);
  await act(async () => {
    FakeWebSocket.instances[0].finishClose();
    await vi.advanceTimersByTimeAsync(999);
  });
  expect(FakeWebSocket.instances).toHaveLength(1);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(FakeWebSocket.instances).toHaveLength(2);
  await act(async () => {
    FakeWebSocket.instances[1].finishClose();
    await vi.advanceTimersByTimeAsync(1999);
  });
  expect(FakeWebSocket.instances).toHaveLength(2);
  view.unmount();
  await act(async () => vi.advanceTimersByTimeAsync(120_000));
  expect(FakeWebSocket.instances).toHaveLength(2);
});

it("resyncs after a failed first handshake when authentication is still valid", async () => {
  const load = vi.fn(async () => "fresh");
  queryClient.setQueryData(["orders"], "cached");
  function View() {
    useQuery({ queryKey: ["orders"], queryFn: load });
    return <Listener />;
  }
  render(<QueryClientProvider client={queryClient}><View /></QueryClientProvider>);
  await act(async () => {
    FakeWebSocket.instances[0].finishClose();
    await vi.advanceTimersByTimeAsync(1000);
    FakeWebSocket.instances[1].open();
  });
  expect(useAuthStore.getState().token).toBe("first-token");
  expect(load).toHaveBeenCalledOnce();
  expect(queryClient.getQueryData(["orders"])).toBe("fresh");
});

it("shows disconnected, connecting, recovering, stale and recovered states with a working retry", async () => {
  const indicator = render(<ConnectionStatus />);
  expect(screen.getByRole("status")).toHaveTextContent("Live disconnected");
  expect(screen.getByRole("status")).toHaveTextContent("Displayed data may be stale");
  indicator.unmount();
  let finish!: (value: string) => void;
  let fail!: (error: Error) => void;
  const load = vi.fn(() => new Promise<string>((resolve, reject) => { finish = resolve; fail = reject; }));
  queryClient.setQueryData(["p5", "machine", "open"], "old state");
  function View() {
    useQuery({ queryKey: ["p5", "machine", "open"], queryFn: load });
    return <><ConnectionStatus /><Listener /></>;
  }
  render(<QueryClientProvider client={queryClient}><View /></QueryClientProvider>);
  expect(screen.getByRole("status")).toHaveTextContent("Live connecting");
  act(() => FakeWebSocket.instances[0].open());
  expect(screen.getByRole("status")).toHaveTextContent("Live connected");
  await act(async () => {
    FakeWebSocket.instances[0].finishClose();
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(screen.getByRole("status")).toHaveTextContent("Live reconnecting");
  act(() => FakeWebSocket.instances[1].open());
  expect(screen.getByRole("status")).toHaveTextContent("Live refreshing");
  await act(async () => fail(new Error("REST unavailable")));
  expect(screen.getByRole("status")).toHaveTextContent("Live data stale");
  expect(queryClient.getQueryData(["p5", "machine", "open"])).toBe("old state");
  act(() => fireEvent.click(screen.getByRole("button", { name: "Retry live data refresh" })));
  expect(screen.getByRole("status")).toHaveTextContent("Live refreshing");
  await act(async () => finish("current state"));
  expect(screen.getByRole("status")).toHaveTextContent("Live connected");
  expect(queryClient.getQueryData(["p5", "machine", "open"])).toBe("current state");
  expect(load).toHaveBeenCalledTimes(2);
});

it("uses the themed tooltip while preserving the accessible connection description", async () => {
  render(<><ConnectionStatus /><TooltipLayer /></>);
  const status = screen.getByRole("status");
  const description = "Live updates are disconnected. Displayed data may be stale.";
  const label = "Live disconnected";
  expect(status).not.toHaveAttribute("title");
  expect(status).toHaveAttribute("data-tooltip", label);
  expect(status).toHaveAttribute("tabindex", "0");
  expect(status.querySelector(".sr-only")).toHaveTextContent(description);
  fireEvent.pointerOver(status, { pointerType: "mouse" });
  await act(async () => vi.advanceTimersByTimeAsync(400));
  const tooltip = screen.getByRole("tooltip");
  expect(tooltip).toHaveClass("app-tooltip");
  expect(tooltip).toHaveTextContent(label);
  expect(status).toHaveAttribute("aria-describedby", tooltip.id);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  act(() => status.focus());
  expect(screen.getByRole("tooltip")).toHaveTextContent(label);
  expect(status.querySelector(".sr-only")).toHaveTextContent(description);
});

it("does not mark a disconnected socket live when its old resync finishes", async () => {
  let finish!: (value: string) => void;
  queryClient.setQueryData(["orders"], "old");
  function View() {
    useQuery({ queryKey: ["orders"], queryFn: () => new Promise<string>((resolve) => { finish = resolve; }) });
    return <><Listener /><ConnectionStatus /></>;
  }
  render(<QueryClientProvider client={queryClient}><View /></QueryClientProvider>);
  act(() => FakeWebSocket.instances[0].open());
  await act(async () => {
    FakeWebSocket.instances[0].finishClose();
    await vi.advanceTimersByTimeAsync(1000);
    FakeWebSocket.instances[1].open();
  });
  expect(screen.getByRole("status")).toHaveTextContent("Live refreshing");
  act(() => disconnectLiveEvents());
  await act(async () => finish("fresh"));
  expect(screen.getByRole("status")).toHaveTextContent("Live disconnected");
});

it("keeps heartbeat filtering and event delivery unchanged", () => {
  const onEvent = vi.fn();
  render(<Listener onEvent={onEvent} />);
  const current = FakeWebSocket.instances[0];
  act(() => {
    current.open();
    current.onmessage!({ data: "bad json" } as MessageEvent);
    current.onmessage!({ data: JSON.stringify({ type: "heartbeat" }) } as MessageEvent);
    current.onmessage!({ data: JSON.stringify({ type: "machine_status_changed", data: {}, at: "now" }) } as MessageEvent);
  });
  expect(onEvent).toHaveBeenCalledOnce();
});

it("opens a new connection when the old one falls silent, as after sleep", async () => {
  render(<><Listener /><ConnectionStatus /></>);
  const first = FakeWebSocket.instances[0];
  act(() => first.open());
  await act(async () => { await vi.advanceTimersByTimeAsync(40_000); });
  act(() => first.onmessage!({ data: JSON.stringify({ type: "heartbeat" }) } as MessageEvent));
  await act(async () => { await vi.advanceTimersByTimeAsync(40_000); });
  expect(FakeWebSocket.instances).toHaveLength(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(12_000); });
  expect(first.readyState).toBe(2);
  expect(FakeWebSocket.instances).toHaveLength(2);
});

it("forgets loaded data when the person changes", () => {
  const person = (id: string) => ({ id, name: id, email: `${id}@x.co`, role: "manager" as const, backup_approver_id: null, is_active: true });
  useAuthStore.setState({ token: "a", user: person("first") });
  queryClient.setQueryData(["mailbox", "threads", ""], ["private"]);
  useAuthStore.getState().logout();
  expect(queryClient.getQueryData(["mailbox", "threads", ""])).toBeUndefined();
});

it("explains a failed request in a plain sentence", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
  await expect(apiFetch("/orders")).rejects.toThrow("Cannot reach the server. Check that it is running.");
  vi.stubGlobal("fetch", vi.fn(async () => new Response("<h1>502</h1>", { status: 502, statusText: "Bad Gateway" })));
  await expect(apiFetch("/orders")).rejects.toThrow("The server had a problem. Try again in a moment.");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ detail: [{ msg: "too long" }] }, { status: 422 })));
  await expect(apiFetch("/orders")).rejects.toThrow("Some of the values are missing, too long or not allowed.");
});

it("remembers that the server ended the session, but not after a normal log out", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ detail: "Not authenticated" }, { status: 401 })));
  await expect(apiFetch("/orders")).rejects.toThrow();
  expect(useAuthStore.getState()).toMatchObject({ token: null, sessionEnded: true });
  useAuthStore.setState({ token: "again", sessionEnded: false });
  useAuthStore.getState().logout();
  expect(useAuthStore.getState().sessionEnded).toBe(false);
});
