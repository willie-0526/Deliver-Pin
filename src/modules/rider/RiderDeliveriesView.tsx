import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Crosshair,
  MapPin,
  MessageCircle,
  Phone,
  Radio,
  Truck,
} from 'lucide-react';
import { MapView, type MapMarkerItem } from '../../components/MapView';
import { useApp } from '../../core/AppContext';
import {
  acceptDispatchAtomic,
  declineAssignedDelivery,
  declineDispatchAtomic,
  saveDeliveryGpsArrival,
  updateRiderDeliveryProgress,
} from '../../core/cloudService';
import {
  canUserStartDelivery,
  DELIVERY_WORKFLOW_STAGE_LABELS,
  resolveDeliveryWorkflowStage,
} from '../../core/deliveryWorkflow';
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
import { formatMoney } from '../../core/money';
import { showLocalArrivalNotification } from '../../core/notifications';
import {
  buildTelHref,
  buildWhatsAppHref,
  openGoogleMapsNavigation,
} from '../../core/phone';
import type {
  Delivery,
  DeliveryDispatch,
  RiderAvailabilityState,
} from '../../core/types';
import { MandatoryDeliveryExecutionModal } from '../deliveries/MandatoryDeliveryExecutionModal';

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
    saveDelivery,
    persistDeliveryLocally,
  } = useApp();

  const [tick, setTick] = useState(Date.now());
  const [feedback, setFeedback] = useState<{ text: string; tone: 'info' | 'warning' } | null>(null);
  const [actingId, setActingId] = useState<string | null>(null);
  const [startingDeliveryId, setStartingDeliveryId] = useState<string | null>(null);
  const [focusedDeliveryId, setFocusedDeliveryId] = useState<string | null>(initialDeliveryId || null);
  const [manualArrivalDelivery, setManualArrivalDelivery] = useState<Delivery | null>(null);

  useEffect(() => {
    const targetId = openArrivalForDeliveryId || initialDeliveryId;
    if (!targetId) return;
    const match = deliveries.find((d) => d.id === targetId && d.assignedToUid === user?.uid);
    if (!match) return;
    setFocusedDeliveryId(match.id);
    if (openArrivalForDeliveryId && match.status === 'in_progress' && !match.gpsArrivalAt) {
      setManualArrivalDelivery(match);
    }
    onClearNotificationTarget?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialDeliveryId, openArrivalForDeliveryId, deliveries.length, user?.uid]);

  // Foreground GPS tracking state for the active in_progress delivery
  const [trackerState, setTrackerState] = useState<ArrivalTrackerState | null>(null);
  const [gpsErrorMessage, setGpsErrorMessage] = useState<string | null>(null);
  const trackerRef = useRef<ArrivalTrackerState | null>(null);
  const arrivalPromptedIdsRef = useRef<Set<string>>(new Set());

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

  // Active in-progress / arrived / handover_confirmed deliveries assigned to this rider
  const activeInProgressDeliveries = useMemo(
    () =>
      deliveries.filter(
        (d) =>
          (d.status === 'in_progress' || d.status === 'arrived' || d.status === 'handover_confirmed') &&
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
          // Save arrival metadata idempotently — NEVER auto-confirm arrival or complete delivery!
          // App.tsx automatically surfaces the locked Arrival Confirmation modal once gpsArrivalAt persists.
          void saveDeliveryGpsArrival(trackedDelivery, {
            arrivedAt: result.nextState.arrivalTriggeredAt || Date.now(),
            latitude: fix.latitude,
            longitude: fix.longitude,
            accuracyMeters: fix.accuracyMeters,
            distanceMeters: result.nextState.arrivalDistanceMeters ?? 0,
            radiusMeters,
          }).then((updated) => {
            if (isOnline) {
              void persistDeliveryLocally(updated);
            } else {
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

    const startCheck = canUserStartDelivery(d, user.uid);
    if (!startCheck.allowed) {
      setFeedback({ text: startCheck.reason || 'This delivery cannot be started yet.', tone: 'warning' });
      return;
    }

    setStartingDeliveryId(d.id);
    setActingId(d.id);
    setFeedback(null);
    try {
      const updated = await updateRiderDeliveryProgress(d, 'in_progress', {
        uid: user.uid,
        name: user.displayName || user.email || 'Rider',
      });
      await persistDeliveryLocally(updated);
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
          text: `${d.deliveryNumber} started. Return to DeliverPin near the destination to confirm arrival, handover, and payment.`,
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
                onClick={() => setManualArrivalDelivery(trackedDelivery)}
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
                          <span className="font-semibold text-[#0A1C3F]">
                            {DELIVERY_WORKFLOW_STAGE_LABELS[resolveDeliveryWorkflowStage(d)]}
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
                            Call Customer
                          </a>
                          <a
                            href={buildWhatsAppHref(d.customerPhone)}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F]"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            WhatsApp Customer
                          </a>
                        </>
                      )}
                      {d.status === 'assigned' && user && (() => {
                        const deadlineMs = typeof d.acceptanceDeadlineAt === 'number' ? d.acceptanceDeadlineAt : null;
                        const remainingSec = deadlineMs ? Math.max(0, Math.ceil((deadlineMs - tick) / 1000)) : null;
                        const isExpired = deadlineMs !== null && tick > deadlineMs;
                        return (
                        <>
                          {remainingSec !== null && !isExpired && (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-orange-50 border border-orange-200 text-[0.6875rem] font-mono font-bold text-[#0A1C3F] tabular-nums">
                              <Clock className="w-3 h-3 text-[#FF6B00]" />
                              {remainingSec}s
                            </span>
                          )}
                          {isExpired ? (
                            <span className="text-[0.6875rem] font-semibold text-red-700">
                              Deadline expired — returned for reassignment.
                            </span>
                          ) : (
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
                                await persistDeliveryLocally(updated);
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
                          )}
                          <button
                            type="button"
                            disabled={!isOnline || actingId === d.id}
                            onClick={async () => {
                              setActingId(d.id);
                              try {
                                const updated = await declineAssignedDelivery(
                                  d,
                                  { uid: user.uid, name: user.displayName || user.email || 'Rider' }
                                );
                                await persistDeliveryLocally(updated);
                                setFeedback({
                                  text: `Declined ${d.deliveryNumber}. Returned to the business for reassignment.`,
                                  tone: 'info',
                                });
                              } catch (err) {
                                setFeedback({
                                  text: err instanceof Error ? err.message : 'Could not decline delivery.',
                                  tone: 'warning',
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
                        );
                      })()}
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
                      {(d.status === 'in_progress' || d.status === 'arrived' || d.status === 'handover_confirmed') && (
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
                            onClick={() => setManualArrivalDelivery(d)}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-gradient-to-b from-[#14B8A6] to-[#0D9488] text-white text-xs font-bold shadow-[0_6px_16px_rgba(13,148,136,0.28)] border border-white/25 disabled:opacity-50"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Confirm Arrival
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

      {/* Optional pre-arrival prompt when rider manually taps Confirm Arrival before GPS triggers.
          Once GPS arrival, arrived, or handover_confirmed is persisted, App.tsx renders the locked modal globally. */}
      {manualArrivalDelivery && manualArrivalDelivery.status === 'in_progress' && !manualArrivalDelivery.gpsArrivalAt && (
        <MandatoryDeliveryExecutionModal
          delivery={manualArrivalDelivery}
          step="arrival"
          locked={false}
          onDismissOptional={() => setManualArrivalDelivery(null)}
          onFinished={(text, tone) => {
            setManualArrivalDelivery(null);
            setFeedback({ text, tone });
          }}
        />
      )}
    </div>
  );
};
