import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Camera,
  CheckCircle2,
  Compass,
  ExternalLink,
  Loader2,
  Navigation,
  Plus,
  Radio,
  Route,
  Search,
  Send,
  SkipForward,
  Truck,
  X,
  XCircle,
} from 'lucide-react';
import { MapView, type MapMarkerItem } from '../../components/MapView';
import { ModalSheet } from '../../components/ModalSheet';
import { PageLayoutShell } from '../../components/PageLayoutShell';
import { CustomerLocationThumbnail, PhotoViewerModal } from '../../components/PhotoViewerModal';
import { SendDeliveryDetailsModal } from '../../components/SendDeliveryDetailsModal';
import { useApp } from '../../core/AppContext';
import { appNavigationManager } from '../../core/navigation/hierarchicalNavigation';
import {
  cancelDelivery,
  isRiderEligible,
  saveDeliveryGpsArrival,
  updateRiderDeliveryProgress,
} from '../../core/cloudService';
import {
  createArrivalTrackerState,
  DEFAULT_ARRIVAL_CONFIG,
  evaluateArrivalFix,
  isValidCoordinatePair,
  watchRiderPosition,
  type ArrivalTrackerState,
} from '../../core/gps';
import { showLocalArrivalNotification } from '../../core/notifications';
import { formatMoney } from '../../core/money';
import {
  buildMultiStopRouteHref,
  buildNavigationHref,
  formatCoords,
  haversineDistanceMeters,
  openGoogleMapsNavigation,
} from '../../core/phone';
import { findDownloadedRegionForLocation } from '../../core/offlineMaps';
import { computeRoadRoute, formatDistanceKm, formatDuration } from '../../core/routing';
import type {
  ComputedRouteResult,
  Customer,
  Delivery,
  DeliveryStatus,
  RouteStop,
} from '../../core/types';
import { clampString, LIMITS } from '../../core/validation';
import {
  canOpenArrivalConfirmation,
  canUserStartDelivery,
  DELIVERY_STATUS_LABELS,
  DELIVERY_WORKFLOW_STAGE_LABELS,
  evaluateExternalDispatchGate,
  resolveDeliveryWorkflowStage,
} from '../../core/deliveryWorkflow';
import { DeliveryDetailsModal } from '../deliveries/DeliveryDetailsModal';
import { NewDeliveryModal } from '../deliveries/NewDeliveryModal';
import { WhosDeliveringModal } from '../deliveries/WhosDeliveringModal';
import { GuidedOrderDeliveryWizard, type WizardScreen } from './GuidedOrderDeliveryWizard';

interface DeliveriesAndRouteViewProps {
  onOpenDepotSetup: () => void;
  initialSubTab?: 'deliveries' | 'route';
  onClearInitialSubTab?: () => void;
  initialNewDeliveryCustomer?: Customer | null;
  onClearInitialNewDeliveryCustomer?: () => void;
  initialDeliveryId?: string | null;
  openArrivalForDeliveryId?: string | null;
  onClearNotificationTarget?: () => void;
  onSelectCustomer?: (customer: Customer) => void;
}

type StatusFilterTab = 'pending' | 'out' | 'delivered' | 'failed';

const STATUS_BUCKETS: Record<StatusFilterTab, DeliveryStatus[]> = {
  pending: ['unassigned', 'offered', 'pending_acceptance', 'assigned', 'accepted', 'expired', 'reassigned'],
  out: ['in_progress', 'arrived', 'handover_confirmed', 'payment_pending_verification'],
  delivered: ['completed'],
  failed: ['failed', 'cancelled'],
};

/**
 * Deterministic nearest-neighbor ordering starting strictly from Depot coordinates.
 * Never silently mutates the user's original order — caller chooses whether to apply.
 */
function computeNearestNeighborOrder(
  depot: { latitude: number; longitude: number },
  stops: RouteStop[]
): RouteStop[] {
  const remaining = [...stops];
  const ordered: RouteStop[] = [];
  let curLat = depot.latitude;
  let curLng = depot.longitude;

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const d = haversineDistanceMeters(curLat, curLng, remaining[i].latitude, remaining[i].longitude);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    const [picked] = remaining.splice(bestIdx, 1);
    ordered.push(picked);
    curLat = picked.latitude;
    curLng = picked.longitude;
  }
  return ordered;
}

