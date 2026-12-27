import assert from 'node:assert/strict';
import {
  buildCsvString,
  parseCsvText,
  sanitizeCsvCell,
  validateCustomerCsvRows,
  validateHistoricalSalesCsvRows,
  validateProductCsvRows,
} from '../src/core/csv';
import {
  buildSupportMailtoUrl,
  generateErrorCode,
  isValidErrorCode,
  sanitizeDiagnosticText,
  toFriendlyErrorMessage,
} from '../src/core/errorReporting';
import { computeFinancialReport } from '../src/core/financials';
import {
  buildInventoryMovement,
  computeWeightedAverageCostMinor,
  reconcileProductLedger,
} from '../src/core/inventory';
import { getConfiguredAppDownloadUrl } from '../src/core/invitations';
import { parseMoneyToMinor, toMinorUnits } from '../src/core/money';
import {
  getRiderAvailabilityId,
  normalizeStaffPermissions,
  type Customer,
  type Expense,
  type Order,
  type Product,
  type Sale,
} from '../src/core/types';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`PASS  ${name}`);
}

// 1. Money helpers
test('parseMoneyToMinor handles exact minor units and rejects invalid input', () => {
  assert.equal(parseMoneyToMinor('150.50'), 15050);
  assert.equal(parseMoneyToMinor('1,200.05'), 120005);
  assert.equal(parseMoneyToMinor(''), null);
  assert.equal(parseMoneyToMinor('abc'), null);
  assert.equal(parseMoneyToMinor('12.345'), null);
  assert.equal(toMinorUnits('99.99'), 9999);
});

// 2. Permission normalization (strictly 3 roles, missing flags default to false)
test('normalizeStaffPermissions defaults missing new flags to false for staff', () => {
  const legacyStaff = normalizeStaffPermissions({ canManageSales: true }, 'staff');
  assert.equal(legacyStaff.canManageSales, true);
  assert.equal(legacyStaff.canUsePos, false);
  assert.equal(legacyStaff.canManageInventory, false);
  assert.equal(legacyStaff.canManageExpenses, false);
  assert.equal(legacyStaff.canImportCsv, false);
  assert.equal(legacyStaff.canViewFinancialReports, false);

  const owner = normalizeStaffPermissions({}, 'owner');
  assert.equal(owner.canUsePos, true);
  assert.equal(owner.canViewFinancialReports, true);

  const rider = normalizeStaffPermissions({ canUsePos: true, canManageExpenses: true }, 'rider');
  assert.equal(rider.canUsePos, false);
  assert.equal(rider.canManageExpenses, false);
});

// 3. RiderAvailability composite key prevents cross-business collision
test('getRiderAvailabilityId isolates rider status per business', () => {
  const keyA = getRiderAvailabilityId('biz_alpha', 'user_123');
  const keyB = getRiderAvailabilityId('biz_beta', 'user_123');
  assert.notEqual(keyA, keyB);
  assert.equal(keyA, 'biz_alpha_user_123');
  assert.equal(keyB, 'biz_beta_user_123');
});

