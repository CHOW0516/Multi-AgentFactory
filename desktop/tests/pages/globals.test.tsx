import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emitMockEvent, registerMock } from "../../src/api/client";
import type { LiveEvent } from "../../src/api/types";
import { useChatPanel } from "../../src/components/chat-store";
import { ChatMarkdown, parseBlocks } from "../../src/global/chat/ChatMarkdown";
import { ChatPanel } from "../../src/global/chat/ChatPanel";
import type { ChatEntry } from "../../src/global/chat/threads";
import ChatGlobal from "../../src/global/chat";
import { AgentChatPage } from "../../src/pages/agent-chat/AgentChatPage";
import LiveRefresh, { queryKeysFor } from "../../src/global/live-refresh";
import NotificationsGlobal, { isForUser } from "../../src/global/notifications";
import { QuotationsPage } from "../../src/pages/quotations/QuotationsPage";
import { desktop } from "../../src/shell/desktop-bridge";
import { notifications as mockNotifications } from "../../src/components/mock-data";
import { logInAs, renderPage } from "./helpers";
import userEvent from "@testing-library/user-event";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const INITIAL_READ_AT = mockNotifications.map((item) => item.read_at);

function setViewport(width: number, height = 800) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: height });
  window.dispatchEvent(new Event("resize"));
}

function mockReducedMotion(matches: boolean) {
  vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
    matches: query.includes("prefers-reduced-motion") ? matches : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })));
}

