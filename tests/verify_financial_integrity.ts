/**
 * Financial Integrity, Order Conversion, Payment Ledger & Inventory Verification Suite
 *
 * Covers:
 *  - Proportional minor-unit sale-level discount allocation
 *  - Mixed costed/uncosted lines & missing cost flagging (never inventing zero costs)
 *  - Merging splitPayments + paymentHistory without dropping post-checkout payments
 *  - Duplicate payment ID deduplication
 *  - Overpayment capping so payment method sums === cashCollectedTotalMinor exactly
 *  - Credit entries excluded from cash collections
 *  - Refunds reversing collected totals & customer balances
 *  - Unconverted orders (incl. 100% prepaid) excluded from Sales Revenue & tracked in Customer Advances
 *  - Order cancellation reversing unpaid customer balance only
 *  - Order-to-Sale deterministic & idempotent conversion
 *  - Inventory movement idempotency (never double-deducting)
 *  - Legacy sales fallback
 *  - Full KES 5,000 E2E Order → Deposit → Delivery → M-Pesa Balance → Fulfill → Single Sale flow
 *  - 100% prepaid order flow
 */

import assert from 'node:assert/strict';
import {
  allocateSaleDiscountMinor,
  computeFinancialReport,
  mergeDeduplicatedPayments,
  reconcilePaymentsAgainstTotal,
} from '../src/core/financials';
import {
  applyPaymentRecordIdempotent,
  buildConvertedSaleFromOrder,
  computeCustomerBalanceDeltaForOrderCancel,
  deliveryCollectionToPaymentRecord,
  getDeterministicConversionMovementId,
  getDeterministicSaleIdForOrder,
} from '../src/core/orderConversion';
import type {
  Delivery,
  DeliveryCollectionRecord,
  Order,
  PaymentRecord,
  Product,
  Sale,
  SaleLineItem,
} from '../src/core/types';

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    throw err;
  }
}

const NOW = 1_735_000_000_000;

function makeItem(overrides: Partial<SaleLineItem> & Pick<SaleLineItem, 'id' | 'name' | 'quantity' | 'unitPriceMinor'>): SaleLineItem {
  const lineTotalMinor = overrides.lineTotalMinor ?? Math.round(overrides.quantity * overrides.unitPriceMinor);
  return {
    productId: null,
    unit: 'Unit',
    unitCostMinorSnapshot: null,
    discountMinor: 0,
    ...overrides,
    lineTotalMinor,
  };
}

function makeProduct(overrides: Partial<Product> & Pick<Product, 'id' | 'name' | 'sellingPriceMinor'>): Product {
  return {
    businessId: 'biz_1',
    description: '',
    sku: '',
    category: 'General',
    unit: 'Unit',
    costPriceMinor: null,
    trackInventory: true,
    stockQuantity: 0,
    active: true,
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
    ...overrides,
  };
}

function makeOrder(overrides: Partial<Order> & Pick<Order, 'id' | 'orderNumber'>): Order {
  return {
    businessId: 'biz_1',
    customerId: 'cust_1',
    customerName: 'Customer',
    items: [],
    subtotalMinor: 0,
    discountMinor: 0,
    totalMinor: 0,
    amountPaidMinor: 0,
    paymentStatus: 'unpaid',
    status: 'confirmed',
    deliveryRequired: false,
    deliveryId: null,
    saleId: null,
    notes: '',
    createdBy: 'u1',
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
    ...overrides,
  };
}

console.log('=== Financial Integrity & Order Conversion Verification ===');

// 1. Proportional sale-level discount allocation (exact sum invariant)
test('1. Exact proportional discount allocation with largest remainder', () => {
  assert.deepEqual(allocateSaleDiscountMinor([100000, 100000], 20000), [10000, 10000]);
  const threeWay = allocateSaleDiscountMinor([1000, 1000, 1000], 100);
  assert.equal(threeWay.reduce((a, b) => a + b, 0), 100);
  assert.deepEqual(threeWay, [34, 33, 33]);
  const capped = allocateSaleDiscountMinor([500, 500], 2000);
  assert.deepEqual(capped, [500, 500]);
});

