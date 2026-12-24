// What the 3D clipboards show on their paper. Always the order's own values: a corrected field wins over the first reading,
// as in the table beside it, and nothing is calculated or made up.
import type { ExtractedFieldOut, OrderDetail } from "../../api/types";
import type { SheetFacts, SheetValue } from "../../solid/step-objects";
import { fieldLabel } from "./FieldCheck";

type Translate = (text: string, values?: Record<string, string>) => string;
const LINE_COLUMNS = [["part_number", "Part number"], ["revision", "Rev"], ["quantity", "Quantity"], ["unit_price", "Unit price"]] as const;

/** A drawing on the screen: one of this order, or one from an earlier order. */
export interface ShownDrawing { path: string; name: string; revision?: string | null }

/** `fields` is undefined for a person who may not see prices. */
export function poSheet(order: OrderDetail, fields: ExtractedFieldOut[] | undefined, t: Translate): SheetFacts {
  const written = (value: string | null | undefined, flagged = false): SheetValue => ({ value: value || "—", flagged });
  const lineFields = new Map<number, Map<string, SheetValue>>();
  const rows: (SheetFacts["rows"][number] & { ofLine: boolean })[] = [];
  let heading = written(order.po_number);
  let below = written(order.customer_name ?? order.customer_hint);
  for (const field of fields ?? []) {
    const value = written(field.corrected_value ?? field.value, field.needs_check);
    const line = /^lines\[(\d+)\]\.(.+)$/.exec(field.field_name);
    if (line) lineFields.set(Number(line[1]), (lineFields.get(Number(line[1])) ?? new Map()).set(line[2], value));
    if (field.field_name === "po_number") heading = value;
    else if (field.field_name === "customer_name" || field.field_name === "customer") below = value;
    else rows.push({ label: fieldLabel(field.field_name, t), ...value, ofLine: Boolean(line) });
  }
  const sheet = { title: t("Purchase order"), heading, below, rows };
  const table = (columns: readonly (readonly [string, string])[], lines: SheetValue[][]) =>
    ({ columns: columns.map(([, label]) => t(label)), rows: lines, more: t("And {count} more lines") });
  if (!fields?.length) {
    return {
      ...sheet,
      rows: [["Due date", order.due_date], ["Delivery address", order.delivery_address], ["Notes", order.notes]]
        .filter(([, value]) => value).map(([label, value]) => ({ label: t(label!), ...written(value) })),
      lines: table(LINE_COLUMNS.slice(0, 3), order.lines.map((line) => [line.part_number_text, line.revision_text, line.quantity].map((value) => written(value)))),
    };
  }
  if (lineFields.size < 2) return sheet;
  return {
    ...sheet,
    rows: rows.filter((row) => !row.ofLine),
    lines: table(LINE_COLUMNS, [...lineFields].sort(([one], [other]) => one - other)
      .map(([, values]) => LINE_COLUMNS.map(([name]) => values.get(name) ?? written(null)))),
  };
}

export function drawingSheet(drawing: ShownDrawing, order: OrderDetail, t: Translate): SheetFacts {
  const joined = (values: (string | null)[]) => [...new Set(values.filter(Boolean))].join(", ");
  return {
    title: t("Drawing"),
    heading: { value: drawing.name },
    below: { value: order.order_number },
    rows: [
      ["Revision", drawing.revision], ["Part number", joined(order.lines.map((line) => line.part_number_text))],
      ["Quantity", order.lines.map((line) => line.quantity).join(", ")], ["Customer", order.customer_name], ["PO number", order.po_number],
    ].filter(([, value]) => value).map(([label, value]) => ({ label: t(label!), value: value! })),
  };
}
