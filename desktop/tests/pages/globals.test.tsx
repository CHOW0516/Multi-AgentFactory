import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Link, MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as chatApi from "../../src/api/client";
import { emitMockEvent, registerMock } from "../../src/api/client";
import type { LiveEvent } from "../../src/api/types";
import { useChatPanel } from "../../src/components/chat-store";
import { ChatMarkdown, parseBlocks } from "../../src/global/chat/ChatMarkdown";
import { ChatPanel } from "../../src/global/chat/ChatPanel";
import type { ChatEntry, ChatThread, POChatNotice } from "../../src/global/chat/threads";
import ChatGlobal from "../../src/global/chat";
import { AgentChatPage } from "../../src/pages/agent-chat/AgentChatPage";
import LiveRefresh, { queryKeysFor } from "../../src/global/live-refresh";
import { isForUser } from "../../src/global/notifications";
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
    orderPanelId: null,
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
  vi.restoreAllMocks();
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

  it("keeps the order and PO conversation together as the stage and window size change", async () => {
    logInAs("manager");
    const realFetch = chatApi.apiFetch;
    const thread = { id: "repeat", kind: "po", order_id: "order-a", order_number: "SO-2026-0075", unread: false };
    const fetch = vi.spyOn(chatApi, "apiFetch").mockImplementation(async (path, options) => {
      if (path === "/chat/threads?include_notices=true") return [thread] as never;
      if (path === "/chat/threads" && options?.method === "POST") return thread as never;
      if (path.startsWith("/chat/threads/repeat/messages")) return { entries: [], before: null } as never;
      return realFetch(path, options);
    });
    renderPage(<><ChatGlobal /><div id="assistant-dock-slot" />
      <Routes><Route path="/orders/order-a" element={<Link to="?stage=materials">Order progress</Link>} /></Routes>
    </>, { path: "/orders/order-a?stage=designing", route: "/*" });
    await userEvent.click(await screen.findByRole("button", { name: /^Ping(,|$)/ }));
    const dock = document.getElementById("assistant-dock-slot")!;
    await within(dock).findByRole("heading", { name: "Ping · SO-2026-0075" });
    const panel = within(dock).getByRole("complementary");
    expect(panel).toHaveAttribute("data-mode", "dock-right");
    const input = await within(panel).findByRole("textbox");
    fireEvent.change(input, { target: { value: "reuse drawing" } });
    await userEvent.click(screen.getByRole("link", {name: "Order progress"}));
    act(() => setViewport(760));
    expect(panel).toHaveAttribute("data-mode", "dock-bottom");
    expect(document.querySelector(".assistant-sheet-scrim")).toBeNull();
    expect(within(panel).getByRole("textbox")).toHaveValue("reuse drawing");
    expect(screen.getByRole("link", {name: "Order progress"})).toBeVisible();
    await userEvent.click(within(panel).getByRole("button", {name: "Close Ping"}));
    expect(dock).toBeEmptyDOMElement();
    expect(useChatPanel.getState().mode).toBe("floating");
    fetch.mockRestore();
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
    const picker = await within(dock!).findByRole("combobox", { name: "Conversation" }) as HTMLSelectElement;
    const title = picker.selectedOptions[0].text.replace(/ · Unread$/, '');
    await userEvent.click(button);
    expect(await screen.findByRole("heading", { name: "Agent Chat" })).toBeInTheDocument();
    expect(document.getElementById("assistant-window")).toBeNull();
    expect(await screen.findByRole("heading", { name: title })).toBeInTheDocument();
    const active = within(screen.getByRole("tabpanel")).getByText(title);
    expect(active.closest("button")).toHaveAttribute("aria-current", "true");
    expect(button).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("region", { name: "Notifications" })).not.toBeInTheDocument();
  });

  it("opens the requested conversation and shows its latest message time", async () => {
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
      client.setQueryData(["chat", `${user.id}:${user.role}`, "threads", "notices"], [
        { id: "page-thread", kind: "private", title: "Page conversation", unread: false, last_message_at: "2026-12-11T03:00:00Z" },
        { id: "empty-thread", kind: "private", title: "Empty conversation", unread: false, last_message_at: null },
      ]);
    });
    expect(await screen.findByRole("log", { name: "Conversation history" })).toBeInTheDocument();
    const items = within(screen.getByRole("tabpanel")).getAllByRole("button");
    expect(items[0]).toHaveAccessibleName(/^Page conversation/);
    expect(items[0]).toHaveAttribute("aria-current", "true");
    expect(items[0].querySelector("time")).toHaveAttribute("datetime", "2026-12-11T03:00:00Z");
    expect(items[1]).toHaveAccessibleName("Empty conversation");
    expect(items[1].querySelector("time")).toBeNull();
    expect(screen.queryByRole("link", { name: "View order" })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Workspace home" })).not.toBeInTheDocument();
  });

  it("requires confirmation to remove a new private chat", async () => {
    logInAs("sales");
    renderPage(<AgentChatPage />);
    await userEvent.click(await screen.findByRole("button", { name: "New chat" }));
    await userEvent.click(await screen.findByRole("button", { name: "Delete chat" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByText("Cancel"));
    await userEvent.click(screen.getByRole("button", { name: "Delete chat" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByText("Delete"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Delete chat" })).toBeNull());
  });

  it("filters the current tab to unread conversations", async () => {
    const user = logInAs("manager");
    const { client } = renderPage(<AgentChatPage />);
    const key = ["chat", `${user.id}:${user.role}`, "threads", "notices"];
    await waitFor(() => expect(client.getQueryState(key)?.status).toBe("success"));
    const notificationDate = "2026-12-12T08:00:00Z";
    act(() => {
      client.setQueryData(key, [
        { id: "read-thread", kind: "private", title: "Read conversation", updated_at: notificationDate, unread: false },
        { id: "unread-thread", kind: "private", title: "Unread conversation", updated_at: notificationDate, unread: true },
        { id: "po-thread", kind: "po", title: "PO-2026", updated_at: notificationDate, unread: true },
      ]);
    });
    expect(await screen.findByRole("tab", { name: /My chats.*1 unread/ })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /PO chats.*1 unread/ })).toBeInTheDocument();
    const unread = screen.getByRole("button", { name: "Unread" });
    await userEvent.click(unread);
    expect(unread).toHaveAttribute("aria-pressed", "true");
    const list = within(screen.getByRole("tabpanel"));
    expect(list.queryByRole("button", { name: "Read conversation" })).not.toBeInTheDocument();
    expect(list.getByRole("button", { name: /^Unread conversation/ })).toHaveAttribute("data-unread", "true");
    await userEvent.click(unread);
    expect(list.getByRole("button", { name: "Read conversation" })).toHaveAttribute("data-unread", "false");
    await userEvent.click(unread);
    act(() => {
      client.setQueryData(key, [{ id: "read-thread", kind: "private", title: "Read conversation", updated_at: notificationDate, unread: false }]);
    });
    expect(await within(screen.getByRole("tabpanel")).findByText("You’re all caught up")).toBeInTheDocument();
  });

  it("opens the selected record when two PO chats display the same PO number", async () => {
    logInAs("manager");
    const created_at = "2026-12-11T03:00:00Z";
    const threads = ["first", "second"].map((id) => ({
      id, kind: "po", title: "PO-1042", order_id: id, order_number: "SO-" + id,
      updated_at: created_at, last_message_at: created_at, unread: false,
    }));
    const updates = (order: string, kind: ChatEntry["kind"]): ChatEntry => ({
      id: order + kind, kind, status: "complete", position: 1, reply_position: null,
      created_at, finished_at: null, author_id: null, author: null,
      content: null, answer: null, order_id: order, details: null, proposal: null,
    });
    const hour = (value: string) => `2026-12-11T${value}:00:00Z`;
    const first = [
      updates("first", "po_received"),
      { ...updates("first", "turn"), position: 2, reply_position: 3, created_at: hour("04"), finished_at: hour("06"),
        content: "Is the plan ready?", answer: "Check the new schedule." },
      { ...updates("first", "dfm_completed"), position: 4, created_at: hour("07") },
    ];
    const notices: POChatNotice[] = [
      { id: "original-receipt", kind: "po_receipt", title: "Purchase order received", body: null,
        link: "/orders/first", read_at: null, created_at, action_label: null, replaces: ["po_received"] },
      { id: "schedule-notice", kind: "approval_created", title: "Approval needed", body: null,
        link: "/orders/first?stage=schedule", workflow_code: "schedule_review", read_at: null,
        created_at: hour("05"), action_label: "Review Schedule", replaces: [] },
      { id: "material-notice", kind: "material_shortage", title: "Original shortage", body: "12 sheets still needed",
        link: "/orders/first?stage=materials", workflow_code: "materials_shortage", outcome: "Resolved",
        timeline_detail: "AL-SHEET: short 12.000 sheets.", read_at: null, created_at: hour("08"), action_label: null, replaces: [] },
      { id: "behind-notice", kind: "behind_schedule", title: "SO-first is behind schedule", body: "Estimated delay is 331 minutes.",
        link: "/orders/first", read_at: null, created_at: hour("10"), action_label: null, replaces: [] },
      { id: "late-notice", kind: "late_job_absorbed", title: "Late job: due dates still hold", body: null,
        link: "/orders/first", read_at: null, created_at: hour("11"), action_label: null, replaces: [] },
      { id: "purchase-notice", kind: "purchase_drafted", title: "A purchase was drafted", body: null,
        link: "/materials", read_at: null, created_at: hour("12"), action_label: "View Materials", replaces: [] },
    ];
    let second = [updates("second", "materials_ready")];
    const realFetch = chatApi.apiFetch;
    const fetch = vi.spyOn(chatApi, "apiFetch").mockImplementation(async (path, options) => {
      if (path === "/chat/threads?include_notices=true") return threads as never;
      if (path.startsWith("/chat/threads/first/messages")) return { entries: first, before: null, notices, updates: [
        { id: "reuse-audit", kind: "previous_design_reused", revision: "B", created_at: hour("07"), replaces: ["dfm_completed"] },
        { id: "prod-audit", kind: "production_started", created_at: hour("09"), replaces: [] },
      ] } as never;
      if (path.startsWith("/chat/threads/second/messages")) return { entries: second, before: null } as never;
      if (path === "/chat" && options?.method === "POST") {
        const body = options.body as { message: string; request_id: string };
        const turn = { ...updates("second", "turn"), position: 2, content: body.message, answer: "Second order reply" };
        second = [...second, turn];
        return { id: turn.id, request_id: body.request_id } as never;
      }
      return realFetch(path, options);
    });
    renderPage(<Routes>
      <Route path="/agent-chat" element={<AgentChatPage />} />
      <Route path="/orders/first" element={<h1>First order record</h1>} />
      <Route path="/orders/second" element={<h1>Second order record</h1>} />
    </Routes>, { path: "/agent-chat", route: "/*" });
    expect(await screen.findByRole("tab", { name: "My chats" })).toHaveAttribute("aria-selected", "true");
    await userEvent.click(screen.getByRole("tab", { name: "PO chats" }));
    await userEvent.click(await screen.findByRole("button", { name: /PO-1042.*SO-first/ }));
    const reused = "The previous design was reused with drawing revision B. The order is now in Materials.";
    const update = await screen.findByText(reused);
    expect(update.closest("article")?.querySelector("time")).toHaveAttribute("datetime", hour("07"));
    const log = within(screen.getByRole("log"));
    const receipt = "I received this PO and extracted its details.";
    expect(log.getAllByText(receipt)).toHaveLength(1);
    const received = log.getByText(receipt).closest("article");
    expect(received).toHaveClass("chat-bubble", "chat-reply");
    expect(received).toHaveAccessibleName("Ping");
    expect(received?.querySelector("time")).toHaveAttribute("datetime", created_at);
    expect(within(received!).getByRole("link", { name: "View PO" })).toHaveAttribute("href", "/orders/first?stage=po_review");
    const approval = "The schedule is ready. Please review it before production can start.";
    const shortage = "The order is short 12 sheets of AL-SHEET. Scheduling is on hold until it’s available.";
    expect(log.getByText(shortage).closest("article")).toHaveClass("chat-bubble", "chat-reply");
    const shortcut = (text: string | RegExp) => within(log.getByText(text).closest("article")!).getByRole("link");
    expect(shortcut(approval)).toHaveAttribute("href", "/orders/first?stage=schedule");
    expect(shortcut(reused)).toHaveAttribute("href", "/orders/first?stage=designing");
    expect(shortcut(shortage)).toHaveAttribute("href", "/orders/first?stage=materials");
    expect(shortcut("Production has started.")).toHaveAttribute("href", "/orders/first?stage=production");
    expect(shortcut(/SO-first is behind schedule/)).toHaveAttribute("href", "/orders/first?stage=production");
    expect(shortcut(/Late job: due dates still hold/)).toHaveTextContent("View Production");
    expect(shortcut(/A purchase was drafted/)).toHaveAttribute("href", "/materials");
    expect(log.getAllByRole("article").map((article) => article.textContent)).toEqual([
      expect.stringContaining(receipt), "Is the plan ready?", expect.stringContaining(approval), "Check the new schedule.",
      expect.stringContaining(reused), expect.stringContaining(shortage), expect.stringContaining("Production has started."),
      expect.stringContaining("behind schedule"), expect.stringContaining("Late job"), expect.stringContaining("purchase"),
    ]);
    expect(screen.getByRole("region", { name: "PO-1042" }).querySelector("header a")).toHaveAttribute("href", "/orders/first");
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/chat/threads/first/read", expect.objectContaining({
      body: expect.objectContaining({ notification_ids: ["original-receipt", "schedule-notice", "material-notice", "behind-notice", "late-notice", "purchase-notice"] }),
    })));
    const secondRow = await screen.findByRole("button", { name: /PO-1042.*SO-second/ });
    await userEvent.click(secondRow);
    expect(secondRow).toHaveAttribute("aria-current", "true");
    expect(await screen.findByText("All required materials are available and allocated. The order is ready to schedule.")).toBeInTheDocument();
    expect(screen.queryByText(reused)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Review Schedule" })).not.toBeInTheDocument();
    await userEvent.type(await screen.findByRole("textbox", { name: "Message" }), "Status for this order?{Enter}");
    expect(await screen.findByText("Second order reply")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith("/chat", expect.objectContaining({ body: expect.objectContaining({
      thread_id: "second", message: "Status for this order?",
    }) }));
    await userEvent.click(screen.getByRole("link", { name: "View order" }));
    expect(await screen.findByRole("heading", { name: "Second order record" })).toBeInTheDocument();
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
  it("leaves live notifications out of the mascot", async () => {
    const user = logInAs("manager");
    const notify = vi.spyOn(desktop, "notify").mockResolvedValue();
    renderPage(<ChatGlobal />);
    await userEvent.click(await screen.findByRole("button", { name: "Chat with Ping" }));
    const panel = await screen.findByRole("region", { name: "Chat with Ping" });
    await within(panel).findByRole("textbox", { name: "Message" });
    act(() => emitMockEvent(notificationEvent([user.id])));
    expect(document.querySelector(".ping-notification-bubble")).toBeNull();
    expect(within(panel).queryByText("Decision for SO-9")).not.toBeInTheDocument();
    expect(notify).not.toHaveBeenCalled();
  });

  it("ignores notifications meant for someone else", () => {
    expect(isForUser(notificationEvent(["someone-else"]), "me")).toBe(false);
    expect(isForUser(notificationEvent([]), "me")).toBe(true);
    expect(isForUser(notificationEvent(["me"]), "me")).toBe(true);
  });

  it("previews a new reply from the current order before Ping has been opened", async () => {
    logInAs("manager");
    const old = "2020-01-01T00:00:00Z";
    const thread: ChatThread = { id: "preview-po", kind: "po", title: "PO-1042", order_id: "order-a", order_number: "SO-A",
      updated_at: old, unread: false, customer: null };
    const reply = (id: string, answer: string, finished_at: string): ChatEntry => ({
      id, kind: "turn", status: "complete", position: 1, reply_position: 2, created_at: old, finished_at,
      author_id: null, author: null, order_id: "order-a", content: "What is due?", answer, details: null, proposal: null,
    });
    const entries = [reply("history", "A reply from the past.", old)];
    const realFetch = chatApi.apiFetch;
    const loadMessages = vi.fn(() => ({ entries: [...entries], before: null }));
    const fetch = vi.spyOn(chatApi, "apiFetch").mockImplementation(async (path, options) => {
      if (path === "/chat/threads?include_notices=true") return [thread] as never;
      if (path.startsWith("/chat/threads/preview-po/messages")) return loadMessages() as never;
      if (path.endsWith("/read")) return undefined as never;
      return realFetch(path, options);
    });
    const changed = () => act(() => emitMockEvent({
      type: "chat_thread_changed", at: new Date().toISOString(), data: { thread_id: thread.id },
    }));
    renderPage(<ChatGlobal />, { path: "/orders/order-a", route: "/*" });
    await waitFor(() => expect(loadMessages).toHaveBeenCalledTimes(1));
    const mascot = await screen.findByRole("button", { name: "Chat with Ping" });
    act(() => mascot.focus());
    expect(screen.queryByRole("button", { name: "New chat" })).toBeNull();
    expect(screen.queryByRole("button", { name: "A reply from the past." })).toBeNull();

    entries.push(reply("older-page", "An older reply loaded late.", old));
    entries.push(reply("new-reply", "The materials are ready.", new Date().toISOString()));
    changed();
    await screen.findByRole("button", { name: "The materials are ready." });
    expect(screen.queryByRole("region", { name: "Chat with Ping" })).toBeNull();
    expect(screen.queryByRole("button", { name: "An older reply loaded late." })).toBeNull();
    await userEvent.click(mascot);

    const panel = await screen.findByRole("region", { name: "Chat with Ping" });
    expect(within(panel).getByRole("link", { name: "View chat history" })).toHaveAttribute("href", "/agent-chat?thread=preview-po");
    expect(within(panel).getByRole("button", { name: "New chat" })).toBeVisible();
    expect(await within(panel).findByText("The materials are ready.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "The materials are ready." })).toBeNull();

    entries.push(reply("while-open", "The schedule is ready.", new Date().toISOString()));
    changed();
    expect(await within(panel).findByText("The schedule is ready.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "The schedule is ready." })).toBeNull();
    const completedBeforeClose = new Date().toISOString();
    const fetchesBeforeClose = loadMessages.mock.calls.length;
    await userEvent.click(within(panel).getByRole("button", { name: "Close composer" }));
    await waitFor(() => expect(loadMessages.mock.calls.length).toBeGreaterThan(fetchesBeforeClose));
    expect(screen.queryByRole("button", { name: "The schedule is ready." })).toBeNull();

    entries.push(reply("delivered-after-close", "The schedule was approved.", completedBeforeClose));
    changed();
    await userEvent.click(await screen.findByRole("button", { name: "The schedule was approved." }));
    const reopened = await screen.findByRole("region", { name: "Chat with Ping" });
    expect(within(reopened).getByRole("link", { name: "View chat history" })).toHaveAttribute("href", "/agent-chat?thread=preview-po");
    expect(await within(reopened).findByText("The schedule was approved.")).toBeVisible();
    expect(within(reopened).getByText("The schedule is ready.")).toBeVisible();
    expect(fetch).not.toHaveBeenCalledWith("/chat/threads", expect.objectContaining({ method: "POST" }));
  });

  it("previews upload activity and keeps the PO preview through a workflow handoff", async () => {
    logInAs("manager");
    const startedAt = Date.now() - 3_000;
    const receivedAt = new Date(startedAt + 1_000).toISOString();
    const thread: ChatThread = { id: "uploaded-po", kind: "po", title: "PO-1042", order_id: "order-upload",
      order_number: "SO-UPLOAD", updated_at: receivedAt, unread: true, customer: null };
    const notices = [
      { id: "old", kind: "order_update", title: "Old imported activity", created_at: new Date(startedAt - 1_000).toISOString(), replaces: [] },
      { id: "received", kind: "po_receipt", workflow_code: "po_received", created_at: receivedAt, replaces: [] },
    ];
    const updates: { id: string; kind: string; created_at: string; replaces: [] }[] = [];
    const realFetch = chatApi.apiFetch;
    let identified = false;
    const loadNoticeThreads = vi.fn(() => identified ? [thread] : []);
    const fetch = vi.spyOn(chatApi, "apiFetch").mockImplementation(async (path, options) => {
      if (path === "/chat/threads?include_notices=true") return loadNoticeThreads() as never;
      if (path === "/chat/threads" && options?.method !== "POST") return [] as never;
      if (path.startsWith("/chat/threads/uploaded-po/messages")) return { entries: [], before: null, notices, updates: [...updates] } as never;
      if (path.endsWith("/read")) return undefined as never;
      return realFetch(path, options);
    });
    renderPage(<>
      <Link to="/orders/order-upload?stage=po_review" state={{ poUploadStartedAt: startedAt }}>Uploaded order</Link>
      <Link to="/orders/order-upload?stage=designing" replace>Advance to DFM</Link>
      <ChatGlobal />
    </>, { path: "/orders", route: "/*" });

    await userEvent.click(screen.getByRole("link", { name: "Uploaded order" }));
    await waitFor(() => expect(loadNoticeThreads).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: "I received this PO and extracted its details." })).toBeNull();
    identified = true;
    act(() => emitMockEvent({ type: "order_state_changed", at: receivedAt,
      data: { order_id: "order-upload", from_state: "RECEIVED", to_state: "NEEDS_FIELD_CHECK" } }));
    const first = await screen.findByRole("button", { name: "I received this PO and extracted its details." });
    expect(fetch).not.toHaveBeenCalledWith("/chat/threads", expect.objectContaining({ method: "POST" }));
    expect(screen.queryByRole("button", { name: "Old imported activity" })).toBeNull();
    await userEvent.click(screen.getByRole("link", { name: "Advance to DFM" }));
    expect(screen.getByRole("button", { name: "I received this PO and extracted its details." })).toBe(first);
    await userEvent.click(first);
    const panel = await screen.findByRole("region", { name: "Chat with Ping" });
    expect(within(panel).getByRole("link", { name: "View chat history" })).toHaveAttribute("href", "/agent-chat?thread=uploaded-po");
    await userEvent.click(within(panel).getByRole("button", { name: "Close composer" }));

    const at = new Date().toISOString();
    updates.push({ id: "drawing-needed", kind: "dfm_drawing_needed", created_at: at, replaces: [] });
    act(() => emitMockEvent({ type: "order_state_changed", at,
      data: { order_id: "order-upload", from_state: "NEEDS_FIELD_CHECK", to_state: "DESIGNING" } }));
    expect(await screen.findByRole("button", { name: "DFM is waiting for a drawing. Please upload it to the order." })).toBeVisible();
    expect(screen.queryByRole("button", { name: "I received this PO and extracted its details." })).toBeNull();
  });

  it("pins the current PO or fresh personal conversation until navigation", async () => {
    const user = logInAs("manager");
    const now = "2026-12-12T04:00:00Z";
    const first: ChatThread = { id: "thread-a", kind: "po", title: "PO-1042", order_id: "order-a", order_number: "SO-A", updated_at: now, unread: false, customer: null };
    const second = { ...first, id: "thread-b", order_id: "order-b", order_number: "SO-B" };
    const personal: ChatThread = { id: "fresh-private", kind: "private", title: null, updated_at: now, unread: false, customer: null };
    let inbox = [first, second];
    const activity = {
      id: "saved-update", kind: "po_receipt", workflow_code: "po_received", created_at: now, read_at: now,
      title: "Purchase order received", replaces: [],
    };
    const realFetch = chatApi.apiFetch;
    const fetch = vi.spyOn(chatApi, "apiFetch").mockImplementation(async (path, options) => {
      if (path === "/chat/threads" && options?.method === "POST") {
        inbox = [...inbox, personal];
        return personal as never;
      }
      if (path === "/chat/threads" || path === "/chat/threads?include_notices=true") return inbox as never;
      if (path.includes("/messages")) return {
        entries: [], before: null, notices: path.includes("thread-a") ? [activity] : [],
      } as never;
      if (path.endsWith("/read")) return undefined as never;
      if (path === "/chat" && options?.method === "POST") return { id: "sent" } as never;
      return realFetch(path, options);
    });
    const { client } = renderPage(<>
      <Link to="/orders/order-a">First PO</Link>
      <Link to="/orders/order-b">Second PO</Link>
      <Link to="/schedule">Go to schedule</Link>
      <ChatGlobal />
    </>, { path: "/orders/order-a", route: "/*" });
    const mascot = () => screen.findByRole("button", { name: "Chat with Ping" });
    const panel = () => within(screen.getByRole("region", { name: "Chat with Ping" }));
    const expectHistory = async (id: string) =>
      await waitFor(() => expect(panel().getByRole("link", { name: "View chat history" })).toHaveAttribute("href", "/agent-chat?thread=" + id));
    await userEvent.click(await mascot());
    await expectHistory("thread-a");
    expect(await panel().findByText("I received this PO and extracted its details.")).toBeInTheDocument();
    await userEvent.click(panel().getByRole("button", { name: "Close composer" }));
    await userEvent.click(await mascot());
    await expectHistory("thread-a");

    await userEvent.click(screen.getByRole("link", { name: "Second PO" }));
    await expectHistory("thread-b");
    expect(panel().queryByText("I received this PO and extracted its details.")).not.toBeInTheDocument();
    await userEvent.click(panel().getByRole("button", { name: "New chat" }));
    await expectHistory("fresh-private");
    expect(fetch).toHaveBeenCalledWith("/chat/threads", expect.objectContaining({ body: { order_id: undefined } }));
    act(() => {
      client.setQueryData(["chat", `${user.id}:${user.role}`, "threads"], [first, second, personal]);
      emitMockEvent(notificationEvent([user.id]));
    });
    await userEvent.click(panel().getByRole("button", { name: "Close composer" }));
    await userEvent.click(await mascot());
    await expectHistory("fresh-private");
    await userEvent.click(screen.getByRole("link", { name: "First PO" }));
    await expectHistory("thread-a");
    await userEvent.click(screen.getByRole("link", { name: "Go to schedule" }));
    await expectHistory("fresh-private");
    await userEvent.type(panel().getByRole("textbox", { name: "Message" }), "What is due?{Enter}");
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/chat", expect.objectContaining({
      body: expect.objectContaining({ thread_id: "fresh-private", page: { title: "Schedule" } }),
    })));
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
