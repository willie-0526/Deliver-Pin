/**
 * Order-to-Sale Conversion & Payment Reconciliation Engine
 *
 * Guarantees:
 *  - An order is NOT a completed sale until fulfilled.
 *  - Conversion is deterministic, idempotent, and safe under retries/concurrency.
 *  - Preserves exact line items, discounts, historical unitCostMinorSnapshot, and payment IDs.
 *  - Never duplicates payments or double-counts customer outstanding balance on conversion.
 *  - Inventory deductions use deterministic movement IDs so stock is never deducted twice.
 */

import { computePaymentStatus } from './money';
import { buildInventoryMovement } from './inventory';
import { generateId, generateSequenceNumber } from './validation';
import type {
  Delivery,
  DeliveryCollectionRecord,
  InventoryMovement,
  Order,
  PaymentMethod,
  PaymentRecord,
  Product,
  Sale,
} from './types';

export interface ConversionResult {
  sale: Sale;
  order: Order;
  alreadyConverted: boolean;
  inventoryMovements: InventoryMovement[];
  updatedProducts: Product[];
}

export interface ApplyPaymentResult {
  paymentHistory: PaymentRecord[];
  amountPaidMinor: number;
  paymentStatus: Sale['paymentStatus'];
  customerBalanceDeltaMinor: number;
  applied: boolean;
  alreadyApplied: boolean;
  appliedAmountMinor: number;
  overpaymentMinor: number;
}

/**
 * Deterministic ID derived from order ID so concurrent retries on different devices
 * converge on the exact same Sale document ID when converting the same order.
 */
export function getDeterministicSaleIdForOrder(orderId: string): string {
  return `sale_from_${orderId}`;
}

/**
 * Deterministic movement ID for order-conversion stock deduction so retrying conversion
 * never creates a second negative inventory movement for the same line item.
 */
export function getDeterministicConversionMovementId(orderId: string, lineItemId: string): string {
  return `mv_ordconv_${orderId}_${lineItemId}`;
}

/**
 * Computes net paid minor units from a deduplicated list of PaymentRecords (accounting for refunds).
 */
export function computeNetPaidFromPayments(payments: PaymentRecord[], totalMinor: number): number {
  const safeTotal = Math.max(0, Math.round(totalMinor));
  const seen = new Set<string>();
  let netPaid = 0;
  const ordered = [...payments].sort((a, b) => (a.recordedAt || 0) - (b.recordedAt || 0));
  for (const p of ordered) {
    if (!p || !p.id || seen.has(p.id)) continue;
    seen.add(p.id);
    if (p.method === 'credit' || !Number.isFinite(p.amountMinor) || p.amountMinor <= 0) continue;
    const amt = Math.round(p.amountMinor);
    if (p.type === 'refund') {
      netPaid = Math.max(0, netPaid - amt);
    } else {
      netPaid += amt;
    }
  }
  return Math.min(safeTotal, netPaid);
}

/**
 * Idempotently applies a PaymentRecord (payment or refund) to an existing paymentHistory.
 * Returns the exact customer balance delta (negative for payment, positive for refund)
 * ONLY when the payment ID has not already been applied.
 */
