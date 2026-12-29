/**
 * Order-Delivery Link Validation, Recovery & Sync Dependency Guards
 *
 * Pure, framework-free helpers shared by syncEngine, cloudService, AppContext, and tests:
 *  - Validates that a local or remote Order strictly belongs to the Delivery's business,
 *    customer, order ID, and delivery link before restoring or reconciling.
 *  - Prevents a delivery from being uploaded to Firestore while its linked Order
 *    is still pending, deferred, conflicted, or failed in the sync queue.
 *  - Produces clear, actionable error messages when recovery is genuinely impossible.
 *  - Never synthesizes or guesses a fake replacement order.
 */

import type { Delivery, Order, SyncQueueItem } from './types';

export type OrderLinkMismatchCode =
  | 'missing'
  | 'business_mismatch'
  | 'order_id_mismatch'
  | 'customer_mismatch'
  | 'delivery_link_mismatch'
  | 'deleted'
  | 'cancelled';

export type OrderLinkValidationResult =
  | { ok: true }
  | { ok: false; code: OrderLinkMismatchCode; message: string };

/**
 * Verifies that an Order record strictly matches a Delivery and business context.
 * Blocks cross-business, cross-customer, mismatched-delivery, deleted, or cancelled orders.
 */
export function validateOrderMatchesDelivery(input: {
  order: Order | null | undefined;
  delivery: Pick<Delivery, 'id' | 'businessId' | 'customerId' | 'orderId' | 'orderNumber' | 'deliveryNumber'>;
  businessId: string;
}): OrderLinkValidationResult {
  const { order, delivery, businessId } = input;
  const orderRef = delivery.orderId || delivery.orderNumber || 'unknown';

  if (!delivery.orderId) {
    return {
      ok: false,
      code: 'missing',
      message: `Delivery ${delivery.deliveryNumber} is not linked to an order.`,
    };
  }
  if (!order) {
    return {
      ok: false,
      code: 'missing',
      message: buildUnrecoverableOrderErrorMessage(orderRef, delivery.deliveryNumber),
    };
  }
  if (order.deletedAt) {
    return {
      ok: false,
      code: 'deleted',
      message: `Linked order ${order.orderNumber || order.id} was deleted and cannot be reconciled automatically. The delivery record has been preserved.`,
    };
  }
  if (delivery.businessId !== businessId || order.businessId !== businessId) {
    return {
      ok: false,
      code: 'business_mismatch',
      message: `Safety check blocked reconciliation: linked order ${order.orderNumber || order.id} belongs to a different business than delivery ${delivery.deliveryNumber}.`,
    };
  }
  if (order.id !== delivery.orderId) {
    return {
      ok: false,
      code: 'order_id_mismatch',
      message: `Safety check blocked reconciliation: order ID ${order.id} does not match delivery ${delivery.deliveryNumber} link (${delivery.orderId}).`,
    };
  }
  if (order.customerId !== delivery.customerId) {
    return {
      ok: false,
      code: 'customer_mismatch',
      message: `Safety check blocked reconciliation: linked order ${order.orderNumber || order.id} belongs to a different customer than delivery ${delivery.deliveryNumber}.`,
    };
  }
  if (order.deliveryId && order.deliveryId !== delivery.id) {
    return {
      ok: false,
      code: 'delivery_link_mismatch',
      message: `Safety check blocked reconciliation: order ${order.orderNumber || order.id} is already linked to a different delivery (${order.deliveryId}).`,
    };
  }
  if (order.status === 'cancelled') {
    return {
      ok: false,
      code: 'cancelled',
      message: `Linked order ${order.orderNumber || order.id} is cancelled and cannot be converted to a sale. The delivery record has been preserved.`,
    };
  }

  return { ok: true };
}

export function buildUnrecoverableOrderErrorMessage(
  orderId: string,
  deliveryNumber?: string,
  extraDetail?: string
): string {
  const dlvLabel = deliveryNumber ? ` for delivery ${deliveryNumber}` : '';
  const suffix = extraDetail ? ` ${extraDetail}` : '';
  return `Linked order ${orderId} was not found in the cloud or on this device${dlvLabel}. Your delivery record is preserved. Please open the device that originally created the order while online to upload it, then retry reconciliation.${suffix}`;
}

export function makeOrderDependencyKey(businessId: string, orderId: string): string {
  return `${businessId}::${orderId}`;
}

/**
 * Collects all order dependency keys currently present in the sync queue.
 * Any linked delivery whose order key is still in this set must wait until the order uploads.
 */
export function buildPendingOrderKeySet(
  items: ReadonlyArray<Pick<SyncQueueItem, 'businessId' | 'entityType' | 'entityId'>>
): Set<string> {
  const keys = new Set<string>();
  for (const item of items) {
    if (item.entityType === 'orders' && item.businessId && item.entityId) {
      keys.add(makeOrderDependencyKey(item.businessId, item.entityId));
    }
  }
  return keys;
}

/**
 * Extracts orderId from a queued delivery payload (if linked).
 */
export function extractLinkedOrderIdFromPayload(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const raw = (payload as { orderId?: unknown }).orderId;
  return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : null;
}

/**
 * Checks whether a queued delivery upload must be deferred because its linked order
 * has not finished uploading yet.
 */
export function isDeliveryBlockedByPendingOrder(
  item: Pick<SyncQueueItem, 'businessId' | 'entityType' | 'payload'>,
  pendingOrderKeys: ReadonlySet<string>
): { blocked: boolean; orderId: string | null } {
  if (item.entityType !== 'deliveries') {
    return { blocked: false, orderId: null };
  }
  const orderId = extractLinkedOrderIdFromPayload(item.payload);
  if (!orderId) {
    return { blocked: false, orderId: null };
  }
  const key = makeOrderDependencyKey(item.businessId, orderId);
  return {
    blocked: pendingOrderKeys.has(key),
    orderId,
  };
}
