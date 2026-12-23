import { Select } from "../../components/Select";
import { DatePicker } from "../../components/DatePicker";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { apiFetch } from "../../api/client";
import type { CustomerOut, Page, PartOut, QuotationIn, QuotationOut } from "../../api/types";
import { itemsOf } from "../../components/api-helpers";
import { Avatar } from "../../components/Avatar";
import { DataTable, type Column } from "../../components/DataTable";
import { DaysLeft } from "../../components/DaysLeft";
import { Drawer } from "../../components/Dialog";
import { formatDate, formatNumber, nameLabel, typedNumber } from "../../components/format";
import { Money } from "../../components/Money";
import { PageHeader } from "../../components/PageHeader";
import { useCanSeePrices } from "../../components/roles";
import { errorText } from "../../components/server-text";
import { useText } from "../../i18n/locale";

const STATUS_FILTERS = [["open", "Open"], ["accepted", "Accepted"], ["expired", "Expired"], ["cancelled", "Cancelled"], ["", "All"]];

export function QuotationsPage() {
  const t = useText();
  const [editing, setEditing] = useState<QuotationOut | "new" | null>(null);
  const [statusFilter, setStatusFilter] = useState("open");
  const quotationsQuery = useQuery({ queryKey: ["quotations"], queryFn: () => apiFetch<QuotationOut[] | Page<QuotationOut>>("/quotations") });
  const customersQuery = useQuery({ queryKey: ["customers"], queryFn: () => apiFetch<CustomerOut[]>("/customers") });
  const partsQuery = useQuery({ queryKey: ["parts"], queryFn: () => apiFetch<PartOut[]>("/parts") });
  const customers = itemsOf(customersQuery.data);
  const parts = itemsOf(partsQuery.data);
  const customerName = (customerId: string) => customers.find((customer) => customer.id === customerId)?.name ?? "—";
  const partLabel = (partId: string) => { const part = parts.find((candidate) => candidate.id === partId); return part ? `${part.part_number} rev ${part.revision}` : "—"; };
  const quotations = itemsOf(quotationsQuery.data);
  const canSeePrices = useCanSeePrices();
  const valueOf = (quotation: QuotationOut) => Number(quotation.quantity) * Number(quotation.unit_price);
  const rows = quotations.filter((quotation) => !statusFilter || quotation.status === statusFilter);

  const largestValue = Math.max(1, ...rows.map(valueOf));

  const columns: Column<QuotationOut>[] = [
    { key: "number", header: "Quote", render: (quotation) => <strong className="nowrap">{quotation.quote_number}</strong>, sortValue: (quotation) => quotation.quote_number },
    { key: "customer", header: "Customer", render: (quotation) => <span className="person"><Avatar name={customerName(quotation.customer_id)} />{customerName(quotation.customer_id)}</span>, sortValue: (quotation) => customerName(quotation.customer_id) },
    { key: "part", header: "Part", render: (quotation) => <span className="nowrap">{partLabel(quotation.part_id)}</span> },
    { key: "quantity", header: "Quantity", align: "right", render: (quotation) => formatNumber(quotation.quantity) },
    { key: "price", header: "Unit price", align: "right", render: (quotation) => <span className="nowrap"><Money value={quotation.unit_price} /></span> },
    { key: "value", header: "Total value", hidden: !canSeePrices, render: (quotation) => (
      <span className="value-bar"><Money value={valueOf(quotation)} />
        <span aria-hidden="true"><i style={{ width: `${(valueOf(quotation) / largestValue) * 100}%` }} /></span></span>
    ), sortValue: valueOf },
    { key: "date", header: "Quoted date", render: (quotation) => quotation.status === "open" ? <DaysLeft date={quotation.quoted_due_date} /> : formatDate(quotation.quoted_due_date), sortValue: (quotation) => quotation.quoted_due_date ?? "9999" },
    { key: "status", header: "Status", hidden: Boolean(statusFilter), render: (quotation) => <span className={`badge${quotation.status === "open" ? " badge-action" : ""}`}>{t(nameLabel(quotation.status))}</span> },
    { key: "actions", header: "", render: (quotation) => (
      quotation.status === "open"
        ? <button type="button" className="link-button small" onClick={(event) => { event.stopPropagation(); setEditing(quotation); }}>{t("Edit")}</button>
        : null
    ) },
  ];

  return (
    <div>
      <PageHeader title={t("Quotations")} subtitle={t("Prices and dates promised to customers. A PO is checked against its quotation.")}
        actions={<button type="button" className="button button-primary" onClick={() => setEditing("new")}>{t("New quotation")}</button>} />
      <div className="segment-bar" role="group" aria-label={t("Status")}>
        {STATUS_FILTERS.map(([status, label]) => (
          <button key={status} type="button" className="segment-pill" aria-pressed={statusFilter === status} onClick={() => setStatusFilter(status)}>
            {t(label)} <span className="segment-pill-count">{quotationsQuery.data ? quotations.filter((quotation) => !status || quotation.status === status).length : "…"}</span>
          </button>
        ))}
      </div>
      <DataTable columns={columns} rows={rows} rowKey={(quotation) => quotation.id} isLoading={quotationsQuery.isPending}
        error={quotationsQuery.error} onRetry={() => void quotationsQuery.refetch()} emptyText={t("No quotations.")} caption={t("Quotations")} />
      <Drawer open={editing !== null} title={editing === "new" ? t("New quotation") : t("Edit quotation")} onClose={() => setEditing(null)} wide>
        {editing !== null ? <QuotationForm quotation={editing === "new" ? null : editing} customers={customers} parts={parts} onDone={() => setEditing(null)} /> : null}
      </Drawer>
    </div>
  );
}

