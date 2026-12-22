import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { registerMock } from "../../src/api/client";
import { useChatPanel } from "../../src/components/chat-store";
import { ChatPanel } from "../../src/global/chat/ChatPanel";
import type { ChatEntry } from "../../src/global/chat/threads";
import { useLocale } from "../../src/i18n/locale";
import { useAccountPreferences } from "../../src/i18n/preferences";
import { ChatProposals } from "../../src/pages/approvals/ChatProposals";
import type { ActionProposal } from "../../src/pages/approvals/proposal-types";
import { PreferencesTab } from "../../src/pages/settings/AccountSettings";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const base: ActionProposal = {
  id: "count-1", requester_id: "manager", decided_by: null, created_at: "2026-11-29T08:00:00Z",
  status: "pending", kind: "stock_count", target_label: "AL-01", result: null,
  change: { before: "10", after: "15.125", unit: "kg", adjustment: "5.125", note: null },
};

const imeEntries: ChatEntry[] = [];
const sendImeMessage = vi.fn(() => {
  imeEntries.push({
    id: "ime-turn", kind: "turn", status: "complete", position: 1, reply_position: 2,
    created_at: base.created_at, finished_at: base.created_at, author: "Manager", author_id: base.requester_id,
    order_id: null, content: "盘点 AL-01", answer: "Review the stock count.", details: null, proposal: base,
  });
  return { id: "ime-turn" };
});
registerMock("GET", "/chat/threads/ime-thread/messages", () => ({ entries: [...imeEntries], before: null }));
registerMock("POST", "/chat", sendImeMessage);

afterEach(() => {
  act(() => useLocale.getState().select("en"));
  act(() => useChatPanel.getState().closeChat());
});

it("keeps the proposal values exact when the manager reads and approves it in Chinese", async () => {
  logInAs("manager");
  act(() => useLocale.getState().select("zh-Hans"));
  let state: ActionProposal = base;
  registerMock("GET", "/action-proposals/count-1", () => state);
  const decision = vi.fn(() => {
    state = { ...base, status: "applied" };
    return state;
  });
  registerMock("POST", "/action-proposals/count-1/decision", decision);
  renderPage(<ChatProposals selected={base.id} onSelect={() => undefined} />);
  expect(await screen.findByText(/实物盘点 · AL-01/)).toBeInTheDocument();
  expect(screen.getByText("15.125 kg")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "批准并应用" }));
  expect(decision).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("dialog").querySelector("button.button-primary") as HTMLButtonElement);
  expect(await screen.findByText("已应用")).toBeInTheDocument();
  expect(decision).toHaveBeenCalledWith(expect.objectContaining({ body: { decision: "approve" } }));
});

it("does not send when Enter confirms Chinese composition, and renders a structured proposal link", async () => {
  logInAs("manager");
  renderPage(<ChatPanel threadId="ime-thread" />);
  const input = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(input, { target: { value: "盘点 AL-01" } });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  expect(sendImeMessage).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(await screen.findByRole("link", { name: "Review proposal" })).toHaveAttribute("href", "/approvals?proposal=count-1");
});

it("saves Bahasa Melayu without changing the independent chat language preference", async () => {
  logInAs("manager");
  function Page() {
    useAccountPreferences();
    return <PreferencesTab />;
  }
  renderPage(<Page />);
  await userEvent.selectOptions(await screen.findByLabelText("App language"), "ms");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByRole("heading", { name: "Keutamaan saya" })).toBeInTheDocument();
  expect(screen.getByLabelText("Bahasa balasan sembang")).toHaveValue("auto");
  expect(document.documentElement.lang).toBe("ms");
});