// 4. Inventory ledger, duplicate guard, negative stock guard, weighted average cost
test('inventory movement ledger prevents duplicates and negative stock', () => {
  const prod: Product = {
    id: 'p1',
    businessId: 'b1',
    name: 'Cooking Oil 1L',
    description: '',
    sku: 'OIL-1L',
    category: 'Grocery',
    sellingPriceMinor: 35000,
    costPriceMinor: 25000,
    trackInventory: true,
    stockQuantity: 10,
    reorderThreshold: 5,
    unit: 'Bottle',
    active: true,
    createdAt: 1000,
    updatedAt: 1000,
    version: 1,
  };

  const saleRes = buildInventoryMovement({
    businessId: 'b1',
    product: prod,
    type: 'sale',
    quantity: 6,
    reason: 'POS sale',
    referenceType: 'sale',
    referenceId: 'sal_1',
    actorUid: 'u1',
    actorName: 'Cashier',
    timestamp: 2000,
  });
  assert.equal(saleRes.ok, true);
  assert.equal(saleRes.updatedProduct?.stockQuantity, 4);
  assert.ok(saleRes.warning?.includes('reorder threshold'));

  // Duplicate movement guard
  const dupRes = buildInventoryMovement({
    businessId: 'b1',
    product: saleRes.updatedProduct!,
    type: 'sale',
    quantity: 1,
    reason: 'Retry sale',
    referenceType: 'sale',
    referenceId: 'sal_1',
    actorUid: 'u1',
    actorName: 'Cashier',
    existingMovements: [saleRes.movement!],
  });
  assert.equal(dupRes.ok, false);
  assert.ok(dupRes.error?.includes('Duplicate'));

  // Negative stock guard
  const negRes = buildInventoryMovement({
    businessId: 'b1',
    product: saleRes.updatedProduct!,
    type: 'sale',
    quantity: 5,
    reason: 'Oversell',
    actorUid: 'u1',
    actorName: 'Cashier',
  });
  assert.equal(negRes.ok, false);
  assert.ok(negRes.error?.includes('Insufficient stock'));

  // Ledger reconciliation
  const restock = buildInventoryMovement({
    businessId: 'b1',
    product: prod,
    type: 'purchase',
    quantity: 10,
    unitCostMinor: 30000,
    reason: 'Restock',
    actorUid: 'u1',
    actorName: 'Owner',
    timestamp: 3000,
  });
  assert.equal(restock.ok, true);
  const summary = reconcileProductLedger('p1', [saleRes.movement!, restock.movement!]);
  assert.equal(summary.salesQty, 6);
  assert.equal(summary.purchasesQty, 10);
  assert.equal(summary.closingQty, 4);

  const avgCost = computeWeightedAverageCostMinor(10, 25000, 10, 30000);
  assert.equal(avgCost, 27500);
});

