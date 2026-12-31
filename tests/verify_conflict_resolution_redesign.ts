/**
 * Verification Suite: Redesigned Backup & Uploads Conflict Resolution
 * Exercises all 10 required conflict scenarios against inspectConflictRecord()
 * plus static UI/engine safety contracts.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { inspectConflictRecord } from '../src/core/conflictInspector';
import type { ConflictRecord, Customer, Delivery, Order, Product } from '../src/core/types';

function assertNoGarbage(inspection: ReturnType<typeof inspectConflictRecord>, label: string): void {
  const blob = JSON.stringify(inspection);
  assert.doesNotMatch(blob, /"undefined"|"null"|\[object Object\]/, `${label} must never contain undefined, null, or [object Object]`);
  assert.doesNotMatch(inspection.title, /^(orders|deliveries|sales|customers|products|inventoryMovements):/i, `${label} title must not show raw collection prefix`);
}

const baseTime = Date.UTC(2026, 11, 29, 11, 30, 0); // 14:30 EAT

const makeConflict = (overrides: Partial<ConflictRecord>): ConflictRecord => ({
  id: 'biz_1_test',
  businessId: 'biz_1',
  entityType: 'orders',
  entityId: 'ord_raw_12345',
  localRecord: {},
  remoteRecord: {},
  localVersion: 2,
  remoteVersion: 3,
  localUpdatedAt: baseTime,
  remoteUpdatedAt: baseTime + 60_000,
  detectedAt: baseTime + 120_000,
  resolvedAt: null,
  resolution: null,
  ...overrides,
});

// 1. Delivery (order) with different product quantities
{
  const cf = makeConflict({
    entityType: 'orders',
    entityId: 'ord_qty_1',
    localRecord: {
      orderNumber: 'ORD-261229-1001',
      customerName: 'James Muiruri',
      items: [
        { id: '1', productId: 'p1', name: 'Product A', unit: 'unit', quantity: 2, unitPriceMinor: 30000, lineTotalMinor: 60000 },
        { id: '2', productId: 'p2', name: 'Product B', unit: 'unit', quantity: 1, unitPriceMinor: 50000, lineTotalMinor: 50000 },
      ],
      totalMinor: 110000,
      amountPaidMinor: 110000,
      paymentStatus: 'paid',
      status: 'fulfilled',
      orderDate: baseTime,
    },
    remoteRecord: {
      orderNumber: 'ORD-261229-1001',
      customerName: 'James Muiruri',
      items: [
        { id: '1', productId: 'p1', name: 'Product A', unit: 'unit', quantity: 2, unitPriceMinor: 30000, lineTotalMinor: 60000 },
        { id: '2', productId: 'p2', name: 'Product B', unit: 'unit', quantity: 2, unitPriceMinor: 50000, lineTotalMinor: 100000 },
      ],
      totalMinor: 160000,
      amountPaidMinor: 110000,
      paymentStatus: 'partial',
      status: 'fulfilled',
      orderDate: baseTime,
    },
  });
  const res = inspectConflictRecord(cf);
  assertNoGarbage(res, 'Scenario 1');
  assert.equal(res.categoryLabel, 'Delivery');
  assert.equal(res.title, 'Delivery for James Muiruri');
  assert.ok(res.differences.some((d) => /Quantity for Product B changed from 1 to 2/.test(d)));
  assert.ok(res.differences.some((d) => /Total amount changed/.test(d)));
  assert.ok(res.differences.some((d) => /Payment status differs/.test(d)));
  const totalField = res.summaryFields.find((f) => f.key === 'total');
  assert.equal(totalField?.differs, true);
  assert.equal(res.summaryFields.find((f) => f.key === 'customer')?.differs, false);
}

// 2. Delivery with different totals & discount
{
  const cf = makeConflict({
    entityType: 'orders',
    localRecord: {
      customerName: 'Mary Wanjiku',
      items: [{ id: '1', productId: 'p1', name: 'Cooking Oil 5L', unit: 'Bottle', quantity: 1, unitPriceMinor: 110000, lineTotalMinor: 110000 }],
      subtotalMinor: 110000,
      discountMinor: 0,
      totalMinor: 110000,
      amountPaidMinor: 50000,
      paymentStatus: 'partial',
      status: 'confirmed',
    },
    remoteRecord: {
      customerName: 'Mary Wanjiku',
      items: [{ id: '1', productId: 'p1', name: 'Cooking Oil 5L', unit: 'Bottle', quantity: 1, unitPriceMinor: 150000, lineTotalMinor: 150000 }],
      subtotalMinor: 150000,
      discountMinor: 10000,
      totalMinor: 140000,
      amountPaidMinor: 50000,
      paymentStatus: 'partial',
      status: 'confirmed',
    },
  });
  const res = inspectConflictRecord(cf);
  assertNoGarbage(res, 'Scenario 2');
  assert.ok(res.differences.some((d) => /Total amount changed from .*1,100.* to .*1,400/.test(d)));
  assert.ok(res.differences.some((d) => /Discount changed/.test(d)));
}

// 3. Delivery dispatch record with different statuses & assigned rider
{
  const linkedOrder = {
    id: 'ord_99',
    businessId: 'biz_1',
    orderNumber: 'ORD-99',
    customerId: 'c1',
    customerName: 'Peter Kamau',
    items: [{ id: 'li1', productId: 'p1', name: 'Maize Flour 2kg', unit: 'Packet', quantity: 3, unitPriceMinor: 20000, lineTotalMinor: 60000 }],
    totalMinor: 60000,
    amountPaidMinor: 0,
    status: 'in_delivery',
    deliveryRequired: true,
    deliveryId: 'del_99',
    saleId: null,
    notes: '',
    createdBy: 'u1',
    createdAt: baseTime,
    updatedAt: baseTime,
    version: 1,
  } as Order;
  const cf = makeConflict({
    entityType: 'deliveries',
    entityId: 'del_99',
    localRecord: {
      deliveryNumber: 'DEL-261229-9XEZ',
      orderId: 'ord_99',
      customerId: 'c1',
      customerName: 'Peter Kamau',
      status: 'in_progress',
      assignedToName: 'John Rider',
      amountToCollectMinor: 60000,
      destinationSnapshot: { pinLabel: 'Shop', address: 'Westlands Market', neighbourhood: 'Westlands', landmark: 'Stage', latitude: -1.26, longitude: 36.8, accuracyMeters: 10, locationDescription: '', source: 'gps', capturedAt: baseTime },
    },
    remoteRecord: {
      deliveryNumber: 'DEL-261229-9XEZ',
      orderId: 'ord_99',
      customerId: 'c1',
      customerName: 'Peter Kamau',
      status: 'completed',
      assignedToName: 'David Rider',
      amountToCollectMinor: 0,
      paymentVerificationStatus: 'verified',
      destinationSnapshot: { pinLabel: 'Shop', address: 'Westlands Market', neighbourhood: 'Westlands', landmark: 'Stage', latitude: -1.26, longitude: 36.8, accuracyMeters: 10, locationDescription: '', source: 'gps', capturedAt: baseTime },
    },
  });
  const res = inspectConflictRecord(cf, { orders: [linkedOrder] });
  assertNoGarbage(res, 'Scenario 3');
  assert.equal(res.title, 'Delivery for Peter Kamau');
  assert.ok(res.differences.some((d) => /Delivery status differs/.test(d)));
  assert.ok(res.differences.some((d) => /Assigned rider differs/.test(d)));
  assert.ok(res.local.detailSections.some((s) => s.title.startsWith('Items')));
}

// 4. Sale with different payment histories
{
  const cf = makeConflict({
    entityType: 'sales',
    localRecord: {
      saleNumber: 'SAL-261229-01',
      customerName: 'Grace Njeri',
      items: [{ id: '1', productId: 'p1', name: 'Rice 5kg', unit: 'Bag', quantity: 1, unitPriceMinor: 90000, lineTotalMinor: 90000 }],
      subtotalMinor: 90000,
      discountMinor: 0,
      totalMinor: 90000,
      amountPaidMinor: 40000,
      paymentStatus: 'partial',
      paymentMethod: 'cash',
      paymentHistory: [
        { id: 'pay1', method: 'cash', amountMinor: 40000, recordedBy: 'u1', recordedAt: baseTime, verificationType: 'manual' },
      ],
    },
    remoteRecord: {
      saleNumber: 'SAL-261229-01',
      customerName: 'Grace Njeri',
      items: [{ id: '1', productId: 'p1', name: 'Rice 5kg', unit: 'Bag', quantity: 1, unitPriceMinor: 90000, lineTotalMinor: 90000 }],
      subtotalMinor: 90000,
      discountMinor: 0,
      totalMinor: 90000,
      amountPaidMinor: 90000,
      paymentStatus: 'paid',
      paymentMethod: 'mpesa',
      paymentHistory: [
        { id: 'pay1', method: 'cash', amountMinor: 40000, recordedBy: 'u1', recordedAt: baseTime, verificationType: 'manual' },
        { id: 'pay2', method: 'mpesa', amountMinor: 50000, reference: 'SLK1234', verificationStatus: 'verified', recordedBy: 'u1', recordedAt: baseTime + 5000, verificationType: 'manual' },
      ],
    },
  });
  const res = inspectConflictRecord(cf);
  assertNoGarbage(res, 'Scenario 4');
  assert.equal(res.categoryLabel, 'Sale');
  assert.equal(res.title, 'Sale to Grace Njeri');
  assert.ok(res.differences.some((d) => /Cloud copy contains an additional payment entry/.test(d)));
  assert.equal(res.remote.detailSections.find((s) => s.title.startsWith('Payment History'))?.listItems?.length, 2);
}

// 5. Purchase (inventory movement with supplier & items list)
{
  const cf = makeConflict({
    entityType: 'inventoryMovements',
    localRecord: {
      type: 'purchase',
      supplier: 'Kabianga Distributors',
      productName: 'Sugar 2kg',
      quantityDelta: 10,
      unitCostMinorSnapshot: 28000,
      newStock: 25,
      items: [{ id: 'i1', productId: 'p1', name: 'Sugar 2kg', unit: 'Packet', quantity: 10, unitPriceMinor: 28000, lineTotalMinor: 280000 }],
      paymentStatus: 'paid',
    },
    remoteRecord: {
      type: 'purchase',
      supplier: 'Kabianga Distributors',
      productName: 'Sugar 2kg',
      quantityDelta: 15,
      unitCostMinorSnapshot: 28000,
      newStock: 30,
      items: [
        { id: 'i1', productId: 'p1', name: 'Sugar 2kg', unit: 'Packet', quantity: 10, unitPriceMinor: 28000, lineTotalMinor: 280000 },
        { id: 'i2', productId: 'p2', name: 'Tea Leaves 500g', unit: 'Packet', quantity: 5, unitPriceMinor: 20000, lineTotalMinor: 100000 },
      ],
      paymentStatus: 'partial',
    },
  });
  const res = inspectConflictRecord(cf);
  assertNoGarbage(res, 'Scenario 5');
  assert.equal(res.categoryLabel, 'Purchase');
  assert.equal(res.title, 'Purchase from Kabianga Distributors');
  assert.ok(res.differences.some((d) => /Tea Leaves 500g/.test(d)));
}

// 6. Customer with different contact details
{
  const cf = makeConflict({
    entityType: 'customers',
    localRecord: { name: 'Jane Mwangi', phone: '0711000111', email: 'old@example.com', outstandingBalanceMinor: 50000 },
    remoteRecord: { name: 'Jane Mwangi', phone: '0722000222', email: 'new@example.com', outstandingBalanceMinor: 50000 },
  });
  const res = inspectConflictRecord(cf);
  assertNoGarbage(res, 'Scenario 6');
  assert.equal(res.title, 'Customer: Jane Mwangi');
  assert.ok(res.differences.some((d) => /phone number was updated/i.test(d)));
  assert.ok(res.differences.some((d) => /email address was updated/i.test(d)));
}

// 7. Product with different prices & stock
{
  const cf = makeConflict({
    entityType: 'products',
    localRecord: { name: 'Bread 400g', sellingPriceMinor: 6500, costPriceMinor: 5200, stockQuantity: 12, unit: 'Loaf', active: true },
    remoteRecord: { name: 'Bread 400g', sellingPriceMinor: 7000, costPriceMinor: 5200, stockQuantity: 8, unit: 'Loaf', active: true },
  });
  const res = inspectConflictRecord(cf);
  assertNoGarbage(res, 'Scenario 7');
  assert.equal(res.title, 'Product: Bread 400g');
  assert.ok(res.differences.some((d) => /Selling price changed/.test(d)));
  assert.ok(res.differences.some((d) => /Stock quantity changed from 12 to 8/.test(d)));
}

// 8. Missing related customer / order records
{
  const cf = makeConflict({
    entityType: 'deliveries',
    entityId: 'del_orphan',
    localRecord: { orderId: 'ord_missing', customerId: 'cust_missing', status: 'assigned' },
    remoteRecord: { orderId: 'ord_missing', customerId: 'cust_missing', status: 'accepted' },
  });
  const res = inspectConflictRecord(cf, { customers: [] as Customer[], orders: [] as Order[], deliveries: [] as Delivery[], products: [] as Product[] });
  assertNoGarbage(res, 'Scenario 8');
  assert.equal(res.title, 'Unassigned delivery');
  assert.ok(res.missingDataNotes.length >= 1, 'Should surface missing related record note');
  assert.equal(res.summaryFields.find((f) => f.key === 'customer')?.localValue, 'Unknown customer');
  assert.equal(res.summaryFields.find((f) => f.key === 'location')?.localValue, 'Location unavailable');
}

// 9. Incomplete local & cloud snapshots (null / empty objects / missing timestamps)
{
  const cf = makeConflict({
    entityType: 'orders',
    localRecord: null,
    remoteRecord: { totalMinor: 250000 },
    localUpdatedAt: 0,
    remoteUpdatedAt: 0,
  });
  const res = inspectConflictRecord(cf);
  assertNoGarbage(res, 'Scenario 9');
  assert.equal(res.title, 'Unassigned delivery');
  assert.equal(res.transactionDateLabel, 'Date not recorded');
  assert.equal(res.newerSide, 'unknown');
}

// 10. Metadata/timestamp-only conflict (versions & timestamps differ, business fields identical)
{
  const rec = {
    name: 'Sugar 1kg',
    sellingPriceMinor: 16000,
    costPriceMinor: 13500,
    stockQuantity: 40,
    unit: 'Packet',
    category: 'Dry goods',
    active: true,
  };
  const cf = makeConflict({
    entityType: 'products',
    localRecord: { ...rec, version: 2, updatedAt: baseTime },
    remoteRecord: { ...rec, version: 3, updatedAt: baseTime + 90_000 },
    localVersion: 2,
    remoteVersion: 3,
    localUpdatedAt: baseTime,
    remoteUpdatedAt: baseTime + 90_000,
  });
  const res = inspectConflictRecord(cf);
  assertNoGarbage(res, 'Scenario 10');
  assert.equal(res.hasBusinessDifferences, false);
  assert.equal(res.newerSide, 'remote');
  assert.equal(res.remote.isNewer, true);
  assert.equal(res.local.isNewer, false);
  assert.ok(res.differences[0].includes('metadata or timestamps'));
}

// 11. UI, collapsible card, ContinuousSwipePager & engine safety contracts
{
  const ui = fs.readFileSync(path.resolve('src/modules/settings/ConflictResolutionSection.tsx'), 'utf8');
  const pager = fs.readFileSync(path.resolve('src/components/ContinuousSwipePager.tsx'), 'utf8');
  const settings = fs.readFileSync(path.resolve('src/modules/settings/SettingsView.tsx'), 'utf8');
  const engine = fs.readFileSync(path.resolve('src/core/syncEngine.ts'), 'utf8');

  // Collapsible card behavior & business summaries
  assert.match(ui, /expandedCardIds/, 'Must track independent expanded/collapsed state per conflict card');
  assert.match(ui, /View conflict details/);
  assert.match(ui, /Hide conflict details/);
  assert.match(ui, /grid-rows-\[1fr\]/);
  assert.match(ui, /grid-rows-\[0fr\]/);
  assert.match(ui, /collapsedSummary\.primaryLine/);
  assert.match(ui, /collapsedSummary\.metaLine/);
  assert.match(ui, /activeSide === 'local' \? 'Device Copy selected' : 'Cloud Copy selected'/);

  // Continuous drag-follow swipe pager
  assert.match(ui, /<ContinuousSwipePager/, 'Conflict comparison must use ContinuousSwipePager');
  assert.match(pager, /onPointerDown/);
  assert.match(pager, /onPointerMove/);
  assert.match(pager, /onPointerUp/);
  assert.match(pager, /onPointerCancel/);
  assert.match(pager, /onLostPointerCapture/);
  assert.match(pager, /setPointerCapture/);
  assert.match(pager, /touch-pan-y/, 'Must preserve native vertical scrolling');
  assert.match(pager, /translate3d\(/, 'Must move continuously via GPU-accelerated translate3d');
  assert.match(pager, /track\.style\.transition = 'none'/, 'Must follow finger directly with zero lag during drag');
  assert.match(pager, /SETTLE_DURATION_MS/, 'Must animate smoothly only on release settling');
  assert.match(pager, /0\.25/, 'Must apply gentle rubber-band resistance past outer bounds');

  // Navigation & resolution actions
  assert.match(ui, /Differences detected/);
  assert.match(ui, /View full details/);
  assert.match(ui, /Save Device Copy/);
  assert.match(ui, /Save Cloud Copy/);
  assert.match(ui, /View Cloud Copy/);
  assert.match(ui, /View Device Copy/);
  assert.match(ui, /ArrowRight/);
  assert.match(ui, /ArrowLeft/);
  assert.match(ui, /md:hidden/, 'Must render dedicated mobile horizontal pager');
  assert.match(ui, /hidden md:grid md:grid-cols-2/, 'Must render side-by-side on md+ screens');
  assert.match(ui, /<ModalSheet/, 'Must require confirmation modal before applying conflict resolution');
  assert.match(settings, /<ConflictResolutionSection/);
  assert.doesNotMatch(settings, /\{cf\.entityType\}: \{label\}/, 'Technical entityType: label must be removed');
  assert.match(engine, /export async function resolveConflictAndApply/, 'Existing resolution engine must remain intact');

  // Verify collapsedSummary on sample Delivery, Sale, Purchase, Product conflicts
  const delSummary = inspectConflictRecord(
    makeConflict({
      entityType: 'deliveries',
      localRecord: { customerName: 'James Muiruri', orderTotalMinor: 110000, status: 'assigned', createdAt: baseTime },
      remoteRecord: { customerName: 'James Muiruri', orderTotalMinor: 110000, status: 'completed', createdAt: baseTime },
    })
  ).collapsedSummary;
  assert.equal(delSummary.primaryLine, 'Delivery · James Muiruri');
  assert.ok(delSummary.metaLine.includes('1,100'));

  const prodSummary = inspectConflictRecord(
    makeConflict({
      entityType: 'products',
      localRecord: { name: 'Cooking Oil 2L', unit: 'bottle', sellingPriceMinor: 52000, stockQuantity: 14 },
      remoteRecord: { name: 'Cooking Oil 2L', unit: 'bottle', sellingPriceMinor: 55000, stockQuantity: 14 },
    })
  ).collapsedSummary;
  assert.equal(prodSummary.primaryLine, 'Product · Cooking Oil 2L');
  assert.ok(prodSummary.metaLine.includes('520'));
  assert.ok(prodSummary.metaLine.includes('Stock 14'));
}

console.log('✓ All 10 conflict resolution scenarios, collapsible cards, ContinuousSwipePager & engine safety checks passed.');