// 2. Sale-level discount profitability scenario
test('2. Profitability with sale-level discount across two costed items', () => {
  const sale: Sale = {
    id: 'sal_1',
    businessId: 'biz_1',
    saleNumber: 'SAL-1001',
    customerId: null,
    customerName: 'Walk-in',
    items: [
      makeItem({ id: 'li1', name: 'A', quantity: 1, unitPriceMinor: 100000, unitCostMinorSnapshot: 60000 }),
      makeItem({ id: 'li2', name: 'B', quantity: 1, unitPriceMinor: 100000, unitCostMinorSnapshot: 60000 }),
    ],
    subtotalMinor: 200000,
    discountMinor: 20000,
    totalMinor: 180000,
    amountPaidMinor: 180000,
    paymentStatus: 'paid',
    paymentMethod: 'cash',
    source: 'standard',
    notes: '',
    createdBy: 'u1',
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
  };
  const rep = computeFinancialReport({ sales: [sale], expenses: [], products: [] });
  assert.equal(rep.grossSalesMinor, 200000);
  assert.equal(rep.discountsMinor, 20000);
  assert.equal(rep.netSalesMinor, 180000);
  assert.equal(rep.cogsKnownMinor, 120000);
  assert.equal(rep.costedRevenueMinor, 180000);
  assert.equal(rep.grossProfitOnKnownCostMinor, 60000);
  assert.equal(rep.operatingProfitHeadlineMinor, 60000);
  assert.equal(rep.isProfitabilityComplete, true);
  assert.equal(rep.hasMissingCostData, false);
});

// 3. Mixed costed & uncosted lines with proportional sale-level discount
test('3. Mixed costed and uncosted lines exclude missing cost revenue from costed profit', () => {
  const sale: Sale = {
    id: 'sal_mix',
    businessId: 'biz_1',
    saleNumber: 'SAL-1002',
    customerId: null,
    customerName: 'Mixed',
    items: [
      makeItem({ id: 'li1', name: 'Costed', quantity: 1, unitPriceMinor: 100000, unitCostMinorSnapshot: 60000 }),
      makeItem({ id: 'li2', name: 'Uncosted', quantity: 1, unitPriceMinor: 100000, unitCostMinorSnapshot: null }),
    ],
    subtotalMinor: 200000,
    discountMinor: 20000,
    totalMinor: 180000,
    amountPaidMinor: 180000,
    paymentStatus: 'paid',
    paymentMethod: 'cash',
    source: 'standard',
    notes: '',
    createdBy: 'u1',
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
  };
  const rep = computeFinancialReport({ sales: [sale], expenses: [], products: [] });
  assert.equal(rep.isProfitabilityComplete, false);
  assert.equal(rep.hasMissingCostData, true);
  assert.equal(rep.missingCostSaleCount, 1);
  assert.equal(rep.missingCostLineCount, 1);
  assert.equal(rep.costedRevenueMinor, 90000);
  assert.equal(rep.cogsKnownMinor, 60000);
  assert.equal(rep.grossProfitOnKnownCostMinor, 30000);
  assert.equal(rep.missingCostRevenueMinor, 90000);
  assert.equal(rep.missingCostSales.length, 1);
  assert.equal(rep.missingCostSales[0].saleNumber, 'SAL-1002');
  assert.equal(rep.missingCostSales[0].lineItems[0].name, 'Uncosted');
});

// 4. Missing cost is never invented as zero
test('4. Fully uncosted sale yields 0 costed profit and incomplete flag', () => {
  const sale: Sale = {
    id: 'sal_nocost',
    businessId: 'biz_1',
    saleNumber: 'SAL-1003',
    customerId: null,
    customerName: 'Legacy',
    items: [makeItem({ id: 'li1', name: 'Old Item', quantity: 2, unitPriceMinor: 50000, unitCostMinorSnapshot: null })],
    subtotalMinor: 100000,
    discountMinor: 0,
    totalMinor: 100000,
    amountPaidMinor: 100000,
    paymentStatus: 'paid',
    paymentMethod: 'mpesa',
    source: 'csv_import',
    notes: '',
    createdBy: 'u1',
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
  };
  const rep = computeFinancialReport({ sales: [sale], expenses: [], products: [] });
  assert.equal(rep.isProfitabilityComplete, false);
  assert.equal(rep.cogsKnownMinor, 0);
  assert.equal(rep.costedRevenueMinor, 0);
  assert.equal(rep.grossProfitOnKnownCostMinor, 0);
  assert.equal(rep.missingCostRevenueMinor, 100000);
});

