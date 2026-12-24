// Extracted PO fields. In field-check mode only flagged fields can be edited.
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../../api/client";
import type { CustomerOut, ExtractedFieldOut, FieldCorrection } from "../../api/types";
import { formatNumber, nameLabel } from "../../components/format";
import { translate, useText } from "../../i18n/locale";
import { errorText, serverText } from "../../components/server-text";

const LOW_CONFIDENCE = 0.85;
const FIELD_LABELS: Record<string, string> = {
  po_number: "PO number", part_number: "Part number", unit_price: "Unit price", due_date: "Due date",
  delivery_address: "Delivery address", po_revision: "PO revision",
};
/** "lines[0].part_number" -> "Line 1 · Part number" (translated). */
export function fieldLabel(fieldName: string, t: (text: string, values?: Record<string, string>) => string = (text, values) => translate(text, values)) {
  const line = /^lines\[(\d+)\]\.(.+)$/.exec(fieldName);
  const name = line ? line[2] : fieldName;
  const label = FIELD_LABELS[name] ? t(FIELD_LABELS[name]) : nameLabel(name);
  return line ? `${t("Line {number}", { number: String(Number(line[1]) + 1) })} · ${label}` : label;
}

// Unsaved corrections stay on this computer until Confirm fields succeeds, so leaving the page loses nothing.
const draftKey = (orderId: string) => `field-check-draft:${orderId}`;
function readDraft(orderId?: string): Record<string, string> {
  if (!orderId) return {};
  try { return JSON.parse(localStorage.getItem(draftKey(orderId)) ?? "{}") as Record<string, string>; } catch { return {}; }
}
export function clearFieldDraft(orderId: string) { localStorage.removeItem(draftKey(orderId)); }
// Confirm works with these left empty (many POs have no revision or notes).
const OPTIONAL_FIELDS = new Set(["po_revision", "notes", "delivery_address"]);

/** For a customer that is not in the system yet: one button instead of a dead end. */
function NewCustomer({ orderId, name, disabled }: { orderId: string; name: string; disabled?: boolean }) {
  const t = useText();
  const queryClient = useQueryClient();
  const customersQuery = useQuery({ queryKey: ["customers"], queryFn: () => apiFetch<CustomerOut[]>("/customers") });
  const add = useMutation({
    mutationFn: () => apiFetch<CustomerOut>(`/orders/${orderId}/new-customer`, { method: "POST", body: { name } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["customers"] });
      void queryClient.invalidateQueries({ queryKey: ["orders", orderId] });
    },
  });
  if (add.isSuccess && add.data.name === name) {
    return <div className="corrected-note" role="status">{t("{name} was added as customer {code}. Now confirm the fields.", { name, code: add.data.code })}</div>;
  }
  const known = customersQuery.data?.some((customer) => [customer.name, customer.code].some((text) => text.trim().toLowerCase() === name.toLowerCase()));
  if (!name || !customersQuery.data || known) return null;
  return (
    <div className="corrected-note">
      {t("“{name}” is not a customer yet. Check the spelling first.", { name })}{" "}
      <button type="button" className="button button-small" data-testid="add-new-customer" disabled={disabled || add.isPending} onClick={() => add.mutate()}>
        {add.isPending ? t("Saving…") : t("Add as new customer")}
      </button>
      {add.isError ? <p className="error-text" role="alert">{errorText(add.error)}</p> : null}
    </div>
  );
}

export function FieldCheck({ orderId, fields, editable, saving, error, onConfirm, userName }: {
  orderId?: string;
  fields: ExtractedFieldOut[];
  editable: boolean;
  saving?: boolean;
  error?: string | null;
  onConfirm?: (corrections: FieldCorrection[]) => void;
  userName?: (userId: string | null) => string | undefined;
}) {
  const t = useText();
  const [edits, setEdits] = useState<Record<string, string>>(() => readDraft(orderId));
  useEffect(() => {
    if (!orderId) return;
    if (Object.keys(edits).length) localStorage.setItem(draftKey(orderId), JSON.stringify(edits));
    else localStorage.removeItem(draftKey(orderId));
  }, [orderId, edits]);
  const flaggedCount = fields.filter((field) => field.needs_check).length;

  function confirm() {
    const corrections = Object.entries(edits)
      .filter(([fieldId, value]) => {
        const field = fields.find(candidate => candidate.id === fieldId);
        return field?.needs_check && value !== (field.corrected_value ?? field.value ?? "");
      })
      .map(([fieldId, value]) => ({ field_id: fieldId, corrected_value: value }));
    onConfirm?.(corrections);
  }

  return (
    <div>
      {editable && flaggedCount > 0 ? (
        <div className="banner">{t(flaggedCount === 1 ? "1 field needs a check. Compare with the PO and correct if needed."
          : "{count} fields need a check. Compare with the PO and correct if needed.", { count: flaggedCount })}</div>
      ) : null}
      <table className="field-table">
        <thead><tr><th>{t("Field")}</th><th>{t("Value")}</th><th>{t("Confidence")}</th></tr></thead>
        <tbody>
          {fields.map((field) => {
            const confidence = Number(field.confidence);
            const shownValue = field.corrected_value ?? field.value ?? "";
            return (
              <tr key={field.id} className={field.needs_check ? "flagged" : undefined} data-guide={`field:${field.field_name}`}>
                <td>
                  {fieldLabel(field.field_name, t)}
                  {field.check_reason ? <div className="corrected-note">{serverText(field.check_reason)}</div> : null}
                  {editable && field.needs_check && OPTIONAL_FIELDS.has(field.field_name) ? (
                    <div className="corrected-note">{t("Optional. Leave empty if the PO has none.")}</div>
                  ) : null}
                  {editable && edits[field.id] !== undefined && edits[field.id] !== shownValue ? (
                    <div className="corrected-note">{t("Not saved yet. Kept on this computer until you confirm.")}</div>
                  ) : null}
                </td>
                <td data-guide={editable && field === fields.find((candidate) => candidate.needs_check) ? "field:first-check" : undefined}>
                  {editable && field.needs_check ? (
                    <input disabled={saving} aria-label={fieldLabel(field.field_name, t)} value={edits[field.id] ?? shownValue}
                      onChange={(event) => setEdits({ ...edits, [field.id]: event.target.value })} />
                  ) : (
                    <span data-field={field.field_name}>{shownValue || "—"}</span>
                  )}
                  {orderId && editable && field.needs_check && field.field_name === "customer_name" ? (
                    <NewCustomer orderId={orderId} name={(edits[field.id] ?? shownValue).trim()} disabled={saving} />
                  ) : null}
                  {field.corrected_by ? (
                    <div className="corrected-note">{t("Corrected by")} {userName?.(field.corrected_by) ?? "a user"} {t("(was “")}{field.value ?? "—"}”)</div>
                  ) : null}
                </td>
                <td className={confidence < LOW_CONFIDENCE ? "confidence-low" : undefined}>{formatNumber(confidence * 100)}%</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {editable ? (
        <>
          {error ? <p className="error-text" role="alert">{t("Could not save the field check:")} {error}</p> : null}
          <div className="dialog-footer">
            <button type="button" className="button button-primary" data-testid="field-check-confirm" data-guide="field-check-confirm" disabled={saving} onClick={confirm}>
              {saving ? t("Saving…") : t("Confirm fields")}
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}
