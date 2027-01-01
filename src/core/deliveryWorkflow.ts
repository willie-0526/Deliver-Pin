/**
 * DeliverPin Guided Order-to-Delivery Workflow Engine
 *
 * Pure, framework-free domain rules shared by UI, cloudService, and automated tests:
 *  - Explicit delivery lifecycle state machine preventing invalid transitions
 *  - External-rider trust rules (advance payment directly to business Till/Paybill required before dispatch)
 *  - Strict payment verification rule (manual/typed reference or rider claim != verified payment)
 *  - Deterministic IDs preventing duplicate orders, deliveries, offers, or delivery fee expenses
 *  - Privacy-safe external rider projections (no product/financial/customer-PII leak)
 */

import { computePaymentStatus } from './money';
import type {
  BusinessMpesaSettings,
  Customer,
  CustomerLocationSnapshot,
  Delivery,
  DeliveryStatus,
  Expense,
  ExternalDeliveryOffer,
  ExternalRiderProfile,
  Order,
  PaymentMethod,
  PaymentRecord,
  PaymentVerificationStatus,
  RiderRelationship,
} from './types';

export const DEFAULT_EXTERNAL_OFFER_EXPIRY_SECONDS = 120;

export const DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string> = {
  unassigned: 'Pending Assignment',
  offered: 'Offered',
  pending_acceptance: 'Offered',
  assigned: 'Assigned',
  accepted: 'Accepted',
  in_progress: 'In Transit',
  arrived: 'Arrived',
  handover_confirmed: 'Handover Confirmed',
  payment_pending_verification: 'Payment Pending Verification',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  expired: 'Expired',
  reassigned: 'Reassigned',
};

export const WORKFLOW_STEP_ORDER: ReadonlyArray<{
  key: string;
  label: string;
  statuses: DeliveryStatus[];
}> = [
  { key: 'pending', label: 'Pending Assignment', statuses: ['unassigned', 'expired', 'reassigned'] },
  { key: 'offered', label: 'Offered', statuses: ['offered', 'pending_acceptance'] },
  { key: 'accepted', label: 'Accepted', statuses: ['accepted', 'assigned'] },
  { key: 'in_transit', label: 'In Transit', statuses: ['in_progress'] },
  { key: 'arrived', label: 'Arrived', statuses: ['arrived'] },
  { key: 'handover', label: 'Handover Confirmed', statuses: ['handover_confirmed'] },
  { key: 'payment_verify', label: 'Payment Check', statuses: ['payment_pending_verification'] },
  { key: 'completed', label: 'Completed', statuses: ['completed'] },
];

/**
 * Valid explicit state transitions. Any jump not listed here is rejected
 * (e.g. starting an unaccepted/offered delivery, completing twice, reopening cancelled).
 */
export const ALLOWED_DELIVERY_TRANSITIONS: Record<DeliveryStatus, ReadonlySet<DeliveryStatus>> = {
  unassigned: new Set([
    'unassigned',
    'offered',
    'pending_acceptance',
    'assigned',
    'accepted',
    'cancelled',
  ]),
  offered: new Set([
    'offered',
    'accepted',
    'unassigned',
    'expired',
    'reassigned',
    'cancelled',
  ]),
  pending_acceptance: new Set([
    'pending_acceptance',
    'accepted',
    'unassigned',
    'expired',
    'reassigned',
    'cancelled',
  ]),
  assigned: new Set([
    'assigned',
    'accepted',
    'in_progress', // Guarded in assertValidDeliveryTransition: owner_self only; riders MUST accept first
    'unassigned',
    'reassigned',
    'offered',
    'pending_acceptance',
    'cancelled',
  ]),
  accepted: new Set([
    'accepted',
    'in_progress',
    'unassigned',
    'reassigned',
    'offered',
    'assigned',
    'cancelled',
  ]),
  in_progress: new Set([
    'in_progress',
    'arrived',
    'failed',
    'cancelled',
  ]),
  arrived: new Set([
    'arrived',
    'handover_confirmed',
    'failed',
    'cancelled',
  ]),
  handover_confirmed: new Set([
    'handover_confirmed',
    'payment_pending_verification',
    'completed',
    'failed',
  ]),
  payment_pending_verification: new Set([
    'payment_pending_verification',
    'completed',
    'failed',
  ]),
  completed: new Set(['completed']),
  failed: new Set(['failed', 'unassigned', 'reassigned', 'cancelled']),
  cancelled: new Set(['cancelled']),
  expired: new Set(['expired', 'unassigned', 'offered', 'pending_acceptance', 'assigned', 'accepted', 'cancelled']),
  reassigned: new Set(['reassigned', 'unassigned', 'offered', 'pending_acceptance', 'assigned', 'accepted', 'cancelled']),
};

export function canTransitionDeliveryStatus(from: DeliveryStatus, to: DeliveryStatus): boolean {
  const allowed = ALLOWED_DELIVERY_TRANSITIONS[from];
  return allowed ? allowed.has(to) : false;
}

