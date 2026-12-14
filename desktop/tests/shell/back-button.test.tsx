import { act, fireEvent, render, screen } from "@testing-library/react";
import { HashRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { BackButton } from "../../src/global/guide/BackButton";

function Where() {
  const location = useLocation();
  return <span data-testid="where">{location.pathname + location.search}</span>;
}

function Go({ to }: { to: string }) {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate(to)}>go {to}</button>;
}

describe("BackButton", () => {
  it("goes back to the last page from any page, skipping tab changes", async () => {
    window.location.hash = "#/orders/o9";
    render(<HashRouter>
      <BackButton />
      <Go to="/materials" /><Go to="/materials?tab=holds" /><Go to="/schedule" />
      <Routes><Route path="*" element={<Where />} /></Routes>
    </HashRouter>);
    // Opened straight on an order: the button goes up to the order list.
    expect(screen.getByTestId("page-back").textContent).toContain("Back to Orders");

    fireEvent.click(screen.getByText("go /materials"));
    expect(screen.getByTestId("page-back").textContent).toContain("Back to Order");
    fireEvent.click(screen.getByText("go /materials?tab=holds"));
    expect(screen.getByTestId("page-back").textContent).toContain("Back to Order");
    fireEvent.click(screen.getByText("go /schedule"));
    expect(screen.getByTestId("page-back").textContent).toContain("Back to Materials");

    await act(async () => {
      fireEvent.click(screen.getByTestId("page-back"));
      await new Promise((done) => setTimeout(done, 20));
    });
    expect(screen.getByTestId("where").textContent).toBe("/materials?tab=holds");
    await act(async () => {
      fireEvent.click(screen.getByTestId("page-back"));
      await new Promise((done) => setTimeout(done, 20));
    });
    expect(screen.getByTestId("where").textContent).toBe("/orders/o9");
    expect(screen.getByTestId("page-back").textContent).toContain("Back to Orders");
  });
});
