import { describe, expect, it } from "vitest";
import type { ExtractedFieldOut, OrderDetail } from "../../src/api/types";
import { poSheet } from "../../src/pages/order-detail/po-sheet";

const order = {
  order_number: "SO-1", po_number: "PO-1", customer_name: "Acme", due_date: "2026-12-30", delivery_address: "1 Jalan A", notes: null,
  lines: [{ id: "l", line_number: 1, part_number_text: "A-1", revision_text: "C", quantity: "500", unit_price: "9.00" }],
} as unknown as OrderDetail;
const field = (field_name: string, value: string | null, corrected_value: string | null = null, needs_check = false) =>
  ({ id: field_name, field_name, value, corrected_value, needs_check }) as ExtractedFieldOut;
const t = (text: string) => text;

describe("the paper on the clipboard", () => {
  it("prints corrected values, not the first reading", () => {
    const sheet = poSheet(order, [field("po_number", "PO-7", "PO-1"), field("customer_name", "Acme Sdn Bhd"),
      field("lines[0].quantity", "50", "500"), field("lines[0].unit_price", "9.00"), field("due_date", null, null, true)], t);
    expect(sheet.heading.value).toBe("PO-1");
    expect(sheet.below.value).toBe("Acme Sdn Bhd");
    expect(sheet.rows.map((row) => [row.value, row.flagged])).toEqual([["500", false], ["9.00", false], ["—", true]]);
    expect(sheet.lines).toBeUndefined();
  });

  it("sets several order lines as a table, in the order of the PO", () => {
    const line = (index: number) => [field(`lines[${index}].unit_price`, `${index}.50`), field(`lines[${index}].part_number`, `P-${index}`)];
    const sheet = poSheet(order, [...line(10), ...line(2), field("due_date", "2026-12-30")], t);
    expect(sheet.lines?.rows.map((row) => row.map((cell) => cell.value))).toEqual([["P-2", "—", "—", "2.50"], ["P-10", "—", "—", "10.50"]]);
    expect(sheet.rows).toHaveLength(1);
  });

  it("shows no price to a person who may not see the PO fields", () => {
    const sheet = poSheet(order, undefined, t);
    expect(sheet.lines?.columns).toEqual(["Part number", "Rev", "Quantity"]);
    expect(JSON.stringify(sheet)).not.toContain("9.00");
  });
});
