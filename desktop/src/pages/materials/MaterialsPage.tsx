import { Select } from "../../components/Select";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { MaterialOut, OrderSummary, Page, PurchaseRequestOut, StockHoldOut } from "../../api/types";
import { itemsOf } from "../../components/api-helpers";
import { DataTable, type Column } from "../../components/DataTable";
import { Drawer } from "../../components/Dialog";
import { formatDateTime, formatNumber, timeSince, typedNumber } from "../../components/format";
import { errorText, serverText } from "../../components/server-text";
import { Money } from "../../components/Money";
import { useListPlace, useUrlSearch } from "../../components/list-place";
import { PageHeader } from "../../components/PageHeader";
import { StockBar, stockLevel, type StockLevel } from "../../components/StockBar";
import { useCan, useCanSeePrices } from "../../components/roles";
import { Icon } from "../../shell/icons";
import { MaterialUsedTab } from "./MaterialUsed";
import { MovementForm } from "./MovementForm";
import { PurchaseTable } from "./Purchases";
import { useText } from "../../i18n/locale";
import { nameText } from "../../i18n/names";

type Tab = "stock" | "holds" | "used" | "shortages" | "count";
const TAB_LABELS: Record<Tab, string> = { stock: "Stock", holds: "Holds", used: "Material used", shortages: "Shortages and purchases", count: "Cycle count" };

export function MaterialsPage() {
  const t = useText();
  const navigate = useNavigate();
  const canCount = useCan("materials.count");
  const [params, setParams] = useSearchParams();
  const requested = params.get("tab");
  const tab = requested === "shortages" || requested === "holds" || requested === "used" || (requested === "count" && canCount) ? requested : "stock";
  function setTab(value: Tab) {
    const next = new URLSearchParams(params);
    next.set("tab", value);
    setParams(next, { replace: true });
  }
  const [movementOpen, setMovementOpen] = useState(false);
  const { search, setSearch } = useUrlSearch(params, setParams);
  const place = useListPlace("materials");
  const canEdit = useCan("materials.manage");
  const canSeePrices = useCanSeePrices();
  const materialsQuery = useQuery({ queryKey: ["materials"], queryFn: () => apiFetch<MaterialOut[] | Page<MaterialOut>>("/materials") });
  const materials = itemsOf(materialsQuery.data);
  const codeOf = (materialId: string) => materials.find((material) => material.id === materialId)?.code ?? "—";
  const visibleMaterials = materials.filter((material) => `${material.code} ${material.name} ${nameText(material.name)}`.toLowerCase().includes(search.trim().toLowerCase()));

  const stockColumns: Column<MaterialOut>[] = [
    { key: "code", header: "Code", render: (material) => <strong className="mono">{material.code}</strong>, sortValue: (material) => material.code },
    { key: "name", header: "Name", render: (material) => nameText(material.name), sortValue: (material) => nameText(material.name) },
    { key: "stock", header: "Stock", align: "right", render: (material) => `${formatNumber(material.stock)} ${material.unit}`, sortValue: (material) => Number(material.stock) },
    { key: "available", header: "Available", render: (material) => <StockBar material={material} />, sortValue: (material) => Number(material.available) },
    { key: "cost", header: "Unit cost", align: "right", hidden: !canSeePrices, render: (material) => <Money value={material.unit_cost} /> },
    { key: "counted", header: "Last counted", render: (material) => (material.last_counted_at ? t("{time} ago", { time: timeSince(material.last_counted_at) }) : t("Never")),
      sortValue: (material) => material.last_counted_at ?? "" },
    {
      key: "warnings", header: "", render: (material) => (material.warnings.length > 0
        ? (
          <span className="badge badge-warn inline-icon" data-tooltip={material.warnings.map(serverText).join(" ")} aria-label={material.warnings.map(serverText).join(" ")}>
            <Icon name="warning" size={12} /> {material.warnings.length}
          </span>
        ) : null),
    },
  ];

  return (
    <div>
      <PageHeader title={t("Materials")} subtitle={t("Stock, holds for orders, shortages and counts.")}
        actions={canEdit ? <button type="button" className="button button-primary" onClick={() => setMovementOpen(true)}>{t("Record movement")}</button> : null} />
      {materials.length > 0 ? (
        <StockHealth materials={materials} />
      ) : null}
      <div className="tabs" role="tablist" aria-label={t("Material views")}>
        {(Object.keys(TAB_LABELS) as Tab[]).filter((key) => key !== "count" || canCount).map((key) => (
          <button key={key} type="button" role="tab" className="tab" aria-selected={tab === key} onClick={() => setTab(key)}>{t(TAB_LABELS[key])}</button>
        ))}
      </div>
      {tab === "stock" ? (
        <>
          <div className="filter-bar" role="search">
            <div className="field">
              <label htmlFor="material-search">{t("Search")}</label>
              <input id="material-search" placeholder={t("Code or name")} value={search} onChange={(event) => setSearch(event.target.value)} />
            </div>
          </div>
          <DataTable columns={stockColumns} rows={visibleMaterials} rowKey={(material) => material.id}
            onRowClick={(material) => navigate(`/materials/${material.id}`)}
            rowClassName={(material) => (material.warnings.length > 0 ? "row-warning" : "")}
            isLoading={materialsQuery.isPending} error={materialsQuery.error} onRetry={() => void materialsQuery.refetch()}
            place={place} emptyText={t("No materials found.")} caption={t("Material stock")} guide="material-rows" />
        </>
      ) : null}
      {tab === "holds" ? <HoldsTab codeOf={codeOf} /> : null}
      {tab === "used" ? <MaterialUsedTab /> : null}
      {tab === "shortages" ? <ShortagesTab materials={materials} /> : null}
      {tab === "count" && canCount ? <CycleCountTab materials={materials} /> : null}
      <Drawer open={movementOpen} title={t("Record a stock movement")} onClose={() => setMovementOpen(false)}>
        <MovementForm materials={materials} />
      </Drawer>
    </div>
  );
}