// 5. Merge splitPayments + paymentHistory without dropping post-checkout payments
test('5. Merges splitPayments and later paymentHistory entries deduplicated by ID', () => {
  const p1: PaymentRecord = { id: 'p1', method: 'cash', amountMinor: 100000, recordedBy: 'u1', recordedAt: NOW, verificationType: 'manual' };
  const p2: PaymentRecord = { id: 'p2', method: 'mpesa', amountMinor: 100000, recordedBy: 'u1', recordedAt: NOW + 10, verificationType: 'manual' };
  const p3: PaymentRecord = { id: 'p3', method: 'bank_transfer', amountMinor: 50000, recordedBy: 'u1', recordedAt: NOW + 20, verificationType: 'manual' };
  const merged = mergeDeduplicatedPayments([p1, p2], [p2, p3]);
  assert.equal(merged.length, 3);
  const rec = reconcilePaymentsAgainstTotal({
    totalMinor: 250000,
    splitPayments: [p1, p2],
    paymentHistory: [p2, p3],
  });
  assert.equal(rec.collectedTotalMinor, 250000);
  assert.equal(rec.byMethod.cash, 100000);
  assert.equal(rec.byMethod.mpesa, 100000);
  assert.equal(rec.byMethod.bank_transfer, 50000);
  assert.equal(rec.receivableMinor, 0);
});

// 6. Duplicate payment IDs never double-count
test('6. Duplicate payment IDs are ignored in reporting and applyPaymentRecordIdempotent', () => {
  const p1: PaymentRecord = { id: 'dup_1', method: 'mpesa', amountMinor: 150000, recordedBy: 'u1', recordedAt: NOW, verificationType: 'manual' };
  const first = applyPaymentRecordIdempotent({ totalMinor: 300000, existingPayments: [], existingAmountPaidMinor: 0, record: p1 });
  assert.equal(first.applied, true);
  assert.equal(first.customerBalanceDeltaMinor, -150000);
  const second = applyPaymentRecordIdempotent({ totalMinor: 300000, existingPayments: first.paymentHistory, existingAmountPaidMinor: first.amountPaidMinor, record: p1 });
  assert.equal(second.alreadyApplied, true);
  assert.equal(second.applied, false);
  assert.equal(second.customerBalanceDeltaMinor, 0);
  assert.equal(second.amountPaidMinor, 150000);
});

// 7. Overpayment capped so sum of method buckets === collectedTotalMinor exactly
test('7. Overpayment capped against sale totalMinor with overpaymentMinor tracked', () => {
  const p1: PaymentRecord = { id: 'p_over1', method: 'cash', amountMinor: 100000, recordedBy: 'u1', recordedAt: NOW, verificationType: 'manual' };
  const p2: PaymentRecord = { id: 'p_over2', method: 'mpesa', amountMinor: 80000, recordedBy: 'u1', recordedAt: NOW + 5, verificationType: 'manual' };
  const rec = reconcilePaymentsAgainstTotal({ totalMinor: 150000, paymentHistory: [p1, p2] });
  assert.equal(rec.collectedTotalMinor, 150000);
  assert.equal(rec.byMethod.cash, 100000);
  assert.equal(rec.byMethod.mpesa, 50000);
  assert.equal(rec.overpaymentMinor, 30000);
  assert.equal(rec.byMethod.cash + rec.byMethod.mpesa + rec.byMethod.bank_transfer + rec.byMethod.other, rec.collectedTotalMinor);
});

// 8. Credit method & non-positive amounts excluded from cash collections
test('8. Credit and zero/negative payment records excluded from cash collections', () => {
  const rec = reconcilePaymentsAgainstTotal({
    totalMinor: 200000,
    paymentHistory: [
      { id: 'pc1', method: 'credit', amountMinor: 200000, recordedBy: 'u1', recordedAt: NOW, verificationType: 'manual' },
      { id: 'pc2', method: 'cash', amountMinor: 0, recordedBy: 'u1', recordedAt: NOW + 1, verificationType: 'manual' },
      { id: 'pc3', method: 'mpesa', amountMinor: -5000, recordedBy: 'u1', recordedAt: NOW + 2, verificationType: 'manual' },
    ],
  });
  assert.equal(rec.collectedTotalMinor, 0);
  assert.equal(rec.receivableMinor, 200000);
});

