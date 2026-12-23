import { createMemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { arriveOnPage, startPageTravel, travelBetween } from "../../src/shell/page-travel";

const sections = ["/", "/dashboards", "/orders", "/schedule", "/materials"];

describe("travelBetween", () => {
  it.each([
    ["/orders", "/orders/1", false, "in"],
    ["/dashboards", "/orders/1", false, "in"],
    ["/orders/1", "/orders", true, "out"],
    ["/orders/1", "/dashboards", true, "out"],
    ["/orders/1", "/orders", false, "out"],
    ["/orders/1", "/materials", false, "down"],
    ["/orders", "/materials", false, "down"],
    ["/materials", "/orders", false, "up"],
    ["/orders", "/", false, "up"],
    ["/", "/orders", true, "down"],
    ["/orders/1", "/orders/2", false, "down"],
  ])("%s to %s (back: %s) goes %s", (from, to, back, expected) => {
    expect(travelBetween(from, to, back, sections)).toBe(expected);
  });
});

describe("startPageTravel", () => {
  afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ""; delete document.documentElement.dataset.travel; });

  function start() {
    document.body.innerHTML = `<nav class="shell-nav"><a href="#/orders">Orders</a><a href="#/materials">Materials</a></nav>
      <main class="shell-content"><table><tbody><tr class="clickable"><td>SO-1</td><td>Waiting</td></tr></tbody></table></main>`;
    const router = createMemoryRouter([{ path: "*", element: null }], { initialEntries: ["/orders"] });
    startPageTravel(router as Parameters<typeof startPageTravel>[0]);
    const listener = vi.fn();
    router.subscribe(listener);
    const travelled = () => listener.mock.lastCall![1].viewTransitionOpts !== undefined;
    return { router, travelled };
  }

  it("moves between pages and on Back, but not for a tab or filter on the same page", async () => {
    const { router, travelled } = start();
    await router.navigate("?stage=schedule");
    expect(travelled()).toBe(false);
    await router.navigate("/materials");
    expect(travelled()).toBe(true);
    await router.navigate(-1);
    await vi.waitFor(() => expect(router.state.location.pathname).toBe("/orders"));
    expect(travelled()).toBe(true);
    await router.navigate("/materials", { replace: true });
    expect(travelled()).toBe(false);
  });

  it("does nothing special when the shell is not shown, for example on the login page", async () => {
    const { router, travelled } = start();
    document.body.innerHTML = "";
    await router.navigate("/materials");
    expect(travelled()).toBe(false);
  });

  it("opens a page out of the clicked row and closes it into the same row", async () => {
    const layer = (selector: string) => document.querySelector<HTMLElement>(selector)!.style.getPropertyValue("view-transition-name");
    const { router } = start();
    document.querySelector("td")!.click();
    await router.navigate("/orders/1");
    expect([layer("tr"), layer("main")]).toEqual(["opened", "page"]);
    arriveOnPage("/orders");
    expect(layer("main")).toBe("opened");
    await router.navigate("/orders");
    expect([layer("tr"), layer("main")]).toEqual(["", "opened"]);
    vi.spyOn(document.querySelector("main")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 900, 700));
    vi.spyOn(document.querySelector("tr")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 900, 50));
    arriveOnPage("/orders/1");
    expect([layer("tr"), layer("main")]).toEqual(["opened", "page"]);
  });
});