// 5. Financial reporting: profit != cash flow, split payments, credit, missing costs, no order double-count
test('computeFinancialReport separates profitability from cash flow and flags missing costs', () => {
  const now = Date.now();
  const sales: Sale[] = [
    // Sale 1: paid split (cash + mpesa), costed
    {
      id: 's1',
      businessId: 'b1',
      saleNumber: 'SAL-1',
      customerId: null,
      customerName: 'Walk-in',
      items: [
        {
          id: 'l1',
          productId: 'p1',
          name: 'Oil',
          unit: 'Bottle',
          quantity: 2,
          unitPriceMinor: 50000,
          unitCostMinorSnapshot: 30000,
          discountMinor: 5000,
          lineTotalMinor: 95000,
        },
      ],
      subtotalMinor: 95000,
      discountMinor: 5000,
      totalMinor: 90000,
      amountPaidMinor: 90000,
      paymentStatus: 'paid',
      paymentMethod: 'cash',
      splitPayments: [
        { id: 'pay1', method: 'cash', amountMinor: 40000, recordedBy: 'u1', recordedAt: now, verificationType: 'manual' },
        { id: 'pay2', method: 'mpesa', amountMinor: 50000, recordedBy: 'u1', recordedAt: now, verificationType: 'manual' },
        // Duplicate ID should be ignored defensively
        { id: 'pay2', method: 'mpesa', amountMinor: 50000, recordedBy: 'u1', recordedAt: now, verificationType: 'manual' },
      ],
      notes: '',
      createdBy: 'u1',
      createdAt: now,
      updatedAt: now,
      version: 1,
    },
    // Sale 2: unpaid credit sale with MISSING historical cost
    {
      id: 's2',
      businessId: 'b1',
      saleNumber: 'SAL-2',
      customerId: 'c1',
      customerName: 'Credit Shop',
      items: [
        {
          id: 'l2',
          productId: null,
          name: 'Legacy Imported Item',
          unit: 'Piece',
          quantity: 1,
          unitPriceMinor: 100000,
          unitCostMinorSnapshot: null,
          lineTotalMinor: 100000,
        },
      ],
      subtotalMinor: 100000,
      discountMinor: 0,
      totalMinor: 100000,
      amountPaidMinor: 0,
      paymentStatus: 'unpaid',
      paymentMethod: 'credit',
      missingCostFlag: true,
      notes: '',
      createdBy: 'u1',
      createdAt: now,
      updatedAt: now,
      version: 1,
    },
  ];
  const expenses: Expense[] = [
    {
      id: 'e1',
      businessId: 'b1',
      name: 'Fuel',
      category: 'Fuel',
      amountMinor: 20000,
      expenseDate: now,
      paymentMethod: 'cash',
      supplier: 'Station',
      description: '',
      referenceNumber: 'F-1',
      createdBy: 'u1',
      createdAt: now,
      updatedAt: now,
      version: 1,
    },
  ];
  const products: Product[] = [
    {
      id: 'p1',
      businessId: 'b1',
      name: 'Oil',
      description: '',
      sku: 'OIL',
      category: '',
      sellingPriceMinor: 50000,
      costPriceMinor: 30000,
      trackInventory: true,
      stockQuantity: 10,
      unit: 'Bottle',
      active: true,
      createdAt: now,
      updatedAt: now,
      version: 1,
    },
  ];
  const orders: Order[] = [
    // Linked to s1 (must NOT be double counted)
    {
      id: 'o1',
      businessId: 'b1',
      orderNumber: 'ORD-1',
      customerId: 'c1',
      customerName: 'Credit Shop',
      items: [],
      totalMinor: 90000,
      status: 'fulfilled',
      deliveryRequired: false,
      deliveryId: null,
      saleId: 's1',
      notes: '',
      createdBy: 'u1',
      createdAt: now,
      updatedAt: now,
      version: 1,
    },
    // Unlinked open order (informational only)
    {
      id: 'o2',
      businessId: 'b1',
      orderNumber: 'ORD-2',
      customerId: 'c1',
      customerName: 'Credit Shop',
      items: [],
      totalMinor: 45000,
      status: 'confirmed',
      deliveryRequired: false,
      deliveryId: null,
      saleId: null,
      notes: '',
      createdBy: 'u1',
      createdAt: now,
      updatedAt: now,
      version: 1,
    },
  ];

  const r = computeFinancialReport({ sales, expenses, products, orders });
  assert.equal(r.grossSalesMinor, 200000);
  assert.equal(r.discountsMinor, 10000); // 5000 line + 5000 sale
  assert.equal(r.netSalesMinor, 190000); // s1 (90000) + s2 (100000) — no order double count!
  assert.equal(r.cogsKnownMinor, 60000); // 2 * 30000 (s2 missing cost is NOT treated as 0 cost)
  assert.equal(r.expensesMinor, 20000);
  assert.equal(r.cashCollectedTotalMinor, 90000); // duplicate pay2 ignored, unpaid credit excluded
  assert.equal(r.collectedCashMinor, 40000);
  assert.equal(r.collectedMpesaMinor, 50000);
  assert.equal(r.receivablesMinor, 100000);
  assert.equal(r.hasMissingCostData, true);
  assert.equal(r.missingCostSaleCount, 1);
  assert.equal(r.missingCostRevenueMinor, 100000);
  assert.equal(r.inventoryValueMinor, 300000); // 10 * 30000
  assert.equal(r.linkedOrderCount, 1);
  assert.equal(r.unlinkedOrderValueMinor, 45000);
});

