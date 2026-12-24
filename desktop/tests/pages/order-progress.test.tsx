import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerMock } from "../../src/api/client";
import type { OrderDetail, TimelineEntry } from "../../src/api/types";
import { orders } from "../../src/components/mock-data";
import { PROGRESS_FIXTURES, type ProgressFixtureName } from "../../src/pages/order-detail/fixtures";
import { OrderDetailPage } from "../../src/pages/order-detail/OrderDetailPage";
import { OrderProgress } from "../../src/pages/order-detail/OrderProgress";
import { CompactStageCell, OrdersPage } from "../../src/pages/orders/OrdersPage";
import { MasterSheet } from "../../src/pages/orders/MasterSheet";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const replanSpy = vi.fn(() => ({ status: "decided" }));
registerMock("POST", "/approvals/22222222-2222-2222-2222-222222222222/decision", replanSpy);

function LocationBadge() {
  const location = useLocation();
  return <span data-testid="loc">{location.pathname}{location.search}</span>;
}

function makeOrder(name: ProgressFixtureName): OrderDetail {
  const fixture = PROGRESS_FIXTURES[name];
  return {
    ...orders[0],
    id: fixture.order_id,
    order_number: `SO-TEST-${name}`,
    progress: fixture.progress,
    stage: fixture.stage,
  };
}

