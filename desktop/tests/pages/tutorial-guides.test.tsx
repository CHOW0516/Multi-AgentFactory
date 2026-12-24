import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Role } from "../../src/api/types";
import { GuideOverlay } from "../../src/global/guide/GuideOverlay";
import { useGuide } from "../../src/global/guide/guide-store";
import { translate, useLocale } from "../../src/i18n/locale";
import { guides } from "../../src/pages/tutorials/guides";
import { StepGuides } from "../../src/pages/tutorials/StepGuides";
import { useAuthStore } from "../../src/shell/auth-store";
import { canOpen, discoverRoutes } from "../../src/shell/routes";
import { logInAs, renderPage } from "./helpers";

const sources = Object.values(import.meta.glob("../../src/**/*.tsx", { query: "?raw", import: "default", eager: true })) as string[];
const titles = () => within(screen.getByRole("navigation", { name: "I want to…" })).getAllByRole("button").map((button) => button.textContent);

describe("Step-by-step guides", () => {
  beforeEach(() => { useLocale.getState().select("en"); useAuthStore.setState({ capabilities: null }); });
  afterEach(() => act(() => useGuide.getState().stop()));

  it.each<[Role, string[]]>([
    ["sales", ["Add an order", "Check a new PO", "Send the reply to a customer", "Find an order", "Ask Ping a question"]],
    ["store", ["Order more material", "Count the stock", "Ask Ping a question"]],
    ["manager", ["Add the drawing of an order", "Approve a plan", "Count the stock", "Report a broken machine", "Find an order", "Ask Ping a question"]],
  ])("shows %s only the jobs they may do", (role, jobs) => {
    logInAs(role);
    renderPage(<StepGuides />);
    expect(titles()).toEqual(jobs);
  });

  it("shows nothing to someone without any of these jobs, also with a guide in the address", () => {
    logInAs("store");
    useAuthStore.setState({ capabilities: [] });
    renderPage(<StepGuides />, { path: "/?guide=add-order" });
    expect(screen.queryByRole("region", { name: "Step-by-step guides" })).not.toBeInTheDocument();
  });

  it("leads straight to Upload PO, and changes the steps with the job", async () => {
    logInAs("sales");
    renderPage(<StepGuides />);
    expect(screen.getByRole("link", { name: "Upload PO" })).toHaveAttribute("href", "/orders?upload=1");
    await userEvent.click(screen.getByRole("button", { name: "Check a new PO" }));
    expect(screen.getByRole("heading", { name: "Check a new PO" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Show these orders" })).toHaveAttribute("href", "/orders?status=NEEDS_FIELD_CHECK");
  });

  it("lets Ping walk the steps, without an order number in the title", async () => {
    logInAs("sales");
    renderPage(<><StepGuides /><GuideOverlay /></>, { route: "*" }); // stays while Ping changes the page
    await userEvent.click(screen.getByRole("button", { name: "Show me where" }));
    const bubble = await screen.findByTestId("guide-bubble");
    expect(within(bubble).getByText("Add an order")).toBeInTheDocument();
    expect(bubble).toHaveTextContent("Step 1 of 3");
  });

  it("says that no order is waiting when the list is empty", async () => {
    const check = guides.find((guide) => guide.key === "check-po")!;
    vi.useFakeTimers();
    try {
      renderPage(<GuideOverlay />);
      act(() => useGuide.getState().start({ title: check.title, steps: [{ ...check.steps[0], path: "", ping_prompt: null }] }));
      act(() => { vi.advanceTimersByTime(4500); });
      expect(screen.getByTestId("guide-bubble")).toHaveTextContent("No order is waiting for this now.");
    } finally { vi.useRealTimers(); }
  });

  it("opens only pages the person may see, and points at spots that exist", () => {
    const routes = discoverRoutes();
    for (const guide of guides) for (const step of guide.steps) {
      for (const path of [step.path, step.shortcut?.path].filter(Boolean) as string[]) {
        const route = routes.find((candidate) => candidate.path === path.split("?")[0]);
        expect(route, path).toBeDefined();
        // Who may do the job can open its page: checked with the departments' standard permissions.
        for (const role of ["manager", "sales", "planner", "store"] as const) {
          logInAs(role);
          const view = renderPage(<StepGuides />, { path: `/?guide=${guide.key}` });
          if (titles().includes(guide.title)) expect(canOpen(route!, role, null), `${role} ${path}`).toBe(true);
          view.unmount();
        }
      }
      const spot = step.target;
      const written = sources.some((source) => source.includes(`data-guide="${spot}"`) || source.includes(`guide="${spot}"`) || source.includes(`? "${spot}"`));
      const composed = spot.startsWith("action:") || spot === "field:breakdown-form";
      expect(written || composed, spot).toBe(true);
    }
  });

  it("has a Chinese and a Malay text for everything", () => {
    const texts = guides.flatMap((guide) => [guide.title, ...guide.steps.flatMap((step) => [step.text, step.missing, step.shortcut?.label])]);
    for (const text of texts) if (text) for (const language of ["zh-Hans", "ms"] as const) {
      expect(translate(text, undefined, language), text).not.toBe(text);
    }
  });
});
