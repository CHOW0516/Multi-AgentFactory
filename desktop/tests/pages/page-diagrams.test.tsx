import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { MaterialOut, MaterialSupplyOut, StockMovementOut } from "../../src/api/types";
import { DaysLeft, daysUntil } from "../../src/components/DaysLeft";
import { addDays, todayIso } from "../../src/components/format";
import { materials } from "../../src/components/mock-data";
import { StockBar, stockLevel } from "../../src/components/StockBar";
import { HistoryPage } from "../../src/pages/history/HistoryPage";
import { stockLevels } from "../../src/pages/material-detail/StockHistory";
import { SupplySummary } from "../../src/pages/materials/Purchases";
import { MaterialsPage } from "../../src/pages/materials/MaterialsPage";
import { QuotationsPage } from "../../src/pages/quotations/QuotationsPage";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const material = (change: Partial<MaterialOut>): MaterialOut => ({ ...materials[0], ...change });

describe("stock bars", () => {
  it("compares free stock with the minimum", () => {
    expect(stockLevel(material({ available: "99", min_stock: "100" }))).toBe("low");
    expect(stockLevel(material({ available: "100", min_stock: "100" }))).toBe("tight");
    expect(stockLevel(material({ available: "125", min_stock: "100" }))).toBe("good");
    expect(stockLevel(material({ available: "0", min_stock: "0" }))).toBe("good");
  });

  it("draws nothing negative when more is held than is in stock", () => {
    const { container } = render(<StockBar material={material({ stock: "10", held: "30", available: "-20", min_stock: "0" })} />);
    expect(container.querySelector<HTMLElement>(".stock-bar-free")!.style.width).toBe("0%");
    expect(container.textContent).toContain("-20 free");
  });

  it("shows one square for each material", async () => {
    logInAs("store");
    renderPage(<MaterialsPage />);
    const health = await screen.findByRole("region", { name: "Stock health" });
    expect(within(health).getAllByRole("link")).toHaveLength(materials.length);
    const warned = materials.filter((entry) => entry.warnings.length > 0).length;
    expect(warned).toBeGreaterThan(0);
    expect(within(health).getAllByRole("link", { name: /count warning/ })).toHaveLength(warned);
  });
});

it("works stock history back from today's stock", () => {
  const movement = (quantity: string, created_at: string) => ({ quantity, created_at }) as StockMovementOut;
  const levels = stockLevels(340, [movement("-20", "2026-12-03T00:00:00Z"), movement("440", "2026-12-01T00:00:00Z"), movement("-80", "2026-12-02T00:00:00Z")]);
  expect(levels.map((point) => point.level)).toEqual([0, 440, 360, 340]);
  expect(stockLevels(5, [])).toEqual([]);
});

it("shows the shortage left after stock and orders on the way", () => {
  logInAs("store");
  const supply = { available: "30", min_stock: "20", needed_by_orders: "50", orders: [], on_order: "10", in_draft: "0",
    next_arrival: null, suggested_quantity: "30", suggested_needed_by: null, suppliers: [] } as MaterialSupplyOut;
  renderPage(<SupplySummary material={material({ unit: "kg" })} supply={supply} />);
  const summary = screen.getByTestId("supply-summary");
  expect(summary.textContent).toContain("Short 30 kg");
  expect(summary.textContent).toContain("On the way 10 kg");
  expect(summary.textContent).not.toContain("Drafted");
});

it("counts days to a date and marks late ones", () => {
  expect(daysUntil("2027-01-02", "2026-12-31")).toBe(2);
  const { container, rerender } = render(<DaysLeft date={addDays(todayIso(), -3)} />);
  expect(container.textContent).toContain("3 d late");
  rerender(<DaysLeft date={todayIso()} />);
  expect(container.textContent).toContain("Today");
  rerender(<DaysLeft date={null} />);
  expect(container.textContent).toBe("—");
});

it("filters quotations by status", async () => {
  logInAs("sales");
  renderPage(<QuotationsPage />);
  await userEvent.click(await screen.findByRole("button", { name: /Accepted 1/ }));
  expect(screen.getAllByRole("row")).toHaveLength(2);
});

it("groups history by day and keeps the extra filters closed", async () => {
  logInAs("manager");
  const { container } = renderPage(<HistoryPage />);
  await screen.findByRole("table");
  expect(container.querySelectorAll(".history-day").length).toBeGreaterThan(1);
  expect(screen.getByLabelText("User or agent")).not.toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Filters" }));
  expect(screen.getByLabelText("User or agent")).toBeVisible();
});