export function applyPaymentRecordIdempotent(input: {
  totalMinor: number;
  existingPayments: PaymentRecord[];
  existingAmountPaidMinor: number;
  record: PaymentRecord;
}): ApplyPaymentResult {
  const safeTotal = Math.max(0, Math.round(input.totalMinor));
  const existing = [...input.existingPayments];
  const existingIds = new Set(existing.map((p) => p.id));

  if (existingIds.has(input.record.id)) {
    const netPaid =
      existing.length > 0
        ? computeNetPaidFromPayments(existing, safeTotal)
        : Math.min(safeTotal, Math.max(0, Math.round(input.existingAmountPaidMinor)));
    return {
      paymentHistory: existing,
      amountPaidMinor: netPaid,
      paymentStatus: computePaymentStatus(safeTotal, netPaid),
      customerBalanceDeltaMinor: 0,
      applied: false,
      alreadyApplied: true,
      appliedAmountMinor: 0,
      overpaymentMinor: 0,
    };
  }

  if (input.record.method === 'credit' || !Number.isFinite(input.record.amountMinor) || input.record.amountMinor <= 0) {
    const netPaid =
      existing.length > 0
        ? computeNetPaidFromPayments(existing, safeTotal)
        : Math.min(safeTotal, Math.max(0, Math.round(input.existingAmountPaidMinor)));
    return {
      paymentHistory: existing,
      amountPaidMinor: netPaid,
      paymentStatus: computePaymentStatus(safeTotal, netPaid),
      customerBalanceDeltaMinor: 0,
      applied: false,
      alreadyApplied: false,
      appliedAmountMinor: 0,
      overpaymentMinor: 0,
    };
  }

  const prevNetPaid =
    existing.length > 0
      ? computeNetPaidFromPayments(existing, safeTotal)
      : Math.min(safeTotal, Math.max(0, Math.round(input.existingAmountPaidMinor)));

  const amt = Math.round(input.record.amountMinor);
  const isRefund = input.record.type === 'refund';

  if (isRefund) {
    const refundedEffective = Math.min(amt, prevNetPaid);
    if (refundedEffective <= 0) {
      return {
        paymentHistory: existing,
        amountPaidMinor: prevNetPaid,
        paymentStatus: computePaymentStatus(safeTotal, prevNetPaid),
        customerBalanceDeltaMinor: 0,
        applied: false,
        alreadyApplied: false,
        appliedAmountMinor: 0,
        overpaymentMinor: 0,
      };
    }
    const nextHistory = [...existing, { ...input.record, amountMinor: refundedEffective }];
    const nextNetPaid = Math.max(0, prevNetPaid - refundedEffective);
    return {
      paymentHistory: nextHistory,
      amountPaidMinor: nextNetPaid,
      paymentStatus: computePaymentStatus(safeTotal, nextNetPaid),
      // Refund increases amount owed by customer on this open order/sale
      customerBalanceDeltaMinor: refundedEffective,
      applied: true,
      alreadyApplied: false,
      appliedAmountMinor: refundedEffective,
      overpaymentMinor: 0,
    };
  }

  const room = Math.max(0, safeTotal - prevNetPaid);
  const appliedAmt = Math.min(amt, room);
  const overpaymentMinor = Math.max(0, amt - appliedAmt);
  const nextHistory = [...existing, { ...input.record, amountMinor: amt }];
  const nextNetPaid = Math.min(safeTotal, prevNetPaid + appliedAmt);

  return {
    paymentHistory: nextHistory,
    amountPaidMinor: nextNetPaid,
    paymentStatus: computePaymentStatus(safeTotal, nextNetPaid),
    // Payment reduces customer's outstanding balance
    customerBalanceDeltaMinor: -appliedAmt,
    applied: appliedAmt > 0,
    alreadyApplied: false,
    appliedAmountMinor: appliedAmt,
    overpaymentMinor,
  };
}

/**
 * Computes the customer outstanding balance reversal when an unconverted order is cancelled.
 * Unconverted order originally added (totalMinor - amountPaidMinor) to customer balance.
 * Cancelling reverses that exact unpaid portion so customer is no longer billed for a cancelled order.
 */
export function computeCustomerBalanceDeltaForOrderCancel(order: Order): number {
  if (order.status === 'cancelled' || order.saleId) return 0;
  const total = Math.max(0, Math.round(order.totalMinor));
  const paid =
    order.paymentHistory && order.paymentHistory.length > 0
      ? computeNetPaidFromPayments(order.paymentHistory, total)
      : Math.min(total, Math.max(0, Math.round(order.amountPaidMinor || 0)));
  const unpaid = Math.max(0, total - paid);
  return -unpaid;
}

/**
 * Resolves a primary PaymentMethod label for a converted Sale based on its payments.
 */
