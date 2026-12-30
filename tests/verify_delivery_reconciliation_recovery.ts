/**
 * Verification suite for Delivery Reconciliation Order Recovery & Sync Dependency Ordering:
 *
 * Covers all 7 required scenarios:
 *  1. Delivery and linked order both exist (valid match + conversion + clears reconciliationError).
 *  2. Delivery exists remotely, order exists only locally (valid recovery without duplication).
 *  3. Both records are temporarily offline (deterministic sale ID, payment idempotency, inventory sync contract).
 *  4. Order sync fails/deferred/conflicted while delivery sync is attempted (dependency barrier blocks orphan upload).
 *  5. Reconciliation retried after a failure (reconciliationError preserved then cleared, zero double-payment).
 *  6. Reconciliation performed twice (alreadyConverted: true, zero duplicate sales/payments/inventory deductions).
 *  7. Linked order belongs to another business/customer/orderId/deliveryId, or is deleted/cancelled (strictly blocked).
 *
 * Also checks static contracts across:
 *  - src/core/localDb.ts (getOrder, getDelivery)
 *  - src/core/syncEngine.ts (enqueueOrderAndLinkedDeliverySync, removePendingSyncForEntity, waiting-for-order)
 *  - src/core/cloudService.ts (pre-check, validateOrderMatchesDelivery, setDoc recovery, deterministic existingSale reuse, undefined sanitization)
 *  - src/core/AppContext.tsx (saveOrderWithDelivery, localDb.getOrder, persistReconciliationError, offline inventory enqueue)
 *  - src/modules/business/SalesOrdersView.tsx (uses saveOrderWithDelivery instead of split saveOrder + saveDelivery)
 *  - src/modules/business/DeliveriesAndRouteView.tsx (surfaces recovered-from-device message)
 *
 * Run via: npx tsx tests/verify_delivery_reconciliation_recovery.ts
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildPendingOrderKeySet,
  buildUnrecoverableOrderErrorMessage,
  extractLinkedOrderIdFromPayload,
  isDeliveryBlockedByPendingOrder,
  makeOrderDependencyKey,
  validateOrderMatchesDelivery,
} from '../src/core/orderRecovery';
import {
  applyPaymentRecordIdempotent,
  buildConvertedSaleFromOrder,
  deliveryCollectionToPaymentRecord,
  getDeterministicConversionMovementId,
  getDeterministicSaleIdForOrder,
} from '../src/core/orderConversion';
import type {
  Delivery,
  DeliveryCollectionRecord,
  Order,
  Product,
  SyncQueueItem,
} from '../src/core/types';

let passed = 0;
let failed = 0;

function check(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL  ${name}`);
    console.error(err);
  }
}

const NOW = 1767000000000;

function makeOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: 'ord_rec_1',
    businessId: 'biz_alpha',
    orderNumber: 'ORD-2026-001',
    customerId: 'cust_1',
    customerName: 'Amina Hassan',
    items: [
      {
        id: 'li_1',
        productId: 'prod_oil',
        name: 'Cooking Oil 5L',
        unit: 'each',
        quantity: 2,
        unitPriceMinor: 150000,
        unitCostMinorSnapshot: 110000,
        lineTotalMinor: 300000,
      },
    ],
    subtotalMinor: 300000,
    discountMinor: 0,
    totalMinor: 300000,
    amountPaidMinor: 100000,
    paymentStatus: 'partial',
    paymentHistory: [
      {
        id: 'pay_deposit_1',
        type: 'payment',
        method: 'mpesa',
        amountMinor: 100000,
        reference: 'QAB12345XY',
        notes: 'Deposit',
        recordedBy: 'owner_1',
        recordedByName: 'Owner',
        recordedAt: NOW - 10000,
        businessId: 'biz_alpha',
        orderId: 'ord_rec_1',
        source: 'order',
        verificationType: 'manual',
      },
    ],
    status: 'in_delivery',
    deliveryRequired: true,
    deliveryId: 'dlv_rec_1',
    saleId: null,
    inventoryDeducted: false,
    notes: 'Call at gate',
    createdBy: 'owner_1',
    createdAt: NOW - 20000,
    updatedAt: NOW - 10000,
    version: 1,
    deletedAt: null,
    ...overrides,
  };
}

function makeDelivery(overrides: Partial<Delivery> = {}): Delivery {
  return {
    id: 'dlv_rec_1',
    businessId: 'biz_alpha',
    deliveryNumber: 'DLV-2026-001',
    customerId: 'cust_1',
    customerName: 'Amina Hassan',
    customerPhone: '+254712345678',
    orderId: 'ord_rec_1',
    orderNumber: 'ORD-2026-001',
    orderTotalMinor: 300000,
    orderAmountPaidMinor: 100000,
    destinationSnapshot: null,
    destinationLocked: true,
    instructions: 'Blue gate',
    status: 'completed',
    assignmentMode: 'specific_rider',
    riderRelation: 'internal_member',
    assignedToUid: 'rider_1',
    assignedToName: 'Samuel',
    assignedToRole: 'rider',
    activeDispatchId: null,
    scheduledAt: null,
    acceptedAt: NOW - 8000,
    startedAt: NOW - 5000,
    completedAt: NOW - 1000,
    completionNotes: 'Delivered to customer',
    recipientConfirmationName: 'Amina',
    amountToCollectMinor: 200000,
    collectionPendingReconciliation: true,
    reconciliationError: 'Linked order ord_rec_1 was not found.',
    createdBy: 'owner_1',
    createdAt: NOW - 19000,
    updatedAt: NOW - 1000,
    version: 2,
    deletedAt: null,
    ...overrides,
  };
}

function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 'prod_oil',
    businessId: 'biz_alpha',
    name: 'Cooking Oil 5L',
    description: 'Pure vegetable cooking oil',
    sku: 'OIL-5L',
    category: 'Groceries',
    unit: 'each',
    sellingPriceMinor: 150000,
    costPriceMinor: 110000,
    stockQuantity: 10,
    reorderThreshold: 2,
    trackInventory: true,
    active: true,
    updatedBy: 'owner_1',
    createdAt: NOW - 50000,
    updatedAt: NOW - 50000,
    version: 1,
    deletedAt: null,
    ...overrides,
  };
}

function makeCollection(overrides: Partial<DeliveryCollectionRecord> = {}): DeliveryCollectionRecord {
  return {
    id: 'dcol_final_1',
    businessId: 'biz_alpha',
    deliveryId: 'dlv_rec_1',
    orderId: 'ord_rec_1',
    customerId: 'cust_1',
    method: 'cash',
    amountMinor: 200000,
    notes: 'Cash collected on handover',
    outcome: 'full',
    deliveryOutcome: 'completed',
    recordedBy: 'rider_1',
    recordedByName: 'Samuel',
    recordedAt: NOW - 1500,
    verificationType: 'manual',
    reconciledAt: null,
    reconciledSaleId: null,
    ...overrides,
  };
}

function makeSyncItem(overrides: Partial<SyncQueueItem> = {}): SyncQueueItem {
  return {
    operationId: 'op_1',
    businessId: 'biz_alpha',
    entityType: 'orders',
    entityId: 'ord_rec_1',
    operation: 'upsert',
    payload: { id: 'ord_rec_1', businessId: 'biz_alpha' },
    createdAt: NOW,
    attempts: 0,
    nextRetryAt: 0,
    lastError: null,
    ...overrides,
  };
}

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
}

// ---------------------------------------------------------------------------
// Case 1: Delivery and linked order both exist
// ---------------------------------------------------------------------------
check('Case 1: valid delivery + existing order reconcile cleanly with preserved payment and cost snapshot', () => {
  const order = makeOrder();
  const delivery = makeDelivery();
  const product = makeProduct();
  const collection = makeCollection();

  const checkRes = validateOrderMatchesDelivery({
    order,
    delivery,
    businessId: 'biz_alpha',
  });
  assert.deepEqual(checkRes, { ok: true });

  const payRes = applyPaymentRecordIdempotent({
    totalMinor: order.totalMinor,
    existingPayments: order.paymentHistory || [],
    existingAmountPaidMinor: order.amountPaidMinor || 0,
    record: deliveryCollectionToPaymentRecord(collection),
  });
  assert.equal(payRes.applied, true);
  assert.equal(payRes.amountPaidMinor, 300000);
  assert.equal(payRes.paymentStatus, 'paid');
  assert.equal(payRes.customerBalanceDeltaMinor, -200000);

  const conv = buildConvertedSaleFromOrder({
    order: {
      ...order,
      paymentHistory: payRes.paymentHistory,
      amountPaidMinor: payRes.amountPaidMinor,
      paymentStatus: payRes.paymentStatus,
    },
    delivery,
    products: [product],
    deductInventory: true,
    markFulfilledNow: true,
    actorUid: 'owner_1',
    actorName: 'Owner',
    nowMs: NOW,
  });

  assert.equal(conv.alreadyConverted, false);
  assert.equal(conv.sale.id, getDeterministicSaleIdForOrder(order.id));
  assert.equal(conv.sale.orderId, order.id);
  assert.equal(conv.sale.deliveryId, delivery.id);
  assert.equal(conv.sale.amountPaidMinor, 300000);
  assert.equal(conv.sale.paymentHistory?.length, 2);
  assert.equal(conv.sale.items[0].unitCostMinorSnapshot, 110000);
  assert.equal(conv.inventoryMovements.length, 1);
  assert.equal(conv.inventoryMovements[0].id, getDeterministicConversionMovementId(order.id, 'li_1'));
  assert.equal(conv.updatedProducts[0].stockQuantity, 8);
  assert.equal(conv.order.saleId, conv.sale.id);
  assert.equal(conv.order.status, 'fulfilled');
});

// ---------------------------------------------------------------------------
// Case 2: Delivery exists in Firestore, order exists only locally
// ---------------------------------------------------------------------------
check('Case 2: missing remote order with valid local order passes recovery validation without duplication', () => {
  const localOrder = makeOrder();
  const remoteDelivery = makeDelivery();

  // Remote lookup returns null -> validation fails with clear recovery message
  const missingRes = validateOrderMatchesDelivery({
    order: null,
    delivery: remoteDelivery,
    businessId: 'biz_alpha',
  });
  assert.equal(missingRes.ok, false);
  if (!missingRes.ok) {
    assert.equal(missingRes.code, 'missing');
    assert.match(missingRes.message, /was not found in the cloud or on this device/);
    assert.match(missingRes.message, /delivery record is preserved/);
    assert.match(missingRes.message, /originally created the order/);
  }

  // Local IndexedDB order passes strict verification for safe restoration
  const localRes = validateOrderMatchesDelivery({
    order: localOrder,
    delivery: remoteDelivery,
    businessId: 'biz_alpha',
  });
  assert.deepEqual(localRes, { ok: true });

  // Restoring preserves original order ID, line items, payments, and delivery link
  const cloudServiceSrc = readRepoFile('src/core/cloudService.ts');
  assert.match(cloudServiceSrc, /const preOrderSnap = await getDoc\(orderRef\);/);
  assert.match(cloudServiceSrc, /validateOrderMatchesDelivery\(\{\s*order:\s*input\.localOrderCandidate/);
  assert.match(cloudServiceSrc, /setDoc\(\s*orderRef,\s*\{\s*\.\.\.sanitizeForWrite\(restoredOrder\)/);
  assert.match(cloudServiceSrc, /orderRecoveredFromLocal\s*=\s*true/);
  assert.match(cloudServiceSrc, /buildUnrecoverableOrderErrorMessage/);

  const msg = buildUnrecoverableOrderErrorMessage('ord_xyz', 'DLV-99');
  assert.match(msg, /ord_xyz/);
  assert.match(msg, /DLV-99/);
  assert.match(msg, /preserved/);
});

// ---------------------------------------------------------------------------
// Case 3: Both records are temporarily offline
// ---------------------------------------------------------------------------
check('Case 3: offline reconciliation preserves deterministic IDs and enqueues order, delivery, sale, inventory & product', () => {
  const order = makeOrder();
  const delivery = makeDelivery();
  const product = makeProduct();

  const conv1 = buildConvertedSaleFromOrder({
    order,
    delivery,
    products: [product],
    deductInventory: true,
    markFulfilledNow: true,
    actorUid: 'owner_1',
    actorName: 'Owner',
    nowMs: NOW,
  });
  // Simulated separate offline run produces the exact same deterministic sale & movement IDs
  const conv2 = buildConvertedSaleFromOrder({
    order,
    delivery,
    products: [product],
    deductInventory: true,
    markFulfilledNow: true,
    actorUid: 'owner_1',
    actorName: 'Owner',
    nowMs: NOW + 500,
  });
  assert.equal(conv1.sale.id, conv2.sale.id);
  assert.equal(conv1.inventoryMovements[0].id, conv2.inventoryMovements[0].id);

  // AppContext offline branch must use ordered queue + include inventoryMovements & products
  const appCtxSrc = readRepoFile('src/core/AppContext.tsx');
  assert.match(appCtxSrc, /await localDb\.getOrder\(targetDel\.orderId\)/);
  assert.match(appCtxSrc, /await enqueueOrderAndLinkedDeliverySync\(\s*bizId,\s*conversion\.order/);
  assert.match(appCtxSrc, /enqueueBusinessSync\(bizId,\s*'sales'/);
  assert.match(appCtxSrc, /enqueueBusinessSync\(bizId,\s*'products'/);
  assert.match(appCtxSrc, /enqueueBusinessSync\(bizId,\s*'inventoryMovements'/);
  // Keep verify_reliability_and_idb.ts invariant: no fire-and-forget triggerSilentSync in AppContext
  assert.equal(appCtxSrc.includes('void triggerSilentSync('), false);
});

// ---------------------------------------------------------------------------
// Case 4: Order sync fails/deferred while delivery sync is attempted
// ---------------------------------------------------------------------------
check('Case 4: pending, failed, or deferred order blocks linked delivery upload until order succeeds', () => {
  const queuedItems: SyncQueueItem[] = [
    makeSyncItem({
      operationId: 'op_ord_1',
      businessId: 'biz_alpha',
      entityType: 'orders',
      entityId: 'ord_rec_1',
      nextRetryAt: NOW + 60000, // Deferred after a failure
      lastError: 'Network timeout',
    }),
    makeSyncItem({
      operationId: 'op_dlv_1',
      businessId: 'biz_alpha',
      entityType: 'deliveries',
      entityId: 'dlv_rec_1',
      payload: { id: 'dlv_rec_1', businessId: 'biz_alpha', orderId: 'ord_rec_1' },
    }),
    makeSyncItem({
      operationId: 'op_dlv_standalone',
      businessId: 'biz_alpha',
      entityType: 'deliveries',
      entityId: 'dlv_standalone',
      payload: { id: 'dlv_standalone', businessId: 'biz_alpha', orderId: null },
    }),
    makeSyncItem({
      operationId: 'op_dlv_other_biz',
      businessId: 'biz_beta',
      entityType: 'deliveries',
      entityId: 'dlv_beta_1',
      payload: { id: 'dlv_beta_1', businessId: 'biz_beta', orderId: 'ord_rec_1' },
    }),
  ];

  assert.equal(extractLinkedOrderIdFromPayload(queuedItems[1].payload), 'ord_rec_1');
  assert.equal(extractLinkedOrderIdFromPayload(queuedItems[2].payload), null);

  const pendingOrderKeys = buildPendingOrderKeySet(queuedItems);
  assert.equal(pendingOrderKeys.has(makeOrderDependencyKey('biz_alpha', 'ord_rec_1')), true);

  // Linked delivery in same business is BLOCKED
  const blockedRes = isDeliveryBlockedByPendingOrder(queuedItems[1], pendingOrderKeys);
  assert.deepEqual(blockedRes, { blocked: true, orderId: 'ord_rec_1' });

  // Standalone delivery (no orderId) is NOT blocked
  const standaloneRes = isDeliveryBlockedByPendingOrder(queuedItems[2], pendingOrderKeys);
  assert.deepEqual(standaloneRes, { blocked: false, orderId: null });

  // Delivery in a DIFFERENT business with the same orderId string is NOT blocked
  const otherBizRes = isDeliveryBlockedByPendingOrder(queuedItems[3], pendingOrderKeys);
  assert.deepEqual(otherBizRes, { blocked: false, orderId: 'ord_rec_1' });

  // Once the order finishes uploading and its key is deleted, delivery is unblocked
  pendingOrderKeys.delete(makeOrderDependencyKey('biz_alpha', 'ord_rec_1'));
  const unblockedRes = isDeliveryBlockedByPendingOrder(queuedItems[1], pendingOrderKeys);
  assert.deepEqual(unblockedRes, { blocked: false, orderId: 'ord_rec_1' });

  // Verify syncEngine.ts implements the barrier & ordered enqueue
  const syncSrc = readRepoFile('src/core/syncEngine.ts');
  assert.match(syncSrc, /const pendingOrderKeys = buildPendingOrderKeySet\(ordered\);/);
  assert.match(syncSrc, /const orderDep = isDeliveryBlockedByPendingOrder\(item,\s*pendingOrderKeys\);/);
  assert.match(syncSrc, /'waiting-for-order'/);
  assert.match(syncSrc, /pendingOrderKeys\.delete\(makeOrderDependencyKey\(item\.businessId,\s*item\.entityId\)\)/);
  assert.match(syncSrc, /export async function enqueueOrderAndLinkedDeliverySync/);
  assert.match(syncSrc, /export async function removePendingSyncForEntity/);
});

// ---------------------------------------------------------------------------
// Case 5: Reconciliation retried after a failure
// ---------------------------------------------------------------------------
check('Case 5: retrying reconciliation after failure preserves delivery and never double-applies payments', () => {
  const order = makeOrder();
  const collection = makeCollection();
  const payRec = deliveryCollectionToPaymentRecord(collection);

  // Attempt 1 applies collection payment
  const firstPay = applyPaymentRecordIdempotent({
    totalMinor: order.totalMinor,
    existingPayments: order.paymentHistory || [],
    existingAmountPaidMinor: order.amountPaidMinor || 0,
    record: payRec,
  });
  assert.equal(firstPay.applied, true);
  assert.equal(firstPay.customerBalanceDeltaMinor, -200000);

  // Attempt 2 (retry after partial/network failure) sees same payment ID -> zero balance delta
  const retryPay = applyPaymentRecordIdempotent({
    totalMinor: order.totalMinor,
    existingPayments: firstPay.paymentHistory,
    existingAmountPaidMinor: firstPay.amountPaidMinor,
    record: payRec,
  });
  assert.equal(retryPay.applied, false);
  assert.equal(retryPay.alreadyApplied, true);
  assert.equal(retryPay.amountPaidMinor, 300000);
  assert.equal(retryPay.customerBalanceDeltaMinor, 0);
  assert.equal(retryPay.paymentHistory.length, 2);

  // Verify cloudService clears reconciliationError on success & AppContext persists it on failure
  const cloudSrc = readRepoFile('src/core/cloudService.ts');
  assert.match(cloudSrc, /reconciliationError:\s*null/);
  const appCtxSrc = readRepoFile('src/core/AppContext.tsx');
  assert.match(appCtxSrc, /const persistReconciliationError = async/);
  assert.match(appCtxSrc, /await persistReconciliationError\(msg\)/);
  assert.match(appCtxSrc, /removePendingSyncForEntity/);
});

// ---------------------------------------------------------------------------
// Case 6: Reconciliation performed twice
// ---------------------------------------------------------------------------
check('Case 6: reconciling twice is strictly idempotent (zero duplicate sales, payments, or stock deductions)', () => {
  const order = makeOrder();
  const delivery = makeDelivery();
  const product = makeProduct();

  const run1 = buildConvertedSaleFromOrder({
    order,
    delivery,
    products: [product],
    deductInventory: true,
    markFulfilledNow: true,
    actorUid: 'owner_1',
    actorName: 'Owner',
    nowMs: NOW,
  });
  assert.equal(run1.alreadyConverted, false);
  assert.equal(run1.inventoryMovements.length, 1);

  const run2 = buildConvertedSaleFromOrder({
    order: run1.order,
    existingSale: run1.sale,
    delivery: { ...delivery, reconciledSaleId: run1.sale.id, reconciledAt: NOW, collectionPendingReconciliation: false },
    products: run1.updatedProducts,
    existingMovements: run1.inventoryMovements,
    deductInventory: true,
    markFulfilledNow: true,
    actorUid: 'owner_1',
    actorName: 'Owner',
    nowMs: NOW + 5000,
  });
  assert.equal(run2.alreadyConverted, true);
  assert.equal(run2.sale.id, run1.sale.id);
  assert.equal(run2.inventoryMovements.length, 0);
  assert.equal(run2.updatedProducts.length, 0);
  assert.equal(run2.sale.paymentHistory?.length, run1.sale.paymentHistory?.length);

  // Also verify cloudService reuses deterministic existingSale if order.saleId was missing
  const cloudSrc = readRepoFile('src/core/cloudService.ts');
  assert.match(cloudSrc, /const saleId = getDeterministicSaleIdForOrder\(orderId\);/);
  assert.match(cloudSrc, /rawExistingSale\.businessId === businessId &&\s*rawExistingSale\.orderId === serverOrder\.id/);
  assert.match(cloudSrc, /saleId:\s*serverOrder\.saleId \|\| existingSale\?\.id \|\| null/);
});

// ---------------------------------------------------------------------------
// Case 7: Linked order belongs to another business/customer/delivery or is deleted/cancelled
// ---------------------------------------------------------------------------
check('Case 7: cross-business, cross-customer, wrong-ID, wrong-delivery, deleted & cancelled orders are strictly blocked', () => {
  const delivery = makeDelivery();

  const badBusiness = validateOrderMatchesDelivery({
    order: makeOrder({ businessId: 'biz_OTHER' }),
    delivery,
    businessId: 'biz_alpha',
  });
  assert.equal(badBusiness.ok, false);
  if (!badBusiness.ok) assert.equal(badBusiness.code, 'business_mismatch');

  const deliveryWrongBusiness = validateOrderMatchesDelivery({
    order: makeOrder(),
    delivery: makeDelivery({ businessId: 'biz_OTHER' }),
    businessId: 'biz_alpha',
  });
  assert.equal(deliveryWrongBusiness.ok, false);
  if (!deliveryWrongBusiness.ok) assert.equal(deliveryWrongBusiness.code, 'business_mismatch');

  const badCustomer = validateOrderMatchesDelivery({
    order: makeOrder({ customerId: 'cust_OTHER' }),
    delivery,
    businessId: 'biz_alpha',
  });
  assert.equal(badCustomer.ok, false);
  if (!badCustomer.ok) assert.equal(badCustomer.code, 'customer_mismatch');

  const badOrderId = validateOrderMatchesDelivery({
    order: makeOrder({ id: 'ord_OTHER' }),
    delivery,
    businessId: 'biz_alpha',
  });
  assert.equal(badOrderId.ok, false);
  if (!badOrderId.ok) assert.equal(badOrderId.code, 'order_id_mismatch');

  const badDeliveryLink = validateOrderMatchesDelivery({
    order: makeOrder({ deliveryId: 'dlv_DIFFERENT' }),
    delivery,
    businessId: 'biz_alpha',
  });
  assert.equal(badDeliveryLink.ok, false);
  if (!badDeliveryLink.ok) assert.equal(badDeliveryLink.code, 'delivery_link_mismatch');

  const deletedOrder = validateOrderMatchesDelivery({
    order: makeOrder({ deletedAt: NOW - 500 }),
    delivery,
    businessId: 'biz_alpha',
  });
  assert.equal(deletedOrder.ok, false);
  if (!deletedOrder.ok) assert.equal(deletedOrder.code, 'deleted');

  const cancelledOrder = validateOrderMatchesDelivery({
    order: makeOrder({ status: 'cancelled' }),
    delivery,
    businessId: 'biz_alpha',
  });
  assert.equal(cancelledOrder.ok, false);
  if (!cancelledOrder.ok) assert.equal(cancelledOrder.code, 'cancelled');

  // Matching order where deliveryId was not yet stamped is still allowed if business/order/customer match
  const unstampedDeliveryLink = validateOrderMatchesDelivery({
    order: makeOrder({ deliveryId: null }),
    delivery,
    businessId: 'biz_alpha',
  });
  assert.deepEqual(unstampedDeliveryLink, { ok: true });
});

// ---------------------------------------------------------------------------
// Integration & UI contracts
// ---------------------------------------------------------------------------
check('Integration contracts: localDb direct lookups, atomic SalesOrdersView save, DeliveriesAndRouteView recovery message', () => {
  const localDbSrc = readRepoFile('src/core/localDb.ts');
  assert.match(localDbSrc, /async getOrder\(id:\s*string\):\s*Promise<Order \| undefined>/);
  assert.match(localDbSrc, /async getDelivery\(id:\s*string\):\s*Promise<Delivery \| undefined>/);

  const salesOrdersSrc = readRepoFile('src/modules/business/SalesOrdersView.tsx');
  assert.match(salesOrdersSrc, /saveOrderWithDelivery/);
  const onSaveBlock = salesOrdersSrc.match(/onSave=\{async \(order,[\s\S]*?\n\s*\}\}/)?.[0] || '';
  assert.ok(onSaveBlock.length > 0, 'Expected CreateOrderModal onSave handler');
  assert.match(onSaveBlock, /saveOrderWithDelivery/);
  assert.equal(/\bsaveDelivery\b/.test(onSaveBlock), false);

  const deliveriesViewSrc = readRepoFile('src/modules/business/DeliveriesAndRouteView.tsx');
  assert.match(deliveriesViewSrc, /recovered missing order from this device/);
});

check('Regression guard: cloudService strips undefined fields before delivery Firestore writes', () => {
  const cloudSrc = readRepoFile('src/core/cloudService.ts');
  assert.match(cloudSrc, /export function sanitizeFirestoreData<T>/);
  assert.equal(
    /gpsArrivalAt:\s*nextStatus === 'arrived'\s*\?\s*\(delivery\.gpsArrivalAt \|\| now\)\s*:\s*delivery\.gpsArrivalAt/.test(cloudSrc),
    false
  );
  assert.equal((cloudSrc.match(/sanitizeFirestoreData\(/g) || []).length >= 9, true);
});

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
