import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { registerMock } from "../../src/api/client";
import { approvalPackFor, approvals } from "../../src/components/mock-data";
import { SchedulePlanReview } from "../../src/pages/order-detail/SchedulePlanReview";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const base = approvalPackFor(approvals[0]);
const need = {
  material_id: "aluminium", material_code: "AL6061", material_name: "Aluminium", unit: "kg", needed: "40", available: "10",
  held: "10", short: "30", arrives: "2027-01-05", last_counted_at: null,
};

const cases = { unsent: ["0", "30"], sent: ["30", "30"], stocked: ["0", "0"] } as const;
for (const [id, [onTheWay, short]] of Object.entries(cases)) {
  registerMock("GET", `/approvals/${id}`, () => ({
    ...base, id, status: "waiting" as const,
    material: { ...base.material, needs: [{ ...need, short, on_the_way: onTheWay }] },
  }));
}

function renderReview(id: keyof typeof cases) {
  logInAs("manager");
  renderPage(<SchedulePlanReview approvalId={id} orderId={base.order_id} actions={[]} onClose={() => undefined} />);
}

describe("a plan that waits for material", () => {
  it("says the purchase must be sent before Approve opens", async () => {
    renderReview("unsent");
    const note = await screen.findByTestId("approval-incoming-material");
    expect(note).toHaveTextContent("30 kg of AL6061: the purchase is not sent yet. If it is sent today, it should arrive on 05 Jan 2027.");
    expect(note).toHaveTextContent("Approve opens after the store sends the purchase");
    expect(screen.getByRole("link", { name: "Open Materials" })).toHaveAttribute("href", "/materials?tab=shortages");
  });

  it("shows the arrival date once the purchase is sent", async () => {
    renderReview("sent");
    const note = await screen.findByTestId("approval-incoming-material");
    expect(note).toHaveTextContent("30 kg of AL6061: the purchase is sent and should arrive on 05 Jan 2027.");
    expect(note).not.toHaveTextContent("Approve opens");
  });

  it("shows nothing when all material is in stock", async () => {
    renderReview("stocked");
    await screen.findByRole("heading", { name: "Recommended plan" });
    expect(screen.queryByTestId("approval-incoming-material")).not.toBeInTheDocument();
  });
});
