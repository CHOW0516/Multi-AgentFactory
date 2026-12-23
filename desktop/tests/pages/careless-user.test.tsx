// Mistakes a hurried person makes and failures the network makes: nothing typed is lost, nothing is sent twice.
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ApiError, registerMock } from "../../src/api/client";
import { Drawer } from "../../src/components/Dialog";
import { typedNumber } from "../../src/components/format";
import { DataTable } from "../../src/components/DataTable";
import { QueryState } from "../../src/components/QueryState";
import { errorText } from "../../src/components/server-text";
import { materials } from "../../src/components/mock-data";
import { MovementForm } from "../../src/pages/materials/MovementForm";
import { logInAs, renderPage } from "./helpers";

vi.mock("../../src/api/client", async (importOriginal) => (await import("./mock-api")).mockedClient(importOriginal));

function Form() {
  const [open, setOpen] = useState(true);
  const [, refresh] = useState(0);
  return (
    <>
      <button onClick={() => refresh((count) => count + 1)}>Refresh behind</button>
      <Drawer open={open} title="Quote" onClose={() => setOpen(false)}><input aria-label="Price" /></Drawer>
    </>
  );
}

describe("an open form", () => {
  it("keeps the focus when the page behind it refreshes", async () => {
    render(<Form />);
    await userEvent.type(screen.getByLabelText("Price"), "12");
    fireEvent.click(screen.getByText("Refresh behind"));
    await userEvent.keyboard("34");
    expect(screen.getByLabelText("Price")).toHaveValue("1234");
  });

  it("asks before Escape throws typed text away", async () => {
    render(<Form />);
    await userEvent.type(screen.getByLabelText("Price"), "12");
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.getByLabelText("Price")).toHaveValue("12");
    expect(screen.getByLabelText("Price")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.queryByLabelText("Price")).not.toBeInTheDocument();
  });

  it("keeps Tab inside, also after a click on an empty part", async () => {
    render(<Form />);
    const drawer = screen.getByRole("dialog");
    for (const shift of [false, false, false, true, true, true]) {
      await userEvent.tab({ shift });
      expect(drawer).toContainElement(document.activeElement as HTMLElement);
    }
    (document.activeElement as HTMLElement).blur();
    await userEvent.tab();
    expect(drawer).toContainElement(document.activeElement as HTMLElement);
  });

  it("closes at once when nothing was typed", async () => {
    render(<Form />);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByLabelText("Price")).not.toBeInTheDocument();
  });
});

describe("a failed refresh", () => {
  function Shown({ load }: { load: () => Promise<{ id: string }[]> }) {
    const query = useQuery({ queryKey: ["rows"], queryFn: load });
    return (
      <>
        <QueryState query={query}>{(rows) => <input aria-label="Note" defaultValue={rows[0].id} />}</QueryState>
        <DataTable rows={query.data} error={query.error} rowKey={(row) => row.id} columns={[{ key: "id", header: "Id", render: (row) => `row ${row.id}` }]} />
      </>
    );
  }
  async function shownAfter(error: Error) {
    const load = vi.fn().mockResolvedValueOnce([{ id: "a" }]).mockRejectedValue(error);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><Shown load={load} /></QueryClientProvider>);
    await userEvent.type(await screen.findByLabelText("Note"), "bc");
    await client.invalidateQueries();
  }

  it("keeps the page and what was typed, and says it may be old", async () => {
    await shownAfter(new ApiError(500, undefined));
    expect(await screen.findAllByText(/Could not refresh this/)).toHaveLength(2);
    expect(screen.getByLabelText("Note")).toHaveValue("abc");
    expect(screen.getByText("row a")).toBeInTheDocument();
  });

  it("hides what this person may no longer see", async () => {
    await shownAfter(new ApiError(403, "Not allowed"));
    await waitFor(() => expect(screen.queryByLabelText("Note")).not.toBeInTheDocument());
    expect(screen.queryByText("row a")).not.toBeInTheDocument();
  });
});

describe("plain messages", () => {
  it("names the box the server refused, never the raw answer", () => {
    const text = errorText(new ApiError(422, [{ type: "missing", loc: ["body", "quantity"], msg: "Field required" }]));
    expect(text).toMatch(/Check this and try again: Quantity/i);
    expect(errorText(new ApiError(500, undefined))).not.toMatch(/500|status/);
  });

  it("reads only plain numbers", () => {
    expect([typedNumber(" 1500 "), typedNumber("2.5")]).toEqual([1500, 2.5]);
    for (const text of ["", "1e5", "0x10", "1,5", "12abc", "Infinity"]) expect(typedNumber(text), text).toBeNaN();
  });
});

it("saves a stock movement once however fast the button is pressed", async () => {
  logInAs("store");
  const post = vi.fn(() => new Promise(() => {}));
  registerMock("POST", "/stock-movements", post);
  renderPage(<MovementForm materials={materials} />);
  await userEvent.type(screen.getByLabelText("Material code"), materials[0].code);
  await userEvent.type(screen.getByLabelText(/Quantity/), "5");
  await userEvent.type(screen.getByLabelText(/Reference/), "GRN-1");
  const save = screen.getByRole("button", { name: "Save movement" });
  fireEvent.click(save); fireEvent.click(save); fireEvent.click(save);
  await waitFor(() => expect(post).toHaveBeenCalled());
  expect(post).toHaveBeenCalledTimes(1);
});