// 9. Refunds reverse collected totals and increase customer balance
test('9. Refund reverses payment method bucket and increases customer receivable', () => {
  const pay: PaymentRecord = { id: 'p_ok', method: 'mpesa', amountMinor: 200000, recordedBy: 'u1', recordedAt: NOW, verificationType: 'manual' };
  const refund: PaymentRecord = { id: 'ref_1', type: 'refund', method: 'mpesa', amountMinor: 50000, recordedBy: 'u1', recordedAt: NOW + 100, verificationType: 'manual' };
  const appliedRef = applyPaymentRecordIdempotent({ totalMinor: 200000, existingPayments: [pay], existingAmountPaidMinor: 200000, record: refund });
  assert.equal(appliedRef.applied, true);
  assert.equal(appliedRef.amountPaidMinor, 150000);
  assert.equal(appliedRef.paymentStatus, 'partial');
  assert.equal(appliedRef.customerBalanceDeltaMinor, 50000);

  const rec = reconcilePaymentsAgainstTotal({ totalMinor: 200000, paymentHistory: appliedRef.paymentHistory });
  assert.equal(rec.collectedTotalMinor, 150000);
  assert.equal(rec.byMethod.mpesa, 150000);
  assert.equal(rec.refundsMinor, 50000);
  assert.equal(rec.receivableMinor, 50000);
});

// 10. Refund cannot exceed already-paid amount
test('10. Refund is capped at already-paid amount', () => {
  const pay: PaymentRecord = { id: 'p_small', method: 'cash', amountMinor: 40000, recordedBy: 'u1', recordedAt: NOW, verificationType: 'manual' };
  const refund: PaymentRecord = { id: 'ref_big', type: 'refund', method: 'cash', amountMinor: 100000, recordedBy: 'u1', recordedAt: NOW + 10, verificationType: 'manual' };
  const res = applyPaymentRecordIdempotent({ totalMinor: 100000, existingPayments: [pay], existingAmountPaidMinor: 40000, record: refund });
  assert.equal(res.appliedAmountMinor, 40000);
  assert.equal(res.amountPaidMinor, 0);
  assert.equal(res.customerBalanceDeltaMinor, 40000);
});

// 11. Unconverted order paid 100% excluded from Sales Revenue, visible in Customer Advances
test('11. 100% prepaid unconverted order appears in Customer Advances, NOT Sales Revenue', () => {
  const prepaidOrder = makeOrder({
    id: 'ord_prepaid',
    orderNumber: 'ORD-2001',
    customerName: 'Amina',
    items: [makeItem({ id: 'i1', productId: 'prod_1', name: 'Cement', quantity: 2, unitPriceMinor: 100000, unitCostMinorSnapshot: 70000 })],
    subtotalMinor: 200000,
    totalMinor: 200000,
    amountPaidMinor: 200000,
    paymentStatus: 'paid',
    paymentHistory: [{ id: 'pay_pre', method: 'mpesa', amountMinor: 200000, reference: 'QWE123', recordedBy: 'u1', recordedAt: NOW, verificationType: 'manual' }],
    deliveryRequired: true,
    deliveryId: 'del_pre',
  });
  const rep = computeFinancialReport({ sales: [], expenses: [], products: [], orders: [prepaidOrder] });
  assert.equal(rep.netSalesMinor, 0);
  assert.equal(rep.cashCollectedTotalMinor, 0);
  assert.equal(rep.unconvertedOrderCount, 1);
  assert.equal(rep.unconvertedOrderValueMinor, 200000);
  assert.equal(rep.orderAdvancesCollectedMinor, 200000);
  assert.equal(rep.orderAdvancesMpesaMinor, 200000);
  assert.equal(rep.unconvertedOrderBalanceMinor, 0);
  assert.equal(rep.totalCashInflowIncludingAdvancesMinor, 200000);

  const conv = buildConvertedSaleFromOrder({ order: prepaidOrder, actorUid: 'u1', actorName: 'Owner', markFulfilledNow: true, nowMs: NOW + 1000 });
  assert.equal(conv.sale.amountPaidMinor, 200000);
  assert.equal(conv.sale.paymentStatus, 'paid');
  assert.equal(conv.sale.paymentHistory?.length, 1);
  const repAfter = computeFinancialReport({ sales: [conv.sale], expenses: [], products: [], orders: [conv.order] });
  assert.equal(repAfter.netSalesMinor, 200000);
  assert.equal(repAfter.cashCollectedTotalMinor, 200000);
  assert.equal(repAfter.orderAdvancesCollectedMinor, 0);
  assert.equal(repAfter.unconvertedOrderCount, 0);
  assert.equal(repAfter.linkedOrderCount, 1);
  assert.equal(repAfter.totalCashInflowIncludingAdvancesMinor, 200000);
});