export function assertValidDeliveryTransition(
  delivery: Pick<Delivery, 'status' | 'deliveryNumber' | 'assignedToUid' | 'acceptedAt' | 'riderRelation' | 'assignmentMode' | 'requiresAdvancePayment' | 'advancePaymentVerified'>,
  to: DeliveryStatus,
  options?: { allowUnacceptedStartForOwnerSelf?: boolean }
): void {
  const from = delivery.status;
  if (from === 'completed' && to !== 'completed') {
    throw new Error(`Delivery ${delivery.deliveryNumber} is already completed and cannot move to ${DELIVERY_STATUS_LABELS[to]}.`);
  }
  if (from === 'cancelled' && to !== 'cancelled') {
    throw new Error(`Delivery ${delivery.deliveryNumber} is cancelled and cannot move to ${DELIVERY_STATUS_LABELS[to]}.`);
  }
  if (!canTransitionDeliveryStatus(from, to)) {
    throw new Error(
      `Invalid delivery transition: ${DELIVERY_STATUS_LABELS[from]} -> ${DELIVERY_STATUS_LABELS[to]}.`
    );
  }

  // Starting a delivery requires an assigned assignee AND acceptance (except owner self-delivery).
  if (to === 'in_progress') {
    if (!delivery.assignedToUid) {
      throw new Error(`Delivery ${delivery.deliveryNumber} must be assigned before starting.`);
    }
    const isOwnerSelf =
      delivery.riderRelation === 'owner_self' || delivery.assignmentMode === 'owner_self';
    if (
      from !== 'accepted' &&
      from !== 'in_progress' &&
      !(isOwnerSelf && options?.allowUnacceptedStartForOwnerSelf)
    ) {
      throw new Error(
        `Delivery ${delivery.deliveryNumber} must be accepted by the assigned rider before starting.`
      );
    }

    // Hard trust gate: external riders cannot be dispatched before verified advance payment.
    const gate = evaluateExternalDispatchGate(delivery);
    if (!gate.allowed) {
      throw new Error(gate.reason || 'Advance payment must be verified before external rider dispatch.');
    }
  }
}

export function getRiderRelationship(delivery: Pick<Delivery, 'riderRelation' | 'assignmentMode' | 'assignedToRole' | 'assignedToUid'>): RiderRelationship | null {
  if (delivery.riderRelation) return delivery.riderRelation;
  if (delivery.assignmentMode === 'owner_self' || delivery.assignedToRole === 'owner') return 'owner_self';
  if (delivery.assignmentMode === 'external_rider') return 'external_rider';
  if (delivery.assignmentMode === 'specific_rider' || delivery.assignmentMode === 'auto_broadcast' || delivery.assignedToUid) {
    return 'internal_member';
  }
  return null;
}

export function getDeliveryProgressIndex(status: DeliveryStatus): number {
  if (status === 'failed' || status === 'cancelled') return -1;
  const idx = WORKFLOW_STEP_ORDER.findIndex((s) => s.statuses.includes(status));
  return idx >= 0 ? idx : 0;
}

export type DeliveryWorkflowStage =
  | 'awaiting_assignment'
  | 'awaiting_acceptance'
  | 'assigned'
  | 'in_transit'
  | 'arrived_confirmation_required'
  | 'handover_confirmation_required'
  | 'payment_recording_pending'
  | 'reconciliation_pending'
  | 'completed'
  | 'failed'
  | 'cancelled';

