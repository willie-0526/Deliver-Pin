/**
 * Inventory Movement Ledger & Stock Integrity Helpers
 * - Explicit movement types: opening_stock, purchase, sale, customer_return, damaged, adjustment
 * - Preserves unit cost snapshots at movement time (never rewrites historical snapshots)
 * - Duplicate movement detection & negative-stock safeguard
 */

import type { InventoryMovement, InventoryMovementType, Product } from './types';
import { generateId } from './validation';

export interface MovementBuildInput {
  businessId: string;
  product: Product;
  type: InventoryMovementType;
  quantity: number; // Positive magnitude entered by user (signed automatically for sale/damaged, signed directly for adjustment)
  unitCostMinor?: number | null;
  reason: string;
  supplier?: string;
  referenceType?: InventoryMovement['referenceType'];
  referenceId?: string | null;
  actorUid: string;
  actorName: string;
  allowNegativeStock?: boolean;
  existingMovements?: InventoryMovement[];
  movementId?: string;
  timestamp?: number;
}

export interface MovementBuildResult {
  ok: boolean;
  error?: string;
  movement?: InventoryMovement;
  updatedProduct?: Product;
  warning?: string;
}

export const MOVEMENT_TYPE_LABELS: Record<InventoryMovementType, string> = {
  opening_stock: 'Opening stock',
  purchase: 'Purchase / Restock',
  sale: 'Sale',
  customer_return: 'Customer return',
  damaged: 'Damaged / Shrinkage',
  adjustment: 'Manual adjustment',
};

export function computeQuantityDelta(type: InventoryMovementType, rawQuantity: number): number {
  const qty = Number(rawQuantity);
  if (!Number.isFinite(qty) || qty === 0) return 0;
  switch (type) {
    case 'opening_stock':
    case 'purchase':
    case 'customer_return':
      return Math.abs(qty);
    case 'sale':
    case 'damaged':
      return -Math.abs(qty);
    case 'adjustment':
      return qty;
  }
}

export function isDuplicateMovement(
  existing: InventoryMovement[],
  candidate: Pick<InventoryMovement, 'id' | 'productId' | 'type' | 'referenceId' | 'referenceType'>
): boolean {
  if (existing.some((m) => m.id === candidate.id)) return true;
  if (
    candidate.referenceId &&
    candidate.referenceType &&
    candidate.referenceType !== 'manual' &&
    existing.some(
      (m) =>
        m.productId === candidate.productId &&
        m.type === candidate.type &&
        m.referenceType === candidate.referenceType &&
        m.referenceId === candidate.referenceId
    )
  ) {
    return true;
  }
  return false;
}

export function buildInventoryMovement(input: MovementBuildInput): MovementBuildResult {
  const {
    businessId,
    product,
    type,
    quantity,
    reason,
    supplier,
    referenceType = 'manual',
    referenceId = null,
    actorUid,
    actorName,
    allowNegativeStock = false,
    existingMovements = [],
  } = input;

  if (!product.trackInventory) {
    return { ok: false, error: `${product.name} does not track inventory.` };
  }

  const delta = computeQuantityDelta(type, quantity);
  if (delta === 0) {
    return { ok: false, error: 'Enter a non-zero quantity.' };
  }

  const id = input.movementId || generateId('inv_mv');
  if (isDuplicateMovement(existingMovements, { id, productId: product.id, type, referenceId, referenceType })) {
    return { ok: false, error: 'Duplicate inventory movement detected for this reference.' };
  }

  const previousStock = product.stockQuantity ?? 0;
  const newStock = Math.round((previousStock + delta) * 1000) / 1000;

  if (newStock < 0 && !allowNegativeStock) {
    return {
      ok: false,
      error: `Insufficient stock for ${product.name}. Available: ${previousStock} ${product.unit}, requested change: ${delta}.`,
    };
  }

  const now = input.timestamp ?? Date.now();
  const unitCostMinorSnapshot =
    input.unitCostMinor !== undefined ? input.unitCostMinor : product.costPriceMinor ?? null;

  const movement: InventoryMovement = {
    id,
    businessId,
    productId: product.id,
    productName: product.name,
    sku: product.sku || undefined,
    type,
    quantityDelta: delta,
    previousStock,
    newStock,
    unitCostMinorSnapshot,
    referenceType,
    referenceId,
    reason: reason.trim() || MOVEMENT_TYPE_LABELS[type],
    supplier: supplier?.trim() || undefined,
    actorUid,
    actorName: actorName || 'Team Member',
    timestamp: now,
    updatedAt: now,
    version: 1,
  };

  const updatedProduct: Product = {
    ...product,
    stockQuantity: newStock,
    updatedAt: now,
    updatedBy: actorUid,
    version: (product.version || 0) + 1,
  };

  const warning =
    newStock < 0
      ? `${product.name} stock went negative (${newStock} ${product.unit}). Reconcile on next stock count.`
      : product.reorderThreshold != null && newStock <= product.reorderThreshold
        ? `${product.name} is at or below reorder threshold (${newStock} ${product.unit}).`
        : undefined;

  return { ok: true, movement, updatedProduct, warning };
}

/**
 * Reconciles ledger closing stock for a single product against recorded movements.
 */
export function reconcileProductLedger(
  productId: string,
  movements: InventoryMovement[]
): {
  openingQty: number;
  purchasesQty: number;
  salesQty: number;
  returnsQty: number;
  damagedQty: number;
  adjustmentsQty: number;
  closingQty: number;
  movementCount: number;
} {
  let openingQty = 0;
  let purchasesQty = 0;
  let salesQty = 0;
  let returnsQty = 0;
  let damagedQty = 0;
  let adjustmentsQty = 0;
  let movementCount = 0;

  for (const m of movements) {
    if (m.productId !== productId) continue;
    movementCount++;
    switch (m.type) {
      case 'opening_stock':
        openingQty += m.quantityDelta;
        break;
      case 'purchase':
        purchasesQty += m.quantityDelta;
        break;
      case 'sale':
        salesQty += Math.abs(m.quantityDelta);
        break;
      case 'customer_return':
        returnsQty += m.quantityDelta;
        break;
      case 'damaged':
        damagedQty += Math.abs(m.quantityDelta);
        break;
      case 'adjustment':
        adjustmentsQty += m.quantityDelta;
        break;
    }
  }

  const closingQty =
    Math.round((openingQty + purchasesQty + returnsQty + adjustmentsQty - salesQty - damagedQty) * 1000) /
    1000;

  return {
    openingQty,
    purchasesQty,
    salesQty,
    returnsQty,
    damagedQty,
    adjustmentsQty,
    closingQty,
    movementCount,
  };
}

/**
 * Optional weighted-average unit cost calculation when receiving new stock.
 * Never mutates past sale or movement snapshots automatically.
 */
export function computeWeightedAverageCostMinor(
  currentQty: number,
  currentUnitCostMinor: number | null,
  incomingQty: number,
  incomingUnitCostMinor: number
): number {
  const safeCurrentQty = Math.max(0, currentQty);
  if (safeCurrentQty === 0 || currentUnitCostMinor === null || currentUnitCostMinor < 0) {
    return Math.max(0, Math.round(incomingUnitCostMinor));
  }
  const totalQty = safeCurrentQty + incomingQty;
  if (totalQty <= 0) return Math.max(0, Math.round(incomingUnitCostMinor));
  const totalValue = safeCurrentQty * currentUnitCostMinor + incomingQty * incomingUnitCostMinor;
  return Math.round(totalValue / totalQty);
}
