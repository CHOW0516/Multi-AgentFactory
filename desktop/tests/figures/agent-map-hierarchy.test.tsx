import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __answerFromMockForTests } from "../../src/api/client";
import { AgentMap } from "../../src/pages/agent-map/AgentMap";
import { agentMapInitialView } from "../../src/pages/agent-map/MapScene";
import { installAgentMocks } from "../../src/pages/agent-map/mocks";
import { useAuthStore } from "../../src/shell/auth-store";

let client: QueryClient;

beforeEach(() => {
  localStorage.clear();
  installAgentMocks();
  useAuthStore.setState({
    token: "test",
    user: { id: "u1", name: "Manager", email: "m@local", role: "manager", backup_approver_id: null, is_active: true },
    capabilities: ["agent_map.view", "simulator.use"],
    ready: true,
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const path = input.split("/api")[1];
    const response = path === "/health" ? { app_mode: "demo" } : await __answerFromMockForTests("GET", path, undefined);
    return Response.json(response);
  }));
});

afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const renderMap = (initialPath = "/agent-map") =>
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialPath]}>
        <AgentMap />
      </MemoryRouter>
    </QueryClientProvider>,
  );

describe("Agent Map hierarchy bays, tool node, and hover/focus preview card", () => {
  it("renders grouped hierarchy bays, ownership connectors, and Line simulator tool, without the demo data generator", async () => {
    const { container } = renderMap();
    await screen.findByRole("button", { name: "Planning station" });
    expect(await screen.findByRole("button", { name: "Line simulator tool" })).toBeInTheDocument();
    expect(screen.queryByText(/Demo data/)).not.toBeInTheDocument();

    for (const bay of ["orchestrator", "order", "material", "planning", "plc"]) {
      expect(container.querySelector(`[data-bay="${bay}"]`)).not.toBeNull();
    }
    expect(container.querySelectorAll(".agent-ownership-line").length).toBeGreaterThanOrEqual(6);
  });

  it("shows a non-modal hover/focus preview card with verified metrics and dismisses on Escape", async () => {
    renderMap();
    const planning = await screen.findByRole("button", { name: "Planning station" });

    // Keyboard focus triggers preview card (no modal dialog opened on hover/focus)
    fireEvent.focus(planning);
    const card = await screen.findByTestId("agent-preview-card");
    expect(card).toHaveTextContent("Planning");
    expect(card).toHaveTextContent(/Part of Orchestrator/);
    expect(card).toHaveTextContent(/In progress/);
    expect(card).toHaveTextContent(/Freshness/);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // Escape dismisses preview card
    fireEvent.keyDown(card, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("agent-preview-card")).not.toBeInTheDocument());

    // Clicking opens inspector drawer
    fireEvent.click(planning);
    expect(await screen.findByRole("dialog", { name: "Planning" })).toBeInTheDocument();
  });

  it("shows Line simulator as a Planning tool with NO queue or process metrics", async () => {
    renderMap();
    const tool = await screen.findByRole("button", { name: "Line simulator tool" });

    fireEvent.focus(tool);
    const card = await screen.findByTestId("agent-preview-card");
    expect(card).toHaveTextContent("Line simulator");
    expect(card).toHaveTextContent("Planning tool · no live queue or process");
    expect(card).not.toHaveTextContent(/Queued|Errors today/);

    fireEvent.click(tool);
    const drawer = await screen.findByRole("dialog", { name: "Line simulator" });
    expect(drawer).toHaveTextContent("Planning tool · no live queue or process");
    expect(drawer).not.toHaveTextContent(/Queued|Success rate|Average latency/);
    expect(screen.getByRole("link", { name: "Open Line simulator" })).toHaveAttribute("href", "/line-simulator");
  });

  it("uses the overlay-clear default camera framing and restores it on Reset view", async () => {
    const { container } = renderMap();
    await screen.findByRole("button", { name: "Order station" });
    const svg = container.querySelector("svg.floor-model") as SVGSVGElement;
    expect(svg.getAttribute("data-zoom")).toBe(agentMapInitialView.zoom.toFixed(2));

    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    await waitFor(() => expect(svg.getAttribute("data-zoom")).not.toBe(agentMapInitialView.zoom.toFixed(2)));

    fireEvent.click(screen.getByRole("button", { name: "Reset camera" }));
    await waitFor(() => expect(svg.getAttribute("data-zoom")).toBe(agentMapInitialView.zoom.toFixed(2)));
  });
});

it("hides the agent list and remembers it, apart from the Factory floor's list", async () => {
  const first = renderMap();
  const workspace = () => document.querySelector(".agent-workspace");
  fireEvent.click(await screen.findByRole("button", { name: "Hide panel" }));
  expect(workspace()).toHaveAttribute("data-list-hidden");
  expect(localStorage.getItem("factory-floor-list-hidden")).toBeNull();
  first.unmount();
  renderMap();
  expect(workspace()).toHaveAttribute("data-list-hidden");
  fireEvent.click(await screen.findByRole("button", { name: "Show panel" }));
  expect(workspace()).not.toHaveAttribute("data-list-hidden");
});
