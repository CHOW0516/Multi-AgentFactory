import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { emitMockEvent, registerMock } from "../../src/api/client";
import type { LiveEvent } from "../../src/api/types";
import { ChatMarkdown, parseBlocks } from "../../src/global/chat/ChatMarkdown";
import { ChatPanel } from "../../src/global/chat/ChatPanel";
import type { ChatEntry } from "../../src/global/chat/threads";
import ChatGlobal from "../../src/global/chat";
import { AgentChatPage } from "../../src/pages/agent-chat/AgentChatPage";
import LiveRefresh, { queryKeysFor } from "../../src/global/live-refresh";
import NotificationsGlobal, { isForUser } from "../../src/global/notifications";
import { desktop } from "../../src/shell/desktop-bridge";
import { logInAs, renderPage } from "./helpers";
import userEvent from "@testing-library/user-event";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

describe("chat", () => {
  it("renders saved turns and groups repeated tools", async () => {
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
    expect(screen.getByText(/×2/)).toBeInTheDocument();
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

  it("switches from the compact window to the same PO history in the sidebar page", async () => {
    logInAs("manager");
    renderPage(<><ChatGlobal /><Routes>
      <Route path="/agent-chat" element={<AgentChatPage />} />
    </Routes></>, { route: "/*" });
    const button = await screen.findByRole("button", { name: /Agent Chat, unread conversations/ });
    expect(button).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(button);
    const select = await screen.findByRole("combobox", { name: "Conversation" });
    const order = (select as HTMLSelectElement).selectedOptions[0];
    expect(order).toBeDefined();
    const po = order.textContent?.split(" · ")[0]?.trim();
    expect(await screen.findByText(`Purchase order ${po} received`)).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveFocus();
    await userEvent.click(button);
    await userEvent.click(await screen.findByRole("link", { name: "Open full chat" }));
    expect(await screen.findByRole("heading", { name: "Agent Chat" })).toBeInTheDocument();
    expect(await screen.findByText(`Purchase order ${po} received`)).toBeInTheDocument();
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
    await waitFor(() => expect(screen.getByRole("button", { name: /Notifications, \d+ unread/ })).toBeInTheDocument());
    act(() => emitMockEvent(notificationEvent([user.id])));
    expect(await screen.findByText("Approval needed: SO-9")).toBeInTheDocument();
    expect(notify).toHaveBeenCalledWith("Approval needed: SO-9", "Plan ready");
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
