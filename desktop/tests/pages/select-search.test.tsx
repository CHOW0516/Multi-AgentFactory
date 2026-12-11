import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { Select } from "../../src/components/Select";

const parts = ["CORAL-1154", "CORAL-2210", "PX-14", "PX-15", "BRK-100", "BRK-200", "SHAFT-9", "GEAR-3", "PIN-77"];

it("filters a long list as you type and picks the match", () => {
  const changed = vi.fn();
  render(<Select aria-label="Part" value="" onChange={(event) => changed(event.target.value)}>
    <option value="">Choose</option>
    {parts.map((part) => <option key={part} value={part}>{part}</option>)}
  </Select>);
  const field = screen.getByLabelText("Part");
  for (const key of "brk") fireEvent.keyDown(field, { key });
  expect(screen.getByTestId("select-search")).toHaveTextContent("Search: brk");
  expect(within(screen.getByRole("listbox")).getAllByRole("option").map((option) => option.textContent)).toEqual(["BRK-100", "BRK-200"]);
  fireEvent.keyDown(field, { key: "ArrowDown" });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(changed).toHaveBeenCalledWith("BRK-200");
});

it("Backspace widens the list again", () => {
  render(<Select aria-label="Part" defaultValue="">{parts.map((part) => <option key={part}>{part}</option>)}</Select>);
  const field = screen.getByLabelText("Part");
  fireEvent.keyDown(field, { key: "p" });
  fireEvent.keyDown(field, { key: "x" });
  expect(within(screen.getByRole("listbox")).getAllByRole("option")).toHaveLength(2);
  fireEvent.keyDown(field, { key: "Backspace" });
  expect(within(screen.getByRole("listbox")).getAllByRole("option").length).toBeGreaterThan(2);
});
