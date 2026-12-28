import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  Clock,
  Crosshair,
  MapPin,
  MessageCircle,
  Phone,
  Plus,
  Radio,
  Trash2,
  Truck,
} from 'lucide-react';
import { MapView, type MapMarkerItem } from '../../components/MapView';
import { ModalSheet } from '../../components/ModalSheet';
import { useApp } from '../../core/AppContext';
import {
  acceptDispatchAtomic,
  declineDispatchAtomic,
  saveDeliveryGpsArrival,
  updateRiderDeliveryProgress,
} from '../../core/cloudService';
import {
  calculateHaversineMeters,
  createArrivalTrackerState,
  DEFAULT_ARRIVAL_CONFIG,
  evaluateArrivalFix,
  isValidCoordinatePair,
  watchRiderPosition,
  type ArrivalTrackerState,
  type GpsArrivalState,
} from '../../core/gps';
import { formatMoney, parseMoneyToMinor } from '../../core/money';
import { generateDeliveryCollectionId } from '../../core/orderConversion';
import { showLocalArrivalNotification } from '../../core/notifications';
import {
  buildTelHref,
  buildWhatsAppHref,
  openGoogleMapsNavigation,
} from '../../core/phone';
import type {
  Delivery,
  DeliveryCollectionOutcome,
  DeliveryCollectionRecord,
  DeliveryDispatch,
  DeliveryOutcome,
  PaymentMethod,
  RiderAvailabilityState,
} from '../../core/types';

type CollectionMethod = Exclude<PaymentMethod, 'credit'>;

interface PaymentDraftRow {
  id: string;
  method: CollectionMethod;
  amountText: string;
  reference: string;
}

const ARRIVAL_BADGE_META: Record<GpsArrivalState, { label: string; className: string }> = {
  en_route: {
    label: 'En Route',
    className: 'bg-slate-100 text-[#0A1C3F] border-slate-200',
  },
  approaching: {
    label: 'Approaching',
    className: 'bg-orange-50 text-[#C2410C] border-orange-200',
  },
  near_destination: {
    label: 'Near Destination',
    className: 'bg-amber-50 text-amber-800 border-amber-300',
  },
  gps_weak: {
    label: 'GPS Weak',
    className: 'bg-amber-50 text-amber-900 border-amber-300',
  },
  permission_denied: {
    label: 'Location Permission Denied',
    className: 'bg-red-50 text-red-700 border-red-200',
  },
  gps_unavailable: {
    label: 'GPS Unavailable',
    className: 'bg-red-50 text-red-700 border-red-200',
  },
  arrival_detected: {
    label: 'Arrival Detected',
    className: 'bg-teal-50 text-[#0F766E] border-teal-300',
  },
  completed: {
    label: 'Completed',
    className: 'bg-teal-50 text-[#0F766E] border-teal-200',
  },
};

function formatDistanceLabel(meters: number | null): string {
  if (meters === null || !Number.isFinite(meters)) return 'Waiting for GPS...';
  if (meters < 1000) return `${Math.round(meters)} m away`;
  return `${(meters / 1000).toFixed(2)} km away`;
}

/**
 * Extracted Rider workspace module.
 * Riders only see availability, pending broadcast requests, assigned deliveries,
 * live foreground GPS arrival tracking, handover confirmation, and append-only
 * delivery collection submissions — zero unrestricted Sales, Order, or admin controls.
 */
export interface RiderDeliveriesViewProps {
  initialDeliveryId?: string | null;
  openArrivalForDeliveryId?: string | null;
  onClearNotificationTarget?: () => void;
}

