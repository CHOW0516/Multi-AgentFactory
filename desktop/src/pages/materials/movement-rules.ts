// Validation and sign rules for stock movements (store forms).
import { typedNumber } from "../../components/format";
import { translate } from "../../i18n/locale";
import type { MaterialOut, MovementType, StockMovementIn, StockMovementOut } from "../../api/types";

export interface MovementDraft {
  materialCode: string;
  movementType: MovementType;
  quantity: string;
  adjustDirection: "add" | "remove";
  reference: string;
  reason: string;
  orderId: string; // only for a return
}

export interface OrderOut { orderId: string; name: string; quantity: number }

/** The orders that still have some of this material out, and how much each may bring back. */
export function ordersWithMaterialOut(movements: StockMovementOut[]): OrderOut[] {
  const orders = new Map<string, OrderOut>();
  for (const { order_id, movement_type, quantity, reference } of movements) {
    if (!order_id || (movement_type !== "issue" && movement_type !== "return")) continue;
    const order = orders.get(order_id) ?? { orderId: order_id, name: "", quantity: 0 };
    // The app writes the order number as the reference when it takes material for an order.
    if (movement_type === "issue" && reference) order.name = reference;
    order.quantity = Math.round((order.quantity - Number(quantity)) * 1000) / 1000;
    orders.set(order_id, order);
  }
  return [...orders.values()].filter((order) => order.quantity > 0);
}

export const MOVEMENT_LABELS: Record<MovementType, string> = {
  receive: "Receive (goods in)", issue: "Issue to production", scrap: "Scrap", return: "Return to stock", adjust: "Adjust (count difference)",
};

/** Field name -> problem. Empty object means the draft is valid. */
export function validateMovement(draft: MovementDraft, materials: MaterialOut[], takenOut?: number): Record<string, string> {
  const problems: Record<string, string> = {};
  const material = materials.find((candidate) => candidate.code.toLowerCase() === draft.materialCode.trim().toLowerCase());
  if (!draft.materialCode.trim()) problems.materialCode = translate("Scan or type a material code.");
  else if (!material) problems.materialCode = translate("No material with this code.");
  const quantity = typedNumber(draft.quantity);
  if (Number.isNaN(quantity)) problems.quantity = translate("Enter a plain number, like 1500 or 2.5.");
  else if (quantity <= 0) problems.quantity = translate("Quantity must be more than 0.");
  else if (material && (draft.movementType === "issue" || draft.movementType === "scrap" || (draft.movementType === "adjust" && draft.adjustDirection === "remove"))
    && quantity > Number(material.stock)) problems.quantity = translate("Only {stock} {unit} in stock.", { stock: material.stock, unit: material.unit });
  else if (takenOut !== undefined && quantity > takenOut) problems.quantity = translate("This is more than the order took out: {quantity} {unit}.", { quantity: takenOut, unit: material?.unit ?? "" });
  if ((draft.movementType === "scrap" || draft.movementType === "adjust") && !draft.reason.trim()) problems.reason = translate("A reason is needed for scrap and adjustments.");
  if (draft.movementType === "receive" && !draft.reference.trim()) problems.reference = translate("Enter the delivery note or GRN number.");
  return problems;
}

/** Stock goes up for receive/return/adjust-add and down for issue/scrap/adjust-remove. */
export function signedQuantity(draft: MovementDraft): number {
  const quantity = Math.abs(Number(draft.quantity));
  const removes = draft.movementType === "issue" || draft.movementType === "scrap" || (draft.movementType === "adjust" && draft.adjustDirection === "remove");
  return removes ? -quantity : quantity;
}

export function toMovementRequest(draft: MovementDraft, material: MaterialOut): StockMovementIn {
  return {
    material_id: material.id, movement_type: draft.movementType, quantity: signedQuantity(draft),
    reference: draft.reference.trim() || null, reason: draft.reason.trim() || null,
    order_id: draft.orderId || null,
  };
}
