import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FloorLayout, OrderDetail, PlanOptionOut } from "../../src/api/types";
import { hallSize, isOutside } from "../../src/pages/factory-floor/campus/hall";
import { FactoryFloor } from "../../src/pages/factory-floor/FactoryFloor";
import { initialMockLayout } from "../../src/pages/factory-floor/mock-layout";
import { installFloorMocks } from "../../src/pages/factory-floor/mocks";
import { PlanChoices } from "../../src/pages/order-detail/PlanChoices";
import { stepCounts } from "../../src/pages/order-detail/ProductionCounts";
import { stepsForward, useStepMove } from "../../src/pages/order-detail/step-move";
import { OrdersPage } from "../../src/pages/orders/OrdersPage";
import { calendarDays } from "../../src/solid/step-objects";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const orderAt = (id: string, stage: string) => ({ id, progress: { current_stage: stage, stages: [] } }) as unknown as OrderDetail;
const plan = (changes: Partial<PlanOptionOut>) => ({
  id: "p", option_type: "earliest", finish_date: "2026-12-20", extra_cost: "0", overtime_hours: "0", status: "proposed", is_recommended: false, ...changes,
}) as PlanOptionOut;

describe("numbers printed on the 3D objects", () => {
  it("marks the calendar from today to the finish day", () => {
    expect(calendarDays("2026-12-31", "2026-12-23")).toMatchObject({ blanksBefore: 1, dayCount: 31, start: 23, finish: 31 });
    expect(calendarDays("2027-02-10", "2026-12-23")).toMatchObject({ dayCount: 28, start: 1, finish: 10 }); // a later month
    expect(calendarDays("2026-12-10", "2026-12-23")).toMatchObject({ start: 10, finish: 10 }); // already past
    expect(calendarDays(null, "2026-12-23")).toMatchObject({ start: null, finish: null });
  });

  it("reads parts made per step and leaves other summaries as text", () => {
    expect(stepCounts("Step 1: 640 / 1200; Step 2: 0 / 1,200")).toEqual([
      { name: "Step 1", made: 640, wanted: 1200 }, { name: "Step 2", made: 0, wanted: 1200 },
    ]);
    expect(stepCounts("Waiting for the machine")).toBeNull();
  });
});

it("slides the cards only when the same order moves forward, past every step in between", () => {
  expect(stepsForward(orderAt("a", "schedule"), orderAt("a", "production"))).toEqual(["production"]);
  expect(stepsForward(orderAt("a", "po_review"), orderAt("a", "schedule"))).toEqual(["designing", "materials", "schedule"]);
  expect(stepsForward(orderAt("a", "production"), orderAt("a", "schedule"))).toEqual([]);
  expect(stepsForward(orderAt("a", "schedule"), orderAt("b", "production"))).toEqual([]);
  expect(stepsForward(undefined, orderAt("a", "production"))).toEqual([]);
});

it("slides on with the order, but leaves someone who reads another step alone", () => {
  const slides: string[] = [];
  Object.assign(document, { startViewTransition: (change: () => void) => {
    slides.push(document.documentElement.dataset.stepMove ?? "");
    change();
    return { ready: Promise.resolve(), finished: new Promise(() => {}) };
  } });
  function Page({ order, reading }: { order: OrderDetail; reading: string | null }) {
    const { shownOrder, passingSteps } = useStepMove(order, reading);
    return <p className="order-step">{shownOrder?.progress?.current_stage}: {passingSteps.join(" ")}</p>;
  }
  const inWindow = vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ top: 100, bottom: 600, height: 500 } as DOMRect);
  try {
    const { rerender, container } = render(<Page order={orderAt("a", "po_review")} reading="po_review" />);
    rerender(<Page order={orderAt("a", "schedule")} reading="po_review" />);
    expect(slides).toEqual(["forward"]);
    expect(container).toHaveTextContent("schedule: designing materials");
    rerender(<Page order={orderAt("a", "production")} reading="materials" />);
    expect(slides).toEqual(["forward"]);
    expect(container).toHaveTextContent("production");
  } finally {
    inWindow.mockRestore();
    Reflect.deleteProperty(document, "startViewTransition");
    Reflect.deleteProperty(document.documentElement.dataset, "stepMove");
  }
});

it("says how early or late each plan is", () => {
  render(<PlanChoices dueDate="2026-12-22" chosenId="early" plans={[
    plan({ id: "early", status: "chosen" }), plan({ id: "same", finish_date: "2026-12-22" }), plan({ id: "late", finish_date: "2026-12-23" }),
  ]} />);
  const rows = within(screen.getByTestId("plan-choices")).getAllByRole("row").slice(1);
  expect(rows[0]).toHaveTextContent("2 days");
  expect(rows[0]).toHaveTextContent("Chosen");
  expect(rows[1]).toHaveTextContent("On the day");
  expect(rows[2]).toHaveTextContent("1 day late");
});

it("shows no icons in the rows of the Orders list", async () => {
  logInAs("manager");
  renderPage(<OrdersPage />, { path: "/orders", route: "/orders" });
  const rows = await screen.findAllByRole("row");
  expect(rows.length).toBeGreaterThan(1);
  for (const row of rows.slice(1)) expect(row.querySelector("svg, img, canvas")).toBeNull();
});

describe("factory floor", () => {
  const layout: FloorLayout = initialMockLayout();

  it("grows the hall for machines placed beyond it and keeps roads outside", () => {
    const usual = hallSize(layout, [...layout.machines, ...layout.decor]);
    expect(usual).toEqual({ left: 0, right: 10, back: 0, front: 7 });
    const farMachine = { ...layout.machines[0], id: "far", x: 130, y: 20 };
    expect(hallSize(layout, [farMachine]).right).toBeGreaterThan((layout.origin_x / 10 + 130 + 12) / 10);
    expect(isOutside({ kind: "road" }, -1.3, 7.5, usual)).toBe(true);
    expect(isOutside({ kind: "aisle" }, -1.3, 7.5, usual)).toBe(false);
  });

  describe("machine panel", () => {
    beforeEach(() => {
      installFloorMocks();
      logInAs("manager");
      render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><FactoryFloor /></MemoryRouter>
      </QueryClientProvider>);
    });

    it("lists stopped machines first and filters by state and by name", async () => {
      const panel = await screen.findByRole("region", { name: "Machines on the floor" });
      const names = () => within(panel).getAllByRole("listitem").map((item) => item.textContent);
      expect(names()[0]).toContain("Down");
      await userEvent.click(within(panel).getByRole("button", { name: /^Down/ }));
      expect(names().every((name) => name?.includes("Down"))).toBe(true);
      await userEvent.click(within(panel).getByRole("button", { name: /^Down/ }));
      await userEvent.type(within(panel).getByRole("searchbox"), "LASER");
      expect(names()).toHaveLength(1);
      await userEvent.type(within(panel).getByRole("searchbox"), "zzz");
      expect(panel).toHaveTextContent("No matching machines.");
    });
  });
});
