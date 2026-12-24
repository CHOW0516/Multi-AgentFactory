import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useParams } from "react-router-dom";
import { apiFetch } from "../../api/client";
import type { MaterialOut, MaterialSupplyOut, Page, PurchaseRequestOut, StockMovementOut } from "../../api/types";
import { itemsOf } from "../../components/api-helpers";
import { DataTable, type Column } from "../../components/DataTable";
import { formatDateTime, formatNumber, timeSince } from "../../components/format";
import { serverText } from "../../components/server-text";
import { Money } from "../../components/Money";
import { PageHeader } from "../../components/PageHeader";
import { QueryState } from "../../components/QueryState";
import { useCan, useCanSeePrices } from "../../components/roles";
import { StockBar } from "../../components/StockBar";
import { MovementForm } from "../materials/MovementForm";
import { OrderMoreForm, PurchaseTable, SupplySummary } from "../materials/Purchases";
import { MOVEMENT_LABELS } from "../materials/movement-rules";
import { useText } from "../../i18n/locale";
import { StockHistory } from "./StockHistory";
import { nameText } from "../../i18n/names";

export function MaterialDetailPage() {
  const t = useText();
  const { materialId = "" } = useParams();
  const canEdit = useCan("materials.manage");
  const canSeePrices = useCanSeePrices();
  const materialQuery = useQuery({ queryKey: ["materials", materialId], queryFn: () => apiFetch<MaterialOut>(`/materials/${materialId}`) });
  const movementsQuery = useQuery({
    queryKey: ["stock-movements", materialId],
    queryFn: () => apiFetch<StockMovementOut[] | Page<StockMovementOut>>(`/stock-movements?material_id=${materialId}`),
  });
  const supplyQuery = useQuery({ queryKey: ["materials", materialId, "supply"], queryFn: () => apiFetch<MaterialSupplyOut>(`/materials/${materialId}/supply`) });
  const purchasesQuery = useQuery({
    queryKey: ["purchase-requests", materialId],
    queryFn: () => apiFetch<PurchaseRequestOut[] | Page<PurchaseRequestOut>>(`/purchase-requests?material_id=${materialId}`),
  });
  const [ordering, setOrdering] = useState(false);

  const columns: Column<StockMovementOut>[] = [
    { key: "when", header: "When", render: (movement) => formatDateTime(movement.created_at), sortValue: (movement) => movement.created_at },
    { key: "type", header: "Type", render: (movement) => t(MOVEMENT_LABELS[movement.movement_type] ?? movement.movement_type) },
    { key: "quantity", header: "Quantity", align: "right", render: (movement) => (
      <span className={Number(movement.quantity) < 0 ? "mismatch" : undefined}>{Number(movement.quantity) > 0 ? "+" : ""}{formatNumber(movement.quantity, 0)}</span>
    ) },
    { key: "reference", header: "Reference", render: (movement) => movement.reference ?? "—" },
    { key: "reason", header: "Reason", render: (movement) => movement.reason ?? "—" },
  ];

  return (
    <QueryState query={materialQuery}>
      {(material) => (
        <div className="stack">
          <PageHeader title={`${material.code}`} subtitle={nameText(material.name)} />
          {material.warnings.length > 0 ? <div className="banner banner-warning">{material.warnings.map(serverText).join(" ")}</div> : null}
          <div className="card compact material-shelf">
            <StockBar material={material} />
            <dl>
              <div><dt>{t("Stock")}</dt><dd>{formatNumber(material.stock)} {material.unit}</dd></div>
              <div><dt>{t("Last counted")}</dt><dd>{material.last_counted_at ? t("{time} ago", { time: timeSince(material.last_counted_at) }) : t("Never")}</dd></div>
              {canSeePrices ? <div><dt>{t("Unit cost")}</dt><dd><Money value={material.unit_cost} /></dd></div> : null}
            </dl>
          </div>
          {supplyQuery.data ? <SupplySummary material={material} supply={supplyQuery.data} /> : null}
          <StockHistory material={material} movements={itemsOf(movementsQuery.data)} />
          <section aria-label={t("Purchase history")} className="stack" data-guide="field:purchase-history">
            <div className="page-actions" style={{ justifyContent: "space-between" }}>
              <h2 className="section-title">{t("Purchase history")}</h2>
              {canEdit && supplyQuery.data && !ordering
                ? <button type="button" className="button button-primary" data-guide="order-more" onClick={() => setOrdering(true)}>{t("Order more")}</button> : null}
            </div>
            {ordering && supplyQuery.data ? <OrderMoreForm material={material} supply={supplyQuery.data} onDone={() => setOrdering(false)} /> : null}
            <PurchaseTable requests={itemsOf(purchasesQuery.data)} showMaterial={false} isLoading={purchasesQuery.isPending}
              error={purchasesQuery.error} onRetry={() => void purchasesQuery.refetch()} />
          </section>
          <div className={canEdit ? "split-view" : undefined}>
            <section aria-label={t("Movement history")}>
              <h2 className="section-title">{t("Movement history")}</h2>
              <DataTable columns={columns} rows={itemsOf(movementsQuery.data)} rowKey={(movement) => movement.id}
                isLoading={movementsQuery.isPending} error={movementsQuery.error} onRetry={() => void movementsQuery.refetch()}
                emptyText={t("No movements yet.")} caption={t("Movement history")} />
            </section>
            {canEdit ? (
              <section className="card compact" aria-label={t("Record a movement")}>
                <h2 className="section-title">{t("Record a movement")}</h2>
                <MovementForm materials={[material]} presetCode={material.code} />
              </section>
            ) : null}
          </div>
        </div>
      )}
    </QueryState>
  );
}
