/**
 * Mandatory Delivery Execution Screen (Shared by Riders & Owner Self-Delivery)
 *
 * Non-dismissible, persisted 3-stage completion gate driven strictly by the Delivery's
 * persisted Firestore/IndexedDB state (never ephemeral React modal state alone):
 *   Stage 1: Arrival Confirmation      (`in_progress` with `gpsArrivalAt`, or manual arrival)
 *   Stage 2: Handover Confirmation     (`arrived` -> `handover_confirmed` OR `failed`)
 *   Stage 3: Payment Recording         (`handover_confirmed` -> payment save -> atomic Sale conversion)
 *
 * Security & Reliability Guarantees:
 *  - Cannot be dismissed by Back navigation, outside tap, close button, or Escape while locked.
 *  - Automatically restores on app restart, browser refresh, or notification deep link.
 *  - Draft payment/handover entries persist in localStorage until completion succeeds.
 *  - External riders CANNOT collect cash (direct business M-Pesa Till/Paybill only).
 *  - Unsuccessful outcomes (`customer_unavailable`, `customer_refused_payment`,
 *    `delivery_unsuccessful`) enter exception state (`failed`) and NEVER convert to a Sale.
 *  - Authorized Owners/Staff write payments via `recordOrderPayment` (respecting live Firestore rules)
 *    and automatically invoke `reconcileDeliveryToOrderAndSale`.
 *  - Riders submit append-only `deliveryCollections` as `payment_pending_verification`
 *    (keeping payment recording separate from business payment verification).
 *  - Network/GPS failures never permanently trap the user: inline Retry and exception path stay available.
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  Loader2,
  MapPin,
  Plus,
  ShieldCheck,
  Trash2,
  Wallet,
  XCircle,
} from 'lucide-react';
import { useApp } from '../../core/AppContext';
import { updateRiderDeliveryProgress } from '../../core/cloudService';
import {
  canOpenArrivalConfirmation,
  classifySubmittedPayment,
  clearDeliveryFlowDraft,
  evaluateOrderPaymentTrust,
  formatMpesaInstructions,
  getDeterministicPaymentRecordId,
  loadDeliveryFlowDraft,
  saveDeliveryFlowDraft,
  type MandatoryDeliveryStep,
} from '../../core/deliveryWorkflow';
import { formatMoney, parseMoneyToMinor } from '../../core/money';
import { generateDeliveryCollectionId } from '../../core/orderConversion';
import type {
  Delivery,
  DeliveryCollectionOutcome,
  DeliveryCollectionRecord,
  DeliveryOutcome,
  PaymentMethod,
} from '../../core/types';

type CollectionMethod = Exclude<PaymentMethod, 'credit'>;

interface PaymentDraftRow {
  id: string;
  method: CollectionMethod;
  amountText: string;
  reference: string;
}

export interface MandatoryDeliveryExecutionModalProps {
  delivery: Delivery;
  step: MandatoryDeliveryStep;
  /** When true (persisted GPS arrival / arrived / handover_confirmed), user cannot dismiss */
  locked: boolean;
  /** Only called when !locked and user cancels manual pre-arrival prompt */
  onDismissOptional?: () => void;
  onFinished?: (message: string, tone: 'info' | 'warning') => void;
}

const OUTCOME_OPTIONS: ReadonlyArray<{
  value: DeliveryOutcome;
  label: string;
  tone: 'ok' | 'fail';
}> = [
  {
    value: 'completed',
    label: 'Successful Delivery',
    tone: 'ok',
  },
  {
    value: 'customer_unavailable',
    label: 'Customer unavailable',
    tone: 'fail',
  },
  {
    value: 'customer_refused_payment',
    label: 'Customer refused',
    tone: 'fail',
  },
  {
    value: 'delivery_unsuccessful',
    label: 'Delivery unsuccessful',
    tone: 'fail',
  },
];

