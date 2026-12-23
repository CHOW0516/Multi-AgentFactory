import { describe, expect, it } from "vitest";
import type { Role } from "../../src/api/types";
import { chartRows } from "../../src/pages/dashboards/ChartCard";
import { changedKeys, historyQueryString } from "../../src/pages/history/HistoryPage";
import { discoverRoutes, sidebarRoutes } from "../../src/shell/routes";

describe("sidebar by role", () => {
  const routes = discoverRoutes();
  // P5 owns these two pages; leave them out so this test checks only P4's pages.
  const p5Labels = ["Factory floor", "Agent map"];
  const labelsFor = (role: Role) =>
    sidebarRoutes(routes, role).map((route) => route.label).filter((label) => !p5Labels.includes(label));

  it("removes Quality, Agent Chat, and Approvals from the sidebar", () => {
    expect(routes.some((route) => route.path === "/quality")).toBe(false);
    const agentChat = routes.find((route) => route.path === "/agent-chat");
    expect(agentChat).toBeDefined();
    expect(agentChat?.showInSidebar).toBe(false);
    const approvals = routes.find((route) => route.path === "/approvals");
    expect(approvals).toBeDefined();
    expect(approvals?.showInSidebar).toBe(false);
    for (const role of ["manager", "sales", "planner", "store", "admin"] as Role[]) {
      expect(labelsFor(role)).not.toContain("Quality");
      expect(labelsFor(role)).not.toContain("Agent Chat");
      expect(labelsFor(role)).not.toContain("Approvals");
    }
  });
  it("planner and store do not see Mail", () => {
    expect(labelsFor("planner")).not.toContain("Mail");
    expect(labelsFor("store")).not.toContain("Mail");
  });
  it("store has materials and settings", () => {
    expect(labelsFor("store")).toEqual(["Materials", "Tutorials", "Settings"]);
  });
  it("sales sees orders, mail, quotations, and personal settings", () => {
    expect(labelsFor("sales")).toEqual(["Orders", "Mail", "Quotations", "Tutorials", "Settings"]);
  });
  it("manager sees orders first and both managers and admins have settings", () => {
    expect(labelsFor("manager")[0]).toBe("Orders");
    expect(labelsFor("manager")).toContain("Settings");
    expect(labelsFor("admin")).toContain("Settings");
  });
  it("detail pages and login never show in the sidebar", () => {
    expect(labelsFor("admin")).not.toContain("Order");
    expect(labelsFor("admin")).not.toContain("Log in");
  });
});

describe("dashboard charts", () => {
  it("joins series into one row per label", () => {
    expect(chartRows({ name: "x", series: [
      { name: "Planned", points: [["CNC-01", 5], ["CNC-02", 3]] },
      { name: "Actual", points: [["CNC-01", 6]] },
    ] })).toEqual([{ label: "CNC-01", Planned: 5, Actual: 6 }, { label: "CNC-02", Planned: 3 }]);
  });
});

describe("history", () => {
  it("finds changed keys", () => {
    expect(changedKeys({ status: "A", due: "1" }, { status: "B", due: "1" })).toEqual(["status"]);
    expect(changedKeys(null, { status: "B" })).toEqual(["status"]);
  });
  it("only sends filters that are set", () => {
    expect(historyQueryString({ actor: " planning ", entity: "", from: "", to: "", text: "" }, 2)).toBe("page=2&page_size=50&actor=planning");
  });
});