function resolvePrimaryPaymentMethod(payments: PaymentRecord[], totalMinor: number, netPaidMinor: number): PaymentMethod {
  const valid = payments.filter((p) => p.method !== 'credit' && p.type !== 'refund' && p.amountMinor > 0);
  if (valid.length === 0) return 'credit';
  const distinct = new Set(valid.map((p) => p.method));
  if (distinct.size === 1) return valid[0].method;
  // Pick the method with highest gross amount
  const sums = new Map<PaymentMethod, number>();
  for (const p of valid) {
    sums.set(p.method, (sums.get(p.method) || 0) + p.amountMinor);
  }
  const best = [...sums.entries()].sort((a, b) => b[1] - a[1])[0];
  if (best) return best[0];
  return netPaidMinor >= totalMinor ? 'cash' : 'credit';
}

/**
 * Converts a fulfilled Order into an auditable Sale record WITHOUT duplicating payments
 * or adding debt to the customer balance a second time.
 *
 * Idempotency:
 *  - If `order.saleId` is already set and `existingSale` is provided, returns `alreadyConverted: true`.
 *  - If `order.status === 'cancelled'` or `order.deletedAt`, throws an explicit Error.
 *  - If `order.status !== 'fulfilled'`, caller can pass `markFulfilledNow: true` inside a fulfilment action.
 */