function mockMatchMedia(opts: { narrow?: boolean; reducedMotion?: boolean } = {}) {
  vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
    matches: query.includes("max-width: 760px")
      ? Boolean(opts.narrow)
      : query.includes("prefers-reduced-motion")
        ? Boolean(opts.reducedMotion)
        : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("OrderProgress across all 7 contract fixtures", () => {
  const names = Object.keys(PROGRESS_FIXTURES) as ProgressFixtureName[];

  it.each(names)("renders fixture %s strictly from server progress", (name) => {
    logInAs("manager");
    const order = makeOrder(name);
    const fixture = PROGRESS_FIXTURES[name];
    renderPage(<OrderProgress order={order} progress={fixture.progress} timeline={[]} />);

    // All stages appear in workflow order.
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(5);
    expect(tabs.map((tab) => tab.getAttribute("data-stage-key"))).toEqual([
      "po_review", "designing", "materials", "schedule", "production",
    ]);

    // Freshness timestamp is displayed
    expect(screen.getByTestId("order-progress-freshness")).toHaveTextContent(/Data as of/);

    // Outcome badge when present
    if (fixture.progress.outcome) {
      expect(screen.getByTestId("order-progress-outcome")).toBeInTheDocument();
    } else {
      expect(screen.queryByTestId("order-progress-outcome")).not.toBeInTheDocument();
    }

    // Actions shown match server progress.actions ONLY (zero unlisted buttons)
    const panel = screen.getByTestId("stage-panel");
    const selectedStage = tabs.find((tab) => tab.getAttribute("aria-selected") === "true")!.getAttribute("data-stage-key");
    const expectedActions = fixture.progress.actions.filter((a) => a.stage === selectedStage);
    const renderedActionButtons = within(panel).queryAllByTestId(/^progress-action-/);
    expect(renderedActionButtons).toHaveLength(expectedActions.length);
  });

  it("distinguishes selected-for-inspection from aria-current=step and updates URL ?stage=", async () => {
    logInAs("manager");
    const order = makeOrder("plan_review_waiting");
    renderPage(
      <>
        <OrderProgress order={order} progress={order.progress!} timeline={[]} />
        <LocationBadge />
      </>,
      { path: `/orders/${order.id}`, route: "/orders/:orderId" },
    );

    const scheduleTab = screen.getByTestId("stage-tab-schedule");
    const poTab = screen.getByTestId("stage-tab-po_review");
    expect(scheduleTab).toHaveAttribute("aria-current", "step");
    expect(scheduleTab).toHaveAttribute("aria-selected", "true");
    expect(poTab).toHaveAttribute("aria-selected", "false");

    await userEvent.click(poTab);
    expect(poTab).toHaveAttribute("aria-selected", "true");
    expect(poTab).not.toHaveAttribute("aria-current");
    expect(scheduleTab).toHaveAttribute("aria-current", "step");
    expect(scheduleTab).toHaveAttribute("aria-selected", "false");
    expect(screen.getByTestId("loc")).toHaveTextContent(`stage=po_review`);
  });

  it("supports keyboard tabs navigation (ArrowRight, ArrowLeft, Home, End)", async () => {
    logInAs("manager");
    const order = makeOrder("plan_review_waiting");
    renderPage(<OrderProgress order={order} progress={order.progress!} timeline={[]} />);

    const scheduleTab = screen.getByTestId("stage-tab-schedule");
    scheduleTab.focus();
    fireEvent.keyDown(scheduleTab, { key: "ArrowRight" });
    expect(screen.getByTestId("stage-tab-production")).toHaveFocus();
    expect(screen.getByTestId("stage-tab-production")).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(screen.getByTestId("stage-tab-production"), { key: "Home" });
    expect(screen.getByTestId("stage-tab-po_review")).toHaveFocus();

    fireEvent.keyDown(screen.getByTestId("stage-tab-po_review"), { key: "End" });
    expect(screen.getByTestId("stage-tab-production")).toHaveFocus();

    fireEvent.keyDown(screen.getByTestId("stage-tab-production"), { key: "ArrowLeft" });
    expect(screen.getByTestId("stage-tab-schedule")).toHaveFocus();
  });

  it("uses vertical orientation below 760px", () => {
    mockMatchMedia({ narrow: true });
    logInAs("manager");
    const order = makeOrder("plan_review_waiting");
    renderPage(<OrderProgress order={order} progress={order.progress!} timeline={[]} />);
    expect(screen.getByRole("tablist", { name: "Order stages" })).toHaveAttribute("aria-orientation", "vertical");
  });

  it("can return to matching drawings after starting a new DFM and reuse the exact selected drawing", async () => {
    logInAs("manager");
    const base = makeOrder("plan_review_waiting");
    const order = { ...base, id: "dfm-handoff-demo", status: "EXTRACTED" as const };
    const stages = base.progress!.stages.map((stage) => stage.key === "designing" ? { ...stage, state: "waiting" as const } : stage);
    const pending = { ...base.progress!, stages, current_stage: "po_review" as const };
    const first = { source_order_id: "source-1", source_order_number: "SO-1", drawing_id: "drawing-1", revision: "A", file_name: "first.pdf" };
    const second = { source_order_id: "source-2", source_order_number: "SO-2", drawing_id: "drawing-2", revision: "B", file_name: "second.pdf" };
    const choose = vi.fn(() => ({ status: "DESIGNING" }));
    registerMock("POST", `/orders/${order.id}/design/reuse`, choose);
    registerMock("GET", `/orders/${order.id}/design/reuse/drawing`, ({ query }) => {
      expect(query.get("drawing_id")).toBe(second.drawing_id);
      return new Blob(["%PDF-1.4"], { type: "application/pdf" });
    });
    const complete = vi.fn(() => ({ status: "VERIFIED" }));
    registerMock("POST", `/orders/${order.id}/design/reuse/complete`, complete);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const screenFor = (progress: NonNullable<OrderDetail["progress"]>, status: OrderDetail["status"]) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <OrderProgress order={{ ...order, status }} progress={progress} timeline={[]} />
          <LocationBadge />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const { rerender } = render(screenFor(pending, order.status));
    expect(screen.queryByRole("region", { name: "Previous DFM" })).not.toBeInTheDocument();
    rerender(screenFor({ ...pending, current_stage: "designing", design_matches: [first, second] }, "DESIGNING"));
    const previous = within(await screen.findByRole("region", { name: "Previous DFM" }));
    expect(screen.getByTestId("loc")).toHaveTextContent("stage=designing");
    const firstChoice = previous.getByRole("radio", { name: /first\.pdf.*Revision A/ });
    const secondChoice = previous.getByRole("radio", { name: /second\.pdf.*Revision B/ });
    const use = previous.getByRole("button", { name: "Reuse design" });
    expect(use).toBeDisabled();
    await userEvent.click(previous.getByRole("button", { name: "Preview second.pdf" }));
    // The file opens beside the review, where the PO file shows too.
    expect((await screen.findByTitle("second.pdf")).getAttribute("src")).toMatch(/^blob:/);
    expect(use).toBeDisabled();
    await userEvent.click(secondChoice);
    expect(firstChoice).not.toBeChecked();
    expect(secondChoice).toBeChecked();
    await userEvent.click(previous.getByRole("button", { name: "Start new DFM" }));
    await waitFor(() => expect(choose).toHaveBeenCalledWith(expect.objectContaining({ body: expect.objectContaining({ reuse: false }) })));
    client.setQueryData(["orders", order.id, "design"], {
      manufacturing_steps: "", tooling: "Draft retained", tolerances: "", finishes: "", inspection: "",
      missing_information: "", proposed_changes: "", materials: [], routes: [], drawings_reviewed: false,
      missing_resolved: false, customer_approved: false,
    });
    client.setQueryData(["orders", order.id, "previous-designs"], [first, second]);
    rerender(screenFor({ ...pending, current_stage: "designing", design_matches: [] }, "DESIGNING"));
    await userEvent.click(await screen.findByRole("button", { name: "Back to previous designs" }));
    const reopened = within(await screen.findByRole("region", { name: "Previous DFM" }));
    await userEvent.click(reopened.getByRole("button", { name: "Start new DFM" }));
    expect(screen.getByLabelText("Tooling or fixtures")).toHaveValue("Draft retained");
    expect(choose).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Back to previous designs" }));
    const restored = within(await screen.findByRole("region", { name: "Previous DFM" }));
    await userEvent.click(restored.getByRole("radio", { name: /second\.pdf.*Revision B/ }));
    await userEvent.click(restored.getByRole("button", { name: "Reuse design" }));
    await waitFor(() => expect(choose).toHaveBeenCalledWith(expect.objectContaining({
      body: { reuse: true, drawing_id: "drawing-2", source_order_id: "source-2" },
    })));
    await waitFor(() => expect(choose).toHaveBeenCalledTimes(2));
    client.setQueryData(["orders", order.id, "design", "source-2:drawing-2"], {
      manufacturing_steps: "Mill and deburr", tooling: "Soft jaws", tolerances: "", finishes: "", inspection: "",
      missing_information: "", proposed_changes: "", materials: [], routes: [],
      drawing_id: "drawing-2", drawing_revision: "B", drawings_reviewed: true,
      missing_resolved: false, customer_approved: false,
    });
    rerender(screenFor({ ...pending, current_stage: "designing", design_matches: [], design_selection: second }, "DESIGNING"));
    expect(await screen.findByRole("region", { name: "DFM details" })).toBeInTheDocument();
    expect(screen.getByLabelText("Revision")).toHaveValue("B");
    expect(screen.getByLabelText("Tooling or fixtures")).toHaveValue("Soft jaws");
    expect(complete).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Continue to Materials" }));
    await waitFor(() => expect(complete).toHaveBeenCalledTimes(1));
  });

  it("saves a DFM review with material quantities and reviewed drawings", async () => {
    logInAs("manager");
    const order = makeOrder("plan_review_waiting");
    order.status = "DESIGNING";
    const progress = {
      ...order.progress!, current_stage: "designing" as const,
      stages: order.progress!.stages.map((stage) => stage.key === "designing" ? { ...stage, state: "waiting" as const } : stage),
    };
    const plan = {
      manufacturing_steps: "Mill and deburr", tooling: "Soft jaws", tolerances: "±0.02 mm",
      finishes: "Deburr", inspection: "Check every part", missing_information: "", proposed_changes: "",
      missing_resolved: false, customer_approved: false, drawings_reviewed: false, routes: [],
      materials: [{ material_id: "sample", code: "AL-01", unit: "kg", grade: "6061", size: "25 mm", quantity: "10" }],
    };
    const save = vi.fn(() => plan);
    registerMock("PATCH", `/orders/${order.id}/design`, save);
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    client.setQueryData(["orders", order.id, "design"], plan);
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter><OrderProgress order={order} progress={progress} timeline={[]} /></MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByLabelText("Upload drawing")).toBeInTheDocument();
    await userEvent.click(await screen.findByLabelText("I reviewed the drawings and specifications"));
    fireEvent.change(screen.getByLabelText("AL-01 Quantity"), { target: { value: "12" } });
    await userEvent.click(screen.getByRole("button", { name: "Continue to Materials" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
      body: expect.objectContaining({
        complete: true, drawings_reviewed: true,
        materials: [expect.objectContaining({ material_id: "sample", quantity: "12" })],
      }),
    })));
  });

  it("shows background task with attempt/deadline and No decision needed on rechecking_background", () => {
    logInAs("manager");
    const order = makeOrder("rechecking_background");
    renderPage(<OrderProgress order={order} progress={order.progress!} timeline={[]} />);
    const taskBox = screen.getByTestId("stage-task");
    expect(taskBox).toHaveTextContent("Locking the approved schedule");
    expect(taskBox).toHaveTextContent("Attempt 1 of 3");
    expect(taskBox).toHaveTextContent("No decision needed");
    expect(screen.queryAllByTestId(/^progress-action-/)).toHaveLength(0);
  });

  it("opens reason dialog for needs_reason actions and sends comment/reason to existing endpoint", async () => {
    logInAs("manager");
    const order = makeOrder("stock_restored_no_options");
    replanSpy.mockClear();
    renderPage(<OrderProgress order={order} progress={order.progress!} timeline={[]} />);

    // No approve button when server did not list approve_plan
    expect(screen.queryByTestId("progress-action-approve_plan")).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId("progress-action-replan"));

    const dialog = screen.getByTestId("progress-reason-dialog");
    const submit = within(dialog).getByTestId("progress-reason-submit");
    expect(submit).toBeDisabled();
    fireEvent.change(within(dialog).getByTestId("progress-reason-input"), { target: { value: "Use restored AL-01" } });
    expect(submit).toBeEnabled();
    await userEvent.click(submit);

    await waitFor(() => expect(replanSpy).toHaveBeenCalled());
    expect(replanSpy).toHaveBeenCalledWith(expect.objectContaining({
      body: { decision: "reject", reject_reason: "replan", comment: "Use restored AL-01" },
    }));
  });

  it("announces politely and flags state-change ONLY when stage/state actually changes (never on unchanged poll)", () => {
    mockMatchMedia({ reducedMotion: true });
    logInAs("manager");
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = makeOrder("rechecking_background");
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <OrderProgress order={first} progress={first.progress!} timeline={[]} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const live = screen.getByTestId("order-progress-live");
    expect(live).toHaveTextContent("");
    expect(screen.getByTestId("stage-tab-schedule")).not.toHaveAttribute("data-state-changed");

    // Identical poll data -> still silent, no state-change flag
    rerender(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <OrderProgress order={first} progress={{ ...first.progress! }} timeline={[]} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(live).toHaveTextContent("");

    // Real transition -> polite announcement + state-change marker
    const next = makeOrder("in_production");
    rerender(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <OrderProgress order={next} progress={next.progress!} timeline={[]} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(live).toHaveTextContent(/Order stage updated: Production is now In progress/i);
    expect(screen.getByTestId("stage-tab-production")).toHaveAttribute("data-state-changed", "true");
  });

  it("filters timeline by server entry.stage, supports All activity, and groups repetitive technical events", async () => {
    logInAs("manager");
    const order = makeOrder("plan_review_waiting");
    const entries: TimelineEntry[] = [
      { at: "2026-12-02T05:00:00Z", kind: "document", title: "PO uploaded", detail: null, actor: "order", stage: "po_review" },
      { at: "2026-12-02T05:01:00Z", kind: "state_change", title: "State: PLANNED", detail: null, actor: "orchestrator", stage: "schedule" },
      { at: "2026-12-02T05:02:00Z", kind: "state_change", title: "State: WAITING_APPROVAL", detail: null, actor: "orchestrator", stage: "schedule" },
    ];
    renderPage(<OrderProgress order={order} progress={order.progress!} timeline={entries} />);

    // Schedule tab active: shows grouped 2 status updates, hides PO uploaded
    expect(screen.getByText(/2 status updates/i)).toBeInTheDocument();
    expect(screen.queryByText("PO uploaded")).not.toBeInTheDocument();

    // Expand details reveals original entries
    await userEvent.click(screen.getByText(/Details \(2\)/));
    expect(screen.getByText("State: PLANNED")).toBeVisible();
    expect(screen.getByText("State: WAITING_APPROVAL")).toBeVisible();

    // Toggle All activity shows PO uploaded too
    await userEvent.click(screen.getByRole("button", { name: /All activity \(3\)/ }));
    expect(screen.getByText("PO uploaded")).toBeInTheDocument();
  });

  it("opens SchedulePlanReview inside OrderDetailPage when clicking Review plan", async () => {
    logInAs("manager");
    renderPage(<OrderDetailPage />, { path: "/orders/fixture-plan_review_waiting", route: "/orders/:orderId" });
    await userEvent.click(await screen.findByTestId("progress-action-open_plan_review"));
    expect(await screen.findByTestId("schedule-plan-review")).toBeInTheDocument();
    expect(await screen.findByTestId("recommended-plan-summary")).toBeInTheDocument();
  });

  it("shows Needs a person only once in the stage panel header when state is waiting", () => {
    logInAs("manager");
    const order = makeOrder("plan_review_waiting");
    const { container } = renderPage(<OrderProgress order={order} progress={order.progress!} timeline={[]} />);
    const head = container.querySelector(".stage-panel-head") as HTMLElement;
    expect(head).not.toBeNull();
    const matches = within(head).getAllByText("Needs a person");
    expect(matches).toHaveLength(1);
  });

  it("renders known blocker evidence in plain language and hides raw/unknown keys behind Details", async () => {
    logInAs("manager");
    const base = makeOrder("plan_review_waiting");
    const progress = {
      ...base.progress!,
      blockers: [
        {
          ...base.progress!.blockers[0],
          stage: "schedule" as const,
          message: "A plan needs a decision.",
          owner: "person" as const,
          evidence: { options: 1, failed_task: "recheck_holds", approval_id: "appr-999", debug_trace: "raw-xyz" },
        },
      ],
    };
    renderPage(<OrderProgress order={base} progress={progress} timeline={[]} />);
    const panel = screen.getByTestId("stage-panel");
    expect(within(panel).getByText(/1 plan option/)).toBeInTheDocument();
    expect(within(panel).getByText(/Failed step: Recheck holds/)).toBeInTheDocument();
    expect(within(panel).queryByText(/options: 1/i)).not.toBeInTheDocument();

    // Raw/unknown keys live inside a collapsed <details> disclosure
    const details = panel.querySelector("details.timeline-details") as HTMLDetailsElement;
    expect(details).not.toBeNull();
    expect(details.open).toBe(false);
    expect(within(details).getByText("approval_id:")).toBeInTheDocument();
    expect(within(details).getByText("appr-999")).toBeInTheDocument();
    expect(within(details).getByText("debug_trace:")).toBeInTheDocument();
    expect(within(details).getByText("raw-xyz")).toBeInTheDocument();
  });

  it("uses plain language for grouped raw event titles while keeping raw names in expandable details", async () => {
    logInAs("manager");
    const order = makeOrder("plan_review_waiting");
    const entries: TimelineEntry[] = [
      { at: "2026-12-02T05:01:00Z", kind: "state_change", title: "state_changed", detail: null, actor: "orchestrator", stage: "schedule" },
      { at: "2026-12-02T05:02:00Z", kind: "state_change", title: "state_changed", detail: null, actor: "orchestrator", stage: "schedule" },
      { at: "2026-12-02T05:03:00Z", kind: "state_change", title: "state_changed", detail: null, actor: "orchestrator", stage: "schedule" },
    ];
    const { container } = renderPage(<OrderProgress order={order} progress={order.progress!} timeline={entries} />);
    const groupSummary = container.querySelector(".timeline-group-summary") as HTMLElement;
    expect(groupSummary).toHaveTextContent("3 status updates");
    expect(groupSummary).not.toHaveTextContent("state_changed");

    await userEvent.click(screen.getByText(/Details \(3\)/));
    expect(screen.getAllByText("state_changed")).toHaveLength(3);
  });
});

