/**
 * Automated Verification Suite: Complete DeliverPin Delivery Module Overhaul
 *
 * Tests enforced workflow state machine, stage resolution, persisted mandatory
 * completion locks, authorization gates, external-rider payment custody rules,
 * draft persistence helpers, and UI/service anti-bypass contracts.
 */

import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {
  ALLOWED_DELIVERY_TRANSITIONS,
  assertValidDeliveryTransition,
  canTransitionDeliveryStatus,
  canUserConfirmDeliveryFlow,
  canUserStartDelivery,
  clearDeliveryFlowDraft,
  DELIVERY_WORKFLOW_STAGE_LABELS,
  findMandatoryActiveDeliveryForUser,
  loadDeliveryFlowDraft,
  resolveDeliveryWorkflowStage,
  saveDeliveryFlowDraft,
} from '../src/core/deliveryWorkflow';
import type { Delivery, DeliveryStatus } from '../src/core/types';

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

function makeDelivery(overrides: Partial<Delivery> = {}): Delivery {
  const now = Date.now();
  return {
    id: 'dlv_test_1',
    businessId: 'biz_test_1',
    deliveryNumber: 'DLV-2026-001',
    customerId: 'cust_1',
    customerName: 'Jane Wanjiku',
    customerPhone: '0712345678',
    orderId: 'ord_1',
    orderNumber: 'ORD-2026-001',
    destinationSnapshot: {
      latitude: -1.2921,
      longitude: 36.8219,
      accuracyMeters: 10,
      address: 'Kimathi Street',
      neighbourhood: 'CBD',
      landmark: 'Near Clock Tower',
      locationDescription: '',
      pinLabel: 'Shop',
      source: 'gps',
      capturedAt: now,
    },
    destinationLocked: true,
    instructions: 'Call at gate',
    status: 'accepted',
    assignmentMode: 'specific_rider',
    riderRelation: 'internal_member',
    assignedToUid: 'rider_1',
    assignedToName: 'John Rider',
    assignedToRole: 'rider',
    activeDispatchId: null,
    scheduledAt: null,
    acceptedAt: now - 10000,
    startedAt: null,
    completedAt: null,
    completionNotes: '',
    recipientConfirmationName: '',
    amountToCollectMinor: 150000,
    orderTotalMinor: 150000,
    orderAmountPaidMinor: 0,
    createdBy: 'owner_1',
    createdAt: now - 20000,
    updatedAt: now - 10000,
    version: 1,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Tightened Delivery State Machine (Zero Workflow Bypasses)
// ---------------------------------------------------------------------------
test('State machine blocks direct jump from in_progress to completed', () => {
  assert.equal(canTransitionDeliveryStatus('in_progress', 'completed'), false);
  assert.equal(canTransitionDeliveryStatus('in_progress', 'handover_confirmed'), false);
  assert.equal(canTransitionDeliveryStatus('in_progress', 'payment_pending_verification'), false);
  assert.equal(canTransitionDeliveryStatus('in_progress', 'arrived'), true);
  assert.equal(canTransitionDeliveryStatus('in_progress', 'failed'), true);
  assert.equal(canTransitionDeliveryStatus('in_progress', 'cancelled'), true);
});

test('State machine blocks direct jump from arrived to completed', () => {
  assert.equal(canTransitionDeliveryStatus('arrived', 'completed'), false);
  assert.equal(canTransitionDeliveryStatus('arrived', 'payment_pending_verification'), false);
  assert.equal(canTransitionDeliveryStatus('arrived', 'handover_confirmed'), true);
  assert.equal(canTransitionDeliveryStatus('arrived', 'failed'), true);
});

test('State machine allows handover_confirmed -> payment_pending_verification or completed or failed', () => {
  assert.equal(canTransitionDeliveryStatus('handover_confirmed', 'payment_pending_verification'), true);
  assert.equal(canTransitionDeliveryStatus('handover_confirmed', 'completed'), true);
  assert.equal(canTransitionDeliveryStatus('handover_confirmed', 'failed'), true);
});

test('State machine blocks accepted -> completed and unassigned -> in_progress, and guards assigned -> in_progress for riders', () => {
  assert.equal(canTransitionDeliveryStatus('accepted', 'completed'), false);
  assert.equal(canTransitionDeliveryStatus('unassigned', 'in_progress'), false);
  assert.equal(canTransitionDeliveryStatus('unassigned', 'completed'), false);
  assert.throws(
    () =>
      assertValidDeliveryTransition(
        makeDelivery({ status: 'assigned', riderRelation: 'internal_member', acceptedAt: null }),
        'in_progress'
      ),
    /must be accepted/i
  );
  assert.doesNotThrow(() =>
    assertValidDeliveryTransition(
      makeDelivery({
        status: 'assigned',
        riderRelation: 'owner_self',
        assignmentMode: 'owner_self',
        assignedToUid: 'owner_1',
        acceptedAt: null,
      }),
      'in_progress',
      { allowUnacceptedStartForOwnerSelf: true }
    )
  );
});

test('Terminal statuses completed and cancelled cannot transition to active states', () => {
  assert.equal(canTransitionDeliveryStatus('completed', 'in_progress'), false);
  assert.equal(canTransitionDeliveryStatus('completed', 'failed'), false);
  assert.equal(canTransitionDeliveryStatus('cancelled', 'in_progress'), false);
  assert.equal(canTransitionDeliveryStatus('cancelled', 'completed'), false);
  assert.deepEqual(Array.from(ALLOWED_DELIVERY_TRANSITIONS.completed), ['completed']);
  assert.deepEqual(Array.from(ALLOWED_DELIVERY_TRANSITIONS.cancelled), ['cancelled']);
});

test('Failed delivery never transitions directly to completed', () => {
  assert.equal(canTransitionDeliveryStatus('failed', 'completed'), false);
  assert.equal(canTransitionDeliveryStatus('failed', 'payment_pending_verification'), false);
});

// ---------------------------------------------------------------------------
// 2. Workflow Stage Resolution Across All 14 Statuses
// ---------------------------------------------------------------------------
test('resolveDeliveryWorkflowStage maps every DeliveryStatus cleanly', () => {
  const expected: Array<[DeliveryStatus, Partial<Delivery>, string]> = [
    ['unassigned', {}, 'awaiting_assignment'],
    ['expired', {}, 'awaiting_assignment'],
    ['reassigned', {}, 'awaiting_assignment'],
    ['offered', {}, 'awaiting_acceptance'],
    ['pending_acceptance', {}, 'awaiting_acceptance'],
    ['assigned', {}, 'assigned'],
    ['accepted', {}, 'assigned'],
    ['in_progress', { gpsArrivalAt: null }, 'in_transit'],
    ['in_progress', { gpsArrivalAt: Date.now() }, 'arrived_confirmation_required'],
    ['arrived', {}, 'handover_confirmation_required'],
    ['handover_confirmed', { deliveryOutcome: 'completed' }, 'payment_recording_pending'],
    ['handover_confirmed', { deliveryOutcome: 'customer_unavailable' }, 'failed'],
    ['payment_pending_verification', {}, 'reconciliation_pending'],
    ['completed', { collectionPendingReconciliation: true, reconciledSaleId: null }, 'reconciliation_pending'],
    ['completed', { collectionPendingReconciliation: false, reconciledSaleId: 'sale_1' }, 'completed'],
    ['failed', {}, 'failed'],
    ['cancelled', {}, 'cancelled'],
  ];

  for (const [status, patch, stage] of expected) {
    const resolved = resolveDeliveryWorkflowStage(makeDelivery({ status, ...patch }));
    assert.equal(resolved, stage, `Expected ${status} -> ${stage}, got ${resolved}`);
    assert.ok(DELIVERY_WORKFLOW_STAGE_LABELS[resolved].length > 0);
  }
});

// ---------------------------------------------------------------------------
// 3. Persisted Mandatory Active Delivery Lock (App Restart / Refresh Safe)
// ---------------------------------------------------------------------------
test('findMandatoryActiveDeliveryForUser returns null when no confirmation is pending', () => {
  const list = [
    makeDelivery({ status: 'in_progress', gpsArrivalAt: null, assignedToUid: 'rider_1' }),
    makeDelivery({ id: 'd2', status: 'accepted', assignedToUid: 'rider_1' }),
    makeDelivery({ id: 'd3', status: 'completed', assignedToUid: 'rider_1' }),
    makeDelivery({ id: 'd4', status: 'arrived', assignedToUid: 'other_rider' }),
  ];
  assert.equal(findMandatoryActiveDeliveryForUser(list, 'rider_1'), null);
  assert.equal(findMandatoryActiveDeliveryForUser(list, null), null);
});

test('findMandatoryActiveDeliveryForUser detects arrival, handover, and payment locks', () => {
  const gpsOnly = makeDelivery({ id: 'd_arr', status: 'in_progress', gpsArrivalAt: Date.now() });
  assert.deepEqual(
    findMandatoryActiveDeliveryForUser([gpsOnly], 'rider_1')?.requiredStep,
    'arrival'
  );

  const arrived = makeDelivery({ id: 'd_hand', status: 'arrived' });
  assert.deepEqual(
    findMandatoryActiveDeliveryForUser([gpsOnly, arrived], 'rider_1')?.requiredStep,
    'handover'
  );

  const handoverDone = makeDelivery({ id: 'd_pay', status: 'handover_confirmed', deliveryOutcome: 'completed' });
  assert.deepEqual(
    findMandatoryActiveDeliveryForUser([gpsOnly, arrived, handoverDone], 'rider_1')?.requiredStep,
    'payment'
  );
});

test('findMandatoryActiveDeliveryForUser ignores failed handover_confirmed and deleted records', () => {
  const failedHandover = makeDelivery({
    id: 'd_fail',
    status: 'handover_confirmed',
    deliveryOutcome: 'customer_unavailable',
  });
  const deletedArrived = makeDelivery({
    id: 'd_del',
    status: 'arrived',
    deletedAt: Date.now(),
  });
  assert.equal(findMandatoryActiveDeliveryForUser([failedHandover, deletedArrived], 'rider_1'), null);
});

// ---------------------------------------------------------------------------
// 4. Start Delivery & Confirmation Authorization Gates
// ---------------------------------------------------------------------------
test('canUserStartDelivery enforces assignment, acceptance, and external payment gate', () => {
  assert.equal(canUserStartDelivery(makeDelivery({ assignedToUid: null }), 'rider_1').allowed, false);
  assert.equal(canUserStartDelivery(makeDelivery({ assignedToUid: 'rider_2' }), 'rider_1').allowed, false);
  assert.equal(canUserStartDelivery(makeDelivery({ status: 'assigned' }), 'rider_1').allowed, false);
  assert.equal(canUserStartDelivery(makeDelivery({ status: 'completed' }), 'rider_1').allowed, false);
  assert.equal(canUserStartDelivery(makeDelivery({ status: 'failed' }), 'rider_1').allowed, false);
  assert.equal(canUserStartDelivery(makeDelivery({ status: 'accepted' }), 'rider_1').allowed, true);
  assert.equal(
    canUserStartDelivery(
      makeDelivery({
        status: 'assigned',
        riderRelation: 'owner_self',
        assignmentMode: 'owner_self',
        assignedToUid: 'owner_1',
      }),
      'owner_1'
    ).allowed,
    true
  );
  assert.equal(
    canUserStartDelivery(
      makeDelivery({
        status: 'accepted',
        riderRelation: 'external_rider',
        assignmentMode: 'external_rider',
        requiresAdvancePayment: true,
        advancePaymentVerified: false,
      }),
      'rider_1'
    ).allowed,
    false
  );
  assert.equal(
    canUserStartDelivery(
      makeDelivery({
        status: 'accepted',
        riderRelation: 'external_rider',
        assignmentMode: 'external_rider',
        requiresAdvancePayment: true,
        advancePaymentVerified: true,
      }),
      'rider_1'
    ).allowed,
    true
  );
});

test('canUserConfirmDeliveryFlow only permits assigned user on active confirmation stages', () => {
  assert.equal(canUserConfirmDeliveryFlow(makeDelivery({ status: 'in_progress' }), 'rider_1'), true);
  assert.equal(canUserConfirmDeliveryFlow(makeDelivery({ status: 'arrived' }), 'rider_1'), true);
  assert.equal(canUserConfirmDeliveryFlow(makeDelivery({ status: 'handover_confirmed' }), 'rider_1'), true);
  assert.equal(canUserConfirmDeliveryFlow(makeDelivery({ status: 'in_progress' }), 'other_user'), false);
  assert.equal(canUserConfirmDeliveryFlow(makeDelivery({ status: 'completed' }), 'rider_1'), false);
});

// ---------------------------------------------------------------------------
// 5. Durable Draft Persistence (Survives Refresh / Restart)
// ---------------------------------------------------------------------------
test('saveDeliveryFlowDraft / loadDeliveryFlowDraft / clearDeliveryFlowDraft round-trip cleanly', () => {
  const store = new Map<string, string>();
  const origWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
  try {
    saveDeliveryFlowDraft({
      deliveryId: 'dlv_9',
      businessId: 'biz_9',
      deliveryOutcome: 'completed',
      collectionOutcome: 'partial',
      recipientName: 'Peter Kamau',
      completionNotes: 'Paid via M-Pesa deposit',
      paymentRows: [{ id: 'col_1', method: 'mpesa', amountText: '500.00', reference: 'TJK99ABC12' }],
      updatedAt: 123456,
    });
    const loaded = loadDeliveryFlowDraft('biz_9', 'dlv_9');
    assert.ok(loaded);
    assert.equal(loaded!.recipientName, 'Peter Kamau');
    assert.equal(loaded!.paymentRows[0].reference, 'TJK99ABC12');
    assert.equal(loadDeliveryFlowDraft('other_biz', 'dlv_9'), null);
    clearDeliveryFlowDraft('biz_9', 'dlv_9');
    assert.equal(loadDeliveryFlowDraft('biz_9', 'dlv_9'), null);
  } finally {
    if (origWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = origWindow;
    }
  }
});

// ---------------------------------------------------------------------------
// 6. Architectural & Anti-Bypass Source Contracts
// ---------------------------------------------------------------------------
test('cloudService.saveDeliveryGpsArrival never auto-advances status to arrived', () => {
  const src = readSource('src/core/cloudService.ts');
  const start = src.indexOf('export async function saveDeliveryGpsArrival');
  assert.ok(start > 0);
  const body = src.slice(start, start + 1800);
  assert.equal(body.includes("status: 'arrived'"), false, 'GPS fix must NOT auto-confirm arrival');
  assert.ok(src.includes('export async function declineAssignedDelivery('));
});

test('MandatoryDeliveryExecutionModal enforces non-dismissible lock, external no-cash, and owner auto-reconcile', () => {
  const src = readSource('src/modules/deliveries/MandatoryDeliveryExecutionModal.tsx');
  assert.ok(src.includes('if (e.key === \'Escape\')'));
  assert.ok(src.includes('External riders cannot collect cash'));
  assert.ok(src.includes('recordOrderPayment(delivery.orderId, record)'));
  assert.ok(src.includes('reconcileDeliveryToOrderAndSale(delivery.id,'));
  assert.ok(src.includes('deliveryOverride: completedDelivery'));
  assert.ok(src.includes('clearDeliveryFlowDraft('));
  assert.ok(src.includes('saveDeliveryFlowDraft('));
  assert.ok(src.includes('persistDeliveryLocally(synced)'));
});

test('App.tsx enforces global persisted mandatory delivery lock and blocks Android Back bypass', () => {
  const src = readSource('src/App.tsx');
  assert.ok(src.includes('findMandatoryActiveDeliveryForUser(deliveries, user?.uid)'));
  assert.ok(src.includes('mandatoryDeliveryActiveRef.current'));
  assert.ok(src.includes('if (mandatoryDeliveryActiveRef.current)'));
  assert.ok(src.includes('<MandatoryDeliveryExecutionModal'));
  assert.ok(src.includes('openArrivalForDeliveryId={notifArrivalTargetId}'));
});

test('DeliveriesAndRouteView removes bypass Delivered buttons, dead CreateDeliveryModal, and covers all 14 statuses', () => {
  const src = readSource('src/modules/business/DeliveriesAndRouteView.tsx');
  assert.equal(src.includes('CreateDeliveryModal'), false, 'Dead orphan CreateDeliveryModal must be removed');
  assert.equal(src.includes('>Delivered<'), false, 'Raw Delivered bypass button must be removed');
  assert.equal(src.includes("handleStatusUpdate(d, 'completed')"), false);
  assert.equal(src.includes("handleStatusUpdate(delivery, 'completed')"), false);
  assert.ok(src.includes("'offered'"));
  assert.ok(src.includes("'arrived'"));
  assert.ok(src.includes("'handover_confirmed'"));
  assert.ok(src.includes("'payment_pending_verification'"));
  assert.ok(src.includes("'failed'"));
  assert.ok(src.includes('canUserStartDelivery(d, user?.uid)'));
  assert.ok(src.includes('DELIVERY_WORKFLOW_STAGE_LABELS'));
  assert.ok(src.includes('GuidedOrderDeliveryWizard'));
  assert.ok(src.includes('Record Sale'));
  assert.ok(src.includes('recovered missing order from this device'));
});

test('RiderDeliveriesView removes dismissible handover ModalSheet and uses declineAssignedDelivery', () => {
  const src = readSource('src/modules/rider/RiderDeliveriesView.tsx');
  assert.equal(src.includes('ModalSheet'), false, 'Old dismissible ModalSheet must be removed');
  assert.ok(src.includes('declineAssignedDelivery('));
  assert.ok(src.includes('canUserStartDelivery(d, user.uid)'));
  assert.ok(src.includes('persistDeliveryLocally('));
  assert.ok(src.includes('Accept Delivery'));
  assert.ok(src.includes('Start Delivery'));
  assert.ok(src.includes('showLocalArrivalNotification('));
  assert.ok(src.includes("d.status === 'arrived' || d.status === 'handover_confirmed'"));
});

test('GuidedOrderDeliveryWizard stabilizes draftOrderIdRef to prevent duplicate orders on retry', () => {
  const src = readSource('src/modules/business/GuidedOrderDeliveryWizard.tsx');
  assert.ok(src.includes('draftOrderIdRef'));
  assert.ok(src.includes('persistDeliveryLocally('));
});

test('AppContext exposes persistDeliveryLocally and rejects external cash custody', () => {
  const src = readSource('src/core/AppContext.tsx');
  assert.ok(src.includes('persistDeliveryLocally: (delivery: Delivery) => Promise<void>;'));
  assert.ok(src.includes('External riders cannot collect business cash.'));
});

test('cloudService sanitizes GPS/history writes and keeps rider handover batch live-rule compatible', () => {
  const src = readSource('src/core/cloudService.ts');
  const gpsStart = src.indexOf('export async function saveDeliveryGpsArrival');
  const gpsBody = src.slice(gpsStart, gpsStart + 1800);
  assert.ok(gpsBody.includes('sanitizeFirestoreData('), 'saveDeliveryGpsArrival must sanitize updateDoc payload');

  const handoverStart = src.indexOf('export async function submitRiderDeliveryCompletionWithCollection');
  const handoverEnd = src.indexOf('export async function createExternalDeliveryOffer');
  const handoverBody = src.slice(handoverStart, handoverEnd);
  const batchUpdateStart = handoverBody.indexOf('batch.update(');
  const batchUpdateEnd = handoverBody.indexOf('for (const col of collections)');
  const batchUpdateBlock = handoverBody.slice(batchUpdateStart, batchUpdateEnd);
  assert.equal(
    batchUpdateBlock.includes('paymentVerificationStatus:'),
    false,
    'Rider handover batch.update must omit paymentVerificationStatus for currently deployed Firestore rules'
  );
  assert.ok(
    handoverBody.includes("nextStatus === 'completed' &&"),
    'Rider availability clear must only run for terminal completed status under live rules'
  );
  assert.equal(
    src.includes("assignmentHistory', history.id), history);"),
    false,
    'All assignmentHistory batch.set calls must wrap history in sanitizeFirestoreData'
  );
});

test('firestore.rules supports paymentVerificationStatus, rider availability release, and rider decline', () => {
  const rules = readSource('firestore.rules');
  assert.ok(rules.includes("'paymentVerificationStatus'"));
  assert.ok(rules.includes("'payment_pending_verification', 'unassigned'"));
  assert.ok(rules.includes("incoming().status == 'unassigned'"));
  assert.ok(rules.includes("incoming().assignedToUid == null"));
});

test('MandatoryDeliveryExecutionModal never assigns undefined to paymentVerificationStatus and DeliveriesAndRouteView checks payment_pending_verification', () => {
  const modalSrc = readSource('src/modules/deliveries/MandatoryDeliveryExecutionModal.tsx');
  assert.equal(
    modalSrc.includes("paymentVerificationStatus: hasPendingVerify ? 'awaiting_verification' : delivery.paymentVerificationStatus"),
    false
  );
  const viewSrc = readSource('src/modules/business/DeliveriesAndRouteView.tsx');
  assert.ok(viewSrc.includes("d.status === 'payment_pending_verification'"));
});

console.log(`\nDelivery module overhaul verification: ${passed} passed, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
}