export function buildConvertedSaleFromOrder(input: {
  order: Order;
  actorUid: string;
  actorName: string;
  existingSale?: Sale | null;
  delivery?: Delivery | null;
  products?: Product[];
  existingMovements?: InventoryMovement[];
  deductInventory?: boolean;
  markFulfilledNow?: boolean;
  nowMs?: number;
  saleNumber?: string;
}): ConversionResult {
  const { order, existingSale, actorUid, actorName } = input;
  const now = input.nowMs ?? Date.now();

  if (order.deletedAt) {
    throw new Error('Cannot convert a deleted order to a sale.');
  }
  if (order.status === 'cancelled') {
    throw new Error('Cannot convert a cancelled order to a sale.');
  }

  // Idempotent return when already converted
  if (order.saleId && existingSale) {
    return {
      sale: existingSale,
      order: {
        ...order,
        status: 'fulfilled',
        saleNumber: order.saleNumber || existingSale.saleNumber,
      },
      alreadyConverted: true,
      inventoryMovements: [],
      updatedProducts: [],
    };
  }
  if (order.saleId && !existingSale) {
    throw new Error(`Order ${order.orderNumber} is already linked to sale ${order.saleId}. Refresh records before retrying.`);
  }

  if (order.status !== 'fulfilled' && !input.markFulfilledNow) {
    throw new Error(`Order ${order.orderNumber} must be fulfilled before converting to a sale.`);
  }

  const totalMinor = Math.max(0, Math.round(order.totalMinor));
  const lineSubTotal = order.items.reduce(
    (sum, item) => sum + Math.round(item.quantity * item.unitPriceMinor),
    0
  );
  const subtotalMinor =
    typeof order.subtotalMinor === 'number' && Number.isFinite(order.subtotalMinor)
      ? Math.max(0, Math.round(order.subtotalMinor))
      : lineSubTotal;
  const discountMinor = Math.max(0, Math.round(order.discountMinor || 0));

  const saleId = getDeterministicSaleIdForOrder(order.id);
  const saleNumber = input.saleNumber || generateSequenceNumber('SAL');

  // Preserve exact payment IDs, methods, timestamps, and references without duplicating
  const seenPayIds = new Set<string>();
  const preservedPayments: PaymentRecord[] = [];
  for (const p of order.paymentHistory || []) {
    if (!p || !p.id || seenPayIds.has(p.id)) continue;
    seenPayIds.add(p.id);
    preservedPayments.push({
      ...p,
      businessId: p.businessId || order.businessId,
      orderId: p.orderId || order.id,
      saleId,
    });
  }

  const netPaidMinor =
    preservedPayments.length > 0
      ? computeNetPaidFromPayments(preservedPayments, totalMinor)
      : Math.min(totalMinor, Math.max(0, Math.round(order.amountPaidMinor || 0)));

  const paymentStatus = computePaymentStatus(totalMinor, netPaidMinor);
  const paymentMethod = resolvePrimaryPaymentMethod(preservedPayments, totalMinor, netPaidMinor);
  const mpesaRef = preservedPayments.find((p) => p.method === 'mpesa' && p.reference)?.reference;

  // Preserve exact historical cost snapshots from order line items; never invent costs!
  const missingCostFlag = order.items.some(
    (item) => typeof item.unitCostMinorSnapshot !== 'number' || !Number.isFinite(item.unitCostMinorSnapshot) || item.unitCostMinorSnapshot < 0
  );

  // Build idempotent inventory movements ONLY if explicitly requested and not already deducted
  const inventoryMovements: InventoryMovement[] = [];
  const updatedProducts: Product[] = [];
  const shouldDeduct = Boolean(input.deductInventory) && !order.inventoryDeducted;
  if (shouldDeduct && input.products && input.products.length > 0) {
    const existingMoveIds = new Set((input.existingMovements || []).map((m) => m.id));
    const existingOrderRefs = new Set(
      (input.existingMovements || [])
        .filter((m) => m.type === 'sale' && ((m.referenceType === 'order' && m.referenceId === order.id) || (m.referenceType === 'sale' && m.referenceId === saleId)))
        .map((m) => m.productId)
    );
    const productMap = new Map(input.products.map((p) => [p.id, p]));

    for (const item of order.items) {
      if (!item.productId || item.quantity <= 0) continue;
      const moveId = getDeterministicConversionMovementId(order.id, item.id);
      if (existingMoveIds.has(moveId) || existingOrderRefs.has(item.productId)) continue;
      const prod = productMap.get(item.productId);
      if (!prod || !prod.trackInventory) continue;
      const mvResult = buildInventoryMovement({
        businessId: order.businessId,
        product: prod,
        type: 'sale',
        quantity: item.quantity,
        unitCostMinor: item.unitCostMinorSnapshot ?? prod.costPriceMinor ?? null,
        reason: `Order ${order.orderNumber} fulfilled (${saleNumber})`,
        referenceType: 'order',
        referenceId: order.id,
        actorUid,
        actorName,
        allowNegativeStock: true,
        existingMovements: [...(input.existingMovements || []), ...inventoryMovements],
        movementId: moveId,
        timestamp: now,
      });
      if (mvResult.ok && mvResult.movement && mvResult.updatedProduct) {
        inventoryMovements.push(mvResult.movement);
        updatedProducts.push(mvResult.updatedProduct);
        productMap.set(mvResult.updatedProduct.id, mvResult.updatedProduct);
      }
    }
  }

  const sale: Sale = {
    id: saleId,
    businessId: order.businessId,
    saleNumber,
    customerId: order.customerId,
    customerName: order.customerName,
    items: order.items.map((item) => ({
      ...item,
      unitCostMinorSnapshot:
        typeof item.unitCostMinorSnapshot === 'number' && Number.isFinite(item.unitCostMinorSnapshot) && item.unitCostMinorSnapshot >= 0
          ? item.unitCostMinorSnapshot
          : null,
    })),
    subtotalMinor,
    discountMinor,
    totalMinor,
    amountPaidMinor: netPaidMinor,
    paymentStatus,
    paymentMethod,
    mpesaReference: mpesaRef,
    paymentHistory: preservedPayments,
    splitPayments: preservedPayments.filter((p) => p.type !== 'refund' && p.method !== 'credit').length > 1
      ? preservedPayments.filter((p) => p.type !== 'refund' && p.method !== 'credit')
      : undefined,
    source: 'order_conversion',
    orderId: order.id,
    orderNumber: order.orderNumber,
    deliveryId: order.deliveryId || input.delivery?.id || null,
    convertedAt: now,
    convertedBy: actorUid,
    inventoryDeducted: Boolean(order.inventoryDeducted) || inventoryMovements.length > 0,
    missingCostFlag,
    notes: order.notes ? `${order.notes} · Converted from ${order.orderNumber}` : `Converted from ${order.orderNumber}`,
    createdBy: actorUid,
    createdAt: now,
    updatedAt: now,
    version: 1,
  };

  const updatedOrder: Order = {
    ...order,
    status: 'fulfilled',
    saleId,
    saleNumber,
    amountPaidMinor: netPaidMinor,
    paymentStatus,
    paymentHistory: preservedPayments,
    fulfilledAt: order.fulfilledAt || now,
    fulfilledBy: order.fulfilledBy || actorUid,
    convertedAt: now,
    convertedBy: actorUid,
    deliveryCompletedAt: input.delivery?.completedAt || order.deliveryCompletedAt || null,
    inventoryDeducted: Boolean(order.inventoryDeducted) || inventoryMovements.length > 0,
    updatedAt: now,
    version: (order.version || 1) + 1,
  };

  return {
    sale,
    order: updatedOrder,
    alreadyConverted: false,
    inventoryMovements,
    updatedProducts,
  };
}