it("shows a single Master Sheet row with the reused drawing revision and source order", async () => {
  logInAs("manager");
  const sorts: string[] = [];
  registerMock("GET", "/master-sheet", ({ query }) => (sorts.push(`${query.get("sort")} ${query.get("descending")} page ${query.get("page")}`), {
    page: 1, page_size: 25, total: 1, items: [{
      order_id: "current", order_number: "SO-REUSE", po_number: "PO-REUSE", customer: "Sample Customer",
      status: "VERIFIED", due_date: null,
      lines: [{ line_number: 1, part: "GRN-1", revision: "B", quantity: "200" }, { line_number: 2, part: "GRN-2", revision: null, quantity: "1000" }], design_method: "reused_design", drawing_id: "drawing",
      drawing_revision: "A", source_order_id: "previous",
      materials: [{ material_id: "m1", material_code: "AL-1", unit: "kg", needed: "10", held: "10" }, { material_id: "m2", material_code: "AL-2", unit: "kg", needed: "10", held: "4" }], purchase_requests: [],
      plan_count: 0, approval_status: null, reply_status: null, production_slots: 0, production_slots_done: 0, issues: [],
    }],
  }));
  renderPage(<MasterSheet />);
  const table = await screen.findByRole("table");
  expect(within(table).getAllByRole("row")).toHaveLength(2);
  expect(within(table).getByRole("link", { name: "Reused · A" })).toHaveAttribute("href", "/orders/current?stage=designing");
  expect(within(table).getByTitle("Existing design reused")).toBeInTheDocument();
  expect(within(table).getAllByRole("cell").map((cell) => cell.textContent)).toEqual(
    ["Sample Customer", "PO-REUSE", "GRN-1 B +1", "1,200", "—", expect.any(String), "Reused · A", "1 / 2", "—", "—"]);

  // Pressing a heading asks the server to sort: up, then down, then back to newest first.
  for (const direction of ["ascending", "descending", null]) {
    await userEvent.click(screen.getByRole("button", { name: "Due" }));
    const heading = screen.getByRole("columnheader", { name: "Due" });
    if (direction) expect(heading).toHaveAttribute("aria-sort", direction);
    else expect(heading).not.toHaveAttribute("aria-sort");
  }
  await userEvent.click(screen.getByRole("button", { name: "Status" }));
  await waitFor(() => expect(sorts).toEqual(["null null page 1", "due false page 1", "due true page 1", "null null page 1", "status false page 1"]));
  // "Sort by" shows what the headings chose, and choosing there does the same.
  expect(screen.getByLabelText("Sort by")).toHaveDisplayValue("Status: first step first");
  await userEvent.selectOptions(screen.getByLabelText("Sort by"), "Quantity: largest first");
  await waitFor(() => expect(sorts.at(-1)).toBe("quantity true page 1"));
  expect(screen.getByRole("columnheader", { name: "Quantity" })).toHaveAttribute("aria-sort", "descending");
});