const LEVEL_LABELS: Record<StockLevel, string> = { good: "Enough", tight: "Getting low", low: "Below minimum" };

/** One square per material, coloured by how its free stock compares with its minimum. */
function StockHealth({ materials }: { materials: MaterialOut[] }) {
  const t = useText();
  const levels: StockLevel[] = ["low", "tight", "good"];
  const warned = materials.filter((material) => material.warnings.length > 0).length;
  return (
    <section className="card compact stock-health" aria-label={t("Stock health")}>
      <div className="stock-health-map">
        {levels.flatMap((level) => materials.filter((material) => stockLevel(material) === level).map((material) => (
          <Link key={material.id} to={`/materials/${material.id}`} data-level={level}
            aria-label={`${material.code}: ${t(LEVEL_LABELS[level])}${material.warnings.length ? `, ${t("count warning")}` : ""}`}
            data-tooltip={[`${material.code} · ${nameText(material.name)}`, ...material.warnings.map(serverText)].join(" · ")}>
            {material.warnings.length ? <Icon name="warning" size={18} /> : null}
          </Link>
        )))}
      </div>
      <ul className="stock-health-key">
        {levels.map((level) => (
          <li key={level} data-level={level}><i /><strong>{materials.filter((material) => stockLevel(material) === level).length}</strong> {t(LEVEL_LABELS[level])}</li>
        ))}
        {warned > 0 ? <li className="inline-icon-warn"><Icon name="warning" size={14} /><strong>{warned}</strong> {t("Count warnings")}</li> : null}
      </ul>
    </section>
  );
}

function HoldsTab({ codeOf }: { codeOf: (materialId: string) => string }) {
  const t = useText();
  const holdsQuery = useQuery({ queryKey: ["materials", "holds"], queryFn: () => apiFetch<StockHoldOut[] | Page<StockHoldOut>>("/holds") });
  const ordersQuery = useQuery({ queryKey: ["orders", "all"], queryFn: () => apiFetch<Page<OrderSummary>>("/orders?page_size=200") });
  const orderNumber = (orderId: string) => ordersQuery.data?.items.find((order) => order.id === orderId)?.order_number ?? orderId.slice(0, 8);
  const columns: Column<StockHoldOut>[] = [
    { key: "material", header: "Material", render: (hold) => codeOf(hold.material_id) },
    { key: "order", header: "Order", render: (hold) => orderNumber(hold.order_id) },
    { key: "quantity", header: "Quantity", align: "right", render: (hold) => formatNumber(hold.quantity) },
    { key: "type", header: "Type", render: (hold) => (hold.hold_type === "firm" ? <span className="badge">{t("Firm")}</span> : <span className="badge badge-action">{t("Temporary")}</span>) },
    { key: "expires", header: "Expires", render: (hold) => formatDateTime(hold.expires_at), sortValue: (hold) => hold.expires_at ?? "9999" },
  ];
  return <DataTable columns={columns} rows={itemsOf(holdsQuery.data)} rowKey={(hold) => hold.id} isLoading={holdsQuery.isPending}
    error={holdsQuery.error} onRetry={() => void holdsQuery.refetch()} emptyText={t("No stock is held.")} caption={t("Stock holds")} />;
}