/**
 * Converts a rider's append-only DeliveryCollectionRecord into a canonical PaymentRecord
 * preserving the exact ID for idempotent deduplication across retries and devices.
 */
export function deliveryCollectionToPaymentRecord(
  col: DeliveryCollectionRecord,
  saleId?: string | null
): PaymentRecord {
  return {
    id: col.id,
    type: 'payment',
    method: col.method,
    amountMinor: Math.max(0, Math.round(col.amountMinor)),
    reference: col.reference,
    notes: col.notes || `Collected on delivery (${col.recordedByName})`,
    recordedBy: col.recordedBy,
    recordedByName: col.recordedByName,
    recordedAt: col.recordedAt,
    businessId: col.businessId,
    orderId: col.orderId,
    saleId: saleId ?? null,
    deliveryId: col.deliveryId,
    source: 'delivery',
    verificationType: 'manual',
  };
}

/**
 * Creates a unique collection ID for a delivery handover payment line.
 */
export function generateDeliveryCollectionId(deliveryId: string): string {
  return generateId(`dcol_${deliveryId.slice(-6)}`);
}

const DELIVERY_RECONCILE_STATUS_RANK: Record<Delivery['status'], number> = {
  unassigned: 0,
  expired: 0,
  reassigned: 0,
  offered: 0,
  pending_acceptance: 0,
  assigned: 0,
  accepted: 0,
  in_progress: 1,
  arrived: 2,
  handover_confirmed: 3,
  payment_pending_verification: 4,
  completed: 5,
  failed: 6,
  cancelled: 7,
};

/**
 * Strictly checks whether a delivery represents a successful handover eligible to fulfil an order.
 * NEVER uses payment completion (`amountPaidMinor` / `paymentStatus`) as proof of fulfilment.
 * Rejects failed, refused, unavailable, wrong-address, damaged, cancelled, or unconfirmed deliveries.
 */
export function isSuccessfulDeliveryHandover(
  delivery: Pick<
    Delivery,
    'status' | 'deliveryOutcome' | 'handoverConfirmedAt' | 'deletedAt'
  > | null | undefined
): boolean {
  if (!delivery || delivery.deletedAt) return false;
  if (delivery.deliveryOutcome && delivery.deliveryOutcome !== 'completed') {
    return false;
  }
  if (delivery.status === 'completed' || delivery.status === 'payment_pending_verification') {
    return true;
  }
  if (delivery.status === 'handover_confirmed') {
    return delivery.deliveryOutcome === 'completed' && Boolean(delivery.handoverConfirmedAt);
  }
  return false;
}

/**
 * Safely resolves Firestore vs IndexedDB delivery state disagreement during reconciliation:
 *  - Mismatched business or delivery IDs never merge (prefers server record).
 *  - Cancelled or failed/unsuccessful outcomes ALWAYS win (safety against converting a failed delivery).
 *  - Otherwise picks the furthest-along confirmed progress state while preserving timestamps & sale links.
 */