export const DELIVERY_WORKFLOW_STAGE_LABELS: Record<DeliveryWorkflowStage, string> = {
  awaiting_assignment: 'Awaiting Assignment',
  awaiting_acceptance: 'Awaiting Acceptance',
  assigned: 'Assigned',
  in_transit: 'In Transit',
  arrived_confirmation_required: 'Confirm Arrival',
  handover_confirmation_required: 'Confirm Delivery',
  payment_recording_pending: 'Record Payment',
  reconciliation_pending: 'Awaiting Reconciliation',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

/**
 * Derives the explicit user-facing workflow stage strictly from persisted delivery fields
 * so restarts, refreshes, and notification opens restore the exact same step.
 */
export function resolveDeliveryWorkflowStage(
  delivery: Pick<
    Delivery,
    | 'status'
    | 'gpsArrivalAt'
    | 'handoverConfirmedAt'
    | 'deliveryOutcome'
    | 'collectionPendingReconciliation'
    | 'reconciledSaleId'
  >
): DeliveryWorkflowStage {
  switch (delivery.status) {
    case 'unassigned':
    case 'expired':
    case 'reassigned':
      return 'awaiting_assignment';
    case 'offered':
    case 'pending_acceptance':
      return 'awaiting_acceptance';
    case 'assigned':
    case 'accepted':
      return 'assigned';
    case 'in_progress':
      return delivery.gpsArrivalAt ? 'arrived_confirmation_required' : 'in_transit';
    case 'arrived':
      return 'handover_confirmation_required';
    case 'handover_confirmed':
      if (delivery.deliveryOutcome && delivery.deliveryOutcome !== 'completed') {
        return 'failed';
      }
      return 'payment_recording_pending';
    case 'payment_pending_verification':
      return 'reconciliation_pending';
    case 'completed':
      if (
        delivery.collectionPendingReconciliation &&
        !delivery.reconciledSaleId &&
        (!delivery.deliveryOutcome || delivery.deliveryOutcome === 'completed')
      ) {
        return 'reconciliation_pending';
      }
      return 'completed';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
  }
}

export type MandatoryDeliveryStep = 'arrival' | 'handover' | 'payment';

/**
 * Finds the highest-priority delivery assigned to `userUid` that requires a
 * non-dismissible confirmation screen before returning to ordinary app screens.
 */
export function findMandatoryActiveDeliveryForUser(
  deliveries: ReadonlyArray<Delivery>,
  userUid: string | null | undefined
): { delivery: Delivery; requiredStep: MandatoryDeliveryStep } | null {
  if (!userUid) return null;
  const candidates = deliveries.filter(
    (d) =>
      !d.deletedAt &&
      d.assignedToUid === userUid &&
      (d.status === 'in_progress' || d.status === 'arrived' || d.status === 'handover_confirmed')
  );
  // Prioritize furthest-along pending mandatory step so a user never jumps back.
  const paymentPending = candidates.find(
    (d) =>
      d.status === 'handover_confirmed' &&
      (!d.deliveryOutcome || d.deliveryOutcome === 'completed')
  );
  if (paymentPending) return { delivery: paymentPending, requiredStep: 'payment' };

  const handoverPending = candidates.find((d) => d.status === 'arrived');
  if (handoverPending) return { delivery: handoverPending, requiredStep: 'handover' };

  const arrivalPending = candidates.find(
    (d) => d.status === 'in_progress' && Boolean(d.gpsArrivalAt)
  );
  if (arrivalPending) return { delivery: arrivalPending, requiredStep: 'arrival' };

  return null;
}

/**
 * Pure geofence & authorization guard deciding whether arrival confirmation may open.
 * Blocks unassigned riders, completed/cancelled deliveries, missing destination pins,
 * un-arrived deliveries, weak GPS accuracy, and out-of-radius arrival records.
 */
export function canOpenArrivalConfirmation(
  delivery: Pick<
    Delivery,
    | 'status'
    | 'assignedToUid'
    | 'externalRiderUid'
    | 'destinationSnapshot'
    | 'gpsArrivalAt'
    | 'gpsArrivalDistanceMeters'
    | 'gpsArrivalAccuracyMeters'
    | 'arrivalRadiusMeters'
    | 'deletedAt'
  >,
  userUid: string | null | undefined
): { allowed: boolean; reason?: string } {
  if (!userUid) return { allowed: false, reason: 'Sign in required.' };
  if (delivery.deletedAt) return { allowed: false, reason: 'Delivery is no longer active.' };
  if (delivery.assignedToUid !== userUid && delivery.externalRiderUid !== userUid) {
    return { allowed: false, reason: 'Only the assigned rider can confirm arrival.' };
  }
  if (delivery.status === 'completed' || delivery.status === 'cancelled' || delivery.status === 'failed') {
    return { allowed: false, reason: 'This delivery is already closed.' };
  }
  if (delivery.status === 'arrived' || delivery.status === 'handover_confirmed') {
    return { allowed: true };
  }
  if (delivery.status !== 'in_progress') {
    return { allowed: false, reason: 'Start the delivery before confirming arrival.' };
  }
  const dest = delivery.destinationSnapshot;
  const hasValidDest =
    dest !== null &&
    typeof dest.latitude === 'number' &&
    typeof dest.longitude === 'number' &&
    Number.isFinite(dest.latitude) &&
    Number.isFinite(dest.longitude) &&
    dest.latitude >= -90 &&
    dest.latitude <= 90 &&
    dest.longitude >= -180 &&
    dest.longitude <= 180;
  if (!hasValidDest) {
    return { allowed: false, reason: 'A pinned destination is required for arrival detection.' };
  }
  if (!delivery.gpsArrivalAt) {
    return { allowed: false, reason: 'Waiting for arrival at the delivery destination.' };
  }
  const radius = delivery.arrivalRadiusMeters && delivery.arrivalRadiusMeters > 0 ? delivery.arrivalRadiusMeters : 75;
  if (
    typeof delivery.gpsArrivalDistanceMeters === 'number' &&
    (!Number.isFinite(delivery.gpsArrivalDistanceMeters) || delivery.gpsArrivalDistanceMeters > radius)
  ) {
    return { allowed: false, reason: 'Outside the delivery arrival area.' };
  }
  if (
    typeof delivery.gpsArrivalAccuracyMeters === 'number' &&
    (!Number.isFinite(delivery.gpsArrivalAccuracyMeters) ||
      delivery.gpsArrivalAccuracyMeters <= 0 ||
      delivery.gpsArrivalAccuracyMeters > 100)
  ) {
    return { allowed: false, reason: 'Location accuracy is not strong enough yet.' };
  }
  return { allowed: true };
}

/**
 * Strict Start Delivery authorization check shared across UI and cloudService.
 */
export function canUserStartDelivery(
  delivery: Pick<
    Delivery,
    | 'status'
    | 'deliveryNumber'
    | 'assignedToUid'
    | 'acceptedAt'
    | 'riderRelation'
    | 'assignmentMode'
    | 'requiresAdvancePayment'
    | 'advancePaymentVerified'
  >,
  userUid: string | null | undefined
): { allowed: boolean; reason: string | null } {
  if (!userUid) {
    return { allowed: false, reason: 'Sign in to start a delivery.' };
  }
  if (!delivery.assignedToUid) {
    return { allowed: false, reason: 'Assign a delivery person before starting.' };
  }
  if (delivery.assignedToUid !== userUid) {
    return { allowed: false, reason: 'Only the assigned delivery person can start this delivery.' };
  }
  if (delivery.status === 'completed' || delivery.status === 'cancelled' || delivery.status === 'failed') {
    return { allowed: false, reason: `This delivery is already ${DELIVERY_STATUS_LABELS[delivery.status].toLowerCase()}.` };
  }
  const isOwnerSelf =
    delivery.riderRelation === 'owner_self' || delivery.assignmentMode === 'owner_self';
  if (
    delivery.status !== 'accepted' &&
    delivery.status !== 'in_progress' &&
    !(isOwnerSelf && delivery.status === 'assigned')
  ) {
    return { allowed: false, reason: 'The assigned rider must accept this delivery before starting.' };
  }
  const gate = evaluateExternalDispatchGate(delivery);
  if (!gate.allowed) {
    return gate;
  }
  return { allowed: true, reason: null };
}

export function canUserConfirmDeliveryFlow(
  delivery: Pick<Delivery, 'assignedToUid' | 'status'>,
  userUid: string | null | undefined
): boolean {
  if (!userUid || !delivery.assignedToUid) return false;
  if (delivery.assignedToUid !== userUid) return false;
  return delivery.status === 'in_progress' || delivery.status === 'arrived' || delivery.status === 'handover_confirmed';
}

export interface DeliveryFlowDraft {
  deliveryId: string;
  businessId: string;
  deliveryOutcome: 'completed' | 'customer_refused_payment' | 'customer_unavailable' | 'delivery_unsuccessful';
  collectionOutcome:
    | 'full'
    | 'partial'
    | 'none'
    | 'already_paid'
    | 'paid_direct_to_business'
    | 'awaiting_verification'
    | 'refused';
  recipientName: string;
  completionNotes: string;
  paymentRows: Array<{
    id: string;
    method: Exclude<PaymentMethod, 'credit'>;
    amountText: string;
    reference: string;
  }>;
  updatedAt: number;
}

function deliveryFlowDraftKey(businessId: string, deliveryId: string): string {
  return `deliverpin_dlv_draft_${businessId}_${deliveryId}`;
}

export function saveDeliveryFlowDraft(draft: DeliveryFlowDraft): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(deliveryFlowDraftKey(draft.businessId, draft.deliveryId), JSON.stringify(draft));
  } catch {
    // Ignore storage quota/private-mode errors safely
  }
}