function ShortagesTab({ materials }: { materials: MaterialOut[] }) {
  const t = useText();
  const requestsQuery = useQuery({ queryKey: ["purchase-requests", "all"], queryFn: () => apiFetch<PurchaseRequestOut[] | Page<PurchaseRequestOut>>("/purchase-requests") });
  const short = materials.filter((material) => Number(material.available) < Number(material.min_stock));
  const [showClosed, setShowClosed] = useState(false);
  const requests = itemsOf(requestsQuery.data).filter((request) => showClosed || request.status === "draft" || request.status === "sent");
  return (
    <div className="stack">
      <section className="card compact" aria-label={t("Below minimum stock")}>
        <h2 className="section-title">{t("Below minimum (")}{short.length})</h2>
        {short.length === 0 ? <p className="muted small">{t("Every material is above its minimum.")}</p> : (
          <ul className="shortage-list">{short.map((material) => (
            <li key={material.id}>
              <span><Link to={`/materials/${material.id}`}><strong className="mono">{material.code}</strong></Link> <small className="muted">{nameText(material.name)}</small></span>
              <StockBar material={material} />
            </li>
          ))}</ul>
        )}
      </section>
      <section aria-label={t("Purchase requests")}>
        <div className="page-actions" style={{ justifyContent: "space-between" }}>
          <h2 className="section-title">{t("Purchase history")}</h2>
          <label className="small"><input type="checkbox" checked={showClosed} onChange={(event) => setShowClosed(event.target.checked)} /> {t("Show received and cancelled")}</label>
        </div>
        <p className="small muted">{t("To order more of a material, open it and press Order more.")}</p>
        <PurchaseTable requests={requests} showMaterial isLoading={requestsQuery.isPending}
          error={requestsQuery.error} onRetry={() => void requestsQuery.refetch()} />
      </section>
    </div>
  );
}

function CycleCountTab({ materials }: { materials: MaterialOut[] }) {
  const t = useText();
  const queryClient = useQueryClient();
  const [materialId, setMaterialId] = useState("");
  const [counted, setCounted] = useState("");
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const material = materials.find((candidate) => candidate.id === materialId);
  const save = useMutation({
    mutationFn: () => apiFetch("/cycle-counts", { method: "POST", body: { material_id: materialId, counted_quantity: typedNumber(counted), note: note.trim() || null } }),
    onSuccess: () => { setCounted(""); setNote(""); void queryClient.invalidateQueries({ queryKey: ["materials"] }); },
  });
  // Oldest counts first: these need counting most.
  const byOldestCount = [...materials].sort((first, second) => (first.last_counted_at ?? "").localeCompare(second.last_counted_at ?? ""));

  function submit(event: FormEvent) {
    event.preventDefault();
    save.reset(); // "Count saved" of the last count must not stand beside this one's problem
    if (!material) { setProblem("Choose a material."); return; }
    if (!(typedNumber(counted) >= 0)) { setProblem("Enter the counted quantity (0 or more)."); return; }
    setProblem(null);
    save.mutate();
  }

  const difference = material && counted !== "" ? typedNumber(counted) - Number(material.stock) : null;
  return (
    <form className="card compact" style={{ maxWidth: 520 }} onSubmit={submit} aria-label={t("Cycle count")} noValidate>
      <div className="field" data-guide="field:count-material">
        <label htmlFor="count-material">{t("Material (oldest count first)")}</label>
        <Select alwaysSearchable id="count-material" value={materialId} disabled={save.isPending} onChange={(event) => {
          if (event.target.value === materialId) return;
          setMaterialId(event.target.value);
          setCounted("");
          setNote("");
          setProblem(null);
          save.reset();
        }}>
          <option value="">{t("Choose…")}</option>
          {byOldestCount.map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {candidate.code} · {nameText(candidate.name)} {t("· counted")} {candidate.last_counted_at ? t("{time} ago", { time: timeSince(candidate.last_counted_at) }) : t("never")}
            </option>
          ))}
        </Select>
      </div>
      <div className="field" data-guide="field:count-quantity">
        <label htmlFor="count-quantity">{t("Counted quantity")}{material ? ` (${material.unit})` : ""}</label>
        <input id="count-quantity" inputMode="decimal" value={counted} onChange={(event) => { setCounted(event.target.value); if (!save.isIdle && !save.isPending) save.reset(); }} />
        {difference !== null && !Number.isNaN(difference) ? (
          <span className={`small${difference !== 0 ? " mismatch" : " muted"}`}>
            {t("System says")} {formatNumber(material?.stock)}{t("; difference")} {difference > 0 ? "+" : ""}{formatNumber(difference)}
          </span>
        ) : null}
      </div>
      <div className="field">
        <label htmlFor="count-note">{t("Note")}</label>
        <input id="count-note" value={note} onChange={(event) => setNote(event.target.value)} />
      </div>
      {problem ? <p className="error-text" role="alert">{t(problem)}</p> : null}
      {save.isSuccess ? <p className="small inline-icon inline-icon-ok" role="status"><Icon name="check" size={13} /> {t("Count saved.")}</p> : null}
      {save.isError ? <p className="error-text" role="alert">{t("Could not save:")} {errorText(save.error)}</p> : null}
      <button type="submit" className="button button-primary" data-guide="count-save" disabled={save.isPending}>{t("Save count")}</button>
    </form>
  );
}