export const DeliveriesAndRouteView: React.FC<DeliveriesAndRouteViewProps> = ({
  onOpenDepotSetup,
  initialSubTab,
  onClearInitialSubTab,
  initialNewDeliveryCustomer,
  onClearInitialNewDeliveryCustomer,
  initialDeliveryId,
  openArrivalForDeliveryId,
  onClearNotificationTarget,
  onSelectCustomer,
}) => {
  const {
    navSnapshot,
    deliveries,
    orders,
    products,
    customers,
    depotLocation,
    teamMembers,
    riderAvailabilities,
    openDispatches,
    activeBusiness,
    user,
    isOwner,
    isOnline,
    permissions,
    settings,
    workspaceId,
    saveDelivery,
    saveOrder,
    saveOrderWithDelivery,
    persistDeliveryLocally,
    deliveryCollections,
    reconcileDeliveryToOrderAndSale,
  } = useApp();
  const [reconcilingId, setReconcilingId] = useState<string | null>(null);
  const [startingId, setStartingId] = useState<string | null>(null);
  const [ownerLocationIssue, setOwnerLocationIssue] = useState<'permission_denied' | 'unavailable' | null>(null);
  const ownerTrackerRef = React.useRef<ArrivalTrackerState | null>(null);
  const ownerArrivalNotifiedRef = React.useRef<Set<string>>(new Set());

  const deliveriesStack = navSnapshot.sectionStacks.deliveries;
  const subTab: 'deliveries' | 'route' =
    deliveriesStack[deliveriesStack.length - 1]?.routeId === 'deliveries:route'
      ? 'route'
      : 'deliveries';
  const setSubTab = (next: 'deliveries' | 'route') => {
    if (next === 'route') {
      appNavigationManager.pushRoute('deliveries:route');
    } else {
      appNavigationManager.resetSectionToRoot('deliveries');
    }
  };
  const [statusTab, setStatusTab] = useState<StatusFilterTab>('pending');
  const [searchQuery, setSearchQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [createDefaultCustomer, setCreateDefaultCustomer] = useState<Customer | null>(null);

  useEffect(() => {
    if (!initialNewDeliveryCustomer) return;
    setCreateDefaultCustomer(initialNewDeliveryCustomer);
    setCreateOpen(true);
    onClearInitialNewDeliveryCustomer?.();
  }, [initialNewDeliveryCustomer, onClearInitialNewDeliveryCustomer]);
  const [wizardConfig, setWizardConfig] = useState<{
    open: boolean;
    step: WizardScreen;
    delivery: Delivery | null;
  }>({ open: false, step: 1, delivery: null });
  const [assignTarget, setAssignTarget] = useState<Delivery | null>(null);
  const [detailsTarget, setDetailsTarget] = useState<Delivery | null>(null);
  const [sendDetailsTarget, setSendDetailsTarget] = useState<Delivery | null>(null);
  const [failTarget, setFailTarget] = useState<Delivery | null>(null);
  const [failReason, setFailReason] = useState('');
  const [failing, setFailing] = useState(false);
  const [photoViewerTarget, setPhotoViewerTarget] = useState<Customer | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Route planner state
  const [selectedStopIds, setSelectedStopIds] = useState<string[]>([]);
  const [keepCurrentOrder, setKeepCurrentOrder] = useState(true);
  const [computedRoute, setComputedRoute] = useState<ComputedRouteResult | null>(null);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [computingRoute, setComputingRoute] = useState(false);
  const [mapExpanded, setMapExpanded] = useState(false);
  const [mapDisplayMode, setMapDisplayMode] = useState<'in_app' | 'external'>('in_app');

  useEffect(() => {
    const targetId = openArrivalForDeliveryId || initialDeliveryId;
    if (!targetId) return;
    if (deliveries.length === 0) return;
    const target = deliveries.find((d) => d.id === targetId);
    if (target) {
      if (STATUS_BUCKETS.out.includes(target.status)) setStatusTab('out');
      else if (STATUS_BUCKETS.delivered.includes(target.status)) setStatusTab('delivered');
      else if (STATUS_BUCKETS.failed.includes(target.status)) setStatusTab('failed');
      else setStatusTab('pending');
      setSearchQuery(target.customerName || '');
      if (openArrivalForDeliveryId && !canOpenArrivalConfirmation(target, user?.uid).allowed) {
        const check = canOpenArrivalConfirmation(target, user?.uid);
        if (check.reason) setStatusMessage(check.reason);
      }
    } else {
      setStatusMessage('Delivery record is no longer available.');
    }
    onClearNotificationTarget?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialDeliveryId, openArrivalForDeliveryId, deliveries.length, user?.uid]);

  // Foreground GPS watcher for owner/staff self-delivery (never auto-confirms arrival or completion)
  const ownerSelfTrackedDelivery = useMemo(
    () =>
      user
        ? deliveries.find(
            (d) =>
              !d.deletedAt &&
              d.status === 'in_progress' &&
              !d.gpsArrivalAt &&
              d.assignedToUid === user.uid &&
              isValidCoordinatePair(d.destinationSnapshot?.latitude, d.destinationSnapshot?.longitude)
          ) || null
        : null,
    [deliveries, user]
  );

  useEffect(() => {
    if (!ownerSelfTrackedDelivery || !ownerSelfTrackedDelivery.destinationSnapshot || !user) {
      ownerTrackerRef.current = null;
      setOwnerLocationIssue(null);
      return;
    }
    const dest = ownerSelfTrackedDelivery.destinationSnapshot;
    const deliveryId = ownerSelfTrackedDelivery.id;
    const radiusMeters = ownerSelfTrackedDelivery.arrivalRadiusMeters || DEFAULT_ARRIVAL_CONFIG.arrivalRadiusMeters;
    ownerTrackerRef.current = createArrivalTrackerState({
      deliveryId,
      destination: { latitude: dest.latitude, longitude: dest.longitude },
      alreadyArrivedAt: ownerSelfTrackedDelivery.gpsArrivalAt,
      deliveryStatus: ownerSelfTrackedDelivery.status,
    });

    const handle = watchRiderPosition({
      onFix: (fix) => {
        setOwnerLocationIssue(null);
        const cur = ownerTrackerRef.current;
        if (!cur || cur.deliveryId !== deliveryId) return;
        const result = evaluateArrivalFix({
          state: cur,
          deliveryId,
          deliveryStatus: ownerSelfTrackedDelivery.status,
          fix,
          config: { arrivalRadiusMeters: radiusMeters },
        });
        ownerTrackerRef.current = result.nextState;
        if (result.didTriggerArrivalNow && !ownerArrivalNotifiedRef.current.has(deliveryId)) {
          ownerArrivalNotifiedRef.current.add(deliveryId);
          void saveDeliveryGpsArrival(ownerSelfTrackedDelivery, {
            arrivedAt: result.nextState.arrivalTriggeredAt || Date.now(),
            latitude: fix.latitude,
            longitude: fix.longitude,
            accuracyMeters: fix.accuracyMeters,
            distanceMeters: result.nextState.arrivalDistanceMeters ?? 0,
            radiusMeters,
          }).then((updated) => {
            if (isOnline && workspaceId !== 'local') {
              void persistDeliveryLocally(updated);
            } else {
              void saveDelivery(updated);
            }
          });
          showLocalArrivalNotification({
            businessId: ownerSelfTrackedDelivery.businessId,
            deliveryId,
            deliveryNumber: ownerSelfTrackedDelivery.deliveryNumber,
            distanceMeters: result.nextState.arrivalDistanceMeters ?? 0,
            prefs: settings?.notificationPreferences,
          });
        }
      },
      onError: (err) => {
        if (err.kind === 'permission_denied') {
          setOwnerLocationIssue('permission_denied');
        } else if (err.kind === 'position_unavailable' || err.kind === 'unsupported') {
          setOwnerLocationIssue('unavailable');
        }
      },
    });
    return () => handle.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    ownerSelfTrackedDelivery?.id,
    ownerSelfTrackedDelivery?.destinationSnapshot?.latitude,
    ownerSelfTrackedDelivery?.destinationSnapshot?.longitude,
    user?.uid,
  ]);

  useEffect(() => {
    if (initialSubTab) {
      if (initialSubTab === 'route') {
        appNavigationManager.pushRoute('deliveries:route', { switchToOwnerSection: true });
      } else {
        appNavigationManager.resetSectionToRoot('deliveries');
      }
      onClearInitialSubTab?.();
    }
  }, [initialSubTab, onClearInitialSubTab]);

  const riders = useMemo(
    () =>
      teamMembers.filter(
        (m) =>
          !m.removedAt &&
          (m.role === 'rider' || (m.role === 'staff' && Boolean(m.hasRiderAccess)))
      ),
    [teamMembers]
  );

  const eligibleRiders = useMemo(
    () =>
      riders.filter((r) => {
        const av = riderAvailabilities.find((a) => a.uid === r.uid);
        return isRiderEligible(r, av).eligible;
      }),
    [riders, riderAvailabilities]
  );

  const counts = useMemo(
    () => ({
      pending: deliveries.filter((d) => STATUS_BUCKETS.pending.includes(d.status)).length,
      out: deliveries.filter((d) => STATUS_BUCKETS.out.includes(d.status)).length,
      delivered: deliveries.filter((d) => STATUS_BUCKETS.delivered.includes(d.status)).length,
      failed: deliveries.filter((d) => STATUS_BUCKETS.failed.includes(d.status)).length,
    }),
    [deliveries]
  );

  const filteredDeliveries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return deliveries.filter((d) => {
      if (!STATUS_BUCKETS[statusTab].includes(d.status)) return false;
      if (!q) return true;
      const snap = d.destinationSnapshot;
      const haystack = [
        d.customerName,
        d.customerPhone,
        d.deliveryNumber,
        d.orderId,
        d.id,
        snap?.landmark,
        snap?.neighbourhood,
        snap?.locationDescription,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [deliveries, statusTab, searchQuery]);

  // Pinned active deliveries suitable for route planning
  const routableDeliveries = useMemo(
    () =>
      deliveries.filter(
        (d) =>
          d.destinationSnapshot !== null &&
          !['completed', 'failed', 'cancelled'].includes(d.status)
      ),
    [deliveries]
  );

  // Optional pinned customers not currently represented by an active delivery
  const extraPinnedCustomers = useMemo(() => {
    const activeCustIds = new Set(routableDeliveries.map((d) => d.customerId));
    return customers.filter(
      (c) => c.hasPin && c.latitude !== null && c.longitude !== null && !activeCustIds.has(c.id)
    );
  }, [customers, routableDeliveries]);

  const selectedOriginalStops: RouteStop[] = useMemo(() => {
    return selectedStopIds
      .map((id) => {
        if (id.startsWith('cust:')) {
          const cid = id.slice(5);
          const c = customers.find((x) => x.id === cid);
          if (!c || !c.hasPin || c.latitude === null || c.longitude === null) return null;
          return {
            id,
            deliveryId: undefined,
            label: c.landmark || c.neighbourhood || 'Pinned customer',
            customerName: c.name,
            latitude: c.latitude,
            longitude: c.longitude,
          } as RouteStop;
        }
        const d = routableDeliveries.find((x) => x.id === id);
        if (!d || !d.destinationSnapshot) return null;
        return {
          id: d.id,
          deliveryId: d.id,
          label: d.destinationSnapshot.landmark || d.destinationSnapshot.neighbourhood || d.deliveryNumber,
          customerName: d.customerName,
          latitude: d.destinationSnapshot.latitude,
          longitude: d.destinationSnapshot.longitude,
        } as RouteStop;
      })
      .filter((s): s is RouteStop => s !== null);
  }, [selectedStopIds, routableDeliveries, customers]);

  const orderedRouteStops: RouteStop[] = useMemo(() => {
    if (keepCurrentOrder || !depotLocation || selectedOriginalStops.length <= 1) {
      return selectedOriginalStops;
    }
    return computeNearestNeighborOrder(depotLocation, selectedOriginalStops);
  }, [keepCurrentOrder, depotLocation, selectedOriginalStops]);

  const reorderedCount = useMemo(() => {
    if (keepCurrentOrder || orderedRouteStops.length !== selectedOriginalStops.length) return 0;
    return orderedRouteStops.filter((s, idx) => s.id !== selectedOriginalStops[idx]?.id).length;
  }, [keepCurrentOrder, orderedRouteStops, selectedOriginalStops]);

  // Multi-stop Google Maps legs starting from Depot (max 10 stops per leg for Google Maps URL safety)
  const routeLaunchLegs = useMemo(() => {
    if (!depotLocation || orderedRouteStops.length === 0) return [];
    const urls = buildMultiStopRouteHref(
      { latitude: depotLocation.latitude, longitude: depotLocation.longitude },
      orderedRouteStops.map((s) => ({ latitude: s.latitude, longitude: s.longitude }))
    );
    return urls.map((href, idx) => {
      const remaining = orderedRouteStops.length - idx * 10;
      const count = Math.min(10, Math.max(0, remaining));
      return {
        label:
          urls.length === 1
            ? `Start Route (${count} ${count === 1 ? 'stop' : 'stops'})`
            : `Start Leg ${idx + 1} (${count} stops)`,
        href,
        count,
      };
    });
  }, [depotLocation, orderedRouteStops]);

  const stopsOutsideOfflineCoverage = useMemo(() => {
    if (orderedRouteStops.length === 0) return [];
    return orderedRouteStops.filter((s) => !findDownloadedRegionForLocation(s.latitude, s.longitude));
  }, [orderedRouteStops]);

  const routeMapMarkers: MapMarkerItem[] = useMemo(() => {
    const list: MapMarkerItem[] = [];
    if (depotLocation) {
      list.push({
        id: 'depot',
        latitude: depotLocation.latitude,
        longitude: depotLocation.longitude,
        title: depotLocation.label || 'Business Depot',
        subtitle: formatCoords(depotLocation.latitude, depotLocation.longitude),
        variant: 'depot',
      });
    }
    orderedRouteStops.forEach((s, idx) => {
      list.push({
        id: s.id,
        latitude: s.latitude,
        longitude: s.longitude,
        title: `${idx + 1}. ${s.customerName}`,
        subtitle: s.label,
        variant: 'stop',
        stopNumber: idx + 1,
      });
    });
    return list;
  }, [depotLocation, orderedRouteStops]);

  const toggleStop = (id: string) => {
    setComputedRoute(null);
    setRouteError(null);
    setSelectedStopIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const moveStop = (index: number, direction: -1 | 1) => {
    const nextIdx = index + direction;
    if (nextIdx < 0 || nextIdx >= selectedStopIds.length) return;
    setKeepCurrentOrder(true);
    setComputedRoute(null);
    setSelectedStopIds((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, item);
      return copy;
    });
  };

  const skipStopToEnd = (id: string) => {
    setKeepCurrentOrder(true);
    setComputedRoute(null);
    setSelectedStopIds((prev) => {
      if (!prev.includes(id) || prev.length <= 1) return prev;
      return [...prev.filter((x) => x !== id), id];
    });
    setStatusMessage('Stop moved to the end of your route.');
  };

  const handleComputeRoute = async () => {
    setComputingRoute(true);
    setRouteError(null);
    setComputedRoute(null);
    const outcome = await computeRoadRoute(
      depotLocation ? { latitude: depotLocation.latitude, longitude: depotLocation.longitude } : null,
      orderedRouteStops
    );
    setComputingRoute(false);
    if (outcome.route) {
      setComputedRoute(outcome.route);
    } else {
      setRouteError(outcome.error);
    }
  };

  /**
   * Local-first status updates — always works offline and locally without gating on user auth,
   * and syncs silently to Firestore when signed in to a cloud business.
   */
  const handleReconcile = async (d: Delivery) => {
    if (reconcilingId) return;
    setReconcilingId(d.id);
    try {
      const res = await reconcileDeliveryToOrderAndSale(d.id);
      const recoveredNote = res.orderRecoveredFromLocal ? ' (recovered missing order from this device)' : '';
      if (res.sale) {
        setStatusMessage(
          `${d.deliveryNumber} reconciled to ${res.order.orderNumber || d.orderNumber || 'order'}${recoveredNote} → Sale ${res.sale.saleNumber}${res.alreadyConverted ? ' (already converted)' : ''}.`
        );
      } else {
        setStatusMessage(`${d.deliveryNumber} payments reconciled to ${res.order.orderNumber || d.orderNumber || 'order'}${recoveredNote}.`);
      }
    } catch (err) {
      setStatusMessage(
        err instanceof Error
          ? `Reconciliation failed (delivery preserved): ${err.message}`
          : 'Reconciliation failed. Please retry.'
      );
    } finally {
      setReconcilingId(null);
    }
  };

  const handleStartDelivery = async (d: Delivery) => {
    if (startingId) return;
    const check = canUserStartDelivery(d, user?.uid);
    if (!check.allowed) {
      setStatusMessage(check.reason || 'This delivery cannot be started yet.');
      return;
    }
    setStartingId(d.id);
    try {
      const actor = {
        uid: user?.uid || 'local',
        name: user?.displayName || user?.email || 'Owner',
      };
      if (workspaceId !== 'local' && isOnline && d.status !== 'in_progress') {
        const baseDelivery: Delivery =
          d.status === 'assigned' && (d.riderRelation === 'owner_self' || d.assignmentMode === 'owner_self')
            ? { ...d, status: 'accepted', acceptedAt: d.acceptedAt || Date.now() }
            : d;
        const synced = await updateRiderDeliveryProgress(baseDelivery, 'in_progress', actor);
        await persistDeliveryLocally(synced);
      } else if (d.status !== 'in_progress') {
        const now = Date.now();
        await saveDelivery({
          ...d,
          status: 'in_progress',
          acceptedAt: d.acceptedAt || now,
          startedAt: d.startedAt || now,
          updatedAt: now,
        });
      }
      setStatusTab('out');
      if (d.destinationSnapshot) {
        const navRes = openGoogleMapsNavigation(
          d.destinationSnapshot.latitude,
          d.destinationSnapshot.longitude,
          settings?.navigationApp || 'google_maps'
        );
        if (!navRes.launched) {
          setStatusMessage(`Delivery to ${d.customerName} is now In Transit. ${navRes.error || 'Could not open maps app.'}`);
          return;
        }
      }
      setStatusMessage(
        `Delivery to ${d.customerName} started. Confirm arrival and delivery when you reach the destination.`
      );
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Unable to start delivery.');
    } finally {
      setStartingId(null);
    }
  };

  const handleConfirmFail = async () => {
    if (!failTarget) return;
    setFailing(true);
    try {
      const now = Date.now();
      const reasonText = failReason.trim() ? `Failed: ${failReason.trim()}` : 'Cancelled / failed delivery';
      if (user && activeBusiness && isOnline && (isOwner || permissions.canDispatchRiders)) {
        const cancelled = await cancelDelivery(failTarget, {
          uid: user.uid,
          name: user.displayName || user.email || 'Owner',
        });
        await persistDeliveryLocally({
          ...cancelled,
          completionNotes: clampString(reasonText, LIMITS.NOTES_MAX),
        });
      } else {
        await saveDelivery({
          ...failTarget,
          status: 'cancelled',
          completionNotes: clampString(reasonText, LIMITS.NOTES_MAX),
          updatedAt: now,
        });
      }
      setSelectedStopIds((prev) => prev.filter((id) => id !== failTarget.id));
      setComputedRoute(null);
      setStatusMessage(`Delivery to ${failTarget.customerName} cancelled and moved to Failed.`);
      setFailTarget(null);
      setFailReason('');
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Unable to cancel delivery.');
    } finally {
      setFailing(false);
    }
  };

  return (
    <>
      <PageLayoutShell
        title={subTab === 'route' ? 'My Route' : 'Deliveries'}
        subtitle={`${deliveries.length} total · ${counts.pending + counts.out} open${openDispatches.length > 0 ? ` · ${openDispatches.length} broadcasts` : ''}${eligibleRiders.length > 0 ? ` · ${eligibleRiders.length} riders ready` : ''}`}
        onBack={subTab === 'route' ? () => appNavigationManager.resolveBack() : undefined}
        backLabel="Back to Deliveries"
        actions={
          <>
            <button
              type="button"
              onClick={() => setSubTab(subTab === 'route' ? 'deliveries' : 'route')}
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-bold transition-colors ${
                subTab === 'route' ? 'dp-glass-navy-cta' : 'dp-glass-orange-cta'
              }`}
            >
              {subTab === 'route' ? <Truck className="w-3.5 h-3.5" /> : <Route className="w-3.5 h-3.5" />}
              {subTab === 'route' ? 'Deliveries' : 'My Route'}
            </button>
            {permissions.canManageDeliveries && (
              <button
                type="button"
                onClick={() => {
                  setCreateDefaultCustomer(null);
                  setCreateOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full dp-glass-control text-[#0A1C3F] text-xs font-semibold"
              >
                <Plus className="w-3.5 h-3.5" />
                New Delivery
              </button>
            )}
          </>
        }
        subHeader={
          subTab === 'deliveries' ? (
            <div className="space-y-2.5 w-full">
              <div className="relative w-full">
                <Search className="w-4 h-4 text-slate-500 dark:text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search customer, phone, area, delivery or order #..."
                  aria-label="Search deliveries"
                  className="w-full min-h-[40px] pl-10 pr-10 rounded-full dp-glass-input text-xs sm:text-sm"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear delivery search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full dp-glass-control flex items-center justify-center"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5 p-1 dp-glass-regular rounded-full overflow-x-auto dp-no-scrollbar w-fit max-w-full">
                {(
                  [
                    { id: 'pending', label: `Pending (${counts.pending})` },
                    { id: 'out', label: `Out (${counts.out})` },
                    { id: 'delivered', label: `Delivered (${counts.delivered})` },
                    { id: 'failed', label: `Failed (${counts.failed})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={statusTab === tab.id}
                    onClick={() => setStatusTab(tab.id)}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-colors tabular-nums ${
                      statusTab === tab.id ? 'dp-glass-pill-active' : 'dp-glass-pill-idle'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>
          ) : undefined
        }
      >
        {statusMessage && (
          <div className="mb-4 px-4 py-2.5 rounded-[20px] dp-glass-verified text-xs font-medium text-[#0F766E] flex items-center justify-between gap-2">
            <span>{statusMessage}</span>
            <button type="button" onClick={() => setStatusMessage(null)} className="font-semibold underline shrink-0">
              Dismiss
            </button>
          </div>
        )}
        <div className="space-y-0">
        {subTab === 'deliveries' ? (
          filteredDeliveries.length === 0 ? (
            <div className="rounded-[26px] dp-glass-prominent p-10 text-center space-y-2">
              <div className="w-12 h-12 rounded-full bg-white/75 border border-white/90 mx-auto flex items-center justify-center shadow-sm">
                <Truck className="w-6 h-6 text-[#0A1C3F]/70" />
              </div>
              <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">
                {searchQuery.trim()
                  ? `No ${statusTab} deliveries match "${searchQuery.trim()}"`
                  : `No ${statusTab} deliveries`}
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-300">
                {searchQuery.trim()
                  ? 'Try another name, phone, area, or clear your search.'
                  : 'Tap New Delivery to create a delivery.'}
              </p>
              {searchQuery.trim() && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="mt-1 px-4 py-1.5 rounded-full dp-glass-control text-xs font-semibold"
                >
                  Clear search
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {filteredDeliveries.map((d) => {
                const isReassignable = ['assigned', 'pending_acceptance', 'accepted', 'offered'].includes(d.status);
                const canAssign =
                  user &&
                  activeBusiness &&
                  (isOwner || permissions.canDispatchRiders) &&
                  ['unassigned', 'expired', 'reassigned', 'assigned', 'pending_acceptance', 'accepted', 'offered'].includes(d.status);
                const isOpen = !['completed', 'failed', 'cancelled'].includes(d.status);
                const isAssignedToMe = Boolean(user && d.assignedToUid === user.uid);
                const startCheck = canUserStartDelivery(d, user?.uid);
                const stage = resolveDeliveryWorkflowStage(d);
                const stageLabel = DELIVERY_WORKFLOW_STAGE_LABELS[stage];
                const cust = customers.find((c) => c.id === d.customerId);

                return (
                  <div key={d.id} className="rounded-[24px] dp-glass-prominent p-4 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-[#0A1C3F]">{d.customerName}</span>
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-[0.625rem] font-bold uppercase tracking-wide ${
                              stage === 'completed'
                                ? 'bg-teal-50/90 text-[#0F766E] border border-teal-200/80'
                                : stage === 'failed' || stage === 'cancelled'
                                  ? 'bg-red-50/90 text-red-700 border border-red-200/80'
                                  : stage === 'arrived_confirmation_required' ||
                                      stage === 'handover_confirmation_required' ||
                                      stage === 'payment_recording_pending'
                                    ? 'bg-amber-50 text-amber-900 border border-amber-300'
                                    : stage === 'in_transit'
                                      ? 'bg-orange-50/90 text-[#FF6B00] border border-orange-200/80'
                                      : 'bg-white/75 text-slate-700 border border-slate-200'
                            }`}
                          >
                            {stageLabel}
                          </span>
                          {(d.paymentVerificationStatus === 'awaiting_verification' ||
                            d.status === 'payment_pending_verification') && (
                            <span className="px-2 py-0.5 rounded-full text-[0.625rem] font-bold bg-amber-50 text-amber-800 border border-amber-300">
                              Awaiting verification
                            </span>
                          )}
                          {d.reconciledSaleId && (
                            <span className="px-2 py-0.5 rounded-full text-[0.625rem] font-semibold bg-teal-50 text-[#0F766E] border border-teal-200">
                              Sale recorded
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-600 mt-0.5">
                          {d.destinationSnapshot
                            ? d.destinationSnapshot.landmark ||
                              d.destinationSnapshot.neighbourhood ||
                              d.destinationSnapshot.address ||
                              formatCoords(d.destinationSnapshot.latitude, d.destinationSnapshot.longitude)
                            : 'No pinned coordinates snapshot'}
                          {d.assignedToName ? ` · Assigned to ${d.assignedToName}` : ''}
                        </p>
                        {d.gpsArrivalAt && (
                          <p className="text-[0.6875rem] font-medium text-[#0F766E] mt-0.5">
                            Arrival detected
                          </p>
                        )}
                        {(() => {
                          const cols = deliveryCollections.filter((c) => c.deliveryId === d.id);
                          if (cols.length === 0) return null;
                          const totalCol = cols.reduce((sum, c) => sum + c.amountMinor, 0);
                          return (
                            <p className="text-[0.6875rem] text-slate-700 mt-0.5 font-medium">
                              Rider logged {cols.length} payment(s) ·{' '}
                              <span className="tabular-nums font-bold">{formatMoney(totalCol)}</span>
                              {d.collectionOutcome ? ` (${d.collectionOutcome.replace(/_/g, ' ')})` : ''}
                            </p>
                          );
                        })()}
                        {d.reconciliationError && (
                          <p className="text-[0.6875rem] text-red-700 mt-0.5 font-medium">
                            Reconciliation error: {d.reconciliationError}
                          </p>
                        )}
                        {d.instructions && (
                          <p className="text-xs text-slate-600 mt-1">Note: {d.instructions}</p>
                        )}
                        {d.completionNotes && (
                          <p className="text-xs text-slate-600 mt-1 italic">{d.completionNotes}</p>
                        )}
                        {cust?.locationPhoto && (
                          <button
                            type="button"
                            onClick={() => setPhotoViewerTarget(cust)}
                            className="mt-2 inline-flex items-center gap-2 p-1 pr-3 rounded-full dp-glass-control text-left"
                          >
                            <CustomerLocationThumbnail
                              photo={cust.locationPhoto}
                              alt={`${cust.name} location`}
                              className="w-8 h-8 rounded-full object-cover shrink-0 border border-white/80"
                            />
                            <span className="text-[0.6875rem] font-semibold text-[#0A1C3F] inline-flex items-center gap-1">
                              <Camera className="w-3 h-3 text-[#FF6B00]" />
                              View Photo
                            </span>
                          </button>
                        )}
                      </div>
                      {d.amountToCollectMinor > 0 && (
                        <div className="text-right shrink-0">
                          <p className="text-[0.6875rem] text-slate-500">Collect</p>
                          <p className="text-sm font-bold text-[#0A1C3F] tabular-nums">
                            {formatMoney(d.amountToCollectMinor)}
                          </p>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200/60">
                      {isOpen && d.status !== 'in_progress' && startCheck.allowed && (
                        <button
                          type="button"
                          disabled={startingId === d.id}
                          onClick={() => void handleStartDelivery(d)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full dp-glass-navy-cta text-xs font-semibold disabled:opacity-50"
                        >
                          <Navigation className="w-3.5 h-3.5" />
                          {startingId === d.id ? 'Starting...' : 'Start Delivery'}
                        </button>
                      )}

                      {isAssignedToMe && d.status === 'in_progress' && (
                        <span
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border whitespace-nowrap ${
                            d.gpsArrivalAt
                              ? 'dp-badge-success'
                              : ownerLocationIssue
                                ? 'dp-badge-warning'
                                : 'dp-badge-neutral'
                          }`}
                        >
                          {d.gpsArrivalAt
                            ? 'Arrival detected'
                            : ownerLocationIssue === 'permission_denied'
                              ? 'Location needed'
                              : ownerLocationIssue === 'unavailable'
                                ? 'Location unavailable'
                                : 'Waiting for arrival'}
                        </span>
                      )}

                      {isOpen && (isOwner || permissions.canDispatchRiders || permissions.canManageDeliveries) && (
                        <button
                          type="button"
                          onClick={() => {
                            setFailTarget(d);
                            setFailReason('');
                          }}
                          className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-full border border-red-200/80 bg-red-50/75 text-red-700 text-xs font-semibold hover:bg-red-100/80"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          Cancel
                        </button>
                      )}

                      {(d.status === 'payment_pending_verification' || d.status === 'completed') &&
                        (!d.deliveryOutcome || d.deliveryOutcome === 'completed') &&
                        d.orderId &&
                        !d.reconciledSaleId &&
                        (isOwner ||
                          permissions.canManageOrders ||
                          permissions.canManageSales ||
                          permissions.canManageDeliveries) && (
                          <button
                            type="button"
                            disabled={reconcilingId === d.id}
                            onClick={() => void handleReconcile(d)}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full dp-glass-orange-cta text-xs font-bold disabled:opacity-50"
                          >
                            {reconcilingId === d.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            )}
                            Record Sale
                          </button>
                        )}

                      {d.orderId && (
                        <button
                          type="button"
                          onClick={() =>
                            setWizardConfig({
                              open: true,
                              step:
                                d.status === 'unassigned' || d.status === 'expired'
                                  ? 3
                                  : d.paymentVerificationStatus === 'awaiting_verification' ||
                                      d.status === 'payment_pending_verification' ||
                                      !evaluateExternalDispatchGate(d).allowed
                                    ? 4
                                    : 5,
                              delivery: d,
                            })
                          }
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F] whitespace-nowrap"
                        >
                          {d.paymentVerificationStatus === 'awaiting_verification' ||
                          d.status === 'payment_pending_verification'
                            ? 'Verify Payment'
                            : 'Progress'}
                        </button>
                      )}

                      {canAssign && (
                        <button
                          type="button"
                          onClick={() => setAssignTarget(d)}
                          className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold ${
                            isReassignable ? 'dp-glass-control text-[#0A1C3F]' : 'dp-glass-orange-cta'
                          }`}
                        >
                          <Radio className="w-3.5 h-3.5" />
                          {d.status === 'expired' ? 'Redispatch' : isReassignable ? 'Reassign' : 'Assign'}
                        </button>
                      )}

                      {d.assignedToUid && (
                        <button
                          type="button"
                          onClick={() => setSendDetailsTarget(d)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full dp-glass-control text-[#0A1C3F] text-xs font-semibold whitespace-nowrap shrink-0"
                        >
                          <Send className="w-3.5 h-3.5 shrink-0" />
                          Send Details
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => setDetailsTarget(d)}
                        className="ml-auto text-xs font-semibold text-slate-600 hover:text-[#0A1C3F] hover:underline"
                      >
                        Details
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : (
          /* Real OSRM Multi-Stop Route Planner starting from saved Depot */
          <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
            <div className="lg:col-span-2 space-y-4">
              {/* Saved Depot requirement panel */}
              <div className={`p-4 rounded-[22px] ${depotLocation ? 'dp-glass-verified' : 'dp-glass-amber'}`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-[#0A1C3F] flex items-center gap-1.5">
                      <Compass className="w-4 h-4 shrink-0" />
                      {depotLocation ? `Depot: ${depotLocation.label || 'Saved Depot'}` : 'Business Depot Required'}
                    </p>
                    <p className="text-[0.6875rem] text-slate-700 mt-1 font-mono tabular-nums">
                      {depotLocation
                        ? `${formatCoords(depotLocation.latitude, depotLocation.longitude)}${depotLocation.accuracyMeters ? ` (±${depotLocation.accuracyMeters} m)` : ''}`
                        : 'Route planning always starts from your saved depot, never your current phone location.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenDepotSetup}
                    className="px-3.5 py-1.5 rounded-full dp-glass-navy-cta text-xs font-semibold shrink-0"
                  >
                    {depotLocation ? 'Update' : 'Set Depot'}
                  </button>
                </div>
              </div>

              {/* Stop selection & Keep current order vs Nearest-neighbor optimizer */}
              <div className="rounded-[24px] dp-glass-prominent p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-[#0A1C3F]">
                    Route Stops ({orderedRouteStops.length})
                  </h3>
                  <label className="inline-flex items-center gap-1.5 text-[0.6875rem] font-semibold text-[#0A1C3F] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={keepCurrentOrder}
                      onChange={(e) => {
                        setKeepCurrentOrder(e.target.checked);
                        setComputedRoute(null);
                      }}
                      className="rounded"
                    />
                    Keep current order
                  </label>
                </div>

                {!keepCurrentOrder && reorderedCount > 0 && (
                  <p className="text-[0.6875rem] text-[#0F766E] bg-teal-50 border border-teal-200 rounded-lg px-2.5 py-1.5 font-medium">
                    Optimized nearest-neighbor sequence from Depot ({reorderedCount} stops adjusted from original order).
                  </p>
                )}

                {routableDeliveries.length === 0 && extraPinnedCustomers.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No active pinned deliveries or pinned customers available yet.
                  </p>
                ) : (
                  <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                    {routableDeliveries.length > 0 && (
                      <div className="divide-y divide-slate-100">
                        <p className="text-[0.625rem] font-bold uppercase tracking-wider text-slate-400 pb-1">
                          Active Deliveries
                        </p>
                        {routableDeliveries.map((d) => {
                          const idx = orderedRouteStops.findIndex((s) => s.id === d.id);
                          const origIdx = selectedStopIds.indexOf(d.id);
                          const checked = origIdx !== -1;
                          return (
                            <div key={d.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                              <label className="flex items-center gap-2 min-w-0 cursor-pointer flex-1">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleStop(d.id)}
                                  className="rounded shrink-0"
                                />
                                <span className="truncate font-medium text-[#0A1C3F]">
                                  {checked && idx >= 0 ? `${idx + 1}. ` : ''}
                                  {d.customerName}
                                </span>
                              </label>
                              {checked && keepCurrentOrder && (
                                <div className="flex items-center gap-0.5 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => moveStop(origIdx, -1)}
                                    disabled={origIdx === 0}
                                    className="p-1 text-slate-500 hover:text-[#0A1C3F] disabled:opacity-30"
                                    aria-label="Move stop up"
                                  >
                                    <ArrowUp className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => moveStop(origIdx, 1)}
                                    disabled={origIdx === selectedStopIds.length - 1}
                                    className="p-1 text-slate-500 hover:text-[#0A1C3F] disabled:opacity-30"
                                    aria-label="Move stop down"
                                  >
                                    <ArrowDown className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {extraPinnedCustomers.length > 0 && (
                      <div className="divide-y divide-slate-100 pt-2">
                        <p className="text-[0.625rem] font-bold uppercase tracking-wider text-slate-400 pb-1">
                          Other Pinned Customers
                        </p>
                        {extraPinnedCustomers.map((c) => {
                          const stopKey = `cust:${c.id}`;
                          const checked = selectedStopIds.includes(stopKey);
                          const idx = orderedRouteStops.findIndex((s) => s.id === stopKey);
                          return (
                            <div key={stopKey} className="py-2 flex items-center justify-between gap-2 text-xs">
                              <label className="flex items-center gap-2 min-w-0 cursor-pointer flex-1">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleStop(stopKey)}
                                  className="rounded shrink-0"
                                />
                                <span className="truncate font-medium text-[#0A1C3F]">
                                  {checked && idx >= 0 ? `${idx + 1}. ` : ''}
                                  {c.name}
                                </span>
                              </label>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                <div className="space-y-2 pt-1">
                  <button
                    type="button"
                    disabled={computingRoute || orderedRouteStops.length === 0 || !depotLocation}
                    onClick={() => void handleComputeRoute()}
                    className="w-full min-h-[44px] rounded-full dp-glass-navy-cta text-xs font-bold disabled:opacity-50 inline-flex items-center justify-center gap-2"
                  >
                    {computingRoute ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Calculating road route...
                      </>
                    ) : (
                      <>
                        <Route className="w-4 h-4" />
                        Calculate Road Route
                      </>
                    )}
                  </button>

                  {routeLaunchLegs.map((leg) => (
                    <a
                      key={leg.label}
                      href={leg.href}
                      target="_blank"
                      rel="noreferrer"
                      className="w-full min-h-[46px] rounded-full dp-glass-orange-cta text-sm font-bold inline-flex items-center justify-center gap-2"
                    >
                      <ExternalLink className="w-4 h-4" />
                      {leg.label}
                    </a>
                  ))}
                </div>

                {stopsOutsideOfflineCoverage.length > 0 && !navigator.onLine && (
                  <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-50 border border-amber-200 text-[0.6875rem] text-amber-900">
                    <AlertTriangle className="w-4 h-4 text-[#FF6B00] shrink-0 mt-0.5" />
                    <span>
                      {stopsOutsideOfflineCoverage.length} stop(s) fall outside downloaded offline map tile coverage.
                      Offline road-network routing also requires a native GraphHopper/Valhalla routing graph on Android.
                    </span>
                  </div>
                )}

                {routeError && (
                  <div className="flex items-start gap-2 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{routeError}</span>
                  </div>
                )}

                {computedRoute && (
                  <div className="p-3.5 rounded-lg bg-teal-50 border border-teal-200 space-y-1 text-xs">
                    <div className="flex items-center gap-1.5 font-bold text-[#0F766E]">
                      <CheckCircle2 className="w-4 h-4" />
                      Real road-network route calculated
                    </div>
                    <div className="flex items-center gap-4 text-[#0A1C3F] font-semibold tabular-nums pt-1">
                      <span>Distance: {formatDistanceKm(computedRoute.distanceMeters)}</span>
                      <span>Est. drive: {formatDuration(computedRoute.durationSeconds)}</span>
                    </div>
                    <p className="text-[0.6875rem] text-slate-600">{computedRoute.provider}</p>
                  </div>
                )}
              </div>

              {/* Per-stop execution cards with Start Delivery / Delivered / Skip / Failed / Details */}
              {orderedRouteStops.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Stop Execution Order
                  </h4>
                  {orderedRouteStops.map((stop, idx) => {
                    const delivery = stop.deliveryId
                      ? deliveries.find((d) => d.id === stop.deliveryId)
                      : undefined;

                    return (
                      <div key={stop.id} className="rounded-[20px] dp-glass-prominent p-3.5 space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-[#0A1C3F] truncate">
                              {idx + 1}. {stop.customerName}
                            </p>
                            <p className="text-[0.6875rem] text-slate-500 truncate">{stop.label}</p>
                          </div>
                          {delivery && delivery.amountToCollectMinor > 0 && (
                            <span className="text-[0.6875rem] font-bold text-[#0A1C3F] tabular-nums shrink-0">
                              {formatMoney(delivery.amountToCollectMinor)}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {delivery && delivery.status !== 'in_progress' && canUserStartDelivery(delivery, user?.uid).allowed && (
                            <button
                              type="button"
                              disabled={startingId === delivery.id}
                              onClick={() => void handleStartDelivery(delivery)}
                              className="inline-flex items-center gap-1 px-3 py-1 rounded-full dp-glass-navy-cta text-[0.6875rem] font-semibold disabled:opacity-50"
                            >
                              <Navigation className="w-3 h-3" />
                              Start Delivery
                            </button>
                          )}
                          {delivery && delivery.assignedToUid === user?.uid && delivery.status === 'in_progress' && (
                            <span
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[0.6875rem] font-semibold border whitespace-nowrap ${
                                delivery.gpsArrivalAt
                                  ? 'dp-badge-success'
                                  : ownerLocationIssue
                                    ? 'dp-badge-warning'
                                    : 'dp-badge-neutral'
                              }`}
                            >
                              {delivery.gpsArrivalAt
                                ? 'Arrival detected'
                                : ownerLocationIssue === 'permission_denied'
                                  ? 'Location needed'
                                  : ownerLocationIssue === 'unavailable'
                                    ? 'Location unavailable'
                                    : 'Waiting for arrival'}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => skipStopToEnd(stop.id)}
                            className="inline-flex items-center gap-1 px-3 py-1 rounded-full dp-glass-control text-slate-700 text-[0.6875rem] font-semibold"
                          >
                            <SkipForward className="w-3 h-3" />
                            Skip
                          </button>
                          {delivery && (isOwner || permissions.canDispatchRiders || permissions.canManageDeliveries) && (
                            <button
                              type="button"
                              onClick={() => {
                                setFailTarget(delivery);
                                setFailReason('');
                              }}
                              className="inline-flex items-center gap-1 px-3 py-1 rounded-full border border-red-200/80 bg-red-50/75 text-red-700 text-[0.6875rem] font-semibold"
                            >
                              <XCircle className="w-3 h-3" />
                              Cancel
                            </button>
                          )}
                          {delivery && (
                            <button
                              type="button"
                              onClick={() => setDetailsTarget(delivery)}
                              className="ml-auto text-[0.6875rem] font-semibold text-[#FF6B00] hover:underline"
                            >
                              Details
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="lg:col-span-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1 p-1 dp-glass-regular rounded-full">
                  <button
                    type="button"
                    aria-pressed={mapDisplayMode === 'in_app'}
                    onClick={() => setMapDisplayMode('in_app')}
                    className={`px-3 py-1 rounded-full text-[0.6875rem] font-semibold transition-colors ${
                      mapDisplayMode === 'in_app' ? 'dp-glass-pill-active' : 'dp-glass-pill-idle'
                    }`}
                  >
                    DeliverPin Map
                  </button>
                  <button
                    type="button"
                    aria-pressed={mapDisplayMode === 'external'}
                    onClick={() => setMapDisplayMode('external')}
                    className={`px-3 py-1 rounded-full text-[0.6875rem] font-semibold transition-colors ${
                      mapDisplayMode === 'external' ? 'dp-glass-pill-active' : 'dp-glass-pill-idle'
                    }`}
                  >
                    External Navigation
                  </button>
                </div>
                {mapDisplayMode === 'in_app' && (
                  <button
                    type="button"
                    onClick={() => setMapExpanded((v) => !v)}
                    className="px-3 py-1.5 rounded-full dp-glass-control text-[0.6875rem] font-semibold text-[#0A1C3F]"
                  >
                    {mapExpanded ? 'Collapse Map' : 'Expand Map'}
                  </button>
                )}
              </div>

              {mapDisplayMode === 'in_app' ? (
                <MapView
                  markers={routeMapMarkers}
                  routeGeometry={computedRoute?.geometry}
                  heightClass={mapExpanded ? 'h-[72vh] min-h-[520px]' : 'h-[520px] sm:h-[580px]'}
                />
              ) : (
                <div className="rounded-[24px] dp-glass-prominent p-5 space-y-3">
                  <h4 className="text-sm font-bold text-[#0A1C3F]">External Turn-by-Turn Navigation</h4>
                  <p className="text-xs text-slate-600">
                    Open stops directly in Google Maps or OpenStreetMap for live voice turn-by-turn directions. No
                    embedded Google Maps SDK or billing is required.
                  </p>
                  {orderedRouteStops.length === 0 ? (
                    <p className="text-xs text-slate-500">Select one or more pinned stops to launch external navigation.</p>
                  ) : (
                    <div className="space-y-2">
                      {orderedRouteStops.map((stop, idx) => (
                        <div
                          key={stop.id}
                          className="rounded-2xl bg-white/80 border border-slate-200/70 p-3 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-[#0A1C3F] truncate">
                              {idx + 1}. {stop.customerName}
                            </p>
                            <p className="text-[0.6875rem] text-slate-500 truncate">{stop.label}</p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <a
                              href={buildNavigationHref(stop.latitude, stop.longitude, 'google_maps')}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full dp-glass-orange-cta text-[0.6875rem] font-bold"
                            >
                              Google Maps
                              <ExternalLink className="w-3 h-3" />
                            </a>
                            <a
                              href={buildNavigationHref(stop.latitude, stop.longitude, 'osm')}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full dp-glass-control text-[0.6875rem] font-semibold text-[#0A1C3F]"
                            >
                              OSM
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="rounded-2xl bg-white/60 border border-white/75 p-3 text-[0.6875rem] text-slate-600 space-y-1">
                <p>
                  <strong>Offline tiles:</strong> View previously downloaded map areas offline inside DeliverPin.
                </p>
                <p>
                  <strong>Online road routing:</strong> Road geometry uses OpenStreetMap via OSRM when connected
                  (never substitutes straight-line distances).
                </p>
                <p>
                  <strong>Turn-by-turn navigation:</strong> Launches your installed Google Maps or OpenStreetMap app
                  for live voice guidance.
                </p>
              </div>
            </div>
          </div>
        )}
        </div>
      </PageLayoutShell>

      {/* Shared New Delivery Modal (identical source of truth to Customer Details) */}
      <NewDeliveryModal
        open={createOpen}
        customers={customers}
        products={products}
        defaultCustomer={createDefaultCustomer}
        onClose={() => {
          setCreateOpen(false);
          setCreateDefaultCustomer(null);
        }}
        onSave={async (order, balanceDeltaMinor, delivery) => {
          const orderPayload = { ...order, businessId: workspaceId, createdBy: user?.uid || 'local' };
          let persistedDelivery: Delivery | null = null;
          if (delivery) {
            persistedDelivery = { ...delivery, businessId: workspaceId, createdBy: user?.uid || 'local' };
            await saveOrderWithDelivery(orderPayload, persistedDelivery, balanceDeltaMinor);
          } else {
            await saveOrder(orderPayload, balanceDeltaMinor);
          }
          setCreateOpen(false);
          setCreateDefaultCustomer(null);
          if (persistedDelivery) {
            setAssignTarget(persistedDelivery);
          } else {
            setStatusMessage(`Delivery saved for ${orderPayload.customerName}.`);
          }
        }}
      />

      {/* Existing Delivery Payment Check & Progress Flow */}
      <GuidedOrderDeliveryWizard
        open={wizardConfig.open}
        onClose={() => {
          setWizardConfig({ open: false, step: 1, delivery: null });
        }}
        initialStep={wizardConfig.open ? wizardConfig.step : 1}
        initialDelivery={wizardConfig.delivery}
        initialOrder={
          wizardConfig.delivery?.orderId
            ? orders.find((o) => o.id === wizardConfig.delivery?.orderId) || null
            : null
        }
        initialCustomer={
          wizardConfig.delivery
            ? customers.find((c) => c.id === wizardConfig.delivery?.customerId) || null
            : null
        }
        onCompleted={(d) => {
          setStatusMessage(`${d.customerName}: ${DELIVERY_STATUS_LABELS[d.status]}`);
        }}
      />

      {/* Shared "Who's delivering?" 3-Option Assignment Modal */}
      {assignTarget && user && (
        <WhosDeliveringModal
          open
          delivery={assignTarget}
          order={assignTarget.orderId ? orders.find((o) => o.id === assignTarget.orderId) || null : null}
          businessExpirySeconds={activeBusiness?.dispatchExpirySeconds || 60}
          owner={{ uid: user.uid, name: user.displayName || user.email || 'Owner' }}
          riders={riders}
          riderAvailabilities={riderAvailabilities}
          isOnline={isOnline}
          workspaceId={workspaceId}
          onClose={() => setAssignTarget(null)}
          onPersistOffline={async (updated) => {
            await saveDelivery(updated);
          }}
          onAssigned={(msg, updatedDelivery) => {
            if (updatedDelivery && workspaceId !== 'local' && isOnline) {
              void persistDeliveryLocally(updatedDelivery);
            }
            setStatusMessage(msg);
            if (
              updatedDelivery &&
              updatedDelivery.assignedToUid &&
              updatedDelivery.assignedToUid !== user.uid
            ) {
              setSendDetailsTarget(updatedDelivery);
            }
          }}
          onStartDelivery={(started) => {
            void handleStartDelivery(started);
          }}
        />
      )}

      {/* Dedicated Delivery Details & Timeline Modal */}
      <DeliveryDetailsModal
        open={Boolean(detailsTarget)}
        onClose={() => setDetailsTarget(null)}
        delivery={detailsTarget}
        order={
          detailsTarget?.orderId
            ? orders.find((o) => o.id === detailsTarget.orderId) || null
            : null
        }
        customer={
          detailsTarget
            ? customers.find((c) => c.id === detailsTarget.customerId) || null
            : null
        }
        collections={deliveryCollections}
        isOnline={isOnline}
        onViewCustomerProfile={onSelectCustomer}
      />

      {/* Send Delivery Details Modal */}
      <SendDeliveryDetailsModal
        open={Boolean(sendDetailsTarget)}
        onClose={() => setSendDetailsTarget(null)}
        delivery={sendDetailsTarget}
        customer={sendDetailsTarget ? customers.find((c) => c.id === sendDetailsTarget.customerId) || null : null}
        riderMember={
          sendDetailsTarget?.assignedToUid
            ? teamMembers.find((m) => m.uid === sendDetailsTarget.assignedToUid) || null
            : null
        }
        offlinePendingSync={!isOnline}
      />

      {/* Rider-accessible Customer Location Photo Viewer */}
      <PhotoViewerModal
        open={Boolean(photoViewerTarget?.locationPhoto)}
        onClose={() => setPhotoViewerTarget(null)}
        title={photoViewerTarget?.name || 'Location Photo'}
        subtitle={
          photoViewerTarget
            ? [photoViewerTarget.pinLabel, photoViewerTarget.landmark || photoViewerTarget.neighbourhood]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
        photo={photoViewerTarget?.locationPhoto}
        offlineHint
      />

      {/* Mark Delivery Failed / Cancel Confirmation Modal */}
      <ModalSheet
        open={Boolean(failTarget)}
        onClose={() => setFailTarget(null)}
        title="Mark Delivery Failed"
        subtitle={failTarget ? `Customer: ${failTarget.customerName}` : undefined}
        size="sm"
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setFailTarget(null)}
              className="min-h-[42px] px-4 rounded-full dp-glass-control text-xs font-semibold text-slate-700"
            >
              Keep Active
            </button>
            <button
              type="button"
              disabled={failing}
              onClick={() => void handleConfirmFail()}
              className="min-h-[42px] px-5 rounded-full bg-gradient-to-b from-red-500 to-red-600 text-white text-xs font-bold shadow-sm disabled:opacity-50"
            >
              {failing ? 'Saving...' : 'Confirm Failed'}
            </button>
          </div>
        }
      >
        <div className="space-y-3">
          <p className="text-xs text-slate-600">
            This moves the delivery to the Failed tab and frees any assigned rider while preserving history.
          </p>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1">Reason (optional)</label>
            <input
              type="text"
              value={failReason}
              onChange={(e) => setFailReason(e.target.value)}
              placeholder="e.g. Shop closed, unreachable on phone"
              className="w-full h-10 px-4 rounded-full dp-glass-input text-xs"
            />
          </div>
        </div>
      </ModalSheet>
    </>
  );
};
