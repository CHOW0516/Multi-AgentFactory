import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { BackButton, backState } from "../../src/global/guide/BackButton";

function Where() {
  return <span data-testid="where">{useLocation().pathname + useLocation().search}</span>;
}

function at(entry: { pathname: string; state?: unknown }) {
  render(<MemoryRouter initialEntries={[entry]}>
    <BackButton />
    <Routes><Route path="*" element={<Where />} /></Routes>
  </MemoryRouter>);
}

describe("BackButton", () => {
  it("goes back to the order Ping came from", () => {
    at({ pathname: "/materials", state: backState({ pathname: "/orders/o1", search: "?stage=materials", state: null }, "SO-2026-0012") });
    fireEvent.click(screen.getByTestId("ping-back"));
    expect(screen.getByTestId("where").textContent).toBe("/orders/o1?stage=materials");
    expect(screen.queryByTestId("ping-back")).toBeNull();
  });

  it("stays hidden without a Ping jump or on the same page", () => {
    at({ pathname: "/materials" });
    expect(screen.queryByTestId("ping-back")).toBeNull();
  });

  it("names a plain page when no order is known", () => {
    expect(backState({ pathname: "/schedule", search: "", state: null }).back.label).toBe("Schedule");
  });
});