export function mergeDeliveryStateForReconciliation(
  serverDelivery: Delivery | null | undefined,
  localDelivery: Delivery | null | undefined
): Delivery | null {
  if (!serverDelivery && !localDelivery) return null;
  if (!serverDelivery) return localDelivery ?? null;
  if (!localDelivery) return serverDelivery;
  if (
    serverDelivery.businessId !== localDelivery.businessId ||
    serverDelivery.id !== localDelivery.id
  ) {
    return serverDelivery;
  }

  const serverCancelled = serverDelivery.status === 'cancelled';
  const localCancelled = localDelivery.status === 'cancelled';
  if (serverCancelled) return serverDelivery;
  if (localCancelled) return localDelivery;

  const serverFailed =
    serverDelivery.status === 'failed' ||
    Boolean(serverDelivery.deliveryOutcome && serverDelivery.deliveryOutcome !== 'completed');
  const localFailed =
    localDelivery.status === 'failed' ||
    Boolean(localDelivery.deliveryOutcome && localDelivery.deliveryOutcome !== 'completed');
  if (serverFailed) return serverDelivery;
  if (localFailed) return localDelivery;

  const serverRank = DELIVERY_RECONCILE_STATUS_RANK[serverDelivery.status] ?? 0;
  const localRank = DELIVERY_RECONCILE_STATUS_RANK[localDelivery.status] ?? 0;
  const primary = localRank > serverRank ? localDelivery : serverDelivery;
  const secondary = primary === localDelivery ? serverDelivery : localDelivery;

  return {
    ...secondary,
    ...primary,
    handoverConfirmedAt: primary.handoverConfirmedAt || secondary.handoverConfirmedAt || null,
    completedAt: primary.completedAt || secondary.completedAt || null,
    deliveryOutcome: primary.deliveryOutcome || secondary.deliveryOutcome,
    collectionOutcome: primary.collectionOutcome || secondary.collectionOutcome,
    recipientConfirmationName:
      primary.recipientConfirmationName || secondary.recipientConfirmationName || '',
    completionNotes: primary.completionNotes || secondary.completionNotes || '',
    reconciledSaleId: primary.reconciledSaleId || secondary.reconciledSaleId || null,
    reconciledAt: primary.reconciledAt || secondary.reconciledAt || null,
    version: Math.max(serverDelivery.version || 1, localDelivery.version || 1),
  };
}

/**
 * Merges candidate PaymentRecords (e.g. from local IndexedDB order payments or deliveryCollections)
 * into a base payment history strictly deduplicated by PaymentRecord.id.
 * Returns customerBalanceDeltaMinor ONLY for genuinely newly applied payment IDs.
 */
export function mergePaymentRecordsIdempotent(input: {
  totalMinor: number;
  basePayments: ReadonlyArray<PaymentRecord>;
  baseAmountPaidMinor: number;
  candidatePayments: ReadonlyArray<PaymentRecord>;
}): {
  paymentHistory: PaymentRecord[];
  amountPaidMinor: number;
  paymentStatus: Sale['paymentStatus'];
  customerBalanceDeltaMinor: number;
  appliedCount: number;
} {
  let workingPayments = [...input.basePayments];
  let workingPaid =
    workingPayments.length > 0
      ? computeNetPaidFromPayments(workingPayments, input.totalMinor)
      : Math.min(Math.max(0, Math.round(input.totalMinor)), Math.max(0, Math.round(input.baseAmountPaidMinor || 0)));
  let totalDelta = 0;
  let appliedCount = 0;

  for (const record of input.candidatePayments) {
    if (!record || !record.id) continue;
    const res = applyPaymentRecordIdempotent({
      totalMinor: input.totalMinor,
      existingPayments: workingPayments,
      existingAmountPaidMinor: workingPaid,
      record,
    });
    workingPayments = res.paymentHistory;
    workingPaid = res.amountPaidMinor;
    totalDelta += res.customerBalanceDeltaMinor;
    if (res.applied) appliedCount += 1;
  }

  return {
    paymentHistory: workingPayments,
    amountPaidMinor: workingPaid,
    paymentStatus: computePaymentStatus(input.totalMinor, workingPaid),
    customerBalanceDeltaMinor: totalDelta,
    appliedCount,
  };
}

/**
 * Explicitly transitions an order to `fulfilled` strictly after verifying a successful delivery handover.
 * NEVER infers fulfilment from payment status alone.
 */
