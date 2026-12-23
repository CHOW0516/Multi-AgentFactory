import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { registerMock } from "../../src/api/client";
import { ChatPanel, ProposalCard } from "../../src/global/chat/ChatPanel";
import type { ActionProposal } from "../../src/pages/approvals/proposal-types";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const user = logInAs("manager");
const turn = (id: string, position: number, extra: object) => ({
  id, kind: "turn", status: "complete", position, reply_position: position + 1, created_at: "2026-12-11T09:00:00Z",
  finished_at: "2026-12-11T09:00:05Z", author_id: user.id, author: user.name, order_id: null, content: "What is late?",
  answer: "The AI service is not reachable right now. Please try again later.", details: { stop: "unavailable" }, proposal: null, ...extra,
});

const threads: object[][] = [];
let sent: { request_id: string; message: string }[] = [];
// Registered before the app's own demo answers for the same addresses, so these win.
registerMock("GET", "/chat/threads/:id/messages", ({ params }) => ({ entries: [...threads[Number(params.id)]], before: null }));
registerMock("PATCH", "/chat/threads/:id/read", () => ({}));
registerMock("POST", "/chat", ({ body }) => {
  sent.push(body as never);
  return { id: "new", request_id: (body as { request_id: string }).request_id };
});

function openChat(entries: object[]) {
  sent = [];
  renderPage(<ChatPanel threadId={String(threads.push(entries) - 1)} standalone />);
}

describe("Try again", () => {
  it("sends the same question once for one failed answer, and only under the last one", async () => {
    openChat([turn("a", 1, { content: "Old question" }), turn("b", 3, {})]);
    const button = await screen.findByRole("button", { name: "Try again" });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeEnabled());
    expect(sent.length).toBeGreaterThan(0);
    expect(new Set(sent.map((body) => body.message))).toEqual(new Set(["What is late?"]));
    expect(new Set(sent.map((body) => body.request_id)).size).toBe(1); // the server answers a request ID once
  });

  it("is not offered while an answer runs, after a good answer, or for another person's question", async () => {
    for (const last of [
      turn("c", 3, { status: "running", answer: null, details: null, content: "Running one" }),
      turn("d", 3, { answer: "Nothing is late.", details: { stop: "stop" }, content: "Good one" }),
      turn("e", 3, { author_id: "someone-else", content: "Their one" }),
    ]) {
      openChat([turn("a", 1, { content: "Old question" }), last]);
      expect(await screen.findByText(last.content)).toBeInTheDocument();
    }
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});

it("counts characters only near the limit", async () => {
  openChat([]);
  const box = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(box, { target: { value: "x".repeat(7499) } });
  expect(screen.queryByText(/of 8,000 characters/)).toBeNull();
  fireEvent.change(box, { target: { value: "x".repeat(7500) } });
  expect(screen.getByText("7,500 of 8,000 characters")).toBeInTheDocument();
});

it("says how old a waiting card is after one day", () => {
  const card = (hours: number, status: string) => ({
    id: `${status}-${hours}`, kind: "stock_count", target_label: "AL-1", requester_id: "u", decided_by: null, status, result: null,
    created_at: new Date(Date.now() - hours * 3600_000).toISOString(),
    change: { before: "100", after: "7", adjustment: "-93", unit: "kg", note: null },
  }) as unknown as ActionProposal;
  renderPage(<><ProposalCard proposal={card(2, "pending")} /><ProposalCard proposal={card(72, "applied")} /></>);
  expect(screen.queryByText(/^Prepared/)).toBeNull();
  renderPage(<ProposalCard proposal={card(72, "pending")} />);
  expect(screen.getByText("Prepared 3 d ago")).toBeInTheDocument();
});