it("slides the cards backwards when an earlier step is pressed", async () => {
  logInAs("manager");
  mockMatchMedia();
  const kinds: (string | undefined)[] = [];
  const passed: (string | null)[][] = [];
  Object.assign(document, { startViewTransition: (change: () => void) => {
    kinds.push(document.documentElement.dataset.stepMove);
    change();
    passed.push([...document.querySelectorAll(".passing-step h2")].map((title) => title.textContent));
    return { ready: Promise.resolve(), finished: Promise.resolve() };
  } });
  try {
    const order = makeOrder("plan_review_waiting");
    renderPage(<OrderProgress order={order} progress={order.progress!} timeline={[]} />);
    await userEvent.click(screen.getByTestId("stage-tab-po_review"));
    expect(screen.getByTestId("stage-tab-po_review")).toHaveAttribute("aria-selected", "true");
    await userEvent.click(screen.getByTestId("stage-tab-materials"));
    expect(kinds).toEqual(["back", "forward"]);
    // The steps in between pass by: Designing and Materials on the way back, Designing on the way to Materials.
    expect(passed).toEqual([["Designing (DFM)", "Materials"], ["Designing (DFM)"]]);
    await waitFor(() => expect(document.querySelector(".passing-step")).toBeNull());
    expect(document.documentElement.dataset.stepMove).toBeUndefined();
  } finally {
    Reflect.deleteProperty(document, "startViewTransition");
  }
});