// Registered at load time: the shared page mocks load on the first request and the first matching route wins.
const plan: ActionProposal = {
  ...base, id: "plan-1", kind: "approve_plan", target_label: "SO-2026-0042",
  change: { approval_type: "order", option_type: "delay", recommended: true, finish_date: "2026-12-20", due_date: "2026-12-18", overtime_hours: "0", other_options: [] },
};
let planState: ActionProposal = plan;
registerMock("GET", "/chat/threads/plan-thread/messages", () => ({ entries: [{
  id: "plan-turn", kind: "turn", status: "complete", position: 1, reply_position: 2,
  created_at: base.created_at, finished_at: base.created_at, author: "Manager", author_id: base.requester_id,
  order_id: null, content: "approve SO-2026-0042", answer: "Tap Apply to approve.", details: null, proposal: planState,
}], before: null }));
const planDecision = vi.fn(() => {
  planState = { ...plan, status: "applied" };
  return planState;
});
registerMock("POST", "/action-proposals/plan-1/decision", planDecision);

it("applies a Ping approve-plan card with one tap in the chat", async () => {
  logInAs("manager");
  renderPage(<ChatPanel threadId="plan-thread" />);
  await userEvent.click(await screen.findByTestId("chat-proposal-apply"));
  expect(planDecision).toHaveBeenCalledWith(expect.objectContaining({ body: { decision: "approve" } }));
  expect(await screen.findByRole("link", { name: "Review proposal" })).toBeInTheDocument();
  expect(screen.queryByTestId("chat-proposal-apply")).not.toBeInTheDocument();
});

for (const [name, card, text] of [
  ["re-plan", { ...base, id: "replan-1", kind: "replan", target_label: "SO-2026-0096",
    change: { reason: "The planner ran out of time." } }, "The planner ran out of time."],
  ["machine status", { ...base, id: "status-1", kind: "machine_status", target_label: "QC-01",
    change: { before: "maintenance", after: "idle", bookings: [] } }, "Affected bookings"],
] as [string, ActionProposal, string][]) {
  const applied = vi.fn(() => ({ ...card, status: "applied" }));
  registerMock("GET", `/chat/threads/${card.id}-thread/messages`, () => ({ entries: [{
    id: `${card.id}-turn`, kind: "turn", status: "complete", position: 1, reply_position: 2,
    created_at: base.created_at, finished_at: base.created_at, author: "Manager", author_id: base.requester_id,
    order_id: null, content: "fix it", answer: "Tap Apply.", details: null, proposal: card,
  }], before: null }));
  registerMock("POST", `/action-proposals/${card.id}/decision`, applied);
  it(`shows what a Ping ${name} card changes and applies it with one tap`, async () => {
    logInAs("manager");
    renderPage(<ChatPanel threadId={`${card.id}-thread`} />);
    expect(await screen.findByText(text)).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("chat-proposal-apply"));
    expect(applied).toHaveBeenCalledWith(expect.objectContaining({ body: { decision: "approve" } }));
  });
}

{
  let card: ActionProposal = {
    ...base, id: "dfm-1", kind: "reuse_design", target_label: "SO-2026-0075",
    change: {
      order_id: "repeat", drawing_id: "drawing", source_order_id: "prior", source_order_number: "SO-2026-0074",
      revision: "A", quantity: "2000", file_name: "DFM-ACME-1000-A-DEMO.pdf",
      plan: {
        manufacturing_steps: "Mill", tooling: "Soft jaws", tolerances: "", finishes: "", inspection: "",
        missing_information: "", proposed_changes: "", missing_resolved: false, customer_approved: false,
        drawings_reviewed: true, materials: [{ material_id: "al", code: "AL-01", quantity: "120", unit: "kg", grade: "", size: "" }],
        routes: [{part_id: "part", part_number: "ACME-1000", step_number: 1, machine_type: "cnc_mill",
                  setup_minutes: 10, cycle_seconds_per_part: "60"}],
      },
    },
  };
  registerMock("GET", "/chat/threads/dfm-thread/messages", () => ({ entries: [{
    id: "dfm-turn", kind: "turn", status: "complete", position: 1, reply_position: 2,
    created_at: base.created_at, finished_at: base.created_at, author: "Manager", author_id: base.requester_id,
    order_id: "repeat", content: "reuse drawing", answer: "Review the previous drawing.", details: null, proposal: card,
  }], before: null }));
  const apply = vi.fn(() => (card = { ...card, status: "applied" }));
  const drawing = vi.fn(() => new Blob(["%PDF-1.4"], { type: "application/pdf" }));
  registerMock("GET", "/orders/repeat/design/reuse/drawing", drawing);
  registerMock("POST", "/action-proposals/dfm-1/decision", apply);
  it("previews a repeat drawing and approves DFM without leaving the PO chat", async () => {
    logInAs("manager");
    renderPage(<ChatPanel threadId="dfm-thread" />);
    await userEvent.click(await screen.findByRole("button", {name: "Preview drawing"}));
    expect((await screen.findByTitle("DFM-ACME-1000-A-DEMO.pdf")).getAttribute("src")).toMatch(/^blob:/);
    expect(drawing).toHaveBeenCalledOnce();
    expect(screen.getByText(/AL-01/)).toBeVisible();
    expect(apply).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId("chat-proposal-apply"));
    expect(await screen.findByText(/DFM approved/)).toBeVisible();
    expect(apply).toHaveBeenCalledTimes(1);
  });
}

