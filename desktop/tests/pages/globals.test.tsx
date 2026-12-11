import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emitMockEvent, registerMock } from "../../src/api/client";
import type { LiveEvent } from "../../src/api/types";
import { useChatPanel } from "../../src/components/chat-store";
import { orders } from "../../src/components/mock-data";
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
    expect(document.getElementById("assistant-window")).toBeNull();

    fireEvent.keyDown(window, { key: "A", ctrlKey: true, shiftKey: true });
    expect(document.getElementById("assistant-window")).toBeInTheDocument();
    const heading = await screen.findByRole("heading", { name: "Ping" });
    expect(heading).toHaveFocus();

    const select = await screen.findByRole("combobox", { name: "Conversation" });
    const order = (select as HTMLSelectElement).selectedOptions[0];
    expect(order).toBeDefined();
    const po = order.textContent?.split(" · ")[0]?.trim();
    expect(await screen.findByText(`Purchase order ${po} received`)).toBeInTheDocument();

    await userEvent.keyboard("{Escape}");
    expect(document.getElementById("assistant-window")).toBeNull();
    expect(button).toHaveFocus();
  });

  it("opens the full Agent Chat page from the top bar and closes the dock", async () => {
    logInAs("manager");
    renderPage(<><ChatGlobal /><Routes>
      <Route path="/" element={<h1>Workspace home</h1>} />
      <Route path="/agent-chat" element={<AgentChatPage />} />
    </Routes></>, { route: "/*" });
    const button = await screen.findByRole("button", { name: /^Ping(,|$)/ });
    fireEvent.keyDown(window, { key: "A", ctrlKey: true, shiftKey: true });
    const dock = document.getElementById("assistant-window");
    expect(dock).toBeInTheDocument();
    const thread = (await within(dock!).findByRole("combobox", { name: "Conversation" }) as HTMLSelectElement).value;
    await userEvent.click(button);
    expect(await screen.findByRole("heading", { name: "Agent Chat" })).toBeInTheDocument();
    expect(document.getElementById("assistant-window")).toBeNull();
    expect(screen.getByRole("combobox", { name: "Conversation" })).toHaveValue(thread);
    expect(button).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("group", { name: "Notification filters" })).toBeInTheDocument();
  });

  it("opens the requested conversation on the full Agent Chat page and filters notices", async () => {
    const user = logInAs("manager");
    registerMock("GET", "/notifications", () => []);
    const { client } = renderPage(
      <>
        <ChatGlobal />
        <Routes>
          <Route path="/" element={<h1>Workspace home</h1>} />
          <Route path="/agent-chat" element={<AgentChatPage />} />
        </Routes>
      </>,
      { path: "/agent-chat?thread=page-thread", route: "/*" },
    );
    expect(await screen.findByRole("heading", { name: "Agent Chat" })).toBeInTheDocument();
    await screen.findByText("Conversation not found");
    act(() => {
      client.setQueryData(["chat", `${user.id}:${user.role}`, "threads"], [
        { id: "page-thread", kind: "private", title: "Page conversation", unread: false, last_message_at: "2026-12-11T03:00:00Z" },
        { id: "empty-thread", kind: "private", title: "Empty conversation", unread: false, last_message_at: null },
      ]);
      client.setQueryData(["notifications"], [
        { id: "material", kind: "material_shortage", title: "Material shortage for PO-1042", body: "12 sheets still needed", link: "/orders/1042?stage=materials" },
        { id: "schedule", kind: "approval_created", title: "Approval needed for PO-1046", body: null, link: "/orders/1046?stage=schedule" },
        { id: "dfm", kind: "dfm_completed", title: "DFM completed for PO-1038 · Now in Materials", body: null, link: null },
      ]);
    });
    expect(await screen.findByRole("log", { name: "Conversation history" })).toBeInTheDocument();
    const picker = screen.getByRole("combobox", { name: "Conversation" });
    await userEvent.click(picker);
    const options = within(await screen.findByRole("listbox", { name: "Conversation" }));
    expect(options.getByRole("option", { name: /^Page conversation/ }).querySelector(".select-option-detail")).toBeInTheDocument();
    expect(options.getByRole("option", { name: "Empty conversation" }).querySelector(".select-option-detail")).toBeNull();
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("textbox", { name: "Message" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Workspace home" })).not.toBeInTheDocument();
    const notices = within(screen.getByRole("region", { name: "Notifications" }));
    expect(await notices.findByText("PO-1042 · 12 sheets still needed")).toBeInTheDocument();
    expect(notices.getByText("PO-1038 · Now in Materials")).toBeInTheDocument();
    await userEvent.click(notices.getByRole("button", { name: "Issue" }));
    expect(notices.getByRole("link", { name: "View Materials" })).toHaveAttribute("href", "/orders/1042?stage=materials");
    expect(notices.queryByText("DFM completed")).not.toBeInTheDocument();
    await userEvent.click(notices.getByRole("button", { name: "Approval" }));
    expect(notices.getByRole("link", { name: "Review Schedule" })).toHaveAttribute("href", "/orders/1046?stage=schedule");
    expect(notices.queryByText("Material shortage")).not.toBeInTheDocument();
    await userEvent.click(notices.getByRole("button", { name: "Update" }));
    expect(notices.getByText("DFM completed")).toBeInTheDocument();
    expect(notices.queryByText("Schedule ready for review")).not.toBeInTheDocument();
    await userEvent.click(notices.getByRole("button", { name: "All" }));
    expect(notices.getByText("Schedule ready for review")).toBeInTheDocument();
  });

  it("switches tabs for saved and order notices while the notice action navigates independently", async () => {
    logInAs("manager");
    function Destination() {
      const { pathname, search } = useLocation();
      return <output>{pathname}{search}</output>;
    }
    const { client } = renderPage(<><ChatGlobal /><Routes>
      <Route path="/agent-chat" element={<AgentChatPage />} />
      <Route path="*" element={<Destination />} />
    </Routes></>, { path: "/agent-chat", route: "/*" });
    expect(await screen.findByRole("tab", { name: "My chats" })).toHaveAttribute("aria-selected", "true");
    await screen.findByText("Start a new chat.");
    await userEvent.click(screen.getByRole("tab", { name: "PO chats" }));
    expect(await screen.findByText(`Purchase order ${orders[0].po_number} received`)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "New chat" }));
    const composer = await screen.findByRole("textbox", { name: "Message" });
    await userEvent.type(composer, "Check my private chat{Enter}");
    expect(await within(screen.getByRole("log")).findByText("Check my private chat")).toBeInTheDocument();
    const threadId = (screen.getByRole("combobox", { name: "Conversation" }) as HTMLSelectElement).value;
    expect(screen.getByRole("tab", { name: "My chats" })).toHaveAttribute("aria-selected", "true");
    const latestPage = client.getQueryCache().getAll().find((query) => query.queryKey.at(-1) === threadId)?.state.data as
      { pages: { entries: ChatEntry[] }[] };
    const messageId = latestPage.pages[0].entries[0].id;
    const reviewPath = `/orders/${orders[0].id}?stage=schedule`;
    act(() => client.setQueryData(["notifications"], [
      { id: "saved", kind: "production_started", title: "Open my previous message", thread_id: threadId, message_id: messageId,
        body: "Personal notice", link: null, read_at: "2026-12-11" },
      { id: "order", kind: "approval_created", title: "PO approval", body: "Review the plan by Monday",
        link: reviewPath, read_at: "2026-12-11" },
      { id: "unlinked", kind: "order_stuck", title: "Unlinked order", body: null,
        link: "/orders/no-matching-order", read_at: "2026-12-11" },
    ]));
    const notices = within(screen.getByRole("region", { name: "Notifications" }));
    await userEvent.click(await notices.findByText("Review the plan by Monday"));
    await waitFor(() => expect(screen.getByRole("tab", { name: "PO chats" })).toHaveAttribute("aria-selected", "true"));
    const saved = notices.getByRole("button", { name: /Open my previous message/ });
    saved.focus();
    await userEvent.keyboard("{Enter}");
    const message = await within(await screen.findByRole("log")).findByText("Check my private chat");
    expect(message.closest(".agent-chat-linked-message")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "My chats" })).toHaveAttribute("aria-selected", "true");
    await userEvent.click(notices.getByRole("button", { name: "Unlinked order" }));
    expect(await notices.findByText("No related conversation.")).toBeInTheDocument();
    expect(notices.getByRole("link", { name: "View order" })).toHaveAttribute("href", "/orders/no-matching-order");
    await userEvent.click(notices.getByRole("link", { name: "Review Schedule" }));
    expect(await screen.findByText(reviewPath)).toBeInTheDocument();
  });

  it("offers an Email summary quick action for email.view users and sends the summary prompt", async () => {
    logInAs("manager");
    renderPage(<ChatGlobal />);
    await screen.findByRole("button", { name: /^Ping(,|$)/ });
    fireEvent.keyDown(window, { key: "A", ctrlKey: true, shiftKey: true });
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
    fireEvent.keyDown(window, { key: "A", ctrlKey: true, shiftKey: true });
    const feed = await screen.findByRole("region", { name: "Notifications and proposals" });
    expect(within(feed).getAllByText("Approval", { exact: true }).length).toBeGreaterThan(0);
    expect(within(feed).getAllByRole("link", { name: "Review" }).length).toBeGreaterThan(0);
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
  it("shows a live notification beside Ping without a desktop popup", async () => {
    const user = logInAs("manager");
    const notify = vi.spyOn(desktop, "notify").mockResolvedValue();
    renderPage(<><NotificationsGlobal /><ChatGlobal /></>);
    await waitFor(() => expect(screen.getByRole("button", { name: /Notifications/ })).toBeInTheDocument());
    act(() => emitMockEvent(notificationEvent([user.id])));
    const bubble = (await screen.findByText("Decision for SO-9")).closest(".ping-notification-bubble");
    expect(bubble?.parentElement).toContainElement(screen.getByRole("button", { name: "Chat with Ping" }));
    expect(notify).not.toHaveBeenCalled();
  });

  it("expires each notification six seconds after it appears even when Ping is repositioned", async () => {
    try {
      const user = logInAs("manager");
      renderPage(<ChatGlobal />);
      await waitFor(() => expect(screen.getByRole("button", { name: "Chat with Ping" })).toBeInTheDocument());
      vi.useFakeTimers();
      const event = notificationEvent([user.id]);
      act(() => emitMockEvent({ ...event, data: { ...event.data, actionable: true } }));
      act(() => { vi.advanceTimersByTime(1000); });
      act(() => emitMockEvent({ ...event, data: { ...event.data, kind: "production_started", title: "Just so you know", link: null } }));
      act(() => setViewport(280, 500));
      act(() => { vi.advanceTimersByTime(4999); });
      expect(screen.getByText("Decision for SO-9").closest("[role=alert]")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Review" })).toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(1); });
      expect(screen.queryByText("Decision for SO-9")).not.toBeInTheDocument();
      expect(screen.getByText("Just so you know")).toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(1000); });
      expect(screen.queryByText("Just so you know")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores notifications meant for someone else", () => {
    expect(isForUser(notificationEvent(["someone-else"]), "me")).toBe(false);
    expect(isForUser(notificationEvent([]), "me")).toBe(true);
    expect(isForUser(notificationEvent(["me"]), "me")).toBe(true);
  });

  it("keeps the categorized chat notice after the floating bubble expires", async () => {
    const user = logInAs("manager");
    const data = { user_ids: [user.id], kind: "material_shortage", title: "Material shortage for PO-1042",
      body: "20 mm steel bar needed by Friday.", link: "/orders/1042?stage=materials" };
    const { client } = renderPage(<ChatGlobal />);
    fireEvent.click(await screen.findByRole("button", { name: "Chat with Ping" }));
    const log = await screen.findByRole("log", { name: "Conversation history" });
    await within(log).findByRole("link", { name: "View schedule" });
    act(() => client.setQueryData(["notifications"], [{ ...data, id: "material-notice", read_at: null, created_at: new Date().toISOString() }]));
    expect(await within(log).findByText(data.body)).toBeInTheDocument();
    expect(within(log).getByText("Issue")).toBeInTheDocument();
    expect(within(log).getByRole("link", { name: "View Materials" })).toHaveAttribute("href", data.link);
    vi.useFakeTimers();
    try {
      act(() => emitMockEvent({ type: "notification", at: new Date().toISOString(), data }));
      expect(within(screen.getByRole("alert")).getByText(data.title)).toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(6000); });
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(within(log).getByText(data.title)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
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