// 12. Order cancellation reverses unpaid portion ONLY
test('12. Cancelling partially paid order reverses unpaid balance only', () => {
  const order = makeOrder({
    id: 'ord_cancel',
    orderNumber: 'ORD-2002',
    customerName: 'Brian',
    items: [makeItem({ id: 'i1', name: 'Paint', quantity: 1, unitPriceMinor: 500000, unitCostMinorSnapshot: 300000 })],
    subtotalMinor: 500000,
    totalMinor: 500000,
    amountPaidMinor: 200000,
    paymentStatus: 'partial',
    paymentHistory: [{ id: 'p_dep', method: 'cash', amountMinor: 200000, recordedBy: 'u1', recordedAt: NOW, verificationType: 'manual' }],
  });
  assert.equal(computeCustomerBalanceDeltaForOrderCancel(order), -300000);
  assert.equal(computeCustomerBalanceDeltaForOrderCancel({ ...order, status: 'cancelled' }), 0);
  assert.equal(computeCustomerBalanceDeltaForOrderCancel({ ...order, saleId: 'sale_from_ord_cancel' }), 0);
});

// 13. Cancelled order cannot be converted to a sale
test('13. Cancelled order throws on conversion attempt', () => {
  const order = makeOrder({ id: 'ord_c', orderNumber: 'ORD-2003', status: 'cancelled' });
  assert.throws(() => buildConvertedSaleFromOrder({ order, actorUid: 'u1', actorName: 'Owner', markFulfilledNow: true }));
});

// 14. Deterministic sale ID & idempotent conversion retries
test('14. Deterministic sale ID converges and repeated conversion returns alreadyConverted=true', () => {
  const order = makeOrder({
    id: 'ord_idem',
    orderNumber: 'ORD-2004',
    items: [makeItem({ id: 'li1', productId: 'p1', name: 'Item', quantity: 1, unitPriceMinor: 100000, unitCostMinorSnapshot: 50000 })],
    subtotalMinor: 100000,
    totalMinor: 100000,
    status: 'fulfilled',
  });
  const first = buildConvertedSaleFromOrder({ order, actorUid: 'u1', actorName: 'Owner', nowMs: NOW });
  assert.equal(first.alreadyConverted, false);
  assert.equal(first.sale.id, getDeterministicSaleIdForOrder('ord_idem'));
  const second = buildConvertedSaleFromOrder({ order: first.order, existingSale: first.sale, actorUid: 'u1', actorName: 'Owner', nowMs: NOW + 50 });
  assert.equal(second.alreadyConverted, true);
  assert.equal(second.sale.id, first.sale.id);
  assert.equal(second.inventoryMovements.length, 0);
});