describe("Orders list compact stage label and Needs decision filter", () => {
  it("shows stage name, state, label, and blocker from server stage and filters client-side on stage.state === waiting", async () => {
    logInAs("manager");
    renderPage(<OrdersPage />, { path: "/orders", route: "/orders" });

    expect((await screen.findAllByText(/A plan needs a decision\./)).length).toBeGreaterThanOrEqual(1);
    const waitingCells = screen.getAllByTestId(/^order-stage-/).filter((el) => el.getAttribute("data-stage-state") === "waiting");
    expect(waitingCells.length).toBeGreaterThanOrEqual(1);
    expect(waitingCells[0].querySelector(".stage-state-pill")).toHaveTextContent(/· Needs a person/);
    expect(waitingCells.some((el) => el.querySelector(".stage-state-pill")?.textContent?.includes("Schedule · Needs a person"))).toBe(true);

    const initialRows = screen.getAllByRole("row").length;

    await userEvent.click(screen.getByRole("button", { name: /^Needs decision/ }));
    const waitingRows = screen.getAllByRole("row").length;
    expect(waitingRows).toBeLessThan(initialRows);
    expect(waitingRows).toBeGreaterThan(1);
    expect(screen.getByRole("link", { name: "Pending proposals" })).toHaveAttribute("href", "/approvals?view=chat");
  });

  it("renders stage name and state on line 1, label on line 2, omits missing blocker, and shows outcome when current_stage is null", () => {
    logInAs("manager");
    renderPage(
      <>
        <CompactStageCell
          order={{
            ...orders[0],
            id: "ord-stage-full",
            stage: {
              current_stage: "schedule",
              state: "waiting",
              label: "3 plan options · recommended finishes 18 Dec",
              blocker: "A plan needs a decision.",
            },
          }}
        />
        <CompactStageCell
          order={{
            ...orders[0],
            id: "ord-stage-no-blocker",
            stage: {
              current_stage: "production",
              state: "active",
              label: "Running on Line 2",
              blocker: null,
            },
          }}
        />
        <CompactStageCell
          order={{
            ...orders[0],
            id: "ord-outcome",
            status: "COMPLETED",
            stage: {
              current_stage: null,
              state: "done",
              label: "Completed",
              blocker: null,
            },
          }}
        />
      </>,
    );

    const fullCell = screen.getByTestId("order-stage-ord-stage-full");
    expect(fullCell.querySelector(".stage-state-pill")).toHaveTextContent("Schedule · Needs a person");
    expect(fullCell.querySelector(".orders-stage-label")).toHaveTextContent("3 plan options · recommended finishes 18 Dec");
    expect(fullCell.querySelector(".orders-stage-blocker")).toHaveTextContent("A plan needs a decision.");

    const activeCell = screen.getByTestId("order-stage-ord-stage-no-blocker");
    expect(activeCell.querySelector(".stage-state-pill")).toHaveTextContent("Production · In progress");
    expect(activeCell.querySelector(".orders-stage-label")).toHaveTextContent("Running on Line 2");
    expect(activeCell.querySelector(".orders-stage-blocker")).toBeNull();

    const outcomeCell = screen.getByTestId("order-stage-ord-outcome");
    expect(outcomeCell.querySelector(".stage-state-pill")).toHaveTextContent("Completed");
    expect(outcomeCell.querySelector(".orders-stage-label")).toBeNull();
    expect(outcomeCell.querySelector(".orders-stage-blocker")).toBeNull();
  });
});
