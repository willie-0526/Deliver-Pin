/**
 * Automated Regression Suite: Order Handover -> Fulfilment -> Sale Conversion
 *
 * Covers all 8 required scenarios plus static architectural contracts:
 *  1. Fully prepaid successful delivery (KES 1,100 paid, balance 0 — exact user case).
 *  2. Partially paid successful delivery (advance + handover payment preserved once).
 *  3. Unpaid successful delivery (converted to unpaid credit sale).
 *  4. Failed / refused / cancelled / unconfirmed handover (strictly blocked EVEN when 100% paid).
 *  5. Repeated conversion attempts (idempotent, zero duplicate sales/payments/stock deductions).
 *  6. Offline handover followed by reconnection (merges local payment & delivery state once).
 *  7. Stale local order status (reproduces ORD-261229-7YCS / DEL-261229-9XEZ failure mode).
 *  8. Firestore and IndexedDB status disagreement (safety-first merge resolution).
 *
 * Run via: npx tsx tests/verify_order_fulfilment_conversion.ts
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  deliveryCollectionToPaymentRecord,
  executeFulfilledOrderToSaleSequence,
  fulfilOrderBeforeSaleConversion,
  getDeterministicConversionMovementId,
  getDeterministicSaleIdForOrder,
  isSuccessfulDeliveryHandover,
  mergeDeliveryStateForReconciliation,
  mergePaymentRecordsIdempotent,
} from '../src/core/orderConversion';
import type {
  Delivery,
  DeliveryCollectionRecord,
  Order,
  PaymentRecord,
  Product,
} from '../src/core/types';

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL  ${name}`);
    console.error('     ', err instanceof Error ? err.message : err);
  }
}

function readSource(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

const NOW = 1767025600000;

function makeOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: 'ord_261229_7ycs',
    businessId: 'biz_main',
    orderNumber: 'ORD-261229-7YCS',
    customerId: 'cust_grace',
    customerName: 'Grace Mwangi',
    items: [
      {
        id: 'li_1',
        productId: 'prod_rice',
        name: 'Pishori Rice 5kg',
        unit: 'bag',
        quantity: 1,
        unitPriceMinor: 110000,
        unitCostMinorSnapshot: 85000,
        lineTotalMinor: 110000,
      },
    ],
    subtotalMinor: 110000,
    discountMinor: 0,
    totalMinor: 110000,
    amountPaidMinor: 110000,
    paymentStatus: 'paid',
    paymentHistory: [
      {
        id: 'pay_prepaid_1100',
        type: 'payment',
        method: 'mpesa',
        amountMinor: 110000,
        reference: 'TJK88MPESA',
        notes: 'Advance payment',
        recordedBy: 'owner_1',
        recordedByName: 'Owner',
        recordedAt: NOW - 30000,
        businessId: 'biz_main',
        orderId: 'ord_261229_7ycs',
        source: 'order',
        verificationType: 'manual',
      },
    ],
    status: 'in_delivery',
    deliveryRequired: true,
    deliveryId: 'del_261229_9xez',
    saleId: null,
    inventoryDeducted: false,
    notes: '',
    createdBy: 'owner_1',
    createdAt: NOW - 60000,
    updatedAt: NOW - 30000,
    version: 2,
    deletedAt: null,
    ...overrides,
  };
}

function makeDelivery(overrides: Partial<Delivery> = {}): Delivery {
  return {
    id: 'del_261229_9xez',
    businessId: 'biz_main',
    deliveryNumber: 'DEL-261229-9XEZ',
    customerId: 'cust_grace',
    customerName: 'Grace Mwangi',
    customerPhone: '+254712345678',
    orderId: 'ord_261229_7ycs',
    orderNumber: 'ORD-261229-7YCS',
    orderTotalMinor: 110000,
    orderAmountPaidMinor: 110000,
    destinationSnapshot: null,
    destinationLocked: true,
    instructions: 'Main gate',
    status: 'completed',
    assignmentMode: 'owner_self',
    riderRelation: 'owner_self',
    assignedToUid: 'owner_1',
    assignedToName: 'Owner',
    assignedToRole: 'owner',
    activeDispatchId: null,
    scheduledAt: null,
    acceptedAt: NOW - 25000,
    startedAt: NOW - 20000,
    handoverConfirmedAt: NOW - 2000,
    completedAt: NOW - 1000,
    deliveryOutcome: 'completed',
    collectionOutcome: 'already_paid',
    completionNotes: 'Handed directly to customer',
    recipientConfirmationName: 'Grace Mwangi',
    amountToCollectMinor: 0,
    collectionPendingReconciliation: true,
    createdBy: 'owner_1',
    createdAt: NOW - 55000,
    updatedAt: NOW - 1000,
    version: 4,
    deletedAt: null,
    ...overrides,
  };
}

function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 'prod_rice',
    businessId: 'biz_main',
    name: 'Pishori Rice 5kg',
    description: '',
    sku: 'RICE-5KG',
    category: 'Grains',
    unit: 'bag',
    sellingPriceMinor: 110000,
    costPriceMinor: 85000,
    stockQuantity: 10,
    reorderThreshold: 2,
    trackInventory: true,
    active: true,
    updatedBy: 'owner_1',
    createdAt: NOW - 100000,
    updatedAt: NOW - 100000,
    version: 1,
    deletedAt: null,
    ...overrides,
  };
}

function makePayment(overrides: Partial<PaymentRecord> = {}): PaymentRecord {
  return {
    id: 'pay_handover_1',
    type: 'payment',
    method: 'cash',
    amountMinor: 60000,
    notes: 'Cash on handover',
    recordedBy: 'owner_1',
    recordedByName: 'Owner',
    recordedAt: NOW - 1000,
    businessId: 'biz_main',
    orderId: 'ord_261229_7ycs',
    source: 'delivery',
    verificationType: 'manual',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Fully prepaid successful delivery (KES 1,100 paid, balance 0)
// ---------------------------------------------------------------------------
test('1. Fully prepaid successful delivery fulfils order first then converts cleanly to a single paid sale', () => {
  const order = makeOrder(); // status: in_delivery, paid: 110000/110000
  const delivery = makeDelivery(); // status: completed, outcome: completed
  const product = makeProduct();

  assert.equal(isSuccessfulDeliveryHandover(delivery), true);

  const step = executeFulfilledOrderToSaleSequence({
    order,
    delivery,
    actorUid: 'owner_1',
    actorName: 'Owner',
    products: [product],
    deductInventory: true,
    nowMs: NOW,
  });

  assert.equal(step.alreadyConverted, false);
  assert.equal(step.order.status, 'fulfilled');
  assert.ok(step.order.fulfilledAt);
  assert.equal(step.order.fulfilledBy, 'owner_1');
  assert.equal(step.sale.id, getDeterministicSaleIdForOrder(order.id));
  assert.equal(step.sale.totalMinor, 110000);
  assert.equal(step.sale.amountPaidMinor, 110000);
  assert.equal(step.sale.paymentStatus, 'paid');
  assert.equal(step.sale.paymentHistory?.length, 1);
  assert.equal(step.sale.paymentHistory?.[0].id, 'pay_prepaid_1100');
  assert.equal(step.inventoryMovements.length, 1);
  assert.equal(step.inventoryMovements[0].id, getDeterministicConversionMovementId(order.id, 'li_1'));
  assert.equal(step.updatedProducts[0].stockQuantity, 9);
});

// ---------------------------------------------------------------------------
// 2. Partially paid successful delivery
// ---------------------------------------------------------------------------
test('2. Partially paid successful delivery transfers advance + handover payment exactly once', () => {
  const advance = makePayment({ id: 'pay_adv_500', method: 'mpesa', amountMinor: 50000, source: 'order' });
  const order = makeOrder({
    amountPaidMinor: 50000,
    paymentStatus: 'partial',
    paymentHistory: [advance],
  });
  const handoverCollection: DeliveryCollectionRecord = {
    id: 'dcol_cash_600',
    businessId: 'biz_main',
    deliveryId: 'del_261229_9xez',
    orderId: 'ord_261229_7ycs',
    customerId: 'cust_grace',
    method: 'cash',
    amountMinor: 60000,
    outcome: 'full',
    deliveryOutcome: 'completed',
    recordedBy: 'owner_1',
    recordedByName: 'Owner',
    recordedAt: NOW - 1500,
    verificationType: 'manual',
  };
  const delivery = makeDelivery({
    orderAmountPaidMinor: 50000,
    amountToCollectMinor: 60000,
    collectionOutcome: 'partial',
  });

  const merged = mergePaymentRecordsIdempotent({
    totalMinor: order.totalMinor,
    basePayments: order.paymentHistory || [],
    baseAmountPaidMinor: order.amountPaidMinor || 0,
    candidatePayments: [
      advance, // duplicate must be ignored
      deliveryCollectionToPaymentRecord(handoverCollection),
    ],
  });

  assert.equal(merged.appliedCount, 1);
  assert.equal(merged.amountPaidMinor, 110000);
  assert.equal(merged.paymentStatus, 'paid');
  assert.equal(merged.paymentHistory.length, 2);
  assert.equal(merged.customerBalanceDeltaMinor, -60000);

  const conv = executeFulfilledOrderToSaleSequence({
    order: {
      ...order,
      paymentHistory: merged.paymentHistory,
      amountPaidMinor: merged.amountPaidMinor,
      paymentStatus: merged.paymentStatus,
    },
    delivery,
    actorUid: 'owner_1',
    actorName: 'Owner',
    nowMs: NOW,
  });

  assert.equal(conv.order.status, 'fulfilled');
  assert.equal(conv.sale.paymentHistory?.length, 2);
  assert.equal(conv.sale.amountPaidMinor, 110000);
  assert.equal(conv.sale.paymentStatus, 'paid');
});

// ---------------------------------------------------------------------------
// 3. Unpaid successful delivery
// ---------------------------------------------------------------------------
test('3. Unpaid successful delivery converts to an unpaid credit sale after fulfilment', () => {
  const order = makeOrder({
    amountPaidMinor: 0,
    paymentStatus: 'unpaid',
    paymentHistory: [],
  });
  const delivery = makeDelivery({
    orderAmountPaidMinor: 0,
    amountToCollectMinor: 110000,
    collectionOutcome: 'none',
  });

  const conv = executeFulfilledOrderToSaleSequence({
    order,
    delivery,
    actorUid: 'owner_1',
    actorName: 'Owner',
    nowMs: NOW,
  });

  assert.equal(conv.order.status, 'fulfilled');
  assert.equal(conv.sale.amountPaidMinor, 0);
  assert.equal(conv.sale.paymentStatus, 'unpaid');
  assert.equal(conv.sale.paymentMethod, 'credit');
  assert.equal(conv.sale.paymentHistory?.length, 0);
});

// ---------------------------------------------------------------------------
// 4. Failed / refused / unconfirmed handover (even when 100% PAID!)
// ---------------------------------------------------------------------------
test('4. Failed, refused, cancelled, and unconfirmed deliveries are strictly blocked EVEN when fully paid', () => {
  const prepaidOrder = makeOrder({ amountPaidMinor: 110000, paymentStatus: 'paid' });
  const invalidDeliveries: Delivery[] = [
    makeDelivery({ status: 'failed', deliveryOutcome: 'customer_unavailable' }),
    makeDelivery({ status: 'failed', deliveryOutcome: 'customer_refused_payment' }),
    makeDelivery({ status: 'completed', deliveryOutcome: 'customer_refused_payment' }),
    makeDelivery({ status: 'completed', deliveryOutcome: 'delivery_unsuccessful' }),
    makeDelivery({ status: 'completed', deliveryOutcome: 'customer_unavailable' }),
    makeDelivery({ status: 'cancelled', deliveryOutcome: undefined }),
    makeDelivery({ status: 'in_progress', deliveryOutcome: undefined, handoverConfirmedAt: null, completedAt: null }),
    makeDelivery({ status: 'arrived', deliveryOutcome: undefined, handoverConfirmedAt: null, completedAt: null }),
    makeDelivery({ status: 'handover_confirmed', deliveryOutcome: 'completed', handoverConfirmedAt: null }),
    makeDelivery({ status: 'handover_confirmed', deliveryOutcome: undefined, handoverConfirmedAt: NOW }),
  ];

  for (const d of invalidDeliveries) {
    assert.equal(isSuccessfulDeliveryHandover(d), false, `Expected blocked for status=${d.status}, outcome=${d.deliveryOutcome}`);
    assert.throws(() =>
      executeFulfilledOrderToSaleSequence({
        order: prepaidOrder,
        delivery: d,
        actorUid: 'owner_1',
        actorName: 'Owner',
        nowMs: NOW,
      })
    );
  }
});

// ---------------------------------------------------------------------------
// 5. Repeated conversion attempts (idempotent, zero duplicates)
// ---------------------------------------------------------------------------
test('5. Repeated conversion attempts never duplicate sales, payments, or stock deductions', () => {
  const order = makeOrder();
  const delivery = makeDelivery();
  const product = makeProduct();

  const first = executeFulfilledOrderToSaleSequence({
    order,
    delivery,
    actorUid: 'owner_1',
    actorName: 'Owner',
    products: [product],
    deductInventory: true,
    nowMs: NOW,
  });
  assert.equal(first.alreadyConverted, false);
  assert.equal(first.inventoryMovements.length, 1);

  // Retry 1: full linked order + existing sale
  const retry1 = executeFulfilledOrderToSaleSequence({
    order: first.order,
    existingSale: first.sale,
    delivery,
    actorUid: 'owner_1',
    actorName: 'Owner',
    products: first.updatedProducts,
    existingMovements: first.inventoryMovements,
    deductInventory: true,
    nowMs: NOW + 1000,
  });
  assert.equal(retry1.alreadyConverted, true);
  assert.equal(retry1.sale.id, first.sale.id);
  assert.equal(retry1.inventoryMovements.length, 0);
  assert.equal(retry1.updatedProducts.length, 0);
  assert.equal(retry1.sale.paymentHistory?.length, 1);

  // Retry 2: order.saleId was lost locally, only deterministic existingSale exists
  const retry2 = executeFulfilledOrderToSaleSequence({
    order: { ...order, saleId: null, status: 'in_delivery' },
    existingSale: first.sale,
    delivery,
    actorUid: 'owner_1',
    actorName: 'Owner',
    products: first.updatedProducts,
    existingMovements: first.inventoryMovements,
    deductInventory: true,
    nowMs: NOW + 2000,
  });
  assert.equal(retry2.alreadyConverted, true);
  assert.equal(retry2.sale.id, first.sale.id);
  assert.equal(retry2.order.status, 'fulfilled');
  assert.equal(retry2.order.saleId, first.sale.id);
  assert.equal(retry2.inventoryMovements.length, 0);
});

// ---------------------------------------------------------------------------
// 6. Offline handover followed by reconnection
// ---------------------------------------------------------------------------
test('6. Offline handover with freshly recorded local payment merges cleanly on reconnection with zero double balance deduction', () => {
  const serverOrder = makeOrder({
    status: 'in_delivery',
    amountPaidMinor: 0,
    paymentStatus: 'unpaid',
    paymentHistory: [],
    version: 1,
  });
  const localPay = makePayment({ id: 'pay_local_1100', method: 'cash', amountMinor: 110000, source: 'delivery' });
  const localOrder = makeOrder({
    status: 'in_delivery',
    amountPaidMinor: 110000,
    paymentStatus: 'paid',
    paymentHistory: [localPay],
    version: 2,
  });
  const serverDelivery = makeDelivery({
    status: 'handover_confirmed',
    deliveryOutcome: 'completed',
    handoverConfirmedAt: NOW - 2000,
    completedAt: null,
    version: 3,
  });
  const localDelivery = makeDelivery({
    status: 'completed',
    deliveryOutcome: 'completed',
    handoverConfirmedAt: NOW - 2000,
    completedAt: NOW - 1000,
    version: 4,
  });

  // Merge delivery: local completed beats stale server handover_confirmed
  const effectiveDelivery = mergeDeliveryStateForReconciliation(serverDelivery, localDelivery);
  assert.ok(effectiveDelivery);
  assert.equal(effectiveDelivery!.status, 'completed');

  // Server merges local payment once
  const serverMerge = mergePaymentRecordsIdempotent({
    totalMinor: serverOrder.totalMinor,
    basePayments: serverOrder.paymentHistory || [],
    baseAmountPaidMinor: serverOrder.amountPaidMinor || 0,
    candidatePayments: localOrder.paymentHistory || [],
  });
  assert.equal(serverMerge.appliedCount, 1);
  assert.equal(serverMerge.amountPaidMinor, 110000);
  assert.equal(serverMerge.customerBalanceDeltaMinor, -110000);

  // Local balance delta for known local payment is 0 (already subtracted by recordOrderPayment!)
  const localKnownIds = new Set((localOrder.paymentHistory || []).map((p) => p.id));
  const localDelta = mergePaymentRecordsIdempotent({
    totalMinor: serverOrder.totalMinor,
    basePayments: localOrder.paymentHistory || [],
    baseAmountPaidMinor: localOrder.amountPaidMinor || 0,
    candidatePayments: (localOrder.paymentHistory || []).filter((p) => !localKnownIds.has(p.id)),
  }).customerBalanceDeltaMinor;
  assert.equal(localDelta, 0);

  const conv = executeFulfilledOrderToSaleSequence({
    order: {
      ...serverOrder,
      paymentHistory: serverMerge.paymentHistory,
      amountPaidMinor: serverMerge.amountPaidMinor,
      paymentStatus: serverMerge.paymentStatus,
    },
    delivery: effectiveDelivery!,
    actorUid: 'owner_1',
    actorName: 'Owner',
    nowMs: NOW,
  });
  assert.equal(conv.order.status, 'fulfilled');
  assert.equal(conv.sale.amountPaidMinor, 110000);
  assert.equal(conv.sale.paymentHistory?.length, 1);
});

// ---------------------------------------------------------------------------
// 7. Stale local order status (reproduces ORD-261229-7YCS / DEL-261229-9XEZ)
// ---------------------------------------------------------------------------
test('7. Handover-confirmed delivery with completed outcome fulfils stale in_delivery order cleanly', () => {
  const staleOrder = makeOrder({ status: 'in_delivery', amountPaidMinor: 110000, paymentStatus: 'paid' });
  const handoverConfirmedDel = makeDelivery({
    status: 'handover_confirmed',
    deliveryOutcome: 'completed',
    handoverConfirmedAt: NOW - 1500,
    completedAt: null,
  });

  // Successful handover_confirmed WITH explicit deliveryOutcome: 'completed' and timestamp IS eligible
  assert.equal(isSuccessfulDeliveryHandover(handoverConfirmedDel), true);
  const { order: fulfilledOrder, changed } = fulfilOrderBeforeSaleConversion({
    order: staleOrder,
    delivery: handoverConfirmedDel,
    actorUid: 'owner_1',
    actorName: 'Owner',
    nowMs: NOW,
  });
  assert.equal(changed, true);
  assert.equal(fulfilledOrder.status, 'fulfilled');

  // Calling again is a no-op
  const second = fulfilOrderBeforeSaleConversion({
    order: fulfilledOrder,
    delivery: handoverConfirmedDel,
    actorUid: 'owner_1',
    actorName: 'Owner',
    nowMs: NOW + 1000,
  });
  assert.equal(second.changed, false);
  assert.equal(second.order.status, 'fulfilled');
});

// ---------------------------------------------------------------------------
// 8. Firestore and IndexedDB status disagreement
// ---------------------------------------------------------------------------
test('8. Delivery state merge enforces safety-first rules on Firestore vs IndexedDB disagreement', () => {
  const localCompleted = makeDelivery({ status: 'completed', deliveryOutcome: 'completed', version: 5 });
  const serverFailed = makeDelivery({ status: 'failed', deliveryOutcome: 'customer_refused_payment', version: 3 });
  assert.equal(mergeDeliveryStateForReconciliation(serverFailed, localCompleted)?.status, 'failed');

  const serverCompleted = makeDelivery({ status: 'completed', deliveryOutcome: 'completed', version: 3 });
  const localFailed = makeDelivery({ status: 'failed', deliveryOutcome: 'delivery_unsuccessful', version: 4 });
  assert.equal(mergeDeliveryStateForReconciliation(serverCompleted, localFailed)?.status, 'failed');

  const serverCancelled = makeDelivery({ status: 'cancelled', deliveryOutcome: undefined, version: 2 });
  assert.equal(mergeDeliveryStateForReconciliation(serverCancelled, localCompleted)?.status, 'cancelled');

  const serverHandover = makeDelivery({ status: 'handover_confirmed', deliveryOutcome: 'completed', version: 3 });
  assert.equal(mergeDeliveryStateForReconciliation(serverHandover, localCompleted)?.status, 'completed');

  const otherBizDel = makeDelivery({ businessId: 'biz_other', status: 'failed', version: 99 });
  assert.equal(mergeDeliveryStateForReconciliation(serverCompleted, otherBizDel)?.businessId, 'biz_main');
});

// ---------------------------------------------------------------------------
// 9. Static architectural contracts
// ---------------------------------------------------------------------------
test('9. Static contracts enforce deliveryOverride, two-phase fulfil-then-convert, and markFulfilledNow: false', () => {
  const modalSrc = readSource('src/modules/deliveries/MandatoryDeliveryExecutionModal.tsx');
  assert.ok(modalSrc.includes('deliveryOverride: completedDelivery'));

  const cloudSrc = readSource('src/core/cloudService.ts');
  assert.ok(cloudSrc.includes('mergeDeliveryStateForReconciliation('));
  assert.ok(cloudSrc.includes('isSuccessfulDeliveryHandover('));
  assert.ok(cloudSrc.includes('fulfilOrderBeforeSaleConversion('));
  assert.ok(cloudSrc.includes('mergePaymentRecordsIdempotent('));
  assert.ok(cloudSrc.includes('markFulfilledNow: false'));
  assert.ok(cloudSrc.includes('serverCustomerBalanceDeltaMinor'));
  assert.ok(cloudSrc.includes('serverCustomerVersion'));
  assert.ok(cloudSrc.includes('getDeterministicConversionMovementId(serverOrder.id, item.id)'));

  const appCtxSrc = readSource('src/core/AppContext.tsx');
  assert.ok(appCtxSrc.includes('options?: { deductInventory?: boolean; deliveryOverride?: Delivery | null }'));
  assert.ok(appCtxSrc.includes('await localDb.listDeliveryCollectionsByDelivery(deliveryId)'));
  assert.ok(appCtxSrc.includes('await localDb.putOrder(fulfilledOrder)'));
  assert.ok(appCtxSrc.includes('markFulfilledNow: false'));
  assert.ok(appCtxSrc.includes("const targetOrder = (await localDb.getOrder(orderId)) || orders.find((o) => o.id === orderId);"));

  const localDbSrc = readSource('src/core/localDb.ts');
  assert.ok(localDbSrc.includes('async getSale(id: string): Promise<Sale | undefined>'));
});

console.log(`\nOrder fulfilment & conversion verification: ${passed} passed, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
}