// 15. Inventory movement idempotency (never double-deducting)
test('15. Order conversion deducts tracked inventory once using deterministic movement IDs', () => {
  const prod = makeProduct({
    id: 'prod_stock',
    name: 'Cooking Oil',
    unit: 'Litre',
    sellingPriceMinor: 50000,
    costPriceMinor: 35000,
    stockQuantity: 10,
  });
  const order = makeOrder({
    id: 'ord_inv',
    orderNumber: 'ORD-2005',
    items: [makeItem({ id: 'li_oil', productId: 'prod_stock', name: 'Cooking Oil', quantity: 3, unitPriceMinor: 50000, unitCostMinorSnapshot: 35000, unit: 'Litre' })],
    subtotalMinor: 150000,
    totalMinor: 150000,
    amountPaidMinor: 150000,
    paymentStatus: 'paid',
    status: 'fulfilled',
  });
  const conv1 = buildConvertedSaleFromOrder({ order, actorUid: 'u1', actorName: 'Owner', products: [prod], deductInventory: true, nowMs: NOW });
  assert.equal(conv1.inventoryMovements.length, 1);
  assert.equal(conv1.inventoryMovements[0].id, getDeterministicConversionMovementId('ord_inv', 'li_oil'));
  assert.equal(conv1.inventoryMovements[0].quantityDelta, -3);
  assert.equal(conv1.updatedProducts[0].stockQuantity, 7);
  assert.equal(conv1.order.inventoryDeducted, true);

  const conv2 = buildConvertedSaleFromOrder({
    order: { ...order, inventoryDeducted: false },
    actorUid: 'u1',
    actorName: 'Owner',
    products: conv1.updatedProducts,
    existingMovements: conv1.inventoryMovements,
    deductInventory: true,
    nowMs: NOW + 100,
  });
  assert.equal(conv2.inventoryMovements.length, 0);
  assert.equal(conv2.updatedProducts.length, 0);
});

// 16. Legacy sales fallback (no paymentHistory, paid cash)
test('16. Legacy sale without paymentHistory reconciles fallback method/amount correctly', () => {
  const legacy: Sale = {
    id: 'sal_leg',
    businessId: 'biz_1',
    saleNumber: 'SAL-OLD',
    customerId: null,
    customerName: 'Legacy Walk-in',
    items: [makeItem({ id: 'i1', name: 'Flour', quantity: 1, unitPriceMinor: 25000, unitCostMinorSnapshot: 18000 })],
    subtotalMinor: 25000,
    discountMinor: 0,
    totalMinor: 25000,
    amountPaidMinor: 25000,
    paymentStatus: 'paid',
    paymentMethod: 'cash',
    source: 'standard',
    notes: '',
    createdBy: 'u1',
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
  };
  const rep = computeFinancialReport({ sales: [legacy], expenses: [], products: [] });
  assert.equal(rep.cashCollectedTotalMinor, 25000);
  assert.equal(rep.collectedCashMinor, 25000);
  assert.equal(rep.receivablesMinor, 0);
});

// 17. Legacy unpaid credit sale yields 0 collected and full receivable
test('17. Legacy unpaid credit sale shows 0 collected and full receivable', () => {
  const creditSale: Sale = {
    id: 'sal_cred',
    businessId: 'biz_1',
    saleNumber: 'SAL-CR',
    customerId: 'cust_1',
    customerName: 'Credit Cust',
    items: [makeItem({ id: 'i1', name: 'Sugar', quantity: 1, unitPriceMinor: 120000, unitCostMinorSnapshot: 90000 })],
    subtotalMinor: 120000,
    discountMinor: 0,
    totalMinor: 120000,
    amountPaidMinor: 0,
    paymentStatus: 'unpaid',
    paymentMethod: 'credit',
    source: 'standard',
    notes: '',
    createdBy: 'u1',
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
  };
  const rep = computeFinancialReport({ sales: [creditSale], expenses: [], products: [] });
  assert.equal(rep.cashCollectedTotalMinor, 0);
  assert.equal(rep.receivablesMinor, 120000);
});

// 18. Expenses & Inventory valuation stay separate from collections
test('18. Operating profit deducts expenses while cash collected stays gross of expenses', () => {
  const sale: Sale = {
    id: 'sal_exp',
    businessId: 'biz_1',
    saleNumber: 'SAL-EX',
    customerId: null,
    customerName: 'C',
    items: [makeItem({ id: 'i1', name: 'Tea', quantity: 1, unitPriceMinor: 100000, unitCostMinorSnapshot: 40000 })],
    subtotalMinor: 100000,
    discountMinor: 0,
    totalMinor: 100000,
    amountPaidMinor: 100000,
    paymentStatus: 'paid',
    paymentMethod: 'cash',
    source: 'pos',
    notes: '',
    createdBy: 'u1',
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
  };
  const prod = makeProduct({
    id: 'p_inv',
    name: 'Tea',
    unit: 'Box',
    sellingPriceMinor: 100000,
    costPriceMinor: 40000,
    stockQuantity: 5,
  });
  const rep = computeFinancialReport({
    sales: [sale],
    expenses: [
      {
        id: 'e1',
        businessId: 'biz_1',
        name: 'Fuel',
        category: 'Transport',
        amountMinor: 15000,
        expenseDate: NOW,
        paymentMethod: 'cash',
        supplier: '',
        description: '',
        referenceNumber: '',
        createdBy: 'u1',
        createdAt: NOW,
        updatedAt: NOW,
        version: 1,
      },
    ],
    products: [prod],
  });
  assert.equal(rep.grossProfitOnKnownCostMinor, 60000);
  assert.equal(rep.operatingProfitHeadlineMinor, 45000);
  assert.equal(rep.cashCollectedTotalMinor, 100000);
  assert.equal(rep.inventoryValueMinor, 200000);
});