export const RiderDeliveriesView: React.FC<RiderDeliveriesViewProps> = ({
  initialDeliveryId,
  openArrivalForDeliveryId,
  onClearNotificationTarget,
}) => {
  const {
    user,
    activeBusiness,
    deliveries,
    openDispatches,
    riderAvailabilities,
    settings,
    isOnline,
    setMyRiderAvailability,
    submitRiderDeliveryHandover,
    saveDelivery,
  } = useApp();

  const [tick, setTick] = useState(Date.now());
  const [feedback, setFeedback] = useState<{ text: string; tone: 'info' | 'warning' } | null>(null);
  const [actingId, setActingId] = useState<string | null>(null);
  const [startingDeliveryId, setStartingDeliveryId] = useState<string | null>(null);
  const [focusedDeliveryId, setFocusedDeliveryId] = useState<string | null>(initialDeliveryId || null);

  useEffect(() => {
    const targetId = openArrivalForDeliveryId || initialDeliveryId;
    if (!targetId) return;
    const match = deliveries.find((d) => d.id === targetId && d.assignedToUid === user?.uid);
    if (!match) return;
    setFocusedDeliveryId(match.id);
    if (openArrivalForDeliveryId && match.status === 'in_progress') {
      openHandoverModal(match, Boolean(match.gpsArrivalAt));
    }
    onClearNotificationTarget?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialDeliveryId, openArrivalForDeliveryId, deliveries.length, user?.uid]);

  // Foreground GPS tracking state for the active in_progress delivery
  const [trackerState, setTrackerState] = useState<ArrivalTrackerState | null>(null);
  const [gpsErrorMessage, setGpsErrorMessage] = useState<string | null>(null);
  const trackerRef = useRef<ArrivalTrackerState | null>(null);
  const arrivalPromptedIdsRef = useRef<Set<string>>(new Set());

  // Handover & Payment Capture Modal State
  const [handoverDelivery, setHandoverDelivery] = useState<Delivery | null>(null);
  const [handoverStep, setHandoverStep] = useState<'confirm' | 'payment'>('confirm');
  const [handoverConfirmedAt, setHandoverConfirmedAt] = useState<number | null>(null);
  const [deliveryOutcome, setDeliveryOutcome] = useState<DeliveryOutcome>('completed');
  const [collectionOutcome, setCollectionOutcome] = useState<DeliveryCollectionOutcome>('full');
  const [paymentRows, setPaymentRows] = useState<PaymentDraftRow[]>([]);
  const [recipientName, setRecipientName] = useState('');
  const [completionNotes, setCompletionNotes] = useState('');
  const [handoverError, setHandoverError] = useState<string | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const myAvailability = riderAvailabilities.find((a) => a.uid === user?.uid);
  const currentState: RiderAvailabilityState = myAvailability?.state || 'unavailable';

  const pendingForMe = openDispatches.filter(
    (d) =>
      user &&
      d.status === 'open' &&
      d.expiresAt > tick &&
      d.recipientUids.includes(user.uid) &&
      !d.declinedUids.includes(user.uid)
  );

  // Active in-progress deliveries assigned to this rider
  const activeInProgressDeliveries = useMemo(
    () =>
      deliveries.filter(
        (d) =>
          d.status === 'in_progress' &&
          user &&
          d.assignedToUid === user.uid &&
          isValidCoordinatePair(d.destinationSnapshot?.latitude, d.destinationSnapshot?.longitude)
      ),
    [deliveries, user]
  );

  const trackedDelivery = useMemo(() => {
    if (focusedDeliveryId) {
      const match = activeInProgressDeliveries.find((d) => d.id === focusedDeliveryId);
      if (match) return match;
    }
    return activeInProgressDeliveries[0] || null;
  }, [activeInProgressDeliveries, focusedDeliveryId]);

  const openHandoverModal = (d: Delivery, triggeredByGps = false) => {
    const dueMinor = Math.max(0, d.amountToCollectMinor || 0);
    setHandoverDelivery(d);
    setHandoverStep('confirm');
    setHandoverConfirmedAt(null);
    setDeliveryOutcome('completed');
    setHandoverError(null);
    setRecipientName(d.customerName || '');
    setCompletionNotes(
      triggeredByGps ? 'Arrival detected near pinned destination.' : ''
    );

    if (dueMinor <= 0) {
      setCollectionOutcome('already_paid');
      setPaymentRows([]);
    } else {
      setCollectionOutcome('full');
      setPaymentRows([
        {
          id: generateDeliveryCollectionId(d.id),
          method: 'cash',
          amountText: (dueMinor / 100).toFixed(2),
          reference: '',
        },
      ]);
    }
  };

  // Continuous foreground GPS watcher tied strictly to the active in_progress delivery.
  // Automatically cleaned up on delivery switch, completion, cancellation, or unmount.
  useEffect(() => {
    if (!trackedDelivery || !trackedDelivery.destinationSnapshot || !user) {
      trackerRef.current = null;
      setTrackerState(null);
      setGpsErrorMessage(null);
      return;
    }

    const dest = trackedDelivery.destinationSnapshot;
    const initial = createArrivalTrackerState({
      deliveryId: trackedDelivery.id,
      destination: { latitude: dest.latitude, longitude: dest.longitude },
      alreadyArrivedAt: trackedDelivery.gpsArrivalAt,
      deliveryStatus: trackedDelivery.status,
    });
    trackerRef.current = initial;
    setTrackerState(initial);
    setGpsErrorMessage(null);

    const deliveryId = trackedDelivery.id;
    const radiusMeters = trackedDelivery.arrivalRadiusMeters || DEFAULT_ARRIVAL_CONFIG.arrivalRadiusMeters;

    const handle = watchRiderPosition({
      onFix: (fix) => {
        const current = trackerRef.current;
        if (!current || current.deliveryId !== deliveryId) return;
        setGpsErrorMessage(null);

        const result = evaluateArrivalFix({
          state: current,
          deliveryId,
          deliveryStatus: trackedDelivery.status,
          fix,
          config: { arrivalRadiusMeters: radiusMeters },
        });
        trackerRef.current = result.nextState;
        setTrackerState(result.nextState);

        if (result.didTriggerArrivalNow && !arrivalPromptedIdsRef.current.has(deliveryId)) {
          arrivalPromptedIdsRef.current.add(deliveryId);
          // Save arrival metadata idempotently — NEVER auto-complete the delivery!
          void saveDeliveryGpsArrival(trackedDelivery, {
            arrivedAt: result.nextState.arrivalTriggeredAt || Date.now(),
            latitude: fix.latitude,
            longitude: fix.longitude,
            accuracyMeters: fix.accuracyMeters,
            distanceMeters: result.nextState.arrivalDistanceMeters ?? 0,
            radiusMeters,
          }).then((updated) => {
            if (!isOnline) {
              void saveDelivery(updated);
            }
          });
          showLocalArrivalNotification({
            businessId: trackedDelivery.businessId,
            deliveryId: trackedDelivery.id,
            deliveryNumber: trackedDelivery.deliveryNumber,
            distanceMeters: result.nextState.arrivalDistanceMeters ?? 0,
            prefs: settings?.notificationPreferences,
          });
          setFeedback({
            text: `Arrival detected near ${trackedDelivery.customerName} (${formatDistanceLabel(result.nextState.arrivalDistanceMeters)}). Confirm arrival and handover before recording payment.`,
            tone: 'info',
          });
          openHandoverModal(trackedDelivery, true);
        }
      },
      onError: (err) => {
        setGpsErrorMessage(err.message);
        const current = trackerRef.current;
        if (!current || current.deliveryId !== deliveryId || current.arrivalTriggered) return;
        const nextStatus: GpsArrivalState =
          err.kind === 'permission_denied'
            ? 'permission_denied'
            : err.kind === 'position_unavailable' || err.kind === 'unsupported'
              ? 'gps_unavailable'
              : 'gps_weak';
        const next = { ...current, status: nextStatus };
        trackerRef.current = next;
        setTrackerState(next);
      },
    });

    return () => {
      handle.stop();
    };
    // Re-subscribe only when the active delivery ID or its coordinates change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    trackedDelivery?.id,
    trackedDelivery?.status,
    trackedDelivery?.destinationSnapshot?.latitude,
    trackedDelivery?.destinationSnapshot?.longitude,
    user?.uid,
  ]);

  const handleAccept = async (dsp: DeliveryDispatch) => {
    if (!user || !activeBusiness) return;
    setActingId(dsp.id);
    setFeedback(null);
    try {
      const res = await acceptDispatchAtomic(activeBusiness.id, dsp.id, {
        uid: user.uid,
        name: user.displayName || user.email || 'Rider',
      });
      if (res.outcome === 'won') {
        setFeedback({ text: `Accepted ${res.deliveryNumber}. Your status is now Busy.`, tone: 'info' });
      } else if (res.outcome === 'already_won') {
        setFeedback({ text: `You already accepted ${res.deliveryNumber}.`, tone: 'info' });
      } else if (res.outcome === 'already_assigned') {
        setFeedback({ text: `Already assigned to ${res.winnerName}.`, tone: 'warning' });
      } else if (res.outcome === 'expired') {
        setFeedback({ text: 'This delivery request expired.', tone: 'warning' });
      } else {
        setFeedback({ text: res.reason, tone: 'warning' });
      }
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : 'Unable to accept request.', tone: 'warning' });
    } finally {
      setActingId(null);
    }
  };

  const handleDecline = async (dsp: DeliveryDispatch) => {
    if (!user || !activeBusiness) return;
    setActingId(dsp.id);
    try {
      await declineDispatchAtomic(activeBusiness.id, dsp.id, {
        uid: user.uid,
        name: user.displayName || user.email || 'Rider',
      });
      setFeedback({ text: `Declined ${dsp.deliveryNumber}. Your availability stays unchanged.`, tone: 'info' });
    } finally {
      setActingId(null);
    }
  };

  const handleStart = async (d: Delivery) => {
    if (!user || startingDeliveryId || actingId) return;
    // Security & assignment check
    if (d.assignedToUid !== user.uid) {
      setFeedback({ text: 'You can only start deliveries assigned to you.', tone: 'warning' });
      return;
    }
    if (d.status === 'completed' || d.status === 'cancelled') {
      setFeedback({ text: `${d.deliveryNumber} is already ${d.status}.`, tone: 'warning' });
      return;
    }
    const dest = d.destinationSnapshot;
    const hasValidCoords = isValidCoordinatePair(dest?.latitude, dest?.longitude);

    if (d.status === 'in_progress') {
      // Already in progress — focus tracker & relaunch maps without duplicate start events
      setFocusedDeliveryId(d.id);
      if (hasValidCoords) {
        const nav = openGoogleMapsNavigation(dest!.latitude, dest!.longitude, settings?.navigationApp || 'google_maps');
        if (!nav.launched && nav.error) {
          setFeedback({ text: nav.error, tone: 'warning' });
        }
      } else {
        setFeedback({
          text: 'Delivery is already in progress, but destination coordinates are missing.',
          tone: 'warning',
        });
      }
      return;
    }

    if (!isOnline) {
      setFeedback({
        text: 'You are offline. Starting a delivery requires an internet connection to confirm status with the business.',
        tone: 'warning',
      });
      return;
    }

    setStartingDeliveryId(d.id);
    setActingId(d.id);
    setFeedback(null);
    try {
      await updateRiderDeliveryProgress(d, 'in_progress', {
        uid: user.uid,
        name: user.displayName || user.email || 'Rider',
      });
      setFocusedDeliveryId(d.id);

      if (!hasValidCoords) {
        setFeedback({
          text: `${d.deliveryNumber} started, but pinned destination coordinates are missing or invalid. Contact the business or use manual navigation.`,
          tone: 'warning',
        });
        return;
      }

      const navResult = openGoogleMapsNavigation(
        dest!.latitude,
        dest!.longitude,
        settings?.navigationApp || 'google_maps'
      );
      if (navResult.launched) {
        setFeedback({
          text: `${d.deliveryNumber} started. Return to DeliverPin near the destination to confirm handover and record payment.`,
          tone: 'info',
        });
      } else {
        setFeedback({
          text: `${d.deliveryNumber} started. ${navResult.error || 'Open Google Maps manually if directions did not launch.'}`,
          tone: 'warning',
        });
      }
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : 'Unable to start delivery.', tone: 'warning' });
    } finally {
      setStartingDeliveryId(null);
      setActingId(null);
    }
  };

  const addPaymentRow = () => {
    if (!handoverDelivery) return;
    setPaymentRows((prev) => [
      ...prev,
      {
        id: generateDeliveryCollectionId(handoverDelivery.id),
        method: prev.some((r) => r.method === 'cash') ? 'mpesa' : 'cash',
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

  const handleCollectionOutcomeChange = (next: DeliveryCollectionOutcome) => {
    setCollectionOutcome(next);
    if (!handoverDelivery) return;
    const dueMinor = Math.max(0, handoverDelivery.amountToCollectMinor || 0);
    if (
      next === 'none' ||
      next === 'refused' ||
      next === 'already_paid' ||
      next === 'paid_direct_to_business' ||
      next === 'awaiting_verification'
    ) {
      setPaymentRows([]);
    } else if (next === 'full') {
      setPaymentRows([
        {
          id: paymentRows[0]?.id || generateDeliveryCollectionId(handoverDelivery.id),
          method: paymentRows[0]?.method || 'cash',
          amountText: (dueMinor / 100).toFixed(2),
          reference: paymentRows[0]?.reference || '',
        },
      ]);
    } else if (next === 'partial' && paymentRows.length === 0) {
      setPaymentRows([
        {
          id: generateDeliveryCollectionId(handoverDelivery.id),
          method: 'cash',
          amountText: '',
          reference: '',
        },
      ]);
    }
  };

  const handleHandoverConfirmNext = () => {
    if (!handoverDelivery) return;
    setHandoverError(null);
    if (deliveryOutcome === 'completed' && !recipientName.trim()) {
      setHandoverError('Enter the recipient name to confirm handover.');
      return;
    }
    setHandoverConfirmedAt(Date.now());
    if (deliveryOutcome !== 'completed') {
      setCollectionOutcome(deliveryOutcome === 'customer_refused_payment' ? 'refused' : 'none');
      setPaymentRows([]);
    }
    setHandoverStep('payment');
  };

  const parsedPaymentMinorTotal = useMemo(() => {
    return paymentRows.reduce((sum, r) => {
      const m = parseMoneyToMinor(r.amountText);
      return sum + (m && m > 0 ? m : 0);
    }, 0);
  }, [paymentRows]);

  const handleFinalHandoverSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!handoverDelivery || !user || !activeBusiness || actingId) return;
    setHandoverError(null);

    if (handoverDelivery.assignedToUid !== user.uid) {
      setHandoverError('You can only record handover for deliveries assigned to you.');
      return;
    }

    const dueMinor = Math.max(0, handoverDelivery.amountToCollectMinor || 0);
    const now = Date.now();
    const collections: DeliveryCollectionRecord[] = [];

    if (deliveryOutcome === 'completed' && (collectionOutcome === 'full' || collectionOutcome === 'partial')) {
      if (paymentRows.length === 0) {
        setHandoverError('Add at least one payment method received, or select No payment collected.');
        return;
      }
      for (const row of paymentRows) {
        const amt = parseMoneyToMinor(row.amountText);
        if (amt === null || amt <= 0) {
          setHandoverError('Every payment line must have an amount greater than 0.');
          return;
        }
        if (row.method === 'mpesa' && !row.reference.trim()) {
          setHandoverError('Enter the M-Pesa confirmation code for every M-Pesa payment.');
          return;
        }
        collections.push({
          id: row.id,
          businessId: activeBusiness.id,
          deliveryId: handoverDelivery.id,
          orderId: handoverDelivery.orderId,
          customerId: handoverDelivery.customerId,
          method: row.method,
          amountMinor: amt,
          reference: row.reference.trim().toUpperCase() || undefined,
          notes: completionNotes.trim() || undefined,
          outcome: collectionOutcome,
          deliveryOutcome,
          recordedBy: user.uid,
          recordedByName: user.displayName || user.email || 'Rider',
          recordedAt: now,
          verificationType: 'manual',
          verificationStatus: 'awaiting_verification',
          paidDirectlyToBusiness: row.method === 'mpesa' || row.method === 'bank_transfer',
        });
      }
      const totalCollected = collections.reduce((sum, c) => sum + c.amountMinor, 0);
      if (dueMinor > 0 && totalCollected > dueMinor) {
        setHandoverError(
          `Collected total (${formatMoney(totalCollected)}) exceeds balance due (${formatMoney(dueMinor)}). Record only the actual payment applied.`
        );
        return;
      }
    }

    setActingId(handoverDelivery.id);
    try {
      const res = await submitRiderDeliveryHandover({
        delivery: handoverDelivery,
        deliveryOutcome,
        collectionOutcome:
          deliveryOutcome === 'completed'
            ? collectionOutcome
            : deliveryOutcome === 'customer_refused_payment'
              ? 'refused'
              : 'none',
        collections,
        recipientConfirmationName: recipientName.trim(),
        completionNotes: completionNotes.trim(),
        handoverConfirmedAt: handoverConfirmedAt || now,
      });

      const msg = res.synced
        ? deliveryOutcome === 'completed'
          ? `${handoverDelivery.deliveryNumber} completed${collections.length > 0 ? ` · ${formatMoney(parsedPaymentMinorTotal)} submitted for business reconciliation` : ''}.`
          : `${handoverDelivery.deliveryNumber} recorded as ${deliveryOutcome.replace(/_/g, ' ')}.`
        : `${handoverDelivery.deliveryNumber} saved on this device and queued to sync when online.`;

      setFeedback({ text: msg, tone: res.synced ? 'info' : 'warning' });
      setHandoverDelivery(null);
      setRecipientName('');
      setCompletionNotes('');
      setPaymentRows([]);
    } catch (err) {
      setHandoverError(err instanceof Error ? err.message : 'Unable to submit delivery handover.');
    } finally {
      setActingId(null);
    }
  };

  // Prepare live MapView markers & geofence circle for the tracked delivery
  const activeMarkers: MapMarkerItem[] = useMemo(() => {
    if (!trackedDelivery?.destinationSnapshot) return [];
    const dest = trackedDelivery.destinationSnapshot;
    if (!isValidCoordinatePair(dest.latitude, dest.longitude)) return [];
    return [
      {
        id: trackedDelivery.id,
        latitude: dest.latitude,
        longitude: dest.longitude,
        title: trackedDelivery.customerName,
        subtitle: dest.landmark || dest.neighbourhood || dest.address || trackedDelivery.deliveryNumber,
        variant: trackerState?.status === 'arrival_detected' ? 'verified' : 'customer',
      },
    ];
  }, [trackedDelivery, trackerState?.status]);

  const activeRadius = trackedDelivery?.arrivalRadiusMeters || DEFAULT_ARRIVAL_CONFIG.arrivalRadiusMeters;
  const liveDistance =
    trackerState?.lastDistanceMeters ??
    (trackedDelivery?.destinationSnapshot && trackerState?.lastValidFix
      ? calculateHaversineMeters(
          trackerState.lastValidFix.latitude,
          trackerState.lastValidFix.longitude,
          trackedDelivery.destinationSnapshot.latitude,
          trackedDelivery.destinationSnapshot.longitude
        )
      : null);

  return (
    <div className="flex flex-col min-h-full dp-atmosphere">
      <div className="px-4 pt-4 sm:px-8 max-w-4xl w-full mx-auto">
        <div className="relative rounded-[28px] dp-glass-navy text-white p-5 sm:p-6 space-y-4 overflow-hidden">
          <div className="dp-refract-layer-soft" aria-hidden="true" />
          <div className="relative z-10 space-y-4">
            <div>
              <p className="text-[0.6875rem] font-semibold uppercase tracking-widest text-[#FF8A33]">
                {activeBusiness?.name || 'DeliverPin Rider'}
              </p>
              <h1 className="text-2xl font-bold mt-0.5 tracking-tight">Rider Workspace</h1>
            </div>

            {/* Manual Availability Control (reconnecting never auto-sets Available) */}
            <div className="space-y-2">
              <p className="text-xs text-slate-200/90">
                Current availability:{' '}
                <span className="font-bold text-white capitalize">{currentState}</span>
              </p>
              <div className="grid grid-cols-3 gap-2 max-w-md">
                {(['available', 'busy', 'unavailable'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    disabled={!isOnline || (Boolean(myAvailability?.activeDeliveryId) && st === 'available')}
                    onClick={() => void setMyRiderAvailability(st)}
                    className={`min-h-[42px] px-3 rounded-full text-xs font-bold capitalize transition-all disabled:opacity-40 ${
                      currentState === st
                        ? 'dp-glass-orange-cta text-[#0A1C3F]'
                        : 'bg-white/12 text-white border border-white/25 hover:bg-white/20 backdrop-blur-md'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="flex-1 px-4 py-5 sm:px-8 max-w-4xl w-full mx-auto space-y-6">
        {!isOnline && (
          <div className="p-3.5 rounded-[20px] dp-glass-amber text-xs font-medium text-amber-900">
            You are offline. Accepting broadcasts and starting deliveries require connectivity; completed handovers and payment collections will be saved on this device and queued to sync.
          </div>
        )}
        {feedback && (
          <div
            className={`p-3.5 rounded-[20px] text-xs font-medium flex items-center justify-between gap-2 ${
              feedback.tone === 'warning'
                ? 'dp-glass-amber text-amber-900'
                : 'dp-glass-verified text-[#0F766E]'
            }`}
          >
            <span>{feedback.text}</span>
            <button type="button" onClick={() => setFeedback(null)} className="font-semibold underline shrink-0">
              Dismiss
            </button>
          </div>
        )}

        {/* Live Foreground GPS Arrival Monitor for active delivery */}
        {trackedDelivery && trackedDelivery.destinationSnapshot && (
          <section className="rounded-[26px] dp-glass-prominent p-4 space-y-3 border border-[#0A1C3F]/10">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[0.6875rem] font-bold uppercase tracking-wider text-[#FF6B00] flex items-center gap-1.5">
                  <Crosshair className="w-3.5 h-3.5" />
                  Live Delivery Arrival Monitor
                </p>
                <p className="text-sm font-bold text-[#0A1C3F] mt-0.5 truncate">
                  {trackedDelivery.customerName} · {trackedDelivery.deliveryNumber}
                </p>
              </div>
              {trackerState && (
                <span
                  className={`px-2.5 py-1 rounded-full text-[0.6875rem] font-bold border ${
                    ARRIVAL_BADGE_META[trackerState.status].className
                  }`}
                >
                  {ARRIVAL_BADGE_META[trackerState.status].label}
                </span>
              )}
            </div>

            <MapView
              markers={activeMarkers}
              devicePosition={
                trackerState?.lastValidFix
                  ? {
                      latitude: trackerState.lastValidFix.latitude,
                      longitude: trackerState.lastValidFix.longitude,
                    }
                  : null
              }
              deviceAccuracyMeters={trackerState?.lastAccuracyMeters ?? null}
              geofenceCircle={{
                latitude: trackedDelivery.destinationSnapshot.latitude,
                longitude: trackedDelivery.destinationSnapshot.longitude,
                radiusMeters: activeRadius,
                variant:
                  trackerState?.status === 'arrival_detected'
                    ? 'arrived'
                    : trackerState?.status === 'near_destination' || trackerState?.status === 'approaching'
                      ? 'approaching'
                      : trackerState?.status === 'gps_weak'
                        ? 'weak'
                        : 'default',
              }}
              heightClass="h-56"
            />

            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-2xl bg-white/75 border border-white/90 px-2 py-2">
                <p className="text-[0.625rem] font-semibold text-slate-500 uppercase">Distance</p>
                <p className="text-xs font-bold text-[#0A1C3F] tabular-nums mt-0.5">
                  {formatDistanceLabel(liveDistance)}
                </p>
              </div>
              <div className="rounded-2xl bg-white/75 border border-white/90 px-2 py-2">
                <p className="text-[0.625rem] font-semibold text-slate-500 uppercase">GPS Accuracy</p>
                <p className="text-xs font-bold text-[#0A1C3F] tabular-nums mt-0.5">
                  {trackerState?.lastAccuracyMeters ? `±${trackerState.lastAccuracyMeters} m` : 'Pending'}
                </p>
              </div>
              <div className="rounded-2xl bg-white/75 border border-white/90 px-2 py-2">
                <p className="text-[0.625rem] font-semibold text-slate-500 uppercase">Arrival Zone</p>
                <p className="text-xs font-bold text-[#0A1C3F] tabular-nums mt-0.5">
                  {activeRadius} m radius
                </p>
              </div>
            </div>

            {gpsErrorMessage && (
              <div className="flex items-start gap-2 rounded-2xl bg-amber-50 border border-amber-200 px-3 py-2 text-[0.6875rem] text-amber-900">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                <span>{gpsErrorMessage}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => openHandoverModal(trackedDelivery, trackerState?.status === 'arrival_detected')}
                className="flex-1 min-w-[180px] min-h-[42px] rounded-full bg-gradient-to-b from-[#14B8A6] to-[#0D9488] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shadow-sm"
              >
                <CheckCircle2 className="w-4 h-4" />
                {trackerState?.status === 'arrival_detected'
                  ? 'Confirm Arrival & Handover'
                  : 'Confirm Arrival / Handover'}
              </button>
            </div>
            <p className="text-[0.625rem] text-slate-500">
              GPS arrival detection runs only while DeliverPin is open in the foreground and never completes a delivery automatically.
            </p>
          </section>
        )}

        {/* Pending Simultaneous Broadcast Requests */}
        {pendingForMe.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-sm font-bold text-[#0A1C3F] flex items-center gap-2 px-1">
              <Radio className="w-4 h-4 text-[#FF6B00]" />
              Pending Delivery Requests ({pendingForMe.length})
            </h2>
            {pendingForMe.map((dsp) => {
              const remainingSec = Math.max(0, Math.ceil((dsp.expiresAt - tick) / 1000));
              return (
                <div
                  key={dsp.id}
                  className="rounded-[24px] dp-glass-prominent border border-[#FF6B00]/50 p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-bold text-[#0A1C3F]">{dsp.customerName}</p>
                      <p className="text-xs text-slate-600 mt-0.5">
                        {dsp.deliveryNumber} · {dsp.destinationLabel}
                      </p>
                      {dsp.instructions && (
                        <p className="text-xs text-slate-700 mt-1">{dsp.instructions}</p>
                      )}
                    </div>
                    <div className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-orange-50/90 border border-orange-200/80 text-xs font-mono font-bold text-[#0A1C3F] tabular-nums shrink-0">
                      <Clock className="w-3.5 h-3.5 text-[#FF6B00]" />
                      {remainingSec}s
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={actingId === dsp.id || !isOnline}
                      onClick={() => void handleAccept(dsp)}
                      className="min-h-[44px] rounded-full dp-glass-orange-cta text-sm font-bold disabled:opacity-50"
                    >
                      {actingId === dsp.id ? 'Confirming...' : 'Accept'}
                    </button>
                    <button
                      type="button"
                      disabled={actingId === dsp.id}
                      onClick={() => void handleDecline(dsp)}
                      className="min-h-[44px] rounded-full dp-glass-control text-slate-700 text-sm font-semibold"
                    >
                      Decline
                    </button>
                  </div>
                </div>
              );
            })}
          </section>
        )}

        {/* Assigned Deliveries */}
        <section className="space-y-3">
          <h2 className="text-sm font-bold text-[#0A1C3F] flex items-center gap-2 px-1">
            <Truck className="w-4 h-4 text-[#0A1C3F]" />
            My Deliveries ({deliveries.length})
          </h2>

          {deliveries.length === 0 ? (
            <div className="rounded-[24px] dp-glass-prominent p-8 text-center">
              <p className="text-sm font-bold text-[#0A1C3F]">No deliveries assigned</p>
              <p className="text-xs text-slate-600 mt-1">
                Set your availability to Available to receive delivery dispatch requests.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {deliveries.map((d) => {
                const dueMinor = Math.max(0, d.amountToCollectMinor || 0);
                const isTracked = trackedDelivery?.id === d.id;
                const hasCoords = isValidCoordinatePair(
                  d.destinationSnapshot?.latitude,
                  d.destinationSnapshot?.longitude
                );

                return (
                  <div
                    key={d.id}
                    className={`rounded-[24px] dp-glass-prominent p-4 space-y-3 ${
                      isTracked ? 'ring-2 ring-[#FF6B00]/45' : ''
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-[#0A1C3F]">{d.customerName}</p>
                        <p className="text-xs text-slate-600 mt-0.5">
                          {d.deliveryNumber}
                          {d.orderNumber ? ` · ${d.orderNumber}` : ''} ·{' '}
                          <span className="capitalize font-semibold text-[#0A1C3F]">
                            {d.status.replace('_', ' ')}
                          </span>
                        </p>
                        {d.destinationSnapshot ? (
                          <p className="text-xs text-slate-600 mt-1 flex items-center gap-1">
                            <MapPin className="w-3 h-3 shrink-0 text-[#FF6B00]" />
                            <span className="truncate">
                              {d.destinationSnapshot.address || d.destinationSnapshot.neighbourhood}
                              {d.destinationSnapshot.landmark ? ` · ${d.destinationSnapshot.landmark}` : ''}
                            </span>
                          </p>
                        ) : (
                          <p className="text-[0.6875rem] text-amber-700 mt-1">
                            Missing destination coordinates — contact dispatch before navigating.
                          </p>
                        )}
                        {d.instructions && (
                          <p className="text-xs text-slate-700 mt-1">Instructions: {d.instructions}</p>
                        )}
                        {d.collectionPendingReconciliation && (
                          <p className="text-[0.6875rem] text-[#0F766E] font-semibold mt-1">
                            Collection submitted — pending business reconciliation.
                          </p>
                        )}
                      </div>
                      <div className="text-right shrink-0">
                        <p className="text-[0.625rem] uppercase font-semibold text-slate-500">
                          {dueMinor > 0 ? 'Balance Due' : 'Payment'}
                        </p>
                        <p
                          className={`text-sm font-bold tabular-nums ${
                            dueMinor > 0 ? 'text-[#0A1C3F]' : 'text-[#0F766E]'
                          }`}
                        >
                          {dueMinor > 0 ? formatMoney(dueMinor) : 'Paid (KES 0)'}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200/60">
                      {!hasCoords && d.status !== 'completed' && d.status !== 'cancelled' && (
                        <span className="text-[0.6875rem] text-amber-700 font-medium">
                          No pinned coordinates
                        </span>
                      )}
                      {d.customerPhone && (
                        <>
                          <a
                            href={buildTelHref(d.customerPhone)}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F]"
                          >
                            <Phone className="w-3.5 h-3.5" />
                            Call
                          </a>
                          <a
                            href={buildWhatsAppHref(d.customerPhone)}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F]"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            WhatsApp
                          </a>
                        </>
                      )}
                      {d.status === 'assigned' && user && (
                        <>
                          <button
                            type="button"
                            disabled={!isOnline || actingId === d.id}
                            onClick={async () => {
                              setActingId(d.id);
                              try {
                                const updated = await updateRiderDeliveryProgress(
                                  d,
                                  'accepted',
                                  { uid: user.uid, name: user.displayName || user.email || 'Rider' }
                                );
                                await saveDelivery(updated);
                                setFeedback({
                                  text: `Accepted ${d.deliveryNumber}. Tap Start Delivery when ready.`,
                                  tone: 'info',
                                });
                              } catch (err) {
                                setFeedback({
                                  text: err instanceof Error ? err.message : 'Could not accept delivery.',
                                  tone: 'warning',
                                });
                              } finally {
                                setActingId(null);
                              }
                            }}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full dp-glass-orange-cta text-xs font-bold disabled:opacity-50"
                          >
                            Accept Delivery
                          </button>
                          <button
                            type="button"
                            disabled={!isOnline || actingId === d.id}
                            onClick={async () => {
                              setActingId(d.id);
                              try {
                                await saveDelivery({
                                  ...d,
                                  status: 'unassigned',
                                  assignedToUid: null,
                                  assignedToName: null,
                                  assignedToRole: null,
                                  acceptedAt: null,
                                  updatedAt: Date.now(),
                                });
                                setFeedback({
                                  text: `Declined ${d.deliveryNumber}. Owner can reassign it.`,
                                  tone: 'info',
                                });
                              } finally {
                                setActingId(null);
                              }
                            }}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full dp-glass-control text-xs font-semibold text-slate-700 disabled:opacity-50"
                          >
                            Decline
                          </button>
                        </>
                      )}
                      {d.status === 'accepted' && user && (
                        <button
                          type="button"
                          disabled={!isOnline || actingId === d.id}
                          onClick={() => void handleStart(d)}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full dp-glass-orange-cta text-xs font-bold disabled:opacity-50"
                        >
                          {startingDeliveryId === d.id || actingId === d.id ? 'Starting...' : 'Start Delivery'}
                        </button>
                      )}
                      {(d.status === 'in_progress' || d.status === 'arrived') && (
                        <>
                          {!isTracked && (
                            <button
                              type="button"
                              onClick={() => setFocusedDeliveryId(d.id)}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F]"
                            >
                              <Crosshair className="w-3.5 h-3.5" />
                              Track GPS
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={actingId === d.id}
                            onClick={() => openHandoverModal(d, d.status === 'arrived')}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-gradient-to-b from-[#14B8A6] to-[#0D9488] text-white text-xs font-bold shadow-[0_6px_16px_rgba(13,148,136,0.28)] border border-white/25 disabled:opacity-50"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Handover & Pay
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Two-step Delivery Handover Confirmation -> Payment Capture Modal */}
      <ModalSheet
        open={Boolean(handoverDelivery)}
        onClose={() => {
          if (!actingId) setHandoverDelivery(null);
        }}
        title={handoverStep === 'confirm' ? 'Confirm Delivery Handover' : 'Record Payment Collection'}
        subtitle={handoverDelivery ? `${handoverDelivery.deliveryNumber} · ${handoverDelivery.customerName}` : undefined}
        size="md"
        footer={
          handoverStep === 'confirm' ? (
            <button
              type="button"
              onClick={handleHandoverConfirmNext}
              className="w-full min-h-[46px] rounded-full dp-glass-orange-cta text-sm font-bold"
            >
              Continue to Payment
            </button>
          ) : (
            <div className="flex gap-2">
              <button
                type="button"
                disabled={Boolean(actingId)}
                onClick={() => setHandoverStep('confirm')}
                className="px-5 min-h-[46px] rounded-full dp-glass-control text-sm font-semibold text-[#0A1C3F]"
              >
                Back
              </button>
              <button
                type="submit"
                form="handover-payment-form"
                disabled={Boolean(actingId)}
                className="flex-1 min-h-[46px] rounded-full bg-gradient-to-b from-[#14B8A6] to-[#0D9488] text-white text-sm font-bold shadow-[0_6px_18px_rgba(13,148,136,0.3)] border border-white/25 disabled:opacity-50"
              >
                {actingId ? 'Submitting...' : 'Confirm & Finish Delivery'}
              </button>
            </div>
          )
        }
      >
        {handoverDelivery && handoverStep === 'confirm' && (
          <div className="space-y-4">
            <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3.5 text-xs space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-500">Customer</span>
                <span className="font-bold text-[#0A1C3F]">{handoverDelivery.customerName}</span>
              </div>
              {handoverDelivery.orderNumber && (
                <div className="flex justify-between">
                  <span className="text-slate-500">Order Ref</span>
                  <span className="font-mono font-semibold text-[#0A1C3F]">{handoverDelivery.orderNumber}</span>
                </div>
              )}
              {typeof handoverDelivery.orderTotalMinor === 'number' && handoverDelivery.orderTotalMinor > 0 && (
                <div className="flex justify-between">
                  <span className="text-slate-500">Order Total</span>
                  <span className="font-semibold tabular-nums text-[#0A1C3F]">
                    {formatMoney(handoverDelivery.orderTotalMinor)}
                  </span>
                </div>
              )}
              {typeof handoverDelivery.orderAmountPaidMinor === 'number' && handoverDelivery.orderAmountPaidMinor > 0 && (
                <div className="flex justify-between">
                  <span className="text-slate-500">Already Paid</span>
                  <span className="font-semibold tabular-nums text-[#0F766E]">
                    {formatMoney(handoverDelivery.orderAmountPaidMinor)}
                  </span>
                </div>
              )}
              <div className="flex justify-between pt-1 border-t border-slate-200 font-bold">
                <span className="text-[#0A1C3F]">Outstanding to Collect</span>
                <span className="tabular-nums text-[#0A1C3F]">
                  {formatMoney(Math.max(0, handoverDelivery.amountToCollectMinor || 0))}
                </span>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5">Delivery Outcome</label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {(
                  [
                    { id: 'completed', label: 'Delivered / Handed Over' },
                    { id: 'customer_refused_payment', label: 'Refused Payment' },
                    { id: 'customer_unavailable', label: 'Customer Unavailable' },
                    { id: 'delivery_unsuccessful', label: 'Delivery Unsuccessful' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setDeliveryOutcome(opt.id)}
                    className={`min-h-[42px] px-3.5 rounded-2xl text-xs font-semibold border transition-colors ${
                      deliveryOutcome === opt.id
                        ? 'bg-[#0A1C3F] text-white border-[#0A1C3F]'
                        : 'bg-white text-[#0A1C3F] border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">
                Received by (name){deliveryOutcome === 'completed' ? ' *' : ''}
              </label>
              <input
                type="text"
                value={recipientName}
                onChange={(e) => setRecipientName(e.target.value)}
                placeholder="Recipient full name"
                className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Handover notes</label>
              <textarea
                rows={2}
                value={completionNotes}
                onChange={(e) => setCompletionNotes(e.target.value)}
                placeholder="e.g. Handed over at main gate, verified item count"
                className="w-full p-3.5 rounded-2xl dp-glass-input text-sm"
              />
            </div>

            {handoverError && (
              <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2">
                {handoverError}
              </p>
            )}
          </div>
        )}

        {handoverDelivery && handoverStep === 'payment' && (
          <form id="handover-payment-form" onSubmit={handleFinalHandoverSubmit} className="space-y-4">
            {deliveryOutcome !== 'completed' ? (
              <div className="rounded-2xl bg-amber-50 border border-amber-200 p-3.5 text-xs text-amber-900">
                Marked as <span className="font-bold">{deliveryOutcome.replace(/_/g, ' ')}</span>. No payment will be recorded for this attempt.
              </div>
            ) : (handoverDelivery.amountToCollectMinor || 0) <= 0 ? (
              <div className="rounded-2xl bg-teal-50 border border-teal-200 p-4 text-xs text-[#0F766E] space-y-1">
                <p className="font-bold text-sm">Order Paid in Full — KES 0.00 Due</p>
                <p>No additional payment collection is required at delivery. Confirm to finish.</p>
              </div>
            ) : (
              <>
                <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3 text-xs flex items-center justify-between">
                  <span className="text-slate-600 font-medium">Outstanding Balance Due</span>
                  <span className="text-base font-bold text-[#0A1C3F] tabular-nums">
                    {formatMoney(handoverDelivery.amountToCollectMinor)}
                  </span>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-[#0A1C3F]">Payment Outcome</label>
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      handoverDelivery.riderRelation === 'external_rider'
                        ? ([
                            { id: 'already_paid', label: 'Already Paid' },
                            { id: 'paid_direct_to_business', label: 'Paid Direct to Business' },
                            { id: 'awaiting_verification', label: 'Awaiting Verification' },
                            { id: 'none', label: 'Unpaid / Issue' },
                          ] as const)
                        : ([
                            { id: 'full', label: 'Cash/Pay Collected (Full)' },
                            { id: 'partial', label: 'Partially Paid' },
                            { id: 'paid_direct_to_business', label: 'Paid Direct to Business' },
                            { id: 'awaiting_verification', label: 'Awaiting Verification' },
                            { id: 'none', label: 'Unpaid' },
                            { id: 'refused', label: 'Customer Refused' },
                          ] as const)
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handleCollectionOutcomeChange(opt.id)}
                        className={`min-h-[40px] px-3 rounded-xl text-xs font-semibold border transition-colors ${
                          collectionOutcome === opt.id
                            ? 'bg-[#FF6B00] text-[#0A1C3F] border-[#FF6B00]'
                            : 'bg-white text-[#0A1C3F] border-slate-200'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {(collectionOutcome === 'full' || collectionOutcome === 'partial') && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-bold text-[#0A1C3F] flex items-center gap-1.5">
                        <Banknote className="w-4 h-4 text-[#0F766E]" />
                        Actual Payments Received
                      </p>
                      <button
                        type="button"
                        onClick={addPaymentRow}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[#FF6B00] hover:underline"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Split Payment
                      </button>
                    </div>

                    {paymentRows.map((row) => (
                      <div key={row.id} className="rounded-2xl border border-slate-200 bg-white p-3 space-y-2">
                        <div className="flex items-center gap-2">
                          <select
                            value={row.method}
                            onChange={(e) =>
                              updatePaymentRow(row.id, { method: e.target.value as CollectionMethod })
                            }
                            className="h-10 px-3 rounded-xl border border-slate-300 text-xs font-semibold bg-white"
                          >
                            <option value="cash">Cash</option>
                            <option value="mpesa">M-Pesa</option>
                            <option value="bank_transfer">Bank Transfer</option>
                            <option value="other">Other</option>
                          </select>
                          <input
                            type="text"
                            inputMode="decimal"
                            placeholder="Amount (KES)"
                            value={row.amountText}
                            onChange={(e) => updatePaymentRow(row.id, { amountText: e.target.value })}
                            className="flex-1 h-10 px-3 rounded-xl border border-slate-300 text-sm tabular-nums"
                          />
                          {paymentRows.length > 1 && (
                            <button
                              type="button"
                              onClick={() => removePaymentRow(row.id)}
                              className="p-2 text-slate-400 hover:text-red-600"
                              aria-label="Remove payment line"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                        {row.method === 'mpesa' && (
                          <input
                            type="text"
                            placeholder="M-Pesa transaction code (required, e.g. TJK48X2M9P)"
                            value={row.reference}
                            onChange={(e) => updatePaymentRow(row.id, { reference: e.target.value })}
                            className="w-full h-9 px-3 rounded-xl border border-slate-300 text-xs font-mono uppercase"
                          />
                        )}
                        {row.method === 'bank_transfer' && (
                          <input
                            type="text"
                            placeholder="Bank reference (optional)"
                            value={row.reference}
                            onChange={(e) => updatePaymentRow(row.id, { reference: e.target.value })}
                            className="w-full h-9 px-3 rounded-xl border border-slate-300 text-xs"
                          />
                        )}
                      </div>
                    ))}

                    <div className="flex items-center justify-between text-xs px-1 font-semibold">
                      <span className="text-slate-600">Total Entered</span>
                      <span className="text-[#0A1C3F] tabular-nums">
                        {formatMoney(parsedPaymentMinorTotal)}
                      </span>
                    </div>

                    <p className="text-[0.6875rem] text-slate-500 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
                      Recorded manually by rider (not automatically verified by M-Pesa API). The business owner or authorized staff will reconcile this submission with the order and sale ledger.
                    </p>
                  </div>
                )}
              </>
            )}

            {handoverError && (
              <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2">
                {handoverError}
              </p>
            )}
          </form>
        )}
      </ModalSheet>
    </div>
  );
};
