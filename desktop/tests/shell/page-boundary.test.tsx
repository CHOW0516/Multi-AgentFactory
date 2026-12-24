import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageBoundary } from "../../src/shell/PageBoundary";

const MISSING_FILE = "Failed to fetch dynamically imported module: http://server/app/assets/QuotationsPage-x.js";

function Broken({ message }: { message: string }): never {
  throw new Error(message);
}

function show(page: string, message: string | null, reload: () => void) {
  return <><nav>Menu</nav><PageBoundary page={page} reload={reload}>{message ? <Broken message={message} /> : <p>Orders list</p>}</PageBoundary></>;
}

describe("a page that breaks", () => {
  beforeEach(() => { sessionStorage.clear(); vi.spyOn(console, "error").mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it("loads the window again once when its file did not download", () => {
    const reload = vi.fn();
    render(show("/quotations", MISSING_FILE, reload)).unmount();
    expect(reload).toHaveBeenCalledTimes(1);

    render(show("/quotations", MISSING_FILE, reload));
    expect(reload).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("does not reload by itself for a mistake in the page", () => {
    const reload = vi.fn();
    render(show("/quotations", "x is undefined", reload));
    expect(screen.getByRole("alert")).toHaveTextContent("The page could not be loaded");
    expect(reload).not.toHaveBeenCalled();
  });

  it("keeps the menu, and the next page opens normally", () => {
    const view = render(show("/quotations", "x is undefined", vi.fn()));
    expect(screen.getByText("Menu")).toBeInTheDocument();
    view.rerender(show("/orders", null, vi.fn()));
    expect(screen.getByText("Orders list")).toBeInTheDocument();
  });
});
