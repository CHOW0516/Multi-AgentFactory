import { ApiError, registerMock } from "../../api/client";
import type { CycleCountIn, PurchaseRequestIn, PurchaseRequestOut, StockMovementIn, StockMovementOut } from "../../api/types";
import { holds, materials, movements, orders, purchaseRequests, users } from "../../components/mock-data";

function refreshTotals(materialId: string) {
  const material = materials.find((candidate) => candidate.id === materialId);
  if (!material) return;
  material.available = String(Number(material.stock) - Number(material.held));
  material.warnings = material.warnings.filter((warning) => warning !== "Below minimum stock");
  if (Number(material.available) < Number(material.min_stock)) material.warnings.unshift("Below minimum stock");
}

registerMock("GET", "/materials", () => materials);
registerMock("GET", "/materials/:materialId", ({ params }) => {
  const material = materials.find((candidate) => candidate.id === params.materialId);
  if (!material) throw new ApiError(404, "Material not found");
  return material;
});
registerMock("GET", "/stock-movements", ({ query }) => {
  const materialId = query.get("material_id");
  return movements.filter((movement) => !materialId || movement.material_id === materialId)
    .sort((first, second) => second.created_at.localeCompare(first.created_at));
});
registerMock("POST", "/stock-movements", ({ body }) => {
  const input = body as StockMovementIn;
  const material = materials.find((candidate) => candidate.id === input.material_id);
  if (!material) throw new ApiError(404, "Material not found");
  const movement: StockMovementOut = {
    id: `0e000000-0000-4000-8000-${String(movements.length + 1).padStart(12, "0")}`, material_id: material.id,
    quantity: String(input.quantity), movement_type: input.movement_type, reference: input.reference ?? null, reason: input.reason ?? null,
    order_id: input.order_id ?? null, user_id: users[5].id, created_at: new Date().toISOString(),
  };
  movements.push(movement);
  material.stock = String(Number(material.stock) + Number(input.quantity));
  refreshTotals(material.id);
  return movement;
});
registerMock("GET", "/holds", () => holds);
registerMock("GET", "/purchase-requests", ({ query }) => {
  const materialId = query.get("material_id");
  return purchaseRequests.filter((request) => !materialId || request.material_id === materialId);
});
registerMock("GET", "/materials/:materialId/supply", ({ params }) => {
  const material = materials.find((candidate) => candidate.id === params.materialId);
  if (!material) throw new ApiError(404, "Material not found");
  const open = purchaseRequests.filter((request) => request.material_id === material.id);
  const onOrder = open.filter((request) => request.status === "sent").reduce((sum, request) => sum + Number(request.quantity), 0);
  const inDraft = open.filter((request) => request.status === "draft").reduce((sum, request) => sum + Number(request.quantity), 0);
  const suggested = Math.max(Math.ceil(175 + Number(material.min_stock) - Number(material.available) - onOrder - inDraft), 0);
  return {
    available: material.available, min_stock: material.min_stock, needed_by_orders: "175", orders: orders.slice(0, 7).map((order) => ({ order_id: order.id, order_number: order.order_number, needed: "25", due_date: order.due_date })),
    on_order: String(onOrder), in_draft: String(inDraft), next_arrival: open.find((request) => request.expected_arrival)?.expected_arrival ?? null,
    suggested_quantity: String(suggested), suggested_needed_by: null,
    suppliers: [{ supplier_id: "5a000000-0000-4000-8000-000000000001", supplier_name: "Metal Supply Sdn Bhd", lead_time_days: 7, unit_price: material.unit_cost }],
  };
});
registerMock("POST", "/purchase-requests", ({ body }) => {
  const input = body as PurchaseRequestIn;
  const material = materials.find((candidate) => candidate.id === input.material_id);
  if (!material) throw new ApiError(404, "Material not found");
  const request: PurchaseRequestOut = {
    id: `0f000000-0000-4000-8000-${String(purchaseRequests.length + 1).padStart(12, "0")}`, material_id: material.id,
    supplier_id: input.supplier_id ?? null, order_id: null, quantity: String(input.quantity), needed_by: input.needed_by ?? null,
    status: input.send ? "sent" : "draft", created_at: new Date().toISOString(), material_code: material.code, material_unit: material.unit,
    supplier_name: input.supplier_id ? "Metal Supply Sdn Bhd" : null, expected_arrival: input.send ? input.expected_on ?? null : null,
  };
  purchaseRequests.unshift(request);
  return request;
});
registerMock("POST", "/purchase-requests/:requestId/:action", ({ params, body }) => {
  const request = purchaseRequests.find((candidate) => candidate.id === params.requestId);
  if (!request) throw new ApiError(404, "Purchase request not found");
  const input = (body ?? {}) as { expected_on?: string; quantity?: string; supplier_id?: string };
  if (params.action === "send") { request.supplier_id = input.supplier_id ?? request.supplier_id; request.status = "sent"; request.expected_arrival = input.expected_on ?? request.expected_arrival ?? null; }
  if (params.action === "cancel") request.status = "cancelled";
  if (params.action === "receive") {
    if (request.status !== "sent") throw new ApiError(409, "Approve the purchase first");
    request.status = "received"; request.received_at = new Date().toISOString(); request.received_quantity = input.quantity ?? request.quantity;
    const material = materials.find((candidate) => candidate.id === request.material_id);
    if (material) { material.stock = String(Number(material.stock) + Number(request.received_quantity)); refreshTotals(material.id); }
  }
  return request;
});
registerMock("POST", "/cycle-counts", ({ body }) => {
  const input = body as CycleCountIn;
  const material = materials.find((candidate) => candidate.id === input.material_id);
  if (!material) throw new ApiError(404, "Material not found");
  material.stock = String(input.counted_quantity);
  material.last_counted_at = new Date().toISOString();
  material.warnings = material.warnings.filter((warning) => !warning.startsWith("Not counted"));
  refreshTotals(material.id);
  return material;
});
registerMock("GET", "/material-use", () => []);