export const MandatoryDeliveryExecutionModal: React.FC<MandatoryDeliveryExecutionModalProps> = ({
  delivery,
  step,
  locked,
  onDismissOptional,
  onFinished,
}) => {
  const {
    workspaceId,
    user,
    activeMembership,
    businessProfile,
    isOwner,
    isOnline,
    isRider,
    permissions,
    orders,
    saveDelivery,
    persistDeliveryLocally,
    recordOrderPayment,
    submitRiderDeliveryHandover,
    reconcileDeliveryToOrderAndSale,
  } = useApp();

  const isExternalRider =
    delivery.riderRelation === 'external_rider' || delivery.assignmentMode === 'external_rider';
  const isOwnerSelf =
    delivery.riderRelation === 'owner_self' || delivery.assignmentMode === 'owner_self';
  // Only authorized business users with order/sale permissions convert directly to a Sale.
  const canConvertDirectlyToSale =
    !isRider && (isOwner || permissions.canManageSales || permissions.canManageOrders);

  const linkedOrder = useMemo(
    () => (delivery.orderId ? orders.find((o) => o.id === delivery.orderId) || null : null),
    [delivery.orderId, orders]
  );

  const trustSummary = useMemo(
    () => (linkedOrder ? evaluateOrderPaymentTrust(linkedOrder) : null),
    [linkedOrder]
  );

  const orderTotalMinor = trustSummary?.totalMinor ?? Math.max(0, delivery.orderTotalMinor || 0);
  const previouslyPaidMinor =
    trustSummary?.recordedPaidMinor ?? Math.max(0, delivery.orderAmountPaidMinor || 0);
  const balanceDueMinor =
    trustSummary?.balanceDueMinor ?? Math.max(0, delivery.amountToCollectMinor || 0);

  const mpesaInfo = useMemo(
    () =>
      formatMpesaInstructions(
        businessProfile?.mpesaSettings,
        delivery.orderNumber || linkedOrder?.orderNumber || delivery.deliveryNumber
      ),
    [businessProfile?.mpesaSettings, delivery.orderNumber, linkedOrder?.orderNumber, delivery.deliveryNumber]
  );

  // Stage state inside modal (synced strictly with persisted `step` prop, except when
  // user explicitly opens exception outcome selector from Stage 1 on network/delivery failure).
  const [forceExceptionHandover, setForceExceptionHandover] = useState(false);
  const activeStep: MandatoryDeliveryStep = forceExceptionHandover ? 'handover' : step;

  const [deliveryOutcome, setDeliveryOutcome] = useState<DeliveryOutcome>('completed');
  const [collectionOutcome, setCollectionOutcome] = useState<DeliveryCollectionOutcome>('full');
  const [recipientName, setRecipientName] = useState(delivery.recipientConfirmationName || delivery.customerName || '');
  const [completionNotes, setCompletionNotes] = useState(delivery.completionNotes || '');
  const [paymentRows, setPaymentRows] = useState<PaymentDraftRow[]>([]);
  const [cashConfirmedInHand, setCashConfirmedInHand] = useState(isOwnerSelf);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hydratedForId, setHydratedForId] = useState<string | null>(null);

  // Restore durable draft on mount or when delivery changes
  useEffect(() => {
    if (hydratedForId === delivery.id) return;
    const draft = loadDeliveryFlowDraft(delivery.businessId || workspaceId, delivery.id);
    if (draft) {
      setDeliveryOutcome(draft.deliveryOutcome);
      setCollectionOutcome(
        isExternalRider && draft.collectionOutcome === 'full'
          ? 'paid_direct_to_business'
          : draft.collectionOutcome
      );
      setRecipientName(draft.recipientName || delivery.customerName || '');
      setCompletionNotes(draft.completionNotes || '');
      setPaymentRows(
        isExternalRider
          ? draft.paymentRows.filter((r) => r.method !== 'cash')
          : draft.paymentRows
      );
    } else {
      setDeliveryOutcome(delivery.deliveryOutcome || 'completed');
      setRecipientName(delivery.recipientConfirmationName || delivery.customerName || '');
      setCompletionNotes(delivery.completionNotes || '');
      if (balanceDueMinor <= 0) {
        setCollectionOutcome('already_paid');
        setPaymentRows([]);
      } else if (isExternalRider) {
        setCollectionOutcome('paid_direct_to_business');
        setPaymentRows([]);
      } else {
        setCollectionOutcome('full');
        setPaymentRows([
          {
            id: generateDeliveryCollectionId(delivery.id),
            method: 'cash',
            amountText: (balanceDueMinor / 100).toFixed(2),
            reference: '',
          },
        ]);
      }
    }
    setForceExceptionHandover(false);
    setError(null);
    setHydratedForId(delivery.id);
  }, [delivery, workspaceId, balanceDueMinor, isExternalRider, hydratedForId]);

  // Persist every draft edit so app close / refresh / restart never loses incomplete entries
  useEffect(() => {
    if (hydratedForId !== delivery.id) return;
    saveDeliveryFlowDraft({
      deliveryId: delivery.id,
      businessId: delivery.businessId || workspaceId,
      deliveryOutcome,
      collectionOutcome,
      recipientName,
      completionNotes,
      paymentRows,
      updatedAt: Date.now(),
    });
  }, [
    hydratedForId,
    delivery.id,
    delivery.businessId,
    workspaceId,
    deliveryOutcome,
    collectionOutcome,
    recipientName,
    completionNotes,
    paymentRows,
  ]);

  // Block browser Escape key while mandatory lock is active
  useEffect(() => {
    if (!locked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [locked]);

  const actor = {
    uid: user?.uid || 'local',
    name: user?.displayName || activeMembership?.displayName || (isOwner ? 'Owner' : 'Rider'),
  };

  // --- Stage 1: Persist explicit arrival confirmation (`status -> 'arrived'`) ---
  const arrivalGate = canOpenArrivalConfirmation(delivery, user?.uid);
  const handleConfirmArrival = async () => {
    if (busy) return;
    if (!arrivalGate.allowed) {
      setError(arrivalGate.reason || 'Waiting for arrival at the delivery destination.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const now = Date.now();
      const updatedLocal: Delivery = {
        ...delivery,
        status: 'arrived',
        gpsArrivalAt: delivery.gpsArrivalAt || now,
        updatedAt: now,
        version: (delivery.version || 1) + 1,
      };
      if (workspaceId !== 'local' && isOnline) {
        const synced = await updateRiderDeliveryProgress(delivery, 'arrived', actor, 'Arrival confirmed at destination.');
        await persistDeliveryLocally(synced);
      } else {
        await saveDelivery(updatedLocal);
      }
      setForceExceptionHandover(false);
    } catch (err) {
      setError(
        err instanceof Error
          ? `${err.message} Tap Retry or choose "Report Issue" if you cannot deliver.`
          : 'Could not confirm arrival. Check your connection and retry.'
      );
    } finally {
      setBusy(false);
    }
  };

  // --- Stage 2: Mandatory handover confirmation (`arrived -> handover_confirmed` OR `failed`) ---
  const handleConfirmHandover = async () => {
    if (busy) return;
    setError(null);

    const isSuccess = deliveryOutcome === 'completed';
    if (isSuccess && !recipientName.trim()) {
      setError('Enter the name of the person who received the order.');
      return;
    }

    setBusy(true);
    const now = Date.now();
    try {
      if (!isSuccess) {
        // Exception workflow: record failed delivery and NEVER convert to a Sale.
        const note = completionNotes.trim() || deliveryOutcome.replace(/_/g, ' ');
        if (canConvertDirectlyToSale && !(workspaceId !== 'local' && isOnline)) {
          await saveDelivery({
            ...delivery,
            status: 'failed',
            deliveryOutcome,
            collectionOutcome: deliveryOutcome === 'customer_refused_payment' ? 'refused' : 'none',
            handoverConfirmedAt: now,
            completionNotes: note,
            collectionPendingReconciliation: false,
            updatedAt: now,
          });
        } else {
          await submitRiderDeliveryHandover({
            delivery,
            deliveryOutcome,
            collectionOutcome: deliveryOutcome === 'customer_refused_payment' ? 'refused' : 'none',
            collections: [],
            recipientConfirmationName: recipientName.trim(),
            completionNotes: note,
            handoverConfirmedAt: now,
          });
        }
        clearDeliveryFlowDraft(delivery.businessId || workspaceId, delivery.id);
        onFinished?.(
          `Delivery to ${delivery.customerName} recorded as ${deliveryOutcome.replace(/_/g, ' ')}. No sale was created.`,
          'warning'
        );
        return;
      }

      // Successful handover: persist `handover_confirmed` before opening payment recording.
      const baseDelivery: Delivery =
        delivery.status === 'in_progress'
          ? { ...delivery, status: 'arrived', gpsArrivalAt: delivery.gpsArrivalAt || now }
          : delivery;
      const updatedLocal: Delivery = {
        ...baseDelivery,
        status: 'handover_confirmed',
        deliveryOutcome: 'completed',
        handoverConfirmedAt: delivery.handoverConfirmedAt || now,
        recipientConfirmationName: recipientName.trim(),
        completionNotes: completionNotes.trim(),
        updatedAt: now,
        version: (delivery.version || 1) + 1,
      };

      if (workspaceId !== 'local' && isOnline && baseDelivery.status === 'arrived') {
        const synced = await updateRiderDeliveryProgress(
          baseDelivery,
          'handover_confirmed',
          actor,
          completionNotes.trim() || 'Handover confirmed with recipient.',
          recipientName.trim(),
          { deliveryOutcome: 'completed' }
        );
        await persistDeliveryLocally(synced);
      } else {
        await saveDelivery(updatedLocal);
      }
      setForceExceptionHandover(false);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not save handover confirmation. Please retry.'
      );
    } finally {
      setBusy(false);
    }
  };

  // --- Stage 3: Mandatory Payment Recording (+ automatic atomic Sale conversion for Owner/Staff) ---
  const handleCollectionOutcomeChange = (next: DeliveryCollectionOutcome) => {
    setCollectionOutcome(next);
    if (
      next === 'none' ||
      next === 'refused' ||
      next === 'already_paid' ||
      next === 'paid_direct_to_business' ||
      next === 'awaiting_verification'
    ) {
      setPaymentRows([]);
      return;
    }
    if (next === 'full') {
      const defaultMethod: CollectionMethod = isExternalRider ? 'mpesa' : 'cash';
      setPaymentRows([
        {
          id: paymentRows[0]?.id || generateDeliveryCollectionId(delivery.id),
          method: paymentRows[0]?.method || defaultMethod,
          amountText: (balanceDueMinor / 100).toFixed(2),
          reference: paymentRows[0]?.reference || '',
        },
      ]);
      return;
    }
    if (next === 'partial' && paymentRows.length === 0) {
      setPaymentRows([
        {
          id: generateDeliveryCollectionId(delivery.id),
          method: isExternalRider ? 'mpesa' : 'cash',
          amountText: '',
          reference: '',
        },
      ]);
    }
  };

  const addPaymentRow = () => {
    const nextMethod: CollectionMethod = isExternalRider
      ? 'mpesa'
      : paymentRows.some((r) => r.method === 'cash')
        ? 'mpesa'
        : 'cash';
    setPaymentRows((prev) => [
      ...prev,
      {
        id: generateDeliveryCollectionId(delivery.id),
        method: nextMethod,
        amountText: '',
        reference: '',
      },
    ]);
  };

  const updatePaymentRow = (id: string, patch: Partial<PaymentDraftRow>) => {
    setPaymentRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const removePaymentRow = (id: string) => {
    setPaymentRows((prev) => prev.filter((r) => r.id !== id));
  };

  const parsedPaymentMinorTotal = useMemo(
    () =>
      paymentRows.reduce((sum, r) => {
        const m = parseMoneyToMinor(r.amountText);
        return sum + (m && m > 0 ? m : 0);
      }, 0),
    [paymentRows]
  );

  const handleSubmitPaymentAndFinish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);

    if (delivery.assignedToUid && delivery.assignedToUid !== actor.uid && delivery.externalRiderUid !== actor.uid) {
      setError('Only the assigned delivery person can record payment for this delivery.');
      return;
    }

    const now = Date.now();
    const shouldCollectRows =
      collectionOutcome === 'full' ||
      collectionOutcome === 'partial' ||
      (collectionOutcome === 'paid_direct_to_business' && paymentRows.length > 0);

    const validatedRows: Array<{
      id: string;
      method: CollectionMethod;
      amountMinor: number;
      reference?: string;
    }> = [];

    if (shouldCollectRows) {
      if (paymentRows.length === 0) {
        setError('Add at least one payment entry or choose Prepaid / Pay Later.');
        return;
      }
      const seenRefs = new Set<string>();
      const seenNoRefMethods = new Set<string>();
      for (const row of paymentRows) {
        if (isExternalRider && row.method === 'cash') {
          setError('External riders cannot collect cash. Use M-Pesa Till/Paybill or Bank Transfer.');
          return;
        }
        const amt = parseMoneyToMinor(row.amountText);
        if (amt === null || amt <= 0) {
          setError('Every payment line must have an amount greater than 0.');
          return;
        }
        const normalizedRef = row.reference.trim().toUpperCase();
        if ((row.method === 'mpesa' || row.method === 'bank_transfer') && !normalizedRef) {
          setError('Enter the transaction reference code for every M-Pesa or bank payment.');
          return;
        }
        if (normalizedRef) {
          const refKey = `${row.method}:${normalizedRef}`;
          if (seenRefs.has(refKey)) {
            setError(`Duplicate payment reference "${normalizedRef}". Remove or update the duplicate entry.`);
            return;
          }
          seenRefs.add(refKey);
        } else {
          if (seenNoRefMethods.has(row.method)) {
            setError(`Duplicate ${row.method.toUpperCase()} entry detected. Combine into a single line or remove the duplicate.`);
            return;
          }
          seenNoRefMethods.add(row.method);
        }
        validatedRows.push({
          id: row.id,
          method: row.method,
          amountMinor: amt,
          reference: normalizedRef || undefined,
        });
      }
      const totalAmt = validatedRows.reduce((sum, r) => sum + r.amountMinor, 0);
      if (balanceDueMinor > 0 && totalAmt > balanceDueMinor) {
        setError(
          `Entered amount (${formatMoney(totalAmt)}) exceeds the outstanding balance (${formatMoney(balanceDueMinor)}).`
        );
        return;
      }
    }

    setBusy(true);
    try {
      // Path A: Authorized Owner/Staff — record directly on the Order (never hits rider-only
      // deliveryCollections rules!) and automatically invoke atomic Order -> Sale conversion.
      if (canConvertDirectlyToSale) {
        if (delivery.orderId && validatedRows.length > 0) {
          for (const row of validatedRows) {
            const payId = getDeterministicPaymentRecordId(
              delivery.orderId,
              row.method,
              row.reference,
              row.amountMinor
            );
            const record = classifySubmittedPayment({
              id: payId,
              businessId: delivery.businessId || workspaceId,
              orderId: delivery.orderId,
              deliveryId: delivery.id,
              method: row.method,
              amountMinor: row.amountMinor,
              reference: row.reference,
              notes: completionNotes.trim() || `Recorded at delivery ${delivery.deliveryNumber}`,
              recordedBy: actor.uid,
              recordedByName: actor.name,
              source: 'delivery',
              paidDirectlyToBusiness: row.method === 'mpesa' || row.method === 'bank_transfer' || isOwnerSelf,
              isAuthorizedCashConfirmation: row.method === 'cash' && cashConfirmedInHand,
              nowMs: now,
            });
            await recordOrderPayment(delivery.orderId, record);
          }
        }

        const hasPendingVerify = validatedRows.some((r) => r.method !== 'cash' || !cashConfirmedInHand);
        const completedDelivery: Delivery = {
          ...delivery,
          status: 'completed',
          deliveryOutcome: 'completed',
          collectionOutcome,
          collectedTotalMinor: validatedRows.reduce((sum, r) => sum + r.amountMinor, 0),
          handoverConfirmedAt: delivery.handoverConfirmedAt || now,
          completedAt: delivery.completedAt || now,
          recipientConfirmationName: recipientName.trim() || delivery.customerName,
          completionNotes: completionNotes.trim(),
          ...(hasPendingVerify
            ? { paymentVerificationStatus: 'awaiting_verification' as const }
            : delivery.paymentVerificationStatus !== undefined
              ? { paymentVerificationStatus: delivery.paymentVerificationStatus }
              : {}),
          collectionPendingReconciliation: Boolean(delivery.orderId),
          updatedAt: now,
        };
        await saveDelivery(completedDelivery);

        if (delivery.orderId) {
          try {
            const rec = await reconcileDeliveryToOrderAndSale(delivery.id, {
              deliveryOverride: completedDelivery,
            });
            clearDeliveryFlowDraft(delivery.businessId || workspaceId, delivery.id);
            const recovered = rec.orderRecoveredFromLocal ? ' (recovered missing order)' : '';
            onFinished?.(
              `Delivery to ${delivery.customerName} completed${recovered}${
                hasPendingVerify ? ' · Payment awaiting verification' : ''
              }.`,
              hasPendingVerify ? 'warning' : 'info'
            );
            return;
          } catch (recErr) {
            clearDeliveryFlowDraft(delivery.businessId || workspaceId, delivery.id);
            onFinished?.(
              `Delivery to ${delivery.customerName} and payment saved, but sale conversion needs retry: ${
                recErr instanceof Error ? recErr.message : 'Unknown error'
              }`,
              'warning'
            );
            return;
          }
        }

        clearDeliveryFlowDraft(delivery.businessId || workspaceId, delivery.id);
        onFinished?.(`Delivery to ${delivery.customerName} completed.`, 'info');
        return;
      }

      // Path B: Internal or External Rider — write append-only deliveryCollections &
      // mark `payment_pending_verification` (NEVER writes /orders or /sales directly).
      const collections: DeliveryCollectionRecord[] = validatedRows.map((row) => ({
        id: row.id,
        businessId: delivery.businessId || workspaceId,
        deliveryId: delivery.id,
        orderId: delivery.orderId,
        customerId: delivery.customerId,
        method: row.method,
        amountMinor: row.amountMinor,
        reference: row.reference,
        notes: completionNotes.trim() || undefined,
        outcome: collectionOutcome,
        deliveryOutcome: 'completed',
        recordedBy: actor.uid,
        recordedByName: actor.name,
        recordedAt: now,
        verificationType: 'manual',
        verificationStatus: 'awaiting_verification',
        paidDirectlyToBusiness: row.method === 'mpesa' || row.method === 'bank_transfer',
      }));

      const res = await submitRiderDeliveryHandover({
        delivery,
        deliveryOutcome: 'completed',
        collectionOutcome,
        collections,
        recipientConfirmationName: recipientName.trim() || delivery.customerName,
        completionNotes: completionNotes.trim(),
        handoverConfirmedAt: delivery.handoverConfirmedAt || now,
      });
      clearDeliveryFlowDraft(delivery.businessId || workspaceId, delivery.id);
      onFinished?.(
        res.synced
          ? `Delivery to ${delivery.customerName} and payment saved for business verification.`
          : `Delivery to ${delivery.customerName} saved on this device and queued to sync when online.`,
        res.synced ? 'info' : 'warning'
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not save payment details. Your entries are preserved — please retry.'
      );
    } finally {
      setBusy(false);
    }
  };

  const stepIndex = activeStep === 'arrival' ? 1 : activeStep === 'handover' ? 2 : 3;
  const stepTitle =
    activeStep === 'arrival'
      ? 'Confirm Arrival'
      : activeStep === 'handover'
        ? 'Confirm Delivery'
        : 'Record Payment';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="mandatory-delivery-title"
      className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center dp-glass-backdrop animate-dp-fade p-0 sm:p-4"
    >
      <div
        className="w-full sm:max-w-lg max-h-[94vh] flex flex-col rounded-t-[28px] sm:rounded-[28px] dp-glass-modal animate-dp-sheet overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Liquid Glass Header */}
        <div className="relative dp-glass-modal-header px-5 pt-5 pb-3.5 text-white">
          <div className="dp-refract-layer dp-refract-layer-soft" aria-hidden="true" />
          <div className="relative z-10">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[0.6875rem] font-bold uppercase tracking-wider text-[#FF9B52]">
                  Step {stepIndex} of 3 · {locked ? 'Action Required' : 'Delivery Update'}
                </p>
                <h2 id="mandatory-delivery-title" className="text-lg font-extrabold text-white mt-0.5">
                  {stepTitle}
                </h2>
                <p className="text-xs text-white/80 mt-0.5">
                  {delivery.customerName}
                </p>
              </div>
              {!locked && onDismissOptional && (
                <button
                  type="button"
                  onClick={onDismissOptional}
                  disabled={busy}
                  className="px-3 py-1.5 rounded-full text-xs font-semibold text-white bg-white/15 border border-white/25 hover:bg-white/25 transition-colors"
                >
                  Later
                </button>
              )}
            </div>
            {/* 3-step glass progress bar */}
            <div className="grid grid-cols-3 gap-1.5 mt-3">
              {[1, 2, 3].map((n) => (
                <div
                  key={n}
                  className={`h-1.5 rounded-full transition-colors ${
                    n < stepIndex ? 'bg-[#2DD4BF]' : n === stepIndex ? 'bg-[#FF7A1A]' : 'bg-white/25'
                  }`}
                />
              ))}
            </div>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {error && (
            <div className="p-3 rounded-2xl dp-badge-error text-xs flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {!isOnline && (
            <div className="p-3 rounded-2xl dp-glass-amber text-xs">
              You are offline. Confirmations will be saved safely on this device and synced when connectivity returns.
            </div>
          )}

          {/* STAGE 1: ARRIVAL CONFIRMATION (GEOFENCE-GUARDED) */}
          {activeStep === 'arrival' && (
            <div className="space-y-4">
              {arrivalGate.allowed ? (
                <>
                  <div className="p-4 rounded-2xl dp-glass-verified space-y-1.5">
                    <p className="text-sm font-bold flex items-center gap-2">
                      <MapPin className="w-4 h-4 shrink-0" />
                      Arrival detected
                    </p>
                    <p className="text-xs text-[#0A1C3F] dark:text-slate-200">
                      {delivery.destinationSnapshot?.address ||
                        delivery.destinationSnapshot?.neighbourhood ||
                        delivery.destinationSnapshot?.landmark ||
                        'Pinned delivery destination'}
                    </p>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    Ready to confirm delivery.
                  </p>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleConfirmArrival()}
                    className="w-full min-h-[48px] rounded-full bg-gradient-to-b from-[#14B8A6] to-[#0D9488] text-white text-sm font-bold border border-white/25 shadow-[0_10px_24px_-8px_rgba(13,148,136,0.45)] inline-flex items-center justify-center gap-2 disabled:opacity-60"
                  >
                    {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                    {busy ? 'Confirming Arrival...' : 'Confirm Arrival'}
                  </button>
                </>
              ) : (
                <div className="p-4 rounded-2xl dp-glass-regular space-y-1.5 text-center">
                  <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">
                    Waiting for arrival
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    {arrivalGate.reason || 'Arrival confirmation unlocks when you reach the pinned delivery destination.'}
                  </p>
                </div>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setDeliveryOutcome('customer_unavailable');
                  setForceExceptionHandover(true);
                  setError(null);
                }}
                className="w-full min-h-[42px] rounded-full dp-badge-error text-xs font-semibold inline-flex items-center justify-center gap-1.5"
              >
                <XCircle className="w-3.5 h-3.5" />
                Report Issue / Cannot Deliver
              </button>
            </div>
          )}

          {/* STAGE 2: CONFIRM DELIVERY */}
          {activeStep === 'handover' && (
            <div className="space-y-4">
              <div className="space-y-2">
                {OUTCOME_OPTIONS.map((opt) => {
                  const selected = deliveryOutcome === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => {
                        setDeliveryOutcome(opt.value);
                        setError(null);
                      }}
                      className={`w-full px-4 py-3.5 rounded-2xl text-left transition-all ${
                        selected
                          ? opt.tone === 'ok'
                            ? 'dp-glass-verified ring-2 ring-[#0F766E]/45'
                            : 'dp-badge-error ring-2 ring-red-400/45'
                          : 'dp-glass-regular hover:brightness-[1.03]'
                      }`}
                    >
                      <p
                        className={`text-sm font-bold ${
                          selected && opt.tone === 'fail' ? '' : 'text-[#0A1C3F] dark:text-slate-100'
                        }`}
                      >
                        {opt.label}
                      </p>
                    </button>
                  );
                })}
              </div>

              {deliveryOutcome === 'completed' && (
                <div>
                  <label className="block text-xs font-bold text-[#0A1C3F] dark:text-slate-100 mb-1">
                    Received by (Name) *
                  </label>
                  <input
                    type="text"
                    value={recipientName}
                    onChange={(e) => setRecipientName(e.target.value)}
                    placeholder="Who received the delivery?"
                    className="w-full min-h-[42px] px-4 rounded-full dp-glass-input text-sm"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-[#0A1C3F] dark:text-slate-100 mb-1">
                  Notes {deliveryOutcome === 'completed' ? '(optional)' : '(recommended)'}
                </label>
                <textarea
                  rows={2}
                  value={completionNotes}
                  onChange={(e) => setCompletionNotes(e.target.value)}
                  placeholder={
                    deliveryOutcome === 'completed'
                      ? 'Optional delivery confirmation note'
                      : 'Why could the delivery not be completed?'
                  }
                  className="w-full p-3 rounded-2xl dp-glass-input text-xs"
                />
              </div>

              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirmHandover()}
                className={`w-full min-h-[48px] rounded-full text-sm font-bold inline-flex items-center justify-center gap-2 disabled:opacity-60 ${
                  deliveryOutcome === 'completed'
                    ? 'dp-glass-orange-cta'
                    : 'bg-gradient-to-b from-red-500 to-red-600 text-white border border-white/25 shadow-sm'
                }`}
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                {deliveryOutcome === 'completed' ? 'Confirm Delivery & Continue' : 'Record Failed Delivery'}
              </button>
              {forceExceptionHandover && step === 'arrival' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setForceExceptionHandover(false);
                    setDeliveryOutcome('completed');
                  }}
                  className="w-full text-xs font-semibold text-slate-600 dark:text-slate-300 underline"
                >
                  Back to Arrival Confirmation
                </button>
              )}
            </div>
          )}

          {/* STAGE 3: MANDATORY PAYMENT RECORDING */}
          {activeStep === 'payment' && (
            <form id="mandatory-payment-form" onSubmit={handleSubmitPaymentAndFinish} className="space-y-4">
              {/* Financial Summary */}
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="p-2.5 rounded-2xl dp-metric-card">
                  <p className="text-[0.625rem] font-semibold uppercase text-slate-500 dark:text-slate-400">Delivery Total</p>
                  <p className="text-xs sm:text-sm font-extrabold text-[#0A1C3F] dark:text-slate-100 tabular-nums mt-0.5">
                    {formatMoney(orderTotalMinor)}
                  </p>
                </div>
                <div className="p-2.5 rounded-2xl dp-glass-verified">
                  <p className="text-[0.625rem] font-semibold uppercase">Paid Before</p>
                  <p className="text-xs sm:text-sm font-extrabold tabular-nums mt-0.5">
                    {formatMoney(previouslyPaidMinor)}
                  </p>
                </div>
                <div className="p-2.5 rounded-2xl dp-glass-amber">
                  <p className="text-[0.625rem] font-semibold uppercase">Balance Due</p>
                  <p className="text-xs sm:text-sm font-extrabold tabular-nums mt-0.5">
                    {formatMoney(balanceDueMinor)}
                  </p>
                </div>
              </div>

              {isExternalRider && (
                <div className="p-3 rounded-2xl bg-indigo-50 border border-indigo-200 text-xs text-indigo-950 space-y-1">
                  <p className="font-bold flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-indigo-600 shrink-0" />
                    Direct Business Payment Only
                  </p>
                  <p>
                    External riders must not collect or hold business cash. Ask the customer to pay directly to the business Till or Paybill below.
                  </p>
                  {mpesaInfo.lines.map((line, i) => (
                    <p key={i} className="font-semibold text-indigo-900">{line}</p>
                  ))}
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-[#0A1C3F] mb-1.5">Payment Outcome</label>
                <div className="grid grid-cols-2 gap-2">
                  {(isExternalRider
                    ? [
                        { id: 'already_paid' as const, label: 'Already Prepaid' },
                        { id: 'paid_direct_to_business' as const, label: 'Paid Direct (M-Pesa)' },
                        { id: 'awaiting_verification' as const, label: 'Awaiting Verification' },
                        { id: 'none' as const, label: 'No Payment / Pay Later' },
                      ]
                    : [
                        ...(balanceDueMinor > 0
                          ? [
                              { id: 'full' as const, label: 'Paid in Full' },
                              { id: 'partial' as const, label: 'Partial Payment' },
                            ]
                          : []),
                        { id: 'already_paid' as const, label: 'Already Prepaid' },
                        { id: 'none' as const, label: 'Unpaid / Pay Later' },
                      ]
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handleCollectionOutcomeChange(opt.id)}
                      className={`px-3 py-2.5 rounded-xl text-xs font-bold transition-all ${
                        collectionOutcome === opt.id
                          ? 'dp-glass-verified ring-2 ring-[#0F766E]/45'
                          : 'dp-glass-regular text-[#0A1C3F] dark:text-slate-100'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {(collectionOutcome === 'full' ||
                collectionOutcome === 'partial' ||
                collectionOutcome === 'paid_direct_to_business') && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-[#0A1C3F] flex items-center gap-1.5">
                      {isExternalRider ? <Wallet className="w-3.5 h-3.5" /> : <Banknote className="w-3.5 h-3.5" />}
                      Payment Details
                    </span>
                    <button
                      type="button"
                      onClick={addPaymentRow}
                      className="text-xs font-bold text-[#0F766E] inline-flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Split Payment
                    </button>
                  </div>

                  {collectionOutcome === 'paid_direct_to_business' && paymentRows.length === 0 && (
                    <p className="text-[0.6875rem] text-slate-600">
                      Tap <strong>Split Payment</strong> to log the customer&apos;s M-Pesa confirmation code, or leave blank if awaiting business verification.
                    </p>
                  )}

                  {paymentRows.map((row) => (
                    <div key={row.id} className="p-3 rounded-2xl dp-glass-regular space-y-2">
                      <div className="grid grid-cols-2 gap-2">
                        <select
                          aria-label="Payment method"
                          value={row.method}
                          onChange={(e) => updatePaymentRow(row.id, { method: e.target.value as CollectionMethod })}
                          className="min-h-[38px] px-3 rounded-full dp-glass-input text-xs font-semibold"
                        >
                          {!isExternalRider && <option value="cash">Cash</option>}
                          <option value="mpesa">M-Pesa</option>
                          <option value="bank_transfer">Bank Transfer</option>
                          {!isExternalRider && <option value="other">Other</option>}
                        </select>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={row.amountText}
                            onChange={(e) => updatePaymentRow(row.id, { amountText: e.target.value })}
                            placeholder="Amount (KES)"
                            className="flex-1 min-w-0 min-h-[38px] px-3 rounded-full dp-glass-input text-xs tabular-nums"
                          />
                          {paymentRows.length > 1 && (
                            <button
                              type="button"
                              onClick={() => removePaymentRow(row.id)}
                              aria-label="Remove payment entry"
                              className="p-2 text-red-600 hover:bg-red-50 rounded-lg"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                      {(row.method === 'mpesa' || row.method === 'bank_transfer') && (
                        <input
                          type="text"
                          value={row.reference}
                          onChange={(e) => updatePaymentRow(row.id, { reference: e.target.value.toUpperCase() })}
                          placeholder="Transaction reference code *"
                          className="w-full min-h-[38px] px-3.5 rounded-full dp-glass-input text-xs font-mono"
                        />
                      )}
                      <div className="flex items-center justify-between text-[0.6875rem] text-slate-600">
                        <span>
                          Status:{' '}
                          <strong className={row.method === 'mpesa' || row.method === 'bank_transfer' ? 'text-amber-700' : 'text-slate-700'}>
                            {row.method === 'mpesa' || row.method === 'bank_transfer'
                              ? 'Awaiting verification'
                              : 'Recorded (Cash)'}
                          </strong>
                        </span>
                      </div>
                    </div>
                  ))}

                  {parsedPaymentMinorTotal > 0 && (
                    <p
                      className={`text-xs font-semibold text-right tabular-nums ${
                        balanceDueMinor > 0 && parsedPaymentMinorTotal > balanceDueMinor
                          ? 'text-red-700'
                          : 'text-[#0A1C3F]'
                      }`}
                    >
                      Entered: {formatMoney(parsedPaymentMinorTotal)}
                      {balanceDueMinor > 0 && parsedPaymentMinorTotal > balanceDueMinor
                        ? ` · Exceeds balance by ${formatMoney(parsedPaymentMinorTotal - balanceDueMinor)}`
                        : balanceDueMinor >= parsedPaymentMinorTotal
                          ? ` · Remaining balance: ${formatMoney(balanceDueMinor - parsedPaymentMinorTotal)}`
                          : ''}
                    </p>
                  )}

                  {canConvertDirectlyToSale && paymentRows.some((r) => r.method === 'cash') && (
                    <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={cashConfirmedInHand}
                        onChange={(e) => setCashConfirmedInHand(e.target.checked)}
                        className="mt-0.5 rounded"
                      />
                      <span>I confirm this cash has been physically received by the business.</span>
                    </label>
                  )}
                </div>
              )}

              <p className="text-[0.6875rem] text-slate-600 dark:text-slate-300 dp-glass-regular rounded-xl p-2.5">
                {canConvertDirectlyToSale
                  ? 'Saving will automatically convert the fulfilled order to a sale while keeping any M-Pesa/bank reference marked awaiting verification.'
                  : 'Payment recording and verification stay separate. Your submission goes straight to the business for verification and sale reconciliation.'}
              </p>

              <button
                type="submit"
                disabled={busy}
                className="w-full min-h-[48px] rounded-full bg-gradient-to-b from-[#14B8A6] to-[#0D9488] text-white text-sm font-bold border border-white/25 shadow-[0_10px_24px_-8px_rgba(13,148,136,0.45)] inline-flex items-center justify-center gap-2 disabled:opacity-60"
              >
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                {busy
                  ? 'Saving & Completing...'
                  : canConvertDirectlyToSale
                    ? 'Save Payment & Complete Sale'
                    : 'Save Payment & Finish Delivery'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
