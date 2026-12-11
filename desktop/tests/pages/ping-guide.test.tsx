import { act, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { registerMock } from "../../src/api/client";
import ChatGlobal from "../../src/global/chat";
import { ChatMarkdown } from "../../src/global/chat/ChatMarkdown";
import { GuideOverlay } from "../../src/global/guide/GuideOverlay";
import { useGuide, type OrderGuide } from "../../src/global/guide/guide-store";
import { OrderGuideBanner } from "../../src/pages/order-detail/OrderGuideBanner";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const guide: OrderGuide = {
  order_id: "o1", order_number: "SO-2026-0042", code: "fields_need_review", title: "PO can't be confirmed yet",
  fix: "Part CORAL-1154 is not in the system yet. Then press Confirm fields.", capability: "orders.review",
  owner: "person", link: "/orders/o1?guide=1", glow: ["field:lines[0].part_number", "field-check-confirm"],
  steps: [
    { path: "/orders/o1", text: "Part CORAL-1154 is not in the system yet.", target: "field:lines[0].part_number",
      ping_prompt: "Add the missing part for SO-2026-0042" },
    { path: "/orders/o1", text: "Press Confirm fields.", target: "field-check-confirm", ping_prompt: null },
  ],
};

// Registered at load time: the shared page mocks load on the first request and the first matching route wins.
let problems: OrderGuide[] = [];
registerMock("GET", "/guide/problems", () => problems);
registerMock("GET", "/orders/o1/guide", () => guide);
registerMock("GET", "/me/preferences", () => ({ language: "en", chat_language: "auto", theme: "light", popups: true, show_ping_mascot: true }));
registerMock("GET", "/notifications", () => []);
const askedPing = vi.fn((_request?: unknown) => ({ id: "quick-turn", request_id: "r1" }));
registerMock("POST", "/chat/threads", () => ({ id: "quick-thread", kind: "private", title: null, updated_at: "2026-12-11T01:00:00Z" }));
registerMock("POST", "/chat", ({ body }) => askedPing(body));
registerMock("GET", "/chat/threads/quick-thread/messages", () => ({ entries: [{
  id: "quick-turn", kind: "turn", status: "complete", position: 1, reply_position: 2,
  created_at: "2026-12-11T01:00:00Z", finished_at: "2026-12-11T01:00:01Z", author: "Sales", author_id: "sales",
  order_id: null, content: "Add the missing part for SO-2026-0042", answer: "Check the part, then tap Apply.", details: null,
  proposal: {
    id: "part-9", requester_id: "sales", decided_by: null, decided_at: null, created_at: "2026-12-11T01:00:01Z",
    status: "pending", kind: "add_part", target_label: "SO-2026-0042", result: null,
    change: { line: 1, part_number: "CORAL-1154", revision: "D", customer: "ACME", copy_from: null, alternatives: [], other_missing: [] },
  },
}], before: null }));

afterEach(() => {
  act(() => { useGuide.getState().stop(); useGuide.setState({ pingPrompt: null }); });
  problems = [];
});

function OrderPage() {
  return <>
    <OrderGuideBanner orderId="o1" />
    <table><tbody><tr data-guide="field:lines[0].part_number"><td>CORAL-1154</td></tr></tbody></table>
    <button type="button" data-guide="field-check-confirm">Confirm fields</button>
    <GuideOverlay />
  </>;
}

it("shows Ping's in-app links as buttons and leaves other links as text", () => {
  renderPage(<ChatMarkdown text={"Part is missing. [Show me where](/orders/o1?guide=1) or [site](https://example.test)"} />);
  expect(screen.getByRole("link", { name: "Show me where" })).toHaveAttribute("href", "/orders/o1?guide=1");
  expect(screen.queryByRole("link", { name: "site" })).not.toBeInTheDocument();
});

it("opens from a Fix it link, walks step by step and moves on when the highlighted button is pressed", async () => {
  logInAs("sales");
  renderPage(<OrderPage />, { path: "/orders/o1?guide=1", route: "/orders/:orderId" });
  expect(await screen.findByTestId("order-guide-banner")).toHaveTextContent("Ping: PO can't be confirmed yet");
  const bubble = await screen.findByTestId("guide-bubble");
  expect(bubble).toHaveTextContent("Step 1 of 2");
  expect(bubble).toHaveTextContent("Part CORAL-1154 is not in the system yet.");
  expect(within(bubble).getByRole("button", { name: "Ask Ping to do it" })).toBeInTheDocument();

  await userEvent.click(within(bubble).getByRole("button", { name: "Next" }));
  expect(await screen.findByText("Step 2 of 2")).toBeInTheDocument();
  await new Promise((done) => setTimeout(done, 400));  // Ping finds the spot
  await userEvent.click(screen.getByRole("button", { name: "Confirm fields" }));  // pressing the spot finishes the step
  await vi.waitFor(() => expect(screen.queryByTestId("guide-bubble")).not.toBeInTheDocument());
});

it("hands a step to Ping with the question ready", async () => {
  logInAs("sales");
  renderPage(<OrderPage />, { path: "/orders/o1", route: "/orders/:orderId" });
  await userEvent.click(await screen.findByTestId("guide-show-me"));
  await userEvent.click(within(await screen.findByTestId("guide-bubble")).getByRole("button", { name: "Ask Ping to do it" }));
  expect(useGuide.getState().pingPrompt).toBe("Add the missing part for SO-2026-0042");
  expect(screen.queryByTestId("guide-bubble")).not.toBeInTheDocument();
});

it("shows Ping's blockers and focuses the message box", async () => {
  problems = [guide];
  logInAs("sales");
  renderPage(<ChatGlobal />);
  expect(await screen.findByTestId("ping-badge")).toHaveTextContent("1");
  fireEvent.click(screen.getByRole("button", { name: "Chat with Ping" }));
  expect(await screen.findByRole("textbox", { name: "Message" })).toHaveFocus();
  const notices = within(screen.getByTestId("ping-needs-you"));
  expect(notices.getByRole("link", { name: "Fix it" })).toHaveAttribute("href", guide.link);
});

it("sends the guide's question to Ping at once and shows Ping's card with Apply", async () => {
  logInAs("sales");
  renderPage(<ChatGlobal />);
  await screen.findByRole("button", { name: "Chat with Ping" });
  act(() => useGuide.getState().askPing("Add the missing part for SO-2026-0042"));
  await vi.waitFor(() => expect(askedPing).toHaveBeenCalledWith(expect.objectContaining({ message: "Add the missing part for SO-2026-0042" })));
  expect(await screen.findByTestId("chat-proposal-apply")).toBeInTheDocument();
  expect(screen.getByText("CORAL-1154 rev D")).toBeInTheDocument();
});