const partCard: ActionProposal = {
  ...base, id: "part-1", kind: "add_part", target_label: "SO-2026-0043",
  change: {
    line: 1, part_number: "CORAL-1154", revision: "D", customer: "CORAL",
    copy_from: {
      part_number: "CORAL-1153", revision: "C",
      routing: [{ step_number: 1, machine_type: "cnc_mill", setup_minutes: 30, cycle_seconds_per_part: "90" }],
      materials: [{ code: "AL-01", unit: "kg", quantity_per_part: "0.5", scrap_rate: "0" }],
    },
    alternatives: [], other_missing: [],
  },
};
registerMock("GET", "/chat/threads/part-thread/messages", () => ({ entries: [{
  id: "part-turn", kind: "turn", status: "complete", position: 1, reply_position: 2,
  created_at: base.created_at, finished_at: base.created_at, author: "Admin", author_id: base.requester_id,
  order_id: null, content: "add it into master data", answer: "Tap Apply to add the part.", details: null, proposal: partCard,
}], before: null }));

it("shows which part an add-part card copies from, with one-tap Apply", async () => {
  logInAs("admin");
  renderPage(<ChatPanel threadId="part-thread" />);
  expect(await screen.findByText("CORAL-1154 rev D")).toBeInTheDocument();
  expect(screen.getByText("CORAL-1153 rev C")).toBeInTheDocument();
  expect(screen.getByText(/AL-01 0\.5/)).toBeInTheDocument();
  expect(screen.getByTestId("chat-proposal-apply")).toBeInTheDocument();
});

{
  let reply: ActionProposal = {
    ...base, id: "reply-1", kind: "send_reply", target_label: "SO-2026-0090",
    change: {
      po_number: "ACME-QA1201-01", recipient: "buyer@example.test", subject: "Re: PO ACME-QA1201-01",
      body: "We can deliver purchase order ACME-QA1201-01 by 22 January 2027.", on_po_thread: true,
    },
  };
  registerMock("GET", "/chat/threads/reply-thread/messages", () => ({ entries: [{
    id: "reply-turn", kind: "turn", status: "complete", position: 1, reply_position: 2,
    created_at: base.created_at, finished_at: base.created_at, author: "Sales", author_id: base.requester_id,
    order_id: null, content: "send the reply to the customer", answer: "Tap Send by Gmail.", details: null, proposal: reply,
  }], before: null }));
  const send = vi.fn(() => (reply = { ...reply, status: "applied", result: { status: "sent" } }));
  registerMock("POST", "/action-proposals/reply-1/decision", send);
  it("shows the customer reply in the chat and sends it only on tap", async () => {
    logInAs("sales");
    renderPage(<ChatPanel threadId="reply-thread" />);
    expect(await screen.findByText(/by 22 January 2027/)).toBeVisible();
    expect(screen.getByText("buyer@example.test")).toBeVisible();
    expect(send).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Send by Gmail" }));
    expect(await screen.findByText(/Sent to the customer by Gmail/)).toBeVisible();
    expect(send).toHaveBeenCalledTimes(1);
  });
}