// 6. CSV parser, quoted multiline, formula neutralization, validation
test('CSV parser handles UTF-8 BOM, quoted multiline, and neutralizes formulas', () => {
  const raw = '\uFEFFname,notes\r\n"Sugar, 2kg","Line 1\nLine 2"\r\n"=CMD|\'calc\'!A0","safe"\r\n';
  const parsed = parseCsvText(raw);
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].values.name, 'Sugar, 2kg');
  assert.equal(parsed.rows[0].values.notes, 'Line 1\nLine 2');

  assert.ok(sanitizeCsvCell('=1+1').startsWith("'="));
  assert.ok(sanitizeCsvCell('+SUM(A1)').startsWith("'+"));
  assert.ok(sanitizeCsvCell('-2+3').startsWith("'-"));
  assert.ok(sanitizeCsvCell('@foo').startsWith("'@"));

  const out = buildCsvString(['val'], [{ val: '=HYPERLINK("http://evil")' }]);
  assert.ok(out.includes("'=HYPERLINK"));
});

test('CSV validators detect duplicates and preserve blank historical costs', () => {
  const prodRes = validateProductCsvRows(
    parseCsvText('name,sku,selling_price_kes,cost_price_kes,unit\nSoap,SKU1,100,60,Piece\nSoap Dup,SKU1,120,70,Piece\n').rows,
    [],
    'b1',
    'u1'
  );
  assert.equal(prodRes.validProducts.length, 1);
  assert.equal(prodRes.duplicateSkusOrNames.length, 1);

  const custRes = validateCustomerCsvRows(
    parseCsvText('name,phone\nMama Njeri,0712345678\nDuplicate,0712345678\n').rows,
    [] as Customer[],
    'b1',
    'u1'
  );
  assert.equal(custRes.validCustomers.length, 1);

  const salesRes = validateHistoricalSalesCsvRows(
    parseCsvText(
      'sale_reference,sale_date,item_name,quantity,unit_price_kes,unit_cost_kes,payment_method,payment_status\n' +
        'H-1,2026-10-01,Item A,2,500,,cash,paid\n' +
        'H-1,2026-10-01,Item B,1,300,150,cash,paid\n'
    ).rows,
    [],
    [],
    [],
    'b1',
    'u1'
  );
  assert.equal(salesRes.validSales.length, 1);
  assert.equal(salesRes.validSales[0].items.length, 2);
  assert.equal(salesRes.validSales[0].missingCostFlag, true);
  assert.equal(salesRes.validSales[0].items[0].unitCostMinorSnapshot, null);
  assert.equal(salesRes.validSales[0].items[1].unitCostMinorSnapshot, 15000);
});

// 7. Error reporting & sanitization
test('error reporting generates valid DP-ERR codes and strips secrets', () => {
  const code = generateErrorCode(new Date('2026-12-25T10:00:00Z'));
  assert.equal(isValidErrorCode(code), true);
  assert.equal(isValidErrorCode('ERR-123'), false);

  const clean = sanitizeDiagnosticText(
    'Failed Bearer abc.def.ghi email=test@example.com pin=12345678\n    at secretFn (/app/src/index.ts:12:3)'
  );
  assert.ok(!clean.includes('test@example.com'));
  assert.ok(!clean.includes('12345678'));
  assert.ok(!clean.includes('Bearer abc'));
  assert.ok(!clean.includes('at secretFn'));

  assert.ok(toFriendlyErrorMessage(new Error('network error')).includes('No internet'));
  const mailto = buildSupportMailtoUrl({
    supportEmail: 'help@example.org',
    errorCode: code,
    category: 'bug',
    description: 'Crash on screen test@example.com',
    diagnostics: { appVersion: '2.0.0' },
  });
  assert.ok(mailto.includes(encodeURIComponent(`Re: [${code}]`)));
  assert.ok(!mailto.includes('test%40example.com'));
});

// 8. Invitation download URL safety (never fabricated)
test('getConfiguredAppDownloadUrl returns null when unconfigured', () => {
  assert.equal(getConfiguredAppDownloadUrl(), null);
});

console.log(`\nALL ${passed} AUTOMATED TESTS PASSED`);