export function fulfilOrderBeforeSaleConversion(input: {
  order: Order;
  delivery: Delivery;
  actorUid: string;
  actorName: string;
  nowMs?: number;
}): { order: Order; changed: boolean } {
  const { order, delivery, actorUid } = input;
  const now = input.nowMs ?? Date.now();

  if (order.deletedAt) {
    throw new Error('Cannot fulfil a deleted order.');
  }
  if (order.status === 'cancelled') {
    throw new Error(`Order ${order.orderNumber} is cancelled and cannot be fulfilled.`);
  }
  if (order.businessId !== delivery.businessId) {
    throw new Error(`Order ${order.orderNumber} belongs to a different business than delivery ${delivery.deliveryNumber}.`);
  }
  if (order.id !== delivery.orderId) {
    throw new Error(`Order ${order.orderNumber} does not match delivery ${delivery.deliveryNumber}.`);
  }
  if (order.customerId !== delivery.customerId) {
    throw new Error(`Order ${order.orderNumber} belongs to a different customer than delivery ${delivery.deliveryNumber}.`);
  }
  if (!isSuccessfulDeliveryHandover(delivery)) {
    const outcomeNote =
      delivery.deliveryOutcome && delivery.deliveryOutcome !== 'completed'
        ? ` (outcome: ${delivery.deliveryOutcome.replace(/_/g, ' ')})`
        : ` (delivery status: ${delivery.status.replace(/_/g, ' ')})`;
    throw new Error(
      `Order ${order.orderNumber} cannot be fulfilled because delivery ${delivery.deliveryNumber} has not been successfully handed over${outcomeNote}.`
    );
  }

  const alreadyFulfilled = order.status === 'fulfilled';
  const nextOrder: Order = {
    ...order,
    status: 'fulfilled',
    deliveryRequired: true,
    deliveryId: order.deliveryId || delivery.id,
    fulfilledAt: order.fulfilledAt || delivery.completedAt || delivery.handoverConfirmedAt || now,
    fulfilledBy: order.fulfilledBy || actorUid,
    deliveryCompletedAt:
      delivery.completedAt || delivery.handoverConfirmedAt || order.deliveryCompletedAt || now,
    ...(alreadyFulfilled
      ? {}
      : {
          updatedAt: now,
          version: (order.version || 1) + 1,
        }),
  };

  return { order: nextOrder, changed: !alreadyFulfilled };
}

/**
 * Pure, atomic-ready Order -> Sale conversion sequence:
 *  1. If already converted to `existingSale`, returns idempotently without duplicating sale/payments/stock.
 *  2. Otherwise strictly verifies successful handover and explicitly fulfils the order first.
 *  3. Converts ONLY the fulfilled order (`markFulfilledNow: false`) so the fulfilment gate is never bypassed.
 */
export function executeFulfilledOrderToSaleSequence(input: {
  order: Order;
  delivery: Delivery;
  actorUid: string;
  actorName: string;
  existingSale?: Sale | null;
  products?: Product[];
  existingMovements?: InventoryMovement[];
  deductInventory?: boolean;
  nowMs?: number;
  saleNumber?: string;
}): ConversionResult {
  const { order, delivery, existingSale } = input;
  const now = input.nowMs ?? Date.now();

  if (existingSale && existingSale.businessId === order.businessId && existingSale.orderId === order.id) {
    return buildConvertedSaleFromOrder({
      ...input,
      order: {
        ...order,
        saleId: order.saleId || existingSale.id,
        saleNumber: order.saleNumber || existingSale.saleNumber,
      },
      existingSale,
      markFulfilledNow: false,
      nowMs: now,
    });
  }

  const { order: fulfilledOrder } = fulfilOrderBeforeSaleConversion({
    order,
    delivery,
    actorUid: input.actorUid,
    actorName: input.actorName,
    nowMs: now,
  });

  if (fulfilledOrder.status !== 'fulfilled') {
    throw new Error(`Order ${order.orderNumber} must be fulfilled before converting to a sale.`);
  }

  return buildConvertedSaleFromOrder({
    ...input,
    order: fulfilledOrder,
    markFulfilledNow: false,
    nowMs: now,
  });
}
