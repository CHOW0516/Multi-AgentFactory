import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerMock } from "../../src/api/client";
import { OnTimePicture, scaleStart } from "../../src/pages/dashboards/OnTimePicture";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

const range = { from: "2026-11-01", to: "2026-12-01" };
let points: [string, number][] = [];
// Registered once: the first mock for an address wins.
registerMock("GET", "/dashboard/charts/on_time_delivery", () => ({ name: "on_time_delivery", series: [{ name: "On time", points }] }));

describe("delivered on time card", () => {
  beforeEach(() => logInAs("admin"));

  it("shows the latest week, its change and the target", async () => {
    points = [["2026-11-16", 92.6], ["2026-11-23", 90.4]];
    renderPage(<OnTimePicture range={range} />);
    expect(await screen.findByText("90%")).toBeInTheDocument();
    expect(screen.getByText("Latest week: 23 Nov")).toBeInTheDocument();
    expect(screen.getByText("Down 3 pt from 16 Nov")).toBeInTheDocument();
    expect(screen.getByText("Target 95%")).toBeInTheDocument();
    expect(screen.getByText("Scale starts at 90%")).toBeInTheDocument();
  });

  it("claims no change for a single week and draws no target when there is none", async () => {
    points = [["2026-11-23", 100]];
    renderPage(<OnTimePicture range={range} target={null} />);
    expect(await screen.findByText("100%")).toBeInTheDocument();
    expect(screen.queryByText(/from|Same as|Target/)).not.toBeInTheDocument();
  });

  it("says when nothing was delivered", async () => {
    points = [];
    renderPage(<OnTimePicture range={range} />);
    expect(await screen.findByText("No deliveries in this period.")).toBeInTheDocument();
  });

  it("starts the scale below the lowest week, never below zero", () => {
    expect([scaleStart([79, 95]), scaleStart([80, 95]), scaleStart([0, 95]), scaleStart([100])]).toEqual([70, 70, 0, 90]);
  });
});