beforeEach(() => {
  mockNotifications.forEach((item, index) => { item.read_at = INITIAL_READ_AT[index] ?? null; });
  localStorage.clear();
  setViewport(1280, 800);
  mockReducedMotion(false);
  useChatPanel.setState({
    open: false,
    orderId: null,
    threadId: null,
    mode: "floating",
    dockWidth: 400,
    viewportWidth: 1280,
    working: false,
    chatError: false,
    acknowledgedIds: [],
    liveAttentionPending: false,
    pulseNonce: 0,
    pendingPrompt: null,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("chat", () => {
  it("renders saved turns without displaying internal tool names", async () => {
    const author = logInAs("manager");
    const entry: ChatEntry = {
      id: "saved", kind: "turn", status: "complete", position: 1, reply_position: 2,
      created_at: "2026-11-30T01:00:00Z", finished_at: "2026-11-30T01:00:03Z",
      author: author.name, author_id: author.id, order_id: null, content: "Machines?",
      answer: "The machine is available.", proposal: null,
      details: { tools: ["get_machine_overview", "get_machine_overview"] },
    };
    registerMock("GET", "/chat/threads/saved-thread/messages", () => ({ entries: [entry], before: null }));
    renderPage(<ChatPanel threadId="saved-thread" />);
    expect(await screen.findByText("The machine is available.")).toBeInTheDocument();
    expect(screen.getByText("Machines?")).toBeInTheDocument();
    expect(screen.queryByText(/get_machine_overview|×2/)).toBeNull();
  });

  it("shows a Markdown table, list and bold text formatted", () => {
    const reply = "The factory has **7 machines**:\n\n| Code | Status |\n| :--- | :--- |\n| **LATHE-01** | Running |\n| MILL-01 | Idle |\n\n- one\n- two";
    const { container } = render(<ChatMarkdown text={reply} />);
    expect(container.querySelector("table")).not.toBeNull();
    expect(screen.getByRole("columnheader", { name: "Code" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "LATHE-01" }).querySelector("strong")).not.toBeNull();
    expect(screen.getAllByRole("row")).toHaveLength(3);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(container.textContent).not.toContain("|");
    expect(container.textContent).not.toContain("**");
    expect(screen.getByRole("cell", { name: "Running" }).querySelector(".status-dot")).not.toBeNull();
  });

  it("splits Markdown into blocks", () => {
    expect(parseBlocks("## Title\nline one\nline two\n\n1. a\n2. b").map((block) => block.kind)).toEqual(["heading", "paragraph", "numbers"]);
    expect(parseBlocks("| a | b |\n| 1 | 2 |")).toEqual([{ kind: "table", header: [], rows: [["a", "b"], ["1", "2"]] }]);
  });

  it("opens, moves focus into the assistant, shows PO history + feed, and restores focus on Escape", async () => {
    logInAs("manager");
    registerMock("GET", "/notifications", () => []);
    renderPage(<ChatGlobal />);
    const button = await screen.findByRole("button", { name: /^Ping(,|$)/ });
    expect(button).toHaveAttribute("aria-expanded", "false");

    await userEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    const heading = await screen.findByRole("heading", { name: "Ping" });
    expect(heading).toHaveFocus();

    const select = await screen.findByRole("combobox", { name: "Conversation" });
    const order = (select as HTMLSelectElement).selectedOptions[0];
    expect(order).toBeDefined();
    const po = order.textContent?.split(" · ")[0]?.trim();
    expect(await screen.findByText(`Purchase order ${po} received`)).toBeInTheDocument();

    await userEvent.keyboard("{Escape}");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveFocus();
  });

  it("redirects /agent-chat to home and opens the global assistant with the requested thread", async () => {
    logInAs("manager");
    registerMock("GET", "/notifications", () => []);
    renderPage(
      <>
        <ChatGlobal />
        <Routes>
          <Route path="/" element={<h1>Workspace home</h1>} />
          <Route path="/agent-chat" element={<AgentChatPage />} />
        </Routes>
      </>,
      { path: "/agent-chat", route: "/*" },
    );
    expect(await screen.findByRole("heading", { name: "Workspace home" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Ping" })).toBeInTheDocument();
  });

  it("offers an Email summary quick action for email.view users and sends the summary prompt", async () => {
    logInAs("manager");
    renderPage(<ChatGlobal />);
    await userEvent.click(await screen.findByRole("button", { name: /^Ping(,|$)/ }));
    await userEvent.click(await screen.findByRole("button", { name: "Email summary" }));
    expect(await screen.findByText("Summarize my recent important emails")).toBeInTheDocument();
  });

  it("supports keyboard toggle (Ctrl+Shift+A), keyboard docking (Alt+Shift+Left/Right), and bottom sheet below 900px", async () => {
    logInAs("manager");
    registerMock("GET", "/notifications", () => []);
    renderPage(<ChatGlobal />);
    const button = await screen.findByRole("button", { name: /^Ping(,|$)/ });

    // Toggle open via Ctrl+Shift+A
    fireEvent.keyDown(window, { key: "A", ctrlKey: true, shiftKey: true });
    expect(await screen.findByRole("heading", { name: "Ping" })).toBeInTheDocument();
    expect(document.getElementById("assistant-window")).toHaveAttribute("data-mode", "floating");

    // Dock left via Alt+Shift+ArrowLeft
    fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true, shiftKey: true });
    expect(document.getElementById("assistant-window")).toHaveAttribute("data-mode", "dock-left");

    // Dock right via Alt+Shift+ArrowRight
    fireEvent.keyDown(window, { key: "ArrowRight", altKey: true, shiftKey: true });
    expect(document.getElementById("assistant-window")).toHaveAttribute("data-mode", "dock-right");

    // Narrow viewport switches to bottom sheet (no docking)
    act(() => setViewport(820, 740));
    expect(document.getElementById("assistant-window")).toHaveAttribute("data-mode", "sheet");

    // Toggle closed via Ctrl+Shift+A and restore focus
    fireEvent.keyDown(window, { key: "a", ctrlKey: true, shiftKey: true });
    expect(document.getElementById("assistant-window")).toBeNull();
    expect(button).toHaveFocus();
  });

  it("pulses on new actionable notification and stops after acknowledge", async () => {
    const user = logInAs("manager");
    renderPage(<ChatGlobal />);

    const button = await screen.findByRole("button", { name: /Ping, \d+ new actionable items/ });
    expect(button).toHaveAttribute("data-state", "attention");
    expect(button).toHaveAttribute("data-pulsing", "true");

    // Open and acknowledge stops the pulse and returns to idle
    await userEvent.click(button);
    const feed = await screen.findByRole("region", { name: "Notifications and proposals" });
    expect(feed.querySelector("a.assistant-feed-card")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Acknowledge" }));

    await waitFor(() => expect(button).toHaveAttribute("data-state", "idle"));
    expect(button).not.toHaveAttribute("data-pulsing");

    // Live actionable notification re-triggers pulse
    act(() => emitMockEvent({
      type: "notification", at: new Date().toISOString(),
      data: { user_ids: [user.id], kind: "approval_created", title: "Urgent replan", body: null, link: "/approvals" },
    }));
    await waitFor(() => expect(button).toHaveAttribute("data-state", "attention"));
    expect(button).toHaveAttribute("data-pulsing", "true");
  });

  it("disables pulse animation under prefers-reduced-motion while keeping static dot", async () => {
    mockReducedMotion(true);
    logInAs("manager");
    renderPage(<ChatGlobal />);

    const button = await screen.findByRole("button", { name: /Ping, \d+ new actionable items/ });
    expect(button).toHaveAttribute("data-state", "attention");
    expect(button).toHaveAttribute("data-reduced-motion", "true");
    expect(button).not.toHaveAttribute("data-pulsing");
    expect(button.querySelector(".assistant-orb-pulse")).toBeNull();
    expect(button.querySelector(".assistant-pill-dot")).not.toBeNull();
  });
});

describe("quotations", () => {
  it("omits the removed Can we make this date button", async () => {
    logInAs("sales");
    renderPage(<QuotationsPage />);
    expect(await screen.findByRole("heading", { name: "Quotations" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Can we make this date?" })).not.toBeInTheDocument();
  });
});

const notificationEvent = (userIds: string[]): LiveEvent<"notification"> => ({
  type: "notification", at: new Date().toISOString(),
  data: { user_ids: userIds, kind: "approval_created", title: "Approval needed: SO-9", body: "Plan ready", link: "/approvals" },
});

describe("notifications", () => {
  it("shows a toast and a desktop notification for a live event", async () => {
    const user = logInAs("manager");
    const notify = vi.spyOn(desktop, "notify").mockResolvedValue();
    renderPage(<NotificationsGlobal />);
    await waitFor(() => expect(screen.getByRole("button", { name: /Notifications/ })).toBeInTheDocument());
    act(() => emitMockEvent(notificationEvent([user.id])));
    expect(await screen.findByText("Approval needed: SO-9")).toBeInTheDocument();
    expect(notify).toHaveBeenCalledWith("Approval needed: SO-9", "Plan ready");
  });

  it("keeps a toast that needs action until it is closed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = logInAs("manager");
      vi.spyOn(desktop, "notify").mockResolvedValue();
      renderPage(<NotificationsGlobal />);
      await waitFor(() => expect(screen.getByRole("button", { name: /Notifications/ })).toBeInTheDocument());
      const event = notificationEvent([user.id]);
      act(() => emitMockEvent({ ...event, data: { ...event.data, actionable: true } }));
      act(() => emitMockEvent({ ...event, data: { ...event.data, title: "Just so you know", actionable: false } }));
      expect(await screen.findByText("Just so you know")).toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(7000); });
      expect(screen.queryByText("Just so you know")).not.toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent("Approval needed: SO-9");
      expect(screen.getByRole("button", { name: "Review" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores notifications meant for someone else", () => {
    expect(isForUser(notificationEvent(["someone-else"]), "me")).toBe(false);
    expect(isForUser(notificationEvent([]), "me")).toBe(true);
    expect(isForUser(notificationEvent(["me"]), "me")).toBe(true);
  });
});

describe("live refresh", () => {
  it("invalidates the queries each event affects", () => {
    logInAs("manager");
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    render(<QueryClientProvider client={client}><MemoryRouter><LiveRefresh /></MemoryRouter></QueryClientProvider>);
    act(() => emitMockEvent({ type: "order_state_changed", at: "", data: { order_id: "o1", from_state: "PLANNED", to_state: "WAITING_APPROVAL" } }));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["orders"] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["approvals"] });
    invalidate.mockClear();
    act(() => emitMockEvent({ type: "machine_status_changed", at: "", data: { machine_id: "m1", status: "down" } }));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["schedule"] });
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: ["orders"] });
  });

  it("maps approval events to the inbox", () => {
    expect(queryKeysFor({ type: "approval_created", at: "", data: { approval_id: "a", order_id: "o", approval_type: "order" } })).toContainEqual(["approvals"]);
  });
});