// 19. Conversion rejects non-fulfilled order unless markFulfilledNow=true
test('19. Unfulfilled order requires markFulfilledNow=true to convert', () => {
  const order = makeOrder({ id: 'ord_nf', orderNumber: 'ORD-NF', status: 'confirmed' });
  assert.throws(() => buildConvertedSaleFromOrder({ order, actorUid: 'u1', actorName: 'Owner' }));
});

// 20. Full KES 5,000 E2E Lifecycle Flow
test('20. Full KES 5,000 E2E: Deposit 2,000 → Confirm → Assign → Start → GPS Arrival → Handover → M-Pesa 3,000 → Complete → Reconcile → Single Sale', () => {
  const prod = makeProduct({
    id: 'prod_5k',
    name: 'Solar Lamp Kit',
    sellingPriceMinor: 500000,
    costPriceMinor: 320000,
    stockQuantity: 4,
  });

  let customerBalanceMinor = 500000;
  let order = makeOrder({
    id: 'ord_5k',
    orderNumber: 'ORD-5000',
    customerId: 'cust_5k',
    customerName: 'Grace Wanjiku',
    items: [makeItem({ id: 'li_lamp', productId: prod.id, name: prod.name, quantity: 1, unitPriceMinor: 500000, unitCostMinorSnapshot: 320000 })],
    subtotalMinor: 500000,
    totalMinor: 500000,
    paymentHistory: [],
    deliveryRequired: true,
    deliveryId: 'del_5k',
    createdBy: 'owner_1',
  });
  const depRes = applyPaymentRecordIdempotent({
    totalMinor: order.totalMinor,
    existingPayments: order.paymentHistory || [],
    existingAmountPaidMinor: order.amountPaidMinor ?? 0,
    record: { id: 'pay_dep_5k', method: 'cash', amountMinor: 200000, recordedBy: 'owner_1', recordedAt: NOW + 1000, verificationType: 'manual' },
  });
  order = { ...order, amountPaidMinor: depRes.amountPaidMinor, paymentStatus: depRes.paymentStatus, paymentHistory: depRes.paymentHistory };
  customerBalanceMinor += depRes.customerBalanceDeltaMinor;
  assert.equal(customerBalanceMinor, 300000);
  assert.equal(order.amountPaidMinor, 200000);

  const repMid = computeFinancialReport({ sales: [], expenses: [], products: [prod], orders: [order] });
  assert.equal(repMid.netSalesMinor, 0);
  assert.equal(repMid.orderAdvancesCollectedMinor, 200000);
  assert.equal(repMid.unconvertedOrderBalanceMinor, 300000);

  const delivery: Delivery = {
    id: 'del_5k',
    businessId: 'biz_1',
    deliveryNumber: 'DEL-5000',
    customerId: 'cust_5k',
    customerName: 'Grace Wanjiku',
    customerPhone: '0712345678',
    orderId: order.id,
    orderNumber: order.orderNumber,
    orderTotalMinor: 500000,
    orderAmountPaidMinor: 200000,
    destinationSnapshot: {
      latitude: -1.2921,
      longitude: 36.8219,
      accuracyMeters: 10,
      address: 'Main Street',
      neighbourhood: 'Kilimani',
      landmark: 'Blue Gate',
      locationDescription: '',
      pinLabel: 'Home',
      source: 'gps',
      capturedAt: NOW,
    },
    destinationLocked: true,
    instructions: '',
    status: 'completed',
    assignmentMode: 'specific_rider',
    assignedToUid: 'rider_1',
    assignedToName: 'John Rider',
    assignedToRole: 'rider',
    activeDispatchId: null,
    scheduledAt: null,
    acceptedAt: NOW + 2000,
    startedAt: NOW + 3000,
    gpsArrivalAt: NOW + 9000,
    gpsArrivalDistanceMeters: 18,
    handoverConfirmedAt: NOW + 10000,
    completedAt: NOW + 11000,
    completionNotes: 'Handed to Grace',
    recipientConfirmationName: 'Grace Wanjiku',
    deliveryOutcome: 'completed',
    collectionOutcome: 'full',
    collectedTotalMinor: 300000,
    collectionPendingReconciliation: true,
    amountToCollectMinor: 300000,
    createdBy: 'owner_1',
    createdAt: NOW,
    updatedAt: NOW + 11000,
    version: 3,
  };
  const riderCol: DeliveryCollectionRecord = {
    id: 'dcol_5k_mpesa',
    businessId: 'biz_1',
    deliveryId: delivery.id,
    orderId: order.id,
    customerId: delivery.customerId,
    method: 'mpesa',
    amountMinor: 300000,
    reference: 'TJX890123K',
    outcome: 'full',
    deliveryOutcome: 'completed',
    recordedBy: 'rider_1',
    recordedByName: 'John Rider',
    recordedAt: NOW + 10500,
    verificationType: 'manual',
  };

  const colPay = deliveryCollectionToPaymentRecord(riderCol);
  const applyCol = applyPaymentRecordIdempotent({
    totalMinor: order.totalMinor,
    existingPayments: order.paymentHistory || [],
    existingAmountPaidMinor: order.amountPaidMinor ?? 0,
    record: colPay,
  });
  assert.equal(applyCol.applied, true);
  assert.equal(applyCol.amountPaidMinor, 500000);
  assert.equal(applyCol.paymentStatus, 'paid');
  customerBalanceMinor += applyCol.customerBalanceDeltaMinor;
  assert.equal(customerBalanceMinor, 0);

  const replayCol = applyPaymentRecordIdempotent({
    totalMinor: order.totalMinor,
    existingPayments: applyCol.paymentHistory,
    existingAmountPaidMinor: applyCol.amountPaidMinor,
    record: colPay,
  });
  assert.equal(replayCol.alreadyApplied, true);
  assert.equal(replayCol.customerBalanceDeltaMinor, 0);

  order = { ...order, amountPaidMinor: applyCol.amountPaidMinor, paymentStatus: applyCol.paymentStatus, paymentHistory: applyCol.paymentHistory };
  const conv = buildConvertedSaleFromOrder({
    order,
    delivery,
    actorUid: 'owner_1',
    actorName: 'Owner',
    products: [prod],
    deductInventory: true,
    markFulfilledNow: true,
    nowMs: NOW + 12000,
  });
  assert.equal(conv.alreadyConverted, false);
  assert.equal(conv.sale.totalMinor, 500000);
  assert.equal(conv.sale.amountPaidMinor, 500000);
  assert.equal(conv.sale.paymentStatus, 'paid');
  assert.equal(conv.sale.paymentHistory?.length, 2);
  assert.equal(conv.updatedProducts[0].stockQuantity, 3);

  const repFinal = computeFinancialReport({
    sales: [conv.sale],
    expenses: [],
    products: conv.updatedProducts,
    orders: [conv.order],
  });
  assert.equal(repFinal.netSalesMinor, 500000);
  assert.equal(repFinal.cogsKnownMinor, 320000);
  assert.equal(repFinal.grossProfitOnKnownCostMinor, 180000);
  assert.equal(repFinal.cashCollectedTotalMinor, 500000);
  assert.equal(repFinal.collectedCashMinor, 200000);
  assert.equal(repFinal.collectedMpesaMinor, 300000);
  assert.equal(repFinal.receivablesMinor, 0);
  assert.equal(repFinal.orderAdvancesCollectedMinor, 0);
  assert.equal(repFinal.linkedOrderCount, 1);
  assert.equal(repFinal.totalCashInflowIncludingAdvancesMinor, 500000);
  assert.equal(repFinal.isProfitabilityComplete, true);
});

console.log(`\nALL ${passed}/${passed} FINANCIAL INTEGRITY TESTS PASSED.`);
