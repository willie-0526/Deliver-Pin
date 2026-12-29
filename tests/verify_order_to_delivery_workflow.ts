/**
 * Verification suite for DeliverPin Guided Order-to-Delivery Workflow:
 *  1. Owner self-delivery policy & transitions
 *  2. Internal staff/rider acceptance requirement before transit
 *  3. External rider minimal privacy projection & destination reveal after accept
 *  4. External rider decline / expiry / cancellation & reassignment revocation
 *  5. Strict advance payment gate & manual/typed M-Pesa ref classification
 *  6. Partial payment & unpaid delivery balance preservation
 *  7. Failed & cancelled delivery guards + arrival never auto-completes
 *  8. Deterministic offline/duplicate-safe IDs
 *  9. Delivery fee expense isolation (Transport / business scope)
 * 10. Notification routing & authorization (riders never get financial/order-creation alerts)
 * 11. Local Firestore rules & blueprint contracts (NOT deployed)
 * 12. UI wiring contracts (wizard mounted, no separate Navigate button, Start Delivery kept)
 *
 * Run via: npx tsx tests/verify_order_to_delivery_workflow.ts
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertValidDeliveryTransition,
  buildAcceptedExternalDestination,
  buildCustomerLocationSnapshot,
  buildDeliveryFeeExpense,
  buildExternalDeliveryOffer,
  buildLinkedDeliveryForOrder,
  canTransitionDeliveryStatus,
  classifySubmittedPayment,
  evaluateExternalDispatchGate,
  evaluateOrderPaymentTrust,
  formatMpesaInstructions,
  getDeliveryProgressIndex,
  getDeterministicDeliveryFeeExpenseId,
  getDeterministicDeliveryIdForOrder,
  getDeterministicExternalOfferId,
  getDeterministicPaymentRecordId,
  getPaymentPolicyForRelation,
  getRevokedAssigneeOnReassign,
  getRiderRelationship,
} from '../src/core/deliveryWorkflow';
import {
  resolveAuthorizedRecipients,
  type ServerMember,
  type ServerNotificationEvent,
} from '../functions/src/notificationRules';
import { getNotificationEventCategory } from '../src/core/notifications';
import type { Customer, Delivery, Order } from '../src/core/types';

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

const NOW = 1766900000000;

const sampleCustomer: Customer = {
  id: 'cust_1',
  businessId: 'biz_1',
  name: 'Amina Hassan',
  businessName: '',
  phone: '+254712345678',
  alternativePhone: '',
  email: '',
  category: 'Regular Customer',
  tags: [],
  physicalAddress: 'Plot 14, Kilimani Road',
  neighbourhood: 'Kilimani',
  landmark: 'Near Yaya Centre Gate B',
  locationDescription: 'Blue gate',
  pinLabel: 'Home',
  latitude: -1.2921,
  longitude: 36.7832,
  accuracyMeters: 8,
  locationSource: 'gps',
  hasPin: true,
  notes: '',
  outstandingBalanceMinor: 0,
  createdBy: 'owner_1',
  updatedBy: 'owner_1',
  createdAt: NOW,
  updatedAt: NOW,
  version: 1,
  deletedAt: null,
};

function makeOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: 'ord_101',
    businessId: 'biz_1',
    orderNumber: 'ORD-101',
    customerId: sampleCustomer.id,
    customerName: sampleCustomer.name,
    items: [
      {
        id: 'li_1',
        productId: 'prod_1',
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
    amountPaidMinor: 0,
    paymentStatus: 'unpaid',
    paymentHistory: [],
    status: 'confirmed',
    deliveryRequired: true,
    deliveryId: null,
    saleId: null,
    notes: '',
    deliveryInstructions: 'Call at gate',
    createdBy: 'owner_1',
    createdAt: NOW,
    updatedAt: NOW,
    version: 1,
    deletedAt: null,
    ...overrides,
  };
}

function makeLinkedDelivery(orderOverrides: Partial<Order> = {}, dlvOverrides: Partial<Delivery> = {}): Delivery {
  const order = makeOrder(orderOverrides);
  const base = buildLinkedDeliveryForOrder({
    order,
    customer: sampleCustomer,
    deliveryNumber: 'DLV-101',
    actorUid: 'owner_1',
    nowMs: NOW,
  });
  return { ...base, ...dlvOverrides };
}

console.log('=== DeliverPin Order-to-Delivery Workflow Verification ===\n');

// 1. Deterministic IDs & single linked delivery
check('Deterministic delivery ID prevents duplicate linked deliveries for same order', () => {
  const d1 = buildLinkedDeliveryForOrder({
    order: makeOrder(),
    customer: sampleCustomer,
    deliveryNumber: 'DLV-101',
    actorUid: 'owner_1',
    nowMs: NOW,
  });
  const d2 = buildLinkedDeliveryForOrder({
    order: makeOrder(),
    customer: sampleCustomer,
    deliveryNumber: 'DLV-102',
    actorUid: 'owner_1',
    nowMs: NOW + 5000,
    existingDelivery: d1,
  });
  assert.equal(d1.id, 'dlv_from_ord_101');
  assert.equal(d2.id, d1.id);
  assert.equal(d2.deliveryNumber, 'DLV-101');
  assert.equal(d2.version, 2);
});

check('Deterministic external offer, fee expense, and payment record IDs are idempotent', () => {
  assert.equal(
    getDeterministicExternalOfferId('dlv_from_ord_101', 'ext_rider_1'),
    getDeterministicExternalOfferId('dlv_from_ord_101', 'ext_rider_1')
  );
  assert.equal(
    getDeterministicDeliveryFeeExpenseId('dlv_from_ord_101'),
    'exp_delfee_dlv_from_ord_101'
  );
  const p1 = getDeterministicPaymentRecordId('ord_101', 'mpesa', 'sjk9x1ab2c', 300000);
  const p2 = getDeterministicPaymentRecordId('ord_101', 'mpesa', 'SJK9X1AB2C', 300000);
  assert.equal(p1, p2);
});

// 2. Owner self-delivery policy & transitions
check('Owner self-delivery does not require advance payment or separate acceptance', () => {
  const policy = getPaymentPolicyForRelation('owner_self');
  assert.equal(policy.requiresAdvancePayment, false);
  assert.equal(policy.requiresAcceptance, false);
  assert.equal(policy.allowCashCollectionByRider, true);

  const delivery = makeLinkedDelivery({}, {
    status: 'assigned',
    assignmentMode: 'owner_self',
    riderRelation: 'owner_self',
    assignedToUid: 'owner_1',
    assignedToRole: 'owner',
  });
  assert.equal(getRiderRelationship(delivery), 'owner_self');
  assert.doesNotThrow(() =>
    assertValidDeliveryTransition(delivery, 'in_progress', { allowUnacceptedStartForOwnerSelf: true })
  );
});

// 3. Internal member acceptance gate
check('Internal staff/rider MUST accept delivery before moving to in_progress', () => {
  const policy = getPaymentPolicyForRelation('internal_member');
  assert.equal(policy.requiresAdvancePayment, false);
  assert.equal(policy.requiresAcceptance, true);
  assert.equal(policy.allowCashCollectionByRider, true);

  const assigned = makeLinkedDelivery({}, {
    status: 'assigned',
    assignmentMode: 'specific_rider',
    riderRelation: 'internal_member',
    assignedToUid: 'rider_1',
    assignedToRole: 'rider',
  });
  assert.throws(
    () => assertValidDeliveryTransition(assigned, 'in_progress'),
    /must be accepted/i
  );

  const accepted = { ...assigned, status: 'accepted' as const, acceptedAt: NOW };
  assert.doesNotThrow(() => assertValidDeliveryTransition(accepted, 'in_progress'));
});

// 4. External rider privacy projection & destination reveal
check('External delivery offer hides product list, totals, phone, address, and GPS before acceptance', () => {
  const delivery = makeLinkedDelivery();
  const offer = buildExternalDeliveryOffer({
    delivery,
    businessName: 'Sunrise Mart',
    rider: { uid: 'ext_1', displayName: 'Juma Kariuki', baseDeliveryFeeMinor: 25000 },
    deliveryFeeMinor: 30000,
    expirySeconds: 120,
    actor: { uid: 'owner_1', name: 'Owner' },
    nowMs: NOW,
  });

  assert.equal(offer.status, 'offered');
  assert.equal(offer.requiresAdvancePayment, true);
  assert.equal(offer.advancePaymentVerified, false);
  assert.equal(offer.acceptedDestination, null);
  assert.equal(offer.customerFirstNameOrLabel, 'Amina');
  assert.equal(offer.neighbourhood, 'Kilimani');
  assert.equal(offer.deliveryFeeMinor, 30000);
  // Ensure sensitive fields are NOT present on offer object
  assert.equal('items' in offer, false);
  assert.equal('orderTotalMinor' in offer, false);
  assert.equal('customerPhone' in offer, false);
  assert.equal('latitude' in offer, false);
  assert.equal('longitude' in offer, false);

  const revealed = buildAcceptedExternalDestination(delivery);
  assert.ok(revealed);
  assert.equal(revealed?.customerPhone, '+254712345678');
  assert.equal(revealed?.latitude, -1.2921);
  assert.equal(revealed?.longitude, 36.7832);
});

// 5. External rider trust & advance payment gate
check('External rider policy blocks cash collection and mandates verified advance payment before dispatch', () => {
  const policy = getPaymentPolicyForRelation('external_rider', { mode: 'till', tillNumber: '123456' });
  assert.equal(policy.allowCashCollectionByRider, false);
  assert.equal(policy.requiresAdvancePayment, true);
  assert.equal(policy.requiresAcceptance, true);

  const unverified = makeLinkedDelivery({}, {
    status: 'accepted',
    assignmentMode: 'external_rider',
    riderRelation: 'external_rider',
    assignedToUid: 'ext_1',
    externalRiderUid: 'ext_1',
    requiresAdvancePayment: true,
    advancePaymentVerified: false,
  });
  const blockedGate = evaluateExternalDispatchGate(unverified);
  assert.equal(blockedGate.allowed, false);
  assert.throws(() => assertValidDeliveryTransition(unverified, 'in_progress'), /advance payment/i);

  const verified = { ...unverified, advancePaymentVerified: true };
  assert.equal(evaluateExternalDispatchGate(verified).allowed, true);
  assert.doesNotThrow(() => assertValidDeliveryTransition(verified, 'in_progress'));
});

// 6. Manual/typed M-Pesa ref is NEVER treated as verified
check('Typed M-Pesa reference defaults to awaiting_verification and does NOT unlock external dispatch', () => {
  const payment = classifySubmittedPayment({
    id: 'pay_1',
    businessId: 'biz_1',
    orderId: 'ord_101',
    method: 'mpesa',
    amountMinor: 300000,
    reference: 'SJK9X1AB2C',
    recordedBy: 'owner_1',
    recordedByName: 'Owner',
    source: 'order',
    nowMs: NOW,
  });
  assert.equal(payment.verificationType, 'manual');
  assert.equal(payment.verificationStatus, 'awaiting_verification');
  assert.equal(payment.paidDirectlyToBusiness, true);
  assert.equal(payment.verifiedAt, null);

  const trust = evaluateOrderPaymentTrust(
    makeOrder({ amountPaidMinor: 300000, paymentStatus: 'paid', paymentHistory: [payment] })
  );
  assert.equal(trust.advanceFullyVerified, false);
  assert.equal(trust.verificationStatus, 'awaiting_verification');
  assert.equal(trust.displayLabel, 'Awaiting Verification');

  // Once authorised user verifies the same payment, advance payment unlocks
  const verifiedPayment = { ...payment, verificationStatus: 'verified' as const, verifiedAt: NOW + 1000 };
  const verifiedTrust = evaluateOrderPaymentTrust(
    makeOrder({ amountPaidMinor: 300000, paymentStatus: 'paid', paymentHistory: [verifiedPayment] })
  );
  assert.equal(verifiedTrust.advanceFullyVerified, true);
  assert.equal(verifiedTrust.verificationStatus, 'verified');
  assert.equal(verifiedTrust.displayLabel, 'Already Paid');
});

check('Trusted API confirmation sets verificationType=trusted_api and verified status', () => {
  const payment = classifySubmittedPayment({
    id: 'pay_api_1',
    businessId: 'biz_1',
    orderId: 'ord_101',
    method: 'mpesa',
    amountMinor: 300000,
    reference: 'APIREF001',
    recordedBy: 'system',
    recordedByName: 'M-Pesa API',
    source: 'order',
    trustedApiConfirmed: true,
    nowMs: NOW,
  });
  assert.equal(payment.verificationType, 'trusted_api');
  assert.equal(payment.verificationStatus, 'verified');
  assert.ok(payment.verifiedAt);
});

// 7. Partial payment, unpaid, rejected payment
check('Partial and unpaid orders preserve exact balanceDueMinor for Sale conversion', () => {
  const partPay = classifySubmittedPayment({
    id: 'pay_part',
    businessId: 'biz_1',
    orderId: 'ord_101',
    method: 'cash',
    amountMinor: 100000,
    recordedBy: 'owner_1',
    recordedByName: 'Owner',
    source: 'order',
    isAuthorizedCashConfirmation: true,
    nowMs: NOW,
  });
  const trust = evaluateOrderPaymentTrust(
    makeOrder({ amountPaidMinor: 100000, paymentStatus: 'partial', paymentHistory: [partPay] })
  );
  assert.equal(trust.recordedPaidMinor, 100000);
  assert.equal(trust.verifiedPaidMinor, 100000);
  assert.equal(trust.balanceDueMinor, 200000);
  assert.equal(trust.paymentStatus, 'partial');
  assert.equal(trust.advanceFullyVerified, false);

  const rejectedPay = { ...partPay, id: 'pay_rej', method: 'mpesa' as const, verificationStatus: 'rejected' as const };
  const rejTrust = evaluateOrderPaymentTrust(
    makeOrder({ amountPaidMinor: 0, paymentStatus: 'unpaid', paymentHistory: [rejectedPay] })
  );
  assert.equal(rejTrust.recordedPaidMinor, 0);
  assert.equal(rejTrust.balanceDueMinor, 300000);
  assert.equal(rejTrust.verificationStatus, 'rejected');
  assert.equal(rejTrust.displayLabel, 'Rejected');
});

// 8. State machine edge cases: offered, declined, expired, failed, cancelled, GPS arrival
check('State machine forbids invalid jumps and keeps arrived distinct from completed', () => {
  assert.equal(canTransitionDeliveryStatus('offered', 'in_progress'), false);
  assert.equal(canTransitionDeliveryStatus('offered', 'completed'), false);
  assert.equal(canTransitionDeliveryStatus('offered', 'accepted'), true);
  assert.equal(canTransitionDeliveryStatus('offered', 'expired'), true);
  assert.equal(canTransitionDeliveryStatus('in_progress', 'arrived'), true);
  assert.equal(canTransitionDeliveryStatus('arrived', 'handover_confirmed'), true);
  assert.equal(canTransitionDeliveryStatus('handover_confirmed', 'payment_pending_verification'), true);
  assert.equal(canTransitionDeliveryStatus('payment_pending_verification', 'completed'), true);
  assert.equal(canTransitionDeliveryStatus('completed', 'in_progress'), false);
  assert.equal(canTransitionDeliveryStatus('cancelled', 'accepted'), false);
  assert.equal(canTransitionDeliveryStatus('failed', 'unassigned'), true);

  assert.equal(getDeliveryProgressIndex('arrived') < getDeliveryProgressIndex('completed'), true);
  assert.equal(getDeliveryProgressIndex('failed'), -1);
  assert.equal(getDeliveryProgressIndex('cancelled'), -1);
});

// 9. Reassignment revocation & destination snapshot lock
check('Reassignment identifies previous assignee to revoke access and preserves snapshot', () => {
  const delivery = makeLinkedDelivery({}, { assignedToUid: 'ext_1', externalRiderUid: 'ext_1' });
  assert.equal(getRevokedAssigneeOnReassign(delivery, 'rider_2'), 'ext_1');
  assert.equal(getRevokedAssigneeOnReassign(delivery, 'ext_1'), null);
  assert.equal(getRevokedAssigneeOnReassign(delivery, null), 'ext_1');

  const snap = buildCustomerLocationSnapshot(sampleCustomer);
  assert.ok(snap);
  assert.equal(snap?.latitude, -1.2921);
  assert.equal(snap?.longitude, 36.7832);
  assert.equal(buildCustomerLocationSnapshot({ ...sampleCustomer, hasPin: false }), null);
});

// 10. Delivery fee expense isolation & M-Pesa formatting
check('External delivery fee is isolated as a business Transport expense', () => {
  const delivery = makeLinkedDelivery({}, { assignedToName: 'Juma Kariuki' });
  const expense = buildDeliveryFeeExpense({
    delivery,
    feeMinor: 25000,
    method: 'mpesa',
    reference: 'FEE123',
    actorUid: 'owner_1',
    actorName: 'Owner',
    nowMs: NOW,
  });
  assert.equal(expense.id, 'exp_delfee_dlv_from_ord_101');
  assert.equal(expense.category, 'Transport');
  assert.equal(expense.expenseScope, 'business');
  assert.equal(expense.amountMinor, 25000);
  assert.ok(expense.description.includes('separately from order revenue'));

  const mpesa = formatMpesaInstructions(
    { mode: 'both', tillNumber: '554433', paybillNumber: '247247', paybillAccountPrefix: 'DP', accountDisplayName: 'Sunrise Mart' },
    'ORD-101'
  );
  assert.equal(mpesa.configured, true);
  assert.equal(mpesa.accountRef, 'DP-ORD-101');
  assert.ok(mpesa.lines.some((l) => l.includes('554433')));
  assert.ok(mpesa.lines.some((l) => l.includes('247247')));
});

// 11. Notification routing & authorization
check('Riders never receive payment_submitted, payment_verified, reconciliation_required, new_order, or low_stock alerts', () => {
  const members: ServerMember[] = [
    { uid: 'owner_1', businessId: 'biz_1', role: 'owner', status: 'active' },
    { uid: 'staff_fin', businessId: 'biz_1', role: 'staff', status: 'active', permissions: { canManageSales: true } },
    { uid: 'rider_1', businessId: 'biz_1', role: 'rider', status: 'active' },
    { uid: 'other_owner', businessId: 'biz_2', role: 'owner', status: 'active' },
  ];

  const sensitiveTypes: ServerNotificationEvent['type'][] = [
    'payment_submitted',
    'payment_verified',
    'payment_rejected',
    'reconciliation_required',
    'new_order',
    'low_stock',
  ];

  for (const type of sensitiveTypes) {
    const evt: ServerNotificationEvent = {
      id: `evt_${type}`,
      businessId: 'biz_1',
      type,
      actorUid: 'actor_x',
      deliveryId: 'dlv_from_ord_101',
      assignedToUid: 'rider_1',
      targetUids: ['rider_1'],
      title: 'Update',
      body: 'Check DeliverPin',
      createdAt: NOW,
    };
    const recipients = resolveAuthorizedRecipients(evt, members, {});
    assert.equal(recipients.includes('rider_1'), false, `rider_1 must NOT receive ${type}`);
    assert.equal(recipients.includes('other_owner'), false, `other_owner must NOT receive ${type}`);
    assert.equal(recipients.includes('owner_1'), true, `owner_1 SHOULD receive ${type}`);
  }

  assert.equal(getNotificationEventCategory('delivery_offered'), 'delivery_assignments');
  assert.equal(getNotificationEventCategory('delivery_declined'), 'delivery_progress');
  assert.equal(getNotificationEventCategory('payment_submitted'), 'payment_updates');
  assert.equal(getNotificationEventCategory('payment_verified'), 'payment_updates');
  assert.equal(getNotificationEventCategory('payment_rejected'), 'payment_updates');
  assert.equal(getNotificationEventCategory('reconciliation_required'), 'reconciliation_updates');

  // Targeted external/internal offer reaches ONLY the offered rider + owner
  const offerEvt: ServerNotificationEvent = {
    id: 'evt_offer',
    businessId: 'biz_1',
    type: 'delivery_offered',
    actorUid: 'owner_1',
    deliveryId: 'dlv_from_ord_101',
    targetUids: ['rider_1'],
    title: 'New delivery offer',
    body: 'Open DeliverPin',
    createdAt: NOW,
  };
  const offerRecipients = resolveAuthorizedRecipients(offerEvt, members, {});
  assert.deepEqual(offerRecipients, ['rider_1']);
});

// 12. Static security rule, blueprint, and UI contracts
check('Local firestore.rules and firebase-blueprint.json enforce external rider isolation and advance-payment gate', () => {
  const rules = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');
  assert.ok(rules.includes('match /externalRiders/{riderUid}'));
  assert.ok(rules.includes('match /deliveryOffers/{offerId}'));
  assert.ok(rules.includes("existing().get('advancePaymentVerified', false) == true"));
  assert.ok(rules.includes("'payment_submitted'"));
  assert.ok(rules.includes("'payment_verified'"));
  assert.ok(rules.includes("'reconciliation_required'"));
  assert.ok(rules.includes('incoming().verified == false'));

  const blueprint = JSON.parse(fs.readFileSync(path.resolve('firebase-blueprint.json'), 'utf8'));
  assert.ok(blueprint.firestore['/externalRiders/{riderUid}']);
  assert.ok(blueprint.firestore['/deliveryOffers/{offerId}']);
  assert.ok(blueprint.entities.Delivery.properties.status.enum.includes('payment_pending_verification'));
});

check('UI wires GuidedOrderDeliveryWizard and preserves Start Delivery without separate Navigate button', () => {
  const dlvView = fs.readFileSync(path.resolve('src/modules/business/DeliveriesAndRouteView.tsx'), 'utf8');
  const riderView = fs.readFileSync(path.resolve('src/modules/rider/RiderDeliveriesView.tsx'), 'utf8');
  const wizard = fs.readFileSync(path.resolve('src/modules/business/GuidedOrderDeliveryWizard.tsx'), 'utf8');

  assert.ok(dlvView.includes('GuidedOrderDeliveryWizard'));
  assert.ok(dlvView.includes('Start Delivery'));
  assert.ok(dlvView.includes('Record Sale'));
  assert.equal(/>\s*Navigate\s*</.test(dlvView), false);

  assert.ok(riderView.includes('Accept Delivery'));
  assert.ok(riderView.includes('Start Delivery'));
  assert.ok(riderView.includes('showLocalArrivalNotification('));
  assert.equal(/>\s*Navigate\s*</.test(riderView), false);

  assert.ok(wizard.includes('I will deliver'));
  assert.ok(wizard.includes('My staff or riders'));
  assert.ok(wizard.includes('External rider'));
  assert.ok(wizard.includes('LineItemsEditor'));
});

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