export function loadDeliveryFlowDraft(businessId: string, deliveryId: string): DeliveryFlowDraft | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(deliveryFlowDraftKey(businessId, deliveryId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DeliveryFlowDraft;
    if (!parsed || parsed.deliveryId !== deliveryId || parsed.businessId !== businessId) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearDeliveryFlowDraft(businessId: string, deliveryId: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(deliveryFlowDraftKey(businessId, deliveryId));
  } catch {
    // Ignore
  }
}

/**
 * Deterministic IDs for idempotency across retries and offline sync.
 */
export function getDeterministicDeliveryIdForOrder(orderId: string): string {
  return `dlv_from_${orderId}`;
}

export function getDeterministicExternalOfferId(deliveryId: string, riderUid: string): string {
  return `off_${deliveryId}_${riderUid}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
}

export function getDeterministicDeliveryFeeExpenseId(deliveryId: string): string {
  return `exp_delfee_${deliveryId}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
}

export function getDeterministicPaymentRecordId(
  orderId: string,
  method: PaymentMethod,
  reference: string | undefined,
  amountMinor: number
): string {
  const safeRef = (reference || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 24);
  if (safeRef) {
    return `pay_${orderId}_${method}_${safeRef}_${Math.round(amountMinor)}`.slice(0, 120);
  }
  return `pay_${orderId}_${method}_${Math.round(amountMinor)}_${Date.now().toString(36)}`.slice(0, 120);
}

/**
 * Trust & payment policies per assignment relationship.
 */
export function getPaymentPolicyForRelation(
  relation: RiderRelationship,
  mpesaSettings?: BusinessMpesaSettings | null
): {
  requiresAdvancePayment: boolean;
  allowCashCollectionByRider: boolean;
  requiresReconciliationForCash: boolean;
  requiresAcceptance: boolean;
} {
  if (relation === 'external_rider') {
    return {
      requiresAdvancePayment: mpesaSettings?.externalRiderAdvanceRequired !== false,
      allowCashCollectionByRider: false, // Trust rule: external riders NEVER hold business cash
      requiresReconciliationForCash: true,
      requiresAcceptance: true,
    };
  }
  if (relation === 'internal_member') {
    return {
      requiresAdvancePayment: false,
      allowCashCollectionByRider: true,
      requiresReconciliationForCash: true,
      requiresAcceptance: true,
    };
  }
  return {
    requiresAdvancePayment: false,
    allowCashCollectionByRider: true,
    requiresReconciliationForCash: false,
    requiresAcceptance: false,
  };
}

/**
 * Evaluates whether an order's payment history counts as verified advance payment.
 * Typed M-Pesa references, screenshots, or rider declarations are NEVER treated as verified!
 */
export function evaluateOrderPaymentTrust(order: Pick<Order, 'totalMinor' | 'amountPaidMinor' | 'paymentHistory' | 'paymentVerificationStatus'>): {
  totalMinor: number;
  recordedPaidMinor: number;
  verifiedPaidMinor: number;
  awaitingVerificationMinor: number;
  balanceDueMinor: number;
  paymentStatus: 'paid' | 'partial' | 'unpaid';
  verificationStatus: PaymentVerificationStatus;
  advanceFullyVerified: boolean;
  displayLabel:
    | 'Already Paid'
    | 'Verified'
    | 'Awaiting Verification'
    | 'Partial'
    | 'Unpaid'
    | 'Rejected';
} {
  const totalMinor = Math.max(0, Math.round(order.totalMinor || 0));
  const history = Array.isArray(order.paymentHistory) ? order.paymentHistory : [];

  let recordedPaid = 0;
  let verifiedPaid = 0;
  let awaiting = 0;
  let hasRejected = false;
  const seen = new Set<string>();

  for (const p of history) {
    if (!p || !p.id || seen.has(p.id)) continue;
    seen.add(p.id);
    if (p.method === 'credit' || !Number.isFinite(p.amountMinor) || p.amountMinor <= 0) continue;
    const amt = Math.round(p.amountMinor);
    if (p.type === 'refund') {
      recordedPaid = Math.max(0, recordedPaid - amt);
      if (p.verificationStatus === 'verified' || p.verificationType === 'trusted_api') {
        verifiedPaid = Math.max(0, verifiedPaid - amt);
      }
      continue;
    }
    const status: PaymentVerificationStatus =
      p.verificationType === 'trusted_api'
        ? 'verified'
        : p.verificationStatus || (p.method === 'mpesa' ? 'awaiting_verification' : 'unverified');

    if (status === 'rejected') {
      hasRejected = true;
      continue;
    }
    recordedPaid += amt;
    if (status === 'verified') {
      verifiedPaid += amt;
    } else if (status === 'awaiting_verification') {
      awaiting += amt;
    }
  }

  // Legacy records without paymentHistory entries
  if (history.length === 0 && (order.amountPaidMinor || 0) > 0) {
    recordedPaid = Math.min(totalMinor, Math.round(order.amountPaidMinor || 0));
    if (order.paymentVerificationStatus === 'verified') {
      verifiedPaid = recordedPaid;
    } else {
      awaiting = recordedPaid;
    }
  }

  const cappedRecorded = Math.min(totalMinor, recordedPaid);
  const cappedVerified = Math.min(totalMinor, verifiedPaid);
  const balanceDueMinor = Math.max(0, totalMinor - cappedRecorded);
  const paymentStatus = computePaymentStatus(totalMinor, cappedRecorded);
  const advanceFullyVerified = totalMinor === 0 || cappedVerified >= totalMinor;

  let verificationStatus: PaymentVerificationStatus = 'unverified';
  if (totalMinor === 0 || advanceFullyVerified) {
    verificationStatus = 'verified';
  } else if (awaiting > 0) {
    verificationStatus = 'awaiting_verification';
  } else if (hasRejected && cappedRecorded === 0) {
    verificationStatus = 'rejected';
  } else if (cappedRecorded > 0) {
    verificationStatus = 'awaiting_verification';
  }

  let displayLabel:
    | 'Already Paid'
    | 'Verified'
    | 'Awaiting Verification'
    | 'Partial'
    | 'Unpaid'
    | 'Rejected';
  if (advanceFullyVerified && totalMinor > 0) {
    displayLabel = 'Already Paid';
  } else if (verificationStatus === 'awaiting_verification') {
    displayLabel = 'Awaiting Verification';
  } else if (verificationStatus === 'rejected') {
    displayLabel = 'Rejected';
  } else if (paymentStatus === 'partial') {
    displayLabel = 'Partial';
  } else if (paymentStatus === 'paid') {
    displayLabel = 'Verified';
  } else {
    displayLabel = 'Unpaid';
  }

  return {
    totalMinor,
    recordedPaidMinor: cappedRecorded,
    verifiedPaidMinor: cappedVerified,
    awaitingVerificationMinor: awaiting,
    balanceDueMinor,
    paymentStatus,
    verificationStatus,
    advanceFullyVerified,
    displayLabel,
  };
}

/**
 * Classifies a newly submitted payment record safely.
 * Manual or typed M-Pesa references ALWAYS start as `awaiting_verification`, never `verified`.
 */
export function classifySubmittedPayment(input: {
  id: string;
  businessId: string;
  orderId: string;
  deliveryId?: string | null;
  method: PaymentMethod;
  amountMinor: number;
  reference?: string;
  notes?: string;
  recordedBy: string;
  recordedByName: string;
  source: PaymentRecord['source'];
  paidDirectlyToBusiness?: boolean;
  isAuthorizedCashConfirmation?: boolean;
  trustedApiConfirmed?: boolean;
  nowMs?: number;
}): PaymentRecord {
  const now = input.nowMs ?? Date.now();
  const isTrustedApi = Boolean(input.trustedApiConfirmed);
  // Owner/staff confirming physical cash in hand is distinct from unverified M-Pesa refs.
  const verificationStatus: PaymentVerificationStatus = isTrustedApi
    ? 'verified'
    : input.method === 'cash' && input.isAuthorizedCashConfirmation
      ? 'verified'
      : 'awaiting_verification';

  return {
    id: input.id,
    type: 'payment',
    method: input.method,
    amountMinor: Math.max(0, Math.round(input.amountMinor)),
    reference: input.reference?.trim() || undefined,
    notes: input.notes?.trim() || undefined,
    recordedBy: input.recordedBy,
    recordedByName: input.recordedByName,
    recordedAt: now,
    businessId: input.businessId,
    orderId: input.orderId,
    deliveryId: input.deliveryId ?? null,
    source: input.source,
    verificationType: isTrustedApi ? 'trusted_api' : 'manual',
    verificationStatus,
    verifiedByUid: verificationStatus === 'verified' ? input.recordedBy : null,
    verifiedByName: verificationStatus === 'verified' ? input.recordedByName : null,
    verifiedAt: verificationStatus === 'verified' ? now : null,
    paidDirectlyToBusiness:
      input.paidDirectlyToBusiness !== undefined
        ? input.paidDirectlyToBusiness
        : input.method === 'mpesa' || input.method === 'bank_transfer',
  };
}

/**
 * Enforces the external-rider advance payment dispatch gate.
 */
export function evaluateExternalDispatchGate(
  delivery: Pick<
    Delivery,
    'riderRelation' | 'assignmentMode' | 'requiresAdvancePayment' | 'advancePaymentVerified'
  >
): { allowed: boolean; reason: string | null } {
  const isExternal =
    delivery.riderRelation === 'external_rider' || delivery.assignmentMode === 'external_rider';
  if (!isExternal) {
    return { allowed: true, reason: null };
  }
  const requiresAdvance = delivery.requiresAdvancePayment !== false;
  if (requiresAdvance && !delivery.advancePaymentVerified) {
    return {
      allowed: false,
      reason:
        'Advance payment directly to the business M-Pesa Till/Paybill must be verified before dispatching an external rider.',
    };
  }
  return { allowed: true, reason: null };
}

/**
 * Builds the locked CustomerLocationSnapshot from a Customer record.
 */
export function buildCustomerLocationSnapshot(customer: Customer): CustomerLocationSnapshot | null {
  if (!customer.hasPin || customer.latitude == null || customer.longitude == null) {
    return null;
  }
  return {
    latitude: customer.latitude,
    longitude: customer.longitude,
    accuracyMeters: customer.accuracyMeters,
    address: customer.physicalAddress,
    neighbourhood: customer.neighbourhood,
    landmark: customer.landmark,
    locationDescription: customer.locationDescription,
    pinLabel: customer.pinLabel,
    source: customer.locationSource || 'manual',
    capturedAt: Date.now(),
  };
}

/**
 * Builds the single linked Delivery for an Order atomically using a deterministic ID.
 * Re-running with the same orderId converges on the exact same delivery ID (no duplicates).
 */
export function buildLinkedDeliveryForOrder(input: {
  order: Order;
  customer: Customer;
  deliveryNumber: string;
  instructions?: string;
  actorUid: string;
  nowMs?: number;
  existingDelivery?: Delivery | null;
}): Delivery {
  const now = input.nowMs ?? Date.now();
  const existing = input.existingDelivery;
  const deliveryId = existing?.id || input.order.deliveryId || getDeterministicDeliveryIdForOrder(input.order.id);
  const trust = evaluateOrderPaymentTrust(input.order);
  const snapshot = existing?.destinationLocked && existing.destinationSnapshot
    ? existing.destinationSnapshot
    : buildCustomerLocationSnapshot(input.customer);

  return {
    id: deliveryId,
    businessId: input.order.businessId,
    deliveryNumber: existing?.deliveryNumber || input.deliveryNumber,
    customerId: input.customer.id,
    customerName: input.customer.name,
    customerPhone: input.customer.phone,
    orderId: input.order.id,
    orderNumber: input.order.orderNumber,
    orderTotalMinor: input.order.totalMinor,
    orderAmountPaidMinor: trust.recordedPaidMinor,
    destinationSnapshot: snapshot,
    destinationLocked: Boolean(snapshot),
    instructions: (input.instructions ?? input.order.deliveryInstructions ?? '').trim(),
    status: existing?.status || 'unassigned',
    assignmentMode: existing?.assignmentMode ?? null,
    riderRelation: existing?.riderRelation ?? null,
    assignedToUid: existing?.assignedToUid ?? null,
    assignedToName: existing?.assignedToName ?? null,
    assignedToRole: existing?.assignedToRole ?? null,
    externalRiderUid: existing?.externalRiderUid ?? null,
    externalOfferId: existing?.externalOfferId ?? null,
    deliveryFeeMinor: existing?.deliveryFeeMinor ?? null,
    deliveryFeeExpenseId: existing?.deliveryFeeExpenseId ?? null,
    requiresAdvancePayment: existing?.requiresAdvancePayment ?? false,
    advancePaymentVerified: trust.advanceFullyVerified,
    paymentVerificationStatus: trust.verificationStatus,
    dispatchBlockedReason: null,
    activeDispatchId: existing?.activeDispatchId ?? null,
    scheduledAt: existing?.scheduledAt ?? null,
    acceptedAt: existing?.acceptedAt ?? null,
    startedAt: existing?.startedAt ?? null,
    completedAt: existing?.completedAt ?? null,
    completionNotes: existing?.completionNotes ?? '',
    recipientConfirmationName: existing?.recipientConfirmationName ?? '',
    amountToCollectMinor: trust.balanceDueMinor,
    arrivalRadiusMeters: existing?.arrivalRadiusMeters ?? 100,
    gpsArrivalAt: existing?.gpsArrivalAt ?? null,
    gpsArrivalLat: existing?.gpsArrivalLat ?? null,
    gpsArrivalLng: existing?.gpsArrivalLng ?? null,
    gpsArrivalAccuracyMeters: existing?.gpsArrivalAccuracyMeters ?? null,
    gpsArrivalDistanceMeters: existing?.gpsArrivalDistanceMeters ?? null,
    handoverConfirmedAt: existing?.handoverConfirmedAt ?? null,
    deliveryOutcome: existing?.deliveryOutcome ?? null,
    collectionOutcome: existing?.collectionOutcome ?? null,
    collectedTotalMinor: existing?.collectedTotalMinor ?? null,
    collectionPendingReconciliation: existing?.collectionPendingReconciliation ?? false,
    reconciledAt: existing?.reconciledAt ?? null,
    reconciledSaleId: existing?.reconciledSaleId ?? null,
    reconciliationError: existing?.reconciliationError ?? null,
    createdBy: existing?.createdBy || input.actorUid,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
    version: existing ? (existing.version || 1) + 1 : 1,
    deletedAt: null,
  };
}

/**
 * Privacy-safe external rider offer projection.
 * NEVER exposes order items, order totals, customer phone, full address, or coordinates before acceptance.
 */
export function buildExternalDeliveryOffer(input: {
  delivery: Delivery;
  businessName: string;
  rider: Pick<ExternalRiderProfile, 'uid' | 'displayName' | 'baseDeliveryFeeMinor'>;
  deliveryFeeMinor?: number;
  expirySeconds?: number;
  actor: { uid: string; name: string };
  nowMs?: number;
}): ExternalDeliveryOffer {
  const now = input.nowMs ?? Date.now();
  const expirySeconds = Math.max(
    30,
    Math.min(600, Math.round(input.expirySeconds ?? DEFAULT_EXTERNAL_OFFER_EXPIRY_SECONDS))
  );
  const firstWord = (input.delivery.customerName || 'Customer').trim().split(/\s+/)[0] || 'Customer';
  const feeMinor = Math.max(0, Math.round(input.deliveryFeeMinor ?? input.rider.baseDeliveryFeeMinor ?? 0));

  return {
    id: getDeterministicExternalOfferId(input.delivery.id, input.rider.uid),
    businessId: input.delivery.businessId,
    businessName: input.businessName,
    deliveryId: input.delivery.id,
    deliveryNumber: input.delivery.deliveryNumber,
    orderId: input.delivery.orderId,
    orderNumber: input.delivery.orderNumber || null,
    externalRiderUid: input.rider.uid,
    externalRiderName: input.rider.displayName,
    customerFirstNameOrLabel: firstWord,
    neighbourhood: input.delivery.destinationSnapshot?.neighbourhood || 'Destination area',
    landmark: input.delivery.destinationSnapshot?.landmark || '',
    instructions: input.delivery.instructions || '',
    deliveryFeeMinor: feeMinor,
    requiresAdvancePayment: true,
    advancePaymentVerified: Boolean(input.delivery.advancePaymentVerified),
    status: 'offered',
    expiresAt: now + expirySeconds * 1000,
    createdByUid: input.actor.uid,
    createdByName: input.actor.name,
    createdAt: now,
    respondedAt: null,
    updatedAt: now,
    acceptedDestination: null,
  };
}

/**
 * Reveals the locked destination snapshot ONLY after an external rider explicitly accepts the offer.
 */
export function buildAcceptedExternalDestination(delivery: Delivery): ExternalDeliveryOffer['acceptedDestination'] {
  if (!delivery.destinationSnapshot) return null;
  return {
    customerName: delivery.customerName,
    customerPhone: delivery.customerPhone,
    address: delivery.destinationSnapshot.address,
    latitude: delivery.destinationSnapshot.latitude,
    longitude: delivery.destinationSnapshot.longitude,
    pinLabel: delivery.destinationSnapshot.pinLabel,
  };
}

/**
 * Builds an idempotent business operating expense record for an external rider's delivery fee.
 * Keeps delivery service fees strictly separate from customer order revenue.
 */
export function buildDeliveryFeeExpense(input: {
  delivery: Delivery;
  feeMinor: number;
  method: PaymentMethod;
  reference?: string;
  actorUid: string;
  actorName: string;
  nowMs?: number;
}): Expense {
  const now = input.nowMs ?? Date.now();
  const safeFee = Math.max(0, Math.round(input.feeMinor));
  return {
    id: getDeterministicDeliveryFeeExpenseId(input.delivery.id),
    businessId: input.delivery.businessId,
    name: `External delivery fee (${input.delivery.deliveryNumber})`,
    category: 'Transport',
    expenseScope: 'business',
    amountMinor: safeFee,
    expenseDate: now,
    paymentMethod: input.method,
    supplier: input.delivery.assignedToName || 'Independent Rider',
    description: `Independent rider fee for delivery ${input.delivery.deliveryNumber}${input.delivery.orderNumber ? ` (Order ${input.delivery.orderNumber})` : ''}. Recorded separately from order revenue.`,
    referenceNumber: input.reference?.trim() || '',
    createdBy: input.actorUid,
    createdByName: input.actorName,
    createdAt: now,
    updatedAt: now,
    version: 1,
    deletedAt: null,
  };
}

/**
 * Checks whether a delivery is eligible for reassignment and computes the revoked assignee UID.
 */
export function getRevokedAssigneeOnReassign(
  delivery: Pick<Delivery, 'assignedToUid' | 'externalRiderUid'>,
  nextAssigneeUid: string | null
): string | null {
  const prev = delivery.assignedToUid || delivery.externalRiderUid || null;
  if (!prev || prev === nextAssigneeUid) return null;
  return prev;
}

/**
 * Formats business M-Pesa payment instructions clearly for Screen 4.
 */
export function formatMpesaInstructions(
  settings: BusinessMpesaSettings | null | undefined,
  orderNumber: string
): { configured: boolean; lines: string[]; accountRef: string } {
  if (!settings || settings.mode === 'none') {
    return {
      configured: false,
      lines: ['No business M-Pesa Till or Paybill configured yet.'],
      accountRef: orderNumber,
    };
  }
  const prefix = (settings.paybillAccountPrefix || '').trim();
  const accountRef = prefix ? `${prefix}-${orderNumber}` : orderNumber;
  const lines: string[] = [];
  if ((settings.mode === 'till' || settings.mode === 'both') && settings.tillNumber?.trim()) {
    lines.push(`Buy Goods Till: ${settings.tillNumber.trim()}`);
  }
  if ((settings.mode === 'paybill' || settings.mode === 'both') && settings.paybillNumber?.trim()) {
    lines.push(`Paybill: ${settings.paybillNumber.trim()} · Account: ${accountRef}`);
  }
  if (settings.accountDisplayName?.trim()) {
    lines.push(`Account Name: ${settings.accountDisplayName.trim()}`);
  }
  return {
    configured: lines.length > 0,
    lines,
    accountRef,
  };
}
