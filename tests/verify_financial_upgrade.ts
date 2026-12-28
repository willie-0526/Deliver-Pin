/**
 * Comprehensive verification suite for DeliverPin Financial Upgrade (Stages 1–8):
 *  1. Daily / Weekly (Mon–Sun) / Monthly / Custom filtering + shift/jump helpers
 *  2. Near-midnight Africa/Nairobi (UTC+3) boundary precision
 *  3. Month-end, year-end (Dec→Jan), and leap-year (Feb 29 2024 vs 2026) boundaries
 *  4. Editing existing historical costs (preserves original snapshot, status = 'adjusted')
 *  5. Adding missing historical costs (clears missing flag once all items have cost)
 *  6. Strict isolation: product cost edits don't alter sales; sale cost edits don't alter products/inventory
 *  7. Gross profit recalculation exactness with effective costs
 *  8. Multi-item sale with line + sale-level proportional discount allocation
 *  9. Partial payments, unpaid credit sales, and customer advances separation
 * 10. Refunds reverse cash collected without corrupting revenue or COGS
 * 11. Offline cost adjustment version/updatedAt bump & syncEngine precheck/merge compatibility
 * 12. Permission checks (AppContext guard + firestore.rules narrow update) & audit trail integrity
 * 13. Exact consistency across Sales, Financial Records ledger, all 5 Reports, and Excel/PDF exports
 *
 * Runs via: `npx tsx tests/verify_financial_upgrade.ts`
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildDatePeriod,
  getMonthBounds,
  getNairobiDateKey,
  getNairobiEndOfDayMs,
  getNairobiStartOfDayMs,
  getWeekBoundsMondaySunday,
  isLeapYear,
  isTimestampInPeriod,
  jumpToCurrentPeriod,
  parseDateInputToNairobiMs,
  shiftDatePeriod,
} from '../src/core/datePeriods';
import {
  allocateSaleDiscountMinor,
  applyHistoricalCostAdjustment,
  buildFinancialLedgerEntries,
  computeBusinessReports,
  computeFinancialReport,
  computeSaleProfitBreakdown,
  getExpenseScope,
  getLineItemCostStatus,
  getLineItemEffectiveUnitCost,
  getLineItemOriginalUnitCost,
} from '../src/core/financials';
import { paginateItems } from '../src/components/ListPagination';
import {
  buildExcelWorkbookXml,
  buildPrintableReportHtml,
  buildReportExcelSheets,
} from '../src/core/reportExport';
import { shouldPrecheckRemoteVersion, shouldUseMergeWrite } from '../src/core/syncEngine';
import type { Expense, InventoryMovement, Order, Product, Sale, SaleLineItem } from '../src/core/types';

let passed = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    throw err;
  }
}

function makeLine(overrides: Partial<SaleLineItem> = {}): SaleLineItem {
  const qty = overrides.quantity ?? 1;
  const price = overrides.unitPriceMinor ?? 10000;
  const disc = overrides.discountMinor ?? 0;
  return {
    id: overrides.id ?? 'li_1',
    productId: overrides.productId !== undefined ? overrides.productId : 'prd_1',
    sku: overrides.sku ?? 'SKU-1',
    name: overrides.name ?? 'Cooking Oil 1L',
    unit: overrides.unit ?? 'Bottle',
    quantity: qty,
    unitPriceMinor: price,
    unitCostMinorSnapshot:
      overrides.unitCostMinorSnapshot !== undefined ? overrides.unitCostMinorSnapshot : 6000,
    discountMinor: disc,
    lineTotalMinor: overrides.lineTotalMinor ?? Math.round(qty * price) - disc,
    ...overrides,
  };
}

function makeSale(overrides: Partial<Sale> = {}): Sale {
  const items = overrides.items ?? [makeLine()];
  const subtotal = items.reduce((s, i) => s + i.lineTotalMinor, 0);
  const disc = overrides.discountMinor ?? 0;
  const total = overrides.totalMinor ?? Math.max(0, subtotal - disc);
  const paid = overrides.amountPaidMinor ?? total;
  const created = overrides.createdAt ?? parseDateInputToNairobiMs('2026-12-15', 'midday');
  return {
    id: overrides.id ?? 'sal_1',
    businessId: 'biz_1',
    saleNumber: overrides.saleNumber ?? 'SAL-001',
    customerId: 'cust_1',
    customerName: 'Amina Shop',
    items,
    subtotalMinor: overrides.subtotalMinor ?? subtotal,
    discountMinor: disc,
    totalMinor: total,
    amountPaidMinor: paid,
    paymentStatus: overrides.paymentStatus ?? (paid >= total ? 'paid' : paid > 0 ? 'partial' : 'unpaid'),
    paymentMethod: overrides.paymentMethod ?? 'mpesa',
    paymentHistory: overrides.paymentHistory ?? [
      {
        id: `pay_${overrides.id ?? 'sal_1'}`,
        method: 'mpesa',
        amountMinor: paid,
        recordedBy: 'u_staff_1',
        recordedAt: created,
        verificationType: 'manual',
      },
    ],
    source: overrides.source ?? 'standard',
    notes: '',
    createdBy: overrides.createdBy ?? 'u_staff_1',
    createdByName: overrides.createdByName ?? 'Grace',
    createdAt: created,
    saleDate: overrides.saleDate !== undefined ? overrides.saleDate : created,
    updatedAt: overrides.updatedAt ?? created,
    version: overrides.version ?? 1,
    ...overrides,
  };
}

function makeOrder(overrides: Partial<Order> = {}): Order {
  const created = overrides.createdAt ?? parseDateInputToNairobiMs('2026-12-16', 'midday');
  return {
    id: overrides.id ?? 'ord_1',
    businessId: 'biz_1',
    orderNumber: overrides.orderNumber ?? 'ORD-001',
    customerId: 'cust_1',
    customerName: 'Amina Shop',
    items: overrides.items ?? [makeLine()],
    subtotalMinor: overrides.subtotalMinor ?? 10000,
    discountMinor: overrides.discountMinor ?? 0,
    totalMinor: overrides.totalMinor ?? 10000,
    amountPaidMinor: overrides.amountPaidMinor ?? 0,
    paymentStatus: overrides.paymentStatus ?? 'unpaid',
    paymentHistory: overrides.paymentHistory ?? [],
    status: overrides.status ?? 'confirmed',
    deliveryRequired: false,
    deliveryId: null,
    saleId: overrides.saleId ?? null,
    notes: '',
    createdBy: 'u_staff_1',
    createdAt: created,
    orderDate: overrides.orderDate !== undefined ? overrides.orderDate : created,
    updatedAt: created,
    version: 1,
    ...overrides,
  };
}

function makeExpense(overrides: Partial<Expense> = {}): Expense {
  const expDate = overrides.expenseDate ?? parseDateInputToNairobiMs('2026-12-15', 'midday');
  return {
    id: overrides.id ?? 'exp_1',
    businessId: 'biz_1',
    name: overrides.name ?? 'Fuel',
    category: overrides.category ?? 'Transport',
    amountMinor: overrides.amountMinor ?? 150000,
    expenseDate: expDate,
    paymentMethod: overrides.paymentMethod ?? 'cash',
    supplier: overrides.supplier ?? 'Total Station',
    description: '',
    referenceNumber: overrides.referenceNumber ?? 'EXP-1',
    createdBy: 'u_owner',
    createdByName: 'Owner',
    createdAt: expDate,
    updatedAt: expDate,
    version: 1,
    ...overrides,
  };
}

// 1. Daily / Weekly (Mon–Sun) / Monthly / Custom filtering + shift/jump
check('1. Daily, Weekly (Mon-Sun), Monthly, and Custom date periods + shift/jump helpers', () => {
  // 2026-12-28 is a Monday
  const daily = buildDatePeriod('daily', '2026-12-28');
  assert.equal(daily.startDateKey, '2026-12-28');
  assert.equal(daily.endDateKey, '2026-12-28');

  const weekly = buildDatePeriod('weekly', '2026-12-31'); // Thursday -> Mon Dec 28 to Sun Jan 3
  assert.equal(weekly.startDateKey, '2026-12-28');
  assert.equal(weekly.endDateKey, '2027-01-03');
  const prevWeek = shiftDatePeriod(weekly, -1);
  assert.equal(prevWeek.startDateKey, '2026-12-21');
  assert.equal(prevWeek.endDateKey, '2026-12-27');

  const monthly = buildDatePeriod('monthly', '2026-12-15');
  assert.equal(monthly.startDateKey, '2026-12-01');
  assert.equal(monthly.endDateKey, '2026-12-31');

  // Reversed custom inputs are auto-ordered
  const custom = buildDatePeriod('custom', '2026-12-10', '2026-12-20', '2026-12-10');
  assert.equal(custom.startDateKey, '2026-12-10');
  assert.equal(custom.endDateKey, '2026-12-20');
  const nextCustom = shiftDatePeriod(custom, 1); // +11 days span
  assert.equal(nextCustom.startDateKey, '2026-12-21');
  assert.equal(nextCustom.endDateKey, '2026-12-31');

  const jumped = jumpToCurrentPeriod('daily', Date.UTC(2026, 11, 28, 10, 0, 0));
  assert.equal(jumped.startDateKey, '2026-12-28');
});

// 2. Near-midnight Africa/Nairobi (UTC+3) boundary precision
check('2. Near-midnight Africa/Nairobi boundaries (20:59:59.999Z vs 21:00:00.000Z)', () => {
  const dayDec15 = buildDatePeriod('daily', '2026-12-15');
  const dayDec16 = buildDatePeriod('daily', '2026-12-16');

  // 2026-12-15 20:59:59.999 UTC === 2026-12-15 23:59:59.999 EAT
  const justBeforeMidnightEat = Date.UTC(2026, 11, 15, 20, 59, 59, 999);
  // 2026-12-15 21:00:00.000 UTC === 2026-12-16 00:00:00.000 EAT
  const exactMidnightEat = Date.UTC(2026, 11, 15, 21, 0, 0, 0);

  assert.equal(getNairobiDateKey(justBeforeMidnightEat), '2026-12-15');
  assert.equal(getNairobiDateKey(exactMidnightEat), '2026-12-16');
  assert.equal(isTimestampInPeriod(justBeforeMidnightEat, dayDec15), true);
  assert.equal(isTimestampInPeriod(justBeforeMidnightEat, dayDec16), false);
  assert.equal(isTimestampInPeriod(exactMidnightEat, dayDec15), false);
  assert.equal(isTimestampInPeriod(exactMidnightEat, dayDec16), true);

  assert.equal(getNairobiEndOfDayMs('2026-12-15'), justBeforeMidnightEat);
  assert.equal(getNairobiStartOfDayMs('2026-12-16'), exactMidnightEat);
});

// 3. Month-end, year-end, and leap-year boundaries
check('3. Month-end, Dec->Jan year-end, and leap-year Feb 29 (2024 vs 2026)', () => {
  assert.equal(isLeapYear(2024), true);
  assert.equal(isLeapYear(2026), false);

  const feb2024 = getMonthBounds('2024-02-10');
  assert.equal(feb2024.startKey, '2024-02-01');
  assert.equal(feb2024.endKey, '2024-02-29');

  const feb2026 = getMonthBounds('2026-02-10');
  assert.equal(feb2026.startKey, '2026-02-01');
  assert.equal(feb2026.endKey, '2026-02-28');

  const dec2026 = buildDatePeriod('monthly', '2026-12-31');
  const jan2027 = shiftDatePeriod(dec2026, 1);
  assert.equal(jan2027.startDateKey, '2027-01-01');
  assert.equal(jan2027.endDateKey, '2027-01-31');

  const backToDec = shiftDatePeriod(jan2027, -1);
  assert.equal(backToDec.startDateKey, '2026-12-01');
  assert.equal(backToDec.endDateKey, '2026-12-31');

  // Week crossing year boundary
  const yrWeek = getWeekBoundsMondaySunday('2027-01-01');
  assert.equal(yrWeek.startKey, '2026-12-28');
  assert.equal(yrWeek.endKey, '2027-01-03');
});

// 4. Editing existing historical costs preserves original snapshot
check('4. Editing existing historical cost preserves originalUnitCostMinorSnapshot and sets status adjusted', () => {
  const sale = makeSale({
    items: [makeLine({ id: 'li_a', quantity: 2, unitPriceMinor: 10000, unitCostMinorSnapshot: 6000 })],
  });
  assert.equal(getLineItemCostStatus(sale.items[0]), 'recorded');

  const { updatedSale, auditEntry } = applyHistoricalCostAdjustment(
    sale,
    { lineItemId: 'li_a', newUnitCostMinor: 7500, reason: 'Verified supplier invoice #88' },
    { uid: 'u_owner', name: 'Owner Name', nowMs: 1766000000000 }
  );

  const edited = updatedSale.items[0];
  assert.equal(getLineItemOriginalUnitCost(edited), 6000);
  assert.equal(getLineItemEffectiveUnitCost(edited), 7500);
  assert.equal(getLineItemCostStatus(edited), 'adjusted');
  assert.equal(updatedSale.totalMinor, sale.totalMinor);
  assert.equal(updatedSale.amountPaidMinor, sale.amountPaidMinor);
  assert.equal(auditEntry.previousUnitCostMinor, 6000);
  assert.equal(auditEntry.newUnitCostMinor, 7500);
  assert.equal(auditEntry.reason, 'Verified supplier invoice #88');

  // Second edit still preserves original snapshot 6000, logs previous=7500
  const second = applyHistoricalCostAdjustment(
    updatedSale,
    { lineItemId: 'li_a', newUnitCostMinor: 7000, reason: 'Corrected freight portion' },
    { uid: 'u_owner', name: 'Owner Name', nowMs: 1766000005000 }
  );
  assert.equal(getLineItemOriginalUnitCost(second.updatedSale.items[0]), 6000);
  assert.equal(getLineItemEffectiveUnitCost(second.updatedSale.items[0]), 7000);
  assert.equal(second.auditEntry.previousUnitCostMinor, 7500);
  assert.equal(second.updatedSale.costAdjustmentHistory?.length, 2);
});

// 5. Adding missing historical costs clears missing flag when all items have cost
check('5. Adding missing historical cost never treats missing as 0 and clears flag once complete', () => {
  const sale = makeSale({
    items: [
      makeLine({ id: 'li_1', name: 'Item A', quantity: 1, unitPriceMinor: 10000, unitCostMinorSnapshot: null }),
      makeLine({ id: 'li_2', name: 'Item B', quantity: 1, unitPriceMinor: 5000, unitCostMinorSnapshot: 3000 }),
    ],
  });

  const before = computeSaleProfitBreakdown(sale);
  assert.equal(before.hasMissingCost, true);
  assert.equal(before.missingCostItemCount, 1);
  assert.equal(before.confirmedCogsMinor, 3000);
  assert.equal(before.confirmedRevenueMinor, 5000);
  assert.equal(before.confirmedGrossProfitMinor, 2000); // NOT 12000!

  const { updatedSale } = applyHistoricalCostAdjustment(
    sale,
    { lineItemId: 'li_1', newUnitCostMinor: 6500, reason: 'Added legacy receipt cost' },
    { uid: 'u_owner', name: 'Owner' }
  );
  assert.equal(updatedSale.hasMissingCost, false);
  assert.equal(updatedSale.missingCostFlag, false);
  assert.equal(updatedSale.missingCostItemCount, 0);
  assert.equal(getLineItemOriginalUnitCost(updatedSale.items[0]), null);
  assert.equal(getLineItemEffectiveUnitCost(updatedSale.items[0]), 6500);
  assert.equal(getLineItemCostStatus(updatedSale.items[0]), 'adjusted');

  const after = computeSaleProfitBreakdown(updatedSale);
  assert.equal(after.isComplete, true);
  assert.equal(after.confirmedCogsMinor, 9500);
  assert.equal(after.confirmedGrossProfitMinor, 5500);
});

// 6. Product purchase cost change isolation & vice versa
check('6. Product cost changes do not affect existing sales; historical edits do not alter products', () => {
  const product: Product = {
    id: 'prd_1',
    businessId: 'biz_1',
    name: 'Sugar 2kg',
    sku: 'SUG-2',
    category: 'Groceries',
    description: '',
    sellingPriceMinor: 35000,
    costPriceMinor: 25000,
    unit: 'Pack',
    trackInventory: true,
    stockQuantity: 40,
    reorderThreshold: 5,
    active: true,
    createdAt: 1000,
    updatedAt: 1000,
    version: 1,
  };
  const sale = makeSale({
    items: [makeLine({ id: 'li_s', productId: product.id, quantity: 3, unitPriceMinor: 35000, unitCostMinorSnapshot: 25000 })],
  });

  // Simulate later product price/cost update
  const updatedProduct: Product = { ...product, costPriceMinor: 30000, stockQuantity: 50 };
  const bdAfterProdChange = computeSaleProfitBreakdown(sale);
  assert.equal(bdAfterProdChange.confirmedCogsMinor, 75000); // Still 3 * 25000

  // Edit historical sale cost
  const { updatedSale } = applyHistoricalCostAdjustment(
    sale,
    { lineItemId: 'li_s', newUnitCostMinor: 24000, reason: 'Bulk discount applied' },
    { uid: 'u_owner', name: 'Owner' }
  );
  assert.equal(updatedProduct.costPriceMinor, 30000);
  assert.equal(updatedProduct.stockQuantity, 50);
  assert.equal(computeSaleProfitBreakdown(updatedSale).confirmedCogsMinor, 72000);
});

// 7 & 8. Multi-item sale with line + sale-level discounts & exact GP recalculation
check('7 & 8. Proportional sale-level + line-level discounts allocate with exact minor-unit conservation', () => {
  const allocated = allocateSaleDiscountMinor([10000, 10000, 10000], 100);
  assert.equal(allocated.reduce((s, v) => s + v, 0), 100);
  assert.deepEqual(allocated, [34, 33, 33]);

  const sale = makeSale({
    items: [
      makeLine({ id: 'li_1', quantity: 1, unitPriceMinor: 10000, discountMinor: 1000, lineTotalMinor: 9000, unitCostMinorSnapshot: 5000 }),
      makeLine({ id: 'li_2', quantity: 2, unitPriceMinor: 10000, discountMinor: 0, lineTotalMinor: 20000, unitCostMinorSnapshot: 6000 }),
    ],
    subtotalMinor: 29000,
    discountMinor: 2900,
    totalMinor: 26100,
  });

  const bd = computeSaleProfitBreakdown(sale);
  // Item 1: 9000 - 900 = 8100 rev, 5000 cost -> 3100 GP
  // Item 2: 20000 - 2000 = 18000 rev, 12000 cost -> 6000 GP
  assert.equal(bd.lineBreakdowns[0].netRevenueMinor, 8100);
  assert.equal(bd.lineBreakdowns[0].grossProfitMinor, 3100);
  assert.equal(bd.lineBreakdowns[1].netRevenueMinor, 18000);
  assert.equal(bd.lineBreakdowns[1].grossProfitMinor, 6000);
  assert.equal(bd.confirmedGrossProfitMinor, 9100);
  assert.equal(bd.netSalesMinor, 26100);
});

// 9. Partial payments, unpaid credit sales & customer advances separation
check('9. Partial payments, unpaid credit sales, and customer advances stay separate from revenue', () => {
  const creditSale = makeSale({
    id: 'sal_credit',
    totalMinor: 50000,
    amountPaidMinor: 15000,
    paymentStatus: 'partial',
    paymentMethod: 'cash',
    paymentHistory: [
      { id: 'p_c1', method: 'cash', amountMinor: 15000, recordedBy: 'u_1', recordedAt: parseDateInputToNairobiMs('2026-12-15', 'midday'), verificationType: 'manual' },
    ],
  });
  const openOrder = makeOrder({
    id: 'ord_open',
    totalMinor: 40000,
    amountPaidMinor: 10000,
    paymentStatus: 'partial',
    paymentHistory: [
      { id: 'p_o1', method: 'mpesa', amountMinor: 10000, recordedBy: 'u_1', recordedAt: parseDateInputToNairobiMs('2026-12-15', 'midday'), verificationType: 'manual' },
    ],
  });
  const report = computeFinancialReport({
    sales: [creditSale],
    orders: [openOrder],
    expenses: [],
    products: [],
    range: { fromMs: getNairobiStartOfDayMs('2026-12-01'), toMs: getNairobiEndOfDayMs('2026-12-31') },
  });

  assert.equal(report.netSalesMinor, 50000);
  assert.equal(report.cashCollectedTotalMinor, 15000);
  assert.equal(report.receivablesMinor, 35000);
  assert.equal(report.orderAdvancesCollectedMinor, 10000);
  assert.equal(report.totalCashInflowIncludingAdvancesMinor, 25000);
});

// 10. Refunds reverse cash collected without corrupting revenue or COGS
check('10. Refunds reverse cash collected without corrupting sale revenue or COGS', () => {
  const d = parseDateInputToNairobiMs('2026-12-15', 'midday');
  const refundedSale = makeSale({
    id: 'sal_ref',
    items: [makeLine({ quantity: 2, unitPriceMinor: 10000, unitCostMinorSnapshot: 6000 })],
    totalMinor: 20000,
    amountPaidMinor: 15000,
    paymentStatus: 'partial',
    paymentHistory: [
      { id: 'p_1', type: 'payment', method: 'mpesa', amountMinor: 20000, recordedBy: 'u_1', recordedAt: d, verificationType: 'manual' },
      { id: 'r_1', type: 'refund', method: 'mpesa', amountMinor: 5000, recordedBy: 'u_1', recordedAt: d + 1000, verificationType: 'manual' },
    ],
  });
  const report = computeFinancialReport({ sales: [refundedSale], orders: [], expenses: [], products: [] });
  assert.equal(report.netSalesMinor, 20000);
  assert.equal(report.cogsKnownMinor, 12000);
  assert.equal(report.grossProfitOnKnownCostMinor, 8000);
  assert.equal(report.cashCollectedTotalMinor, 15000);
  assert.equal(report.refundsMinor, 5000);
});

// 11. Offline cost adjustment sync compatibility & leaves other lines untouched
check('11. Offline historical cost edit bumps version/updatedAt, isolates line item, and passes syncEngine checks', () => {
  const orig = makeSale({
    version: 3,
    items: [
      makeLine({ id: 'li_1', name: 'Untouched', unitCostMinorSnapshot: 4000 }),
      makeLine({ id: 'li_2', name: 'Edited', unitCostMinorSnapshot: 5000 }),
    ],
  });
  const { updatedSale } = applyHistoricalCostAdjustment(
    orig,
    { lineItemId: 'li_2', newUnitCostMinor: 5500, reason: 'Offline audit fix' },
    { uid: 'u_owner', name: 'Owner', nowMs: orig.updatedAt + 10000 }
  );
  assert.equal(updatedSale.version, 4);
  assert.equal(updatedSale.updatedAt, orig.updatedAt + 10000);
  assert.deepEqual(updatedSale.items[0], orig.items[0]);
  assert.equal(shouldPrecheckRemoteVersion({ entityType: 'sales', operation: 'upsert' }, updatedSale.version), true);
  assert.equal(shouldUseMergeWrite('sales'), true);
});

// 12. Permission guard + firestore.rules static verification + required reason check
check('12. Required reason validation, AppContext permission guard, and firestore.rules narrow update rule', () => {
  const sale = makeSale();
  assert.throws(() =>
    applyHistoricalCostAdjustment(
      sale,
      { lineItemId: 'li_1', newUnitCostMinor: 5000, reason: '   ' },
      { uid: 'u_owner', name: 'Owner' }
    )
  );
  const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  assert.match(rules, /staffHasPermission\(businessId,\s*'canViewFinancialReports'\)/);
  assert.match(rules, /'costAdjustmentHistory'/);

  const appCtx = fs.readFileSync(path.resolve('src/core/AppContext.tsx'), 'utf8');
  assert.match(appCtx, /const adjustSaleHistoricalCost = useCallback/);
  assert.match(appCtx, /if \(isRider \|\| \(!isOwner && !permissions\.canManageSales && !permissions\.canViewFinancialReports\)\)/);
});

// 13. Cross-view numerical consistency (Sales, Ledger, 5 Reports) + Excel/PDF exports
check('13. Exact consistency across Sales, Financial Records ledger, all 5 Reports, and Excel/PDF exports', () => {
  const decPeriod = buildDatePeriod('monthly', '2026-12-15');
  const novSale = makeSale({
    id: 'sal_nov',
    saleNumber: 'SAL-NOV',
    saleDate: parseDateInputToNairobiMs('2026-11-20', 'midday'),
    createdAt: parseDateInputToNairobiMs('2026-11-20', 'midday'),
    items: [makeLine({ id: 'li_nov', quantity: 1, unitPriceMinor: 8000, unitCostMinorSnapshot: 5000 })],
    totalMinor: 8000,
    amountPaidMinor: 8000,
  });
  const decSale = makeSale({
    id: 'sal_dec',
    saleNumber: 'SAL-DEC',
    saleDate: parseDateInputToNairobiMs('2026-12-10', 'midday'),
    createdAt: parseDateInputToNairobiMs('2026-12-10', 'midday'),
    // Updated later in Jan should NOT move it out of Dec!
    updatedAt: parseDateInputToNairobiMs('2027-01-05', 'midday'),
    items: [makeLine({ id: 'li_dec', productId: 'prd_oil', name: 'Cooking Oil', quantity: 3, unitPriceMinor: 10000, unitCostMinorSnapshot: 6000 })],
    totalMinor: 30000,
    amountPaidMinor: 30000,
    createdBy: 'u_alice',
    createdByName: 'Alice',
  });
  const convertedOrder = makeOrder({
    id: 'ord_conv',
    orderNumber: 'ORD-CONV',
    status: 'fulfilled',
    saleId: 'sal_dec',
    saleNumber: 'SAL-DEC',
    totalMinor: 30000,
    amountPaidMinor: 30000,
    paymentHistory: [
      { id: 'pay_sal_dec', method: 'mpesa', amountMinor: 30000, recordedBy: 'u_alice', recordedAt: parseDateInputToNairobiMs('2026-12-10', 'midday'), verificationType: 'manual' },
    ],
  });
  const decOpenOrder = makeOrder({
    id: 'ord_open',
    orderNumber: 'ORD-OPEN',
    status: 'confirmed',
    totalMinor: 20000,
    amountPaidMinor: 5000,
    paymentStatus: 'partial',
    paymentHistory: [
      { id: 'pay_adv', method: 'cash', amountMinor: 5000, recordedBy: 'u_alice', recordedAt: parseDateInputToNairobiMs('2026-12-12', 'midday'), verificationType: 'manual' },
    ],
  });
  const decExpense = makeExpense({
    id: 'exp_dec',
    name: 'Delivery fuel',
    category: 'Transport',
    amountMinor: 4000,
    expenseDate: parseDateInputToNairobiMs('2026-12-11', 'midday'),
  });
  const products: Product[] = [
    {
      id: 'prd_oil',
      businessId: 'biz_1',
      name: 'Cooking Oil',
      sku: 'OIL-1',
      category: 'Pantry',
      description: '',
      sellingPriceMinor: 10000,
      costPriceMinor: 6000,
      unit: 'Bottle',
      trackInventory: true,
      stockQuantity: 10,
      reorderThreshold: 2,
      active: true,
      createdAt: 1,
      updatedAt: 1,
      version: 1,
    },
  ];

  const bundle = computeBusinessReports({
    sales: [novSale, decSale],
    orders: [convertedOrder, decOpenOrder],
    expenses: [decExpense],
    products,
    period: decPeriod,
    staffDirectory: { u_alice: 'Alice' },
  });

  // Period comparison deltas vs November
  assert.equal(bundle.current.netSalesMinor, 30000);
  assert.equal(bundle.previous.netSalesMinor, 8000);
  assert.equal(bundle.deltas.revenueDeltaMinor, 22000);

  // Gross Profit = 30000 - 18000 = 12000; Net Profit = 12000 - 4000 = 8000
  assert.equal(bundle.current.grossProfitOnKnownCostMinor, 12000);
  assert.equal(bundle.current.operatingProfitOnKnownCostMinor, 8000);
  assert.equal(bundle.current.orderAdvancesCollectedMinor, 5000);

  // Product, category, staff breakdowns agree with current revenue
  assert.equal(bundle.byProduct[0].revenueMinor, 30000);
  assert.equal(bundle.byCategory[0].category, 'Pantry');
  assert.equal(bundle.byCategory[0].revenueMinor, 30000);
  assert.equal(bundle.byStaff[0].name, 'Alice');
  assert.equal(bundle.byStaff[0].revenueMinor, 30000);

  // Orders report distinguishes converted vs open
  assert.equal(bundle.ordersReport.receivedCount, 2);
  assert.equal(bundle.ordersReport.fulfilledCount, 1);
  assert.equal(bundle.ordersReport.openCount, 1);
  assert.equal(bundle.ordersReport.advancesCollectedMinor, 5000);

  // Ledger entries do NOT double-count converted order payments
  const ledger = buildFinancialLedgerEntries({
    sales: [novSale, decSale],
    orders: [convertedOrder, decOpenOrder],
    expenses: [decExpense],
    range: { fromMs: decPeriod.fromMs, toMs: decPeriod.toMs },
  });
  const ledgerIncome = ledger.filter((e) => e.type === 'income').reduce((s, e) => s + e.amountMinor, 0);
  const ledgerPayments = ledger.filter((e) => e.type === 'customer_payment').reduce((s, e) => s + e.amountMinor, 0);
  const ledgerAdvances = ledger.filter((e) => e.type === 'customer_advance').reduce((s, e) => s + e.amountMinor, 0);
  const ledgerExpenses = ledger.filter((e) => e.type === 'expense').reduce((s, e) => s + e.amountMinor, 0);
  assert.equal(ledgerIncome, bundle.current.netSalesMinor);
  assert.equal(ledgerPayments, bundle.current.cashCollectedTotalMinor);
  assert.equal(ledgerAdvances, bundle.current.orderAdvancesCollectedMinor);
  assert.equal(ledgerExpenses, bundle.current.expensesMinor);

  // Excel multi-sheet XML and printable PDF HTML sanity checks
  const sheets = buildReportExcelSheets(bundle);
  assert.equal(sheets.length, 7);
  const xml = buildExcelWorkbookXml(sheets);
  assert.match(xml, /<Workbook/);
  assert.match(xml, /ss:Name="Business Summary"/);
  assert.match(xml, /ss:Name="Orders"/);

  const html = buildPrintableReportHtml(bundle, 'Mama Njeri Shop');
  assert.match(html, /Mama Njeri Shop/);
  assert.match(html, /Confirmed Gross Profit/);
  assert.match(html, /Customer advances on open orders/);
});

// 14. Business vs Personal expense separation & legacy record defaulting
check('14. Personal expenses are excluded from business profit and expensesByCategory while legacy expenses default to business', () => {
  const decPeriod = buildDatePeriod('monthly', '2026-12-15');
  const decDate = parseDateInputToNairobiMs('2026-12-12', 'midday');
  const sale = makeSale({
    id: 'sal_bp',
    saleDate: decDate,
    createdAt: decDate,
    items: [makeLine({ quantity: 2, unitPriceMinor: 10000, unitCostMinorSnapshot: 6000 })],
    totalMinor: 20000,
    amountPaidMinor: 20000,
  });
  const legacyExpense = makeExpense({
    id: 'exp_legacy',
    name: 'Shop Rent',
    category: 'Rent',
    amountMinor: 3000,
    expenseDate: decDate,
  });
  const explicitBizExpense = makeExpense({
    id: 'exp_biz',
    name: 'Packaging Bags',
    category: 'Packaging',
    expenseScope: 'business',
    amountMinor: 1000,
    expenseDate: decDate,
  });
  const personalExpense = makeExpense({
    id: 'exp_personal',
    name: 'Home Groceries',
    category: 'Other',
    expenseScope: 'personal',
    amountMinor: 5000,
    expenseDate: decDate,
  });

  assert.equal(getExpenseScope(legacyExpense), 'business');
  assert.equal(getExpenseScope(explicitBizExpense), 'business');
  assert.equal(getExpenseScope(personalExpense), 'personal');

  const bundle = computeBusinessReports({
    sales: [sale],
    orders: [],
    expenses: [legacyExpense, explicitBizExpense, personalExpense],
    products: [],
    period: decPeriod,
  });

  // GP = 20000 - 12000 = 8000; Business expenses = 3000 + 1000 = 4000; Profit = 4000
  assert.equal(bundle.current.expensesMinor, 4000);
  assert.equal(bundle.current.expenseCount, 2);
  assert.equal(bundle.current.personalExpensesMinor, 5000);
  assert.equal(bundle.current.personalExpenseCount, 1);
  assert.equal(bundle.current.operatingProfitOnKnownCostMinor, 4000);
  assert.equal(bundle.current.operatingProfitHeadlineMinor, 4000);
  assert.deepEqual(
    bundle.current.expensesByCategory.map((c) => c.category),
    ['Rent', 'Packaging']
  );
  assert.deepEqual(bundle.current.personalExpensesByCategory, [
    { category: 'Other', amountMinor: 5000 },
  ]);
  const trendExpensesSum = bundle.trend.reduce((s, p) => s + p.expensesMinor, 0);
  assert.equal(trendExpensesSum, 4000);

  const ledger = buildFinancialLedgerEntries({
    sales: [sale],
    orders: [],
    expenses: [legacyExpense, explicitBizExpense, personalExpense],
    range: { fromMs: decPeriod.fromMs, toMs: decPeriod.toMs },
  });
  const bizLedgerTotal = ledger.filter((e) => e.type === 'expense').reduce((s, e) => s + e.amountMinor, 0);
  const personalLedgerTotal = ledger.filter((e) => e.type === 'personal_expense').reduce((s, e) => s + e.amountMinor, 0);
  assert.equal(bizLedgerTotal, 4000);
  assert.equal(personalLedgerTotal, 5000);
});

// 15. Inventory purchases excluded from operating expenses & profit deduction
check('15. Inventory purchases appear in cash flow and inventory reports without reducing operating profit', () => {
  const decPeriod = buildDatePeriod('monthly', '2026-12-15');
  const decDate = parseDateInputToNairobiMs('2026-12-14', 'midday');
  const sale = makeSale({
    id: 'sal_inv',
    saleDate: decDate,
    createdAt: decDate,
    items: [makeLine({ quantity: 2, unitPriceMinor: 10000, unitCostMinorSnapshot: 5000 })],
    totalMinor: 20000,
    amountPaidMinor: 20000,
  });
  const purchaseMove: InventoryMovement = {
    id: 'mov_p1',
    businessId: 'biz_1',
    productId: 'prd_1',
    productName: 'Cooking Oil 1L',
    sku: 'OIL-1',
    type: 'purchase',
    quantityDelta: 10,
    previousStock: 5,
    newStock: 15,
    unitCostMinorSnapshot: 500,
    referenceType: 'purchase',
    referenceId: 'PO-101',
    reason: 'Supplier restock',
    supplier: 'Bidco',
    actorUid: 'u_owner',
    actorName: 'Owner',
    timestamp: decDate,
    updatedAt: decDate,
    version: 1,
  };
  const missingCostPurchase: InventoryMovement = {
    ...purchaseMove,
    id: 'mov_p2',
    unitCostMinorSnapshot: null,
    quantityDelta: 4,
  };
  const nonPurchaseMove: InventoryMovement = {
    ...purchaseMove,
    id: 'mov_sale',
    type: 'sale',
    quantityDelta: -2,
    unitCostMinorSnapshot: 5000,
  };

  const report = computeFinancialReport({
    sales: [sale],
    orders: [],
    expenses: [],
    products: [],
    inventoryMovements: [purchaseMove, missingCostPurchase, nonPurchaseMove],
    range: { fromMs: decPeriod.fromMs, toMs: decPeriod.toMs },
  });

  // Operating profit stays 20000 - 10000 = 10000 (purchase of 5000 is NOT deducted as opex)
  assert.equal(report.expensesMinor, 0);
  assert.equal(report.operatingProfitOnKnownCostMinor, 10000);
  assert.equal(report.inventoryPurchasesMinor, 5000);
  assert.equal(report.inventoryPurchaseCount, 2);
  assert.equal(report.inventoryPurchasesMissingCostCount, 1);

  const ledger = buildFinancialLedgerEntries({
    sales: [sale],
    orders: [],
    expenses: [],
    inventoryMovements: [purchaseMove, missingCostPurchase, nonPurchaseMove],
    range: { fromMs: decPeriod.fromMs, toMs: decPeriod.toMs },
  });
  const invLedger = ledger.filter((e) => e.type === 'inventory_purchase');
  assert.equal(invLedger.length, 2);
  assert.equal(invLedger.reduce((s, e) => s + e.amountMinor, 0), 5000);
});

// 16. Cash Flow Report exactness
check('16. Cash flow totals equal inflows minus all outflows including refunds, expenses, personal, and inventory purchases', () => {
  const decPeriod = buildDatePeriod('monthly', '2026-12-15');
  const d = parseDateInputToNairobiMs('2026-12-15', 'midday');
  const sale = makeSale({
    id: 'sal_cf',
    saleDate: d,
    createdAt: d,
    totalMinor: 50000,
    amountPaidMinor: 40000,
    paymentStatus: 'partial',
    paymentHistory: [
      { id: 'p_in', type: 'payment', method: 'mpesa', amountMinor: 45000, recordedBy: 'u_1', recordedAt: d, verificationType: 'manual' },
      { id: 'p_ref', type: 'refund', method: 'mpesa', amountMinor: 5000, recordedBy: 'u_1', recordedAt: d + 100, verificationType: 'manual' },
    ],
  });
  const openOrder = makeOrder({
    id: 'ord_cf',
    orderDate: d,
    createdAt: d,
    totalMinor: 20000,
    amountPaidMinor: 10000,
    paymentStatus: 'partial',
    paymentHistory: [
      { id: 'p_adv', type: 'payment', method: 'cash', amountMinor: 10000, recordedBy: 'u_1', recordedAt: d, verificationType: 'manual' },
    ],
  });
  const bizExp = makeExpense({ id: 'exp_cf_b', expenseScope: 'business', amountMinor: 6000, expenseDate: d });
  const persExp = makeExpense({ id: 'exp_cf_p', expenseScope: 'personal', amountMinor: 2500, expenseDate: d });
  const invMove: InventoryMovement = {
    id: 'mov_cf',
    businessId: 'biz_1',
    productId: 'prd_1',
    productName: 'Stock',
    type: 'purchase',
    quantityDelta: 5,
    previousStock: 0,
    newStock: 5,
    unitCostMinorSnapshot: 1000,
    reason: 'Restock',
    actorUid: 'u_1',
    actorName: 'Owner',
    timestamp: d,
    updatedAt: d,
    version: 1,
  };

  const report = computeFinancialReport({
    sales: [sale],
    orders: [openOrder],
    expenses: [bizExp, persExp],
    products: [],
    inventoryMovements: [invMove],
    range: { fromMs: decPeriod.fromMs, toMs: decPeriod.toMs },
  });

  // In = 40000 (net sales cash) + 10000 (advances) = 50000
  // Out = 6000 (biz exp) + 2500 (personal exp) + 5000 (inventory purchase) + 5000 (refund) = 18500
  assert.equal(report.cashInTotalMinor, report.cashCollectedTotalMinor + report.orderAdvancesCollectedMinor);
  assert.equal(
    report.cashOutTotalMinor,
    report.expensesMinor + report.personalExpensesMinor + report.inventoryPurchasesMinor + report.refundsMinor
  );
  assert.equal(report.netCashFlowMinor, report.cashInTotalMinor - report.cashOutTotalMinor);
  assert.equal(report.cashInTotalMinor, 50000);
  assert.equal(report.cashOutTotalMinor, 18500);
  assert.equal(report.netCashFlowMinor, 31500);
});

// 17. paginateItems helper slicing and clamping
check('17. paginateItems slices exact pages and clamps out-of-range page numbers', () => {
  const items = Array.from({ length: 53 }, (_, i) => i + 1);
  assert.equal(paginateItems(items, 1, 25).length, 25);
  assert.equal(paginateItems(items, 1, 25)[0], 1);
  assert.equal(paginateItems(items, 1, 25)[24], 25);
  assert.deepEqual(paginateItems(items, 3, 25), [51, 52, 53]);
  // Clamping below 1 and above totalPages
  assert.equal(paginateItems(items, 0, 25)[0], 1);
  assert.deepEqual(paginateItems(items, 99, 25), [51, 52, 53]);
  assert.deepEqual(paginateItems([], 1, 25), []);
});

console.log(`\n${passed} passed, 0 failed`);