function QuotationForm({ quotation, customers, parts, onDone }: {
  quotation: QuotationOut | null; customers: CustomerOut[]; parts: PartOut[]; onDone: () => void;
}) {
  const t = useText();
  const queryClient = useQueryClient();
  const [customerId, setCustomerId] = useState(quotation?.customer_id ?? "");
  const [partId, setPartId] = useState(quotation?.part_id ?? "");
  const [quantity, setQuantity] = useState(quotation?.quantity ?? "");
  const [unitPrice, setUnitPrice] = useState(quotation?.unit_price ?? "");
  const [dueDate, setDueDate] = useState(quotation?.quoted_due_date ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const customerParts = parts.filter((part) => !customerId || part.customer_id === customerId || part.customer_id === null);

  const save = useMutation({
    mutationKey: ["quotation"],
    mutationFn: (input: QuotationIn) => (quotation
      ? apiFetch(`/quotations/${quotation.id}`, { method: "PATCH", body: input })
      : apiFetch("/quotations", { method: "POST", body: input })),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ["quotations"] }); onDone(); },
  });

  function validate(): string | null {
    if (!customerId || !partId) return "Choose a customer and a part.";
    if ([quantity, unitPrice].some((text) => text.trim() && Number.isNaN(typedNumber(text)))) return "Enter a plain number, like 1500 or 2.5.";
    if (!(typedNumber(quantity) > 0)) return "Quantity must be more than 0.";
    if (!(typedNumber(unitPrice) > 0)) return "Unit price must be more than 0.";
    return null;
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const found = validate();
    setProblem(found);
    save.reset();
    if (!found && !queryClient.isMutating({ mutationKey: ["quotation"] })) save.mutate({ customer_id: customerId, part_id: partId, quantity: Number(quantity), unit_price: Number(unitPrice), quoted_due_date: dueDate || null });
  }

  return (
    <form onSubmit={submit} aria-label={t("Quotation")} noValidate>
      <div className="field">
        <label htmlFor="quote-customer">{t("Customer")}</label>
        <Select id="quote-customer" value={customerId} onChange={(event) => { setCustomerId(event.target.value); setPartId(""); }}>
          <option value="">{t("Choose…")}</option>
          {customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.name}</option>)}
        </Select>
      </div>
      <div className="field">
        <label htmlFor="quote-part">{t("Part")}</label>
        <Select id="quote-part" value={partId} onChange={(event) => setPartId(event.target.value)}>
          <option value="">{t("Choose…")}</option>
          {customerParts.map((part) => <option key={part.id} value={part.id}>{part.part_number} {t("rev")} {part.revision} · {part.description}</option>)}
        </Select>
      </div>
      <div className="grid-3">
        <div className="field"><label htmlFor="quote-quantity">{t("Quantity")}</label>
          <input id="quote-quantity" inputMode="numeric" value={quantity} onChange={(event) => setQuantity(event.target.value)} /></div>
        <div className="field"><label htmlFor="quote-price">{t("Unit price")}</label>
          <input id="quote-price" inputMode="decimal" value={unitPrice} onChange={(event) => setUnitPrice(event.target.value)} /></div>
        <div className="field"><label htmlFor="quote-date">{t("Delivery date")}</label>
          <DatePicker id="quote-date" value={dueDate} onChange={setDueDate} /></div>
      </div>
      {problem ? <p className="error-text" role="alert">{t(problem)}</p> : null}
      {save.isError ? <p className="error-text" role="alert">{t("Could not save:")} {errorText(save.error)}</p> : null}
      <div className="dialog-footer">
        <button type="button" className="button" onClick={onDone}>{t("Cancel")}</button>
        <button type="submit" className="button button-primary" disabled={save.isPending}>{quotation ? t("Save changes") : t("Create quotation")}</button>
      </div>
    </form>
  );
}
