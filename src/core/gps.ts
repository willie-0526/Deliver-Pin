/**
 * Real device GPS service via browser Geolocation API.
 * Never simulates coordinates or hardcodes a default city/Nairobi position.
 * Separates fresh GPS fixes from last-known cached fixes.
 */

import type { GpsFix } from './types';

const LAST_KNOWN_KEY = 'deliverpin_last_known_gps';

export type GpsErrorKind =
  | 'unsupported'
  | 'permission_denied'
  | 'position_unavailable'
  | 'timeout'
  | 'unknown';

export interface GpsResult {
  fix: GpsFix | null;
  error: { kind: GpsErrorKind; message: string } | null;
  isLowAccuracy: boolean;
}

export function getLastKnownGpsFix(): GpsFix | null {
  try {
    const raw = localStorage.getItem(LAST_KNOWN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GpsFix>;
    if (
      typeof parsed.latitude === 'number' &&
      typeof parsed.longitude === 'number' &&
      typeof parsed.timestamp === 'number'
    ) {
      return {
        latitude: parsed.latitude,
        longitude: parsed.longitude,
        accuracyMeters: typeof parsed.accuracyMeters === 'number' ? parsed.accuracyMeters : null,
        timestamp: parsed.timestamp,
        isCached: true,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function storeLastKnownFix(fix: GpsFix): void {
  try {
    localStorage.setItem(LAST_KNOWN_KEY, JSON.stringify({ ...fix, isCached: true }));
  } catch {
    // Ignore storage quota errors
  }
}

export async function queryGpsPermissionState(): Promise<'granted' | 'prompt' | 'denied' | 'unsupported'> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) return 'unsupported';
  try {
    if (navigator.permissions && typeof navigator.permissions.query === 'function') {
      const status = await navigator.permissions.query({ name: 'geolocation' as PermissionName });
      return status.state;
    }
  } catch {
    // Safari/older WebViews may not support querying geolocation permission
  }
  return 'prompt';
}

export function captureFreshGpsFix(timeoutMs = 15000): Promise<GpsResult> {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      resolve({
        fix: null,
        error: {
          kind: 'unsupported',
          message: 'Location services are not supported on this device or browser.',
        },
        isLowAccuracy: false,
      });
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const accuracy = Number.isFinite(pos.coords.accuracy) ? Math.round(pos.coords.accuracy) : null;
        const fix: GpsFix = {
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracyMeters: accuracy,
          timestamp: pos.timestamp || Date.now(),
          isCached: false,
        };
        storeLastKnownFix(fix);
        resolve({
          fix,
          error: null,
          isLowAccuracy: accuracy !== null && accuracy > 60,
        });
      },
      (err) => {
        let kind: GpsErrorKind = 'unknown';
        let message = 'Unable to retrieve your current GPS location.';
        if (err.code === err.PERMISSION_DENIED) {
          kind = 'permission_denied';
          message = 'Location permission denied. Enable location access in your browser/device settings or enter coordinates manually.';
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          kind = 'position_unavailable';
          message = 'Location services appear disabled or GPS signal is unavailable. Move to an open area or adjust the pin manually.';
        } else if (err.code === err.TIMEOUT) {
          kind = 'timeout';
          message = 'GPS request timed out before getting an accurate fix. Retry or place the pin manually.';
        }
        resolve({
          fix: null,
          error: { kind, message },
          isLowAccuracy: false,
        });
      },
      {
        enableHighAccuracy: true,
        timeout: timeoutMs,
        maximumAge: 0, // Never pass stale cached fix as fresh GPS
      }
    );
  });
}

export function formatFixAge(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

// ---------------------------------------------------------------------------
// In-App Delivery GPS Arrival Detection (foreground-only, accuracy-gated)
// ---------------------------------------------------------------------------

export function isValidCoordinatePair(lat: unknown, lng: unknown): lat is number {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

export function calculateHaversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

export type GpsArrivalState =
  | 'en_route'
  | 'approaching'
  | 'near_destination'
  | 'gps_weak'
  | 'permission_denied'
  | 'gps_unavailable'
  | 'arrival_detected'
  | 'completed';

export interface ArrivalConfig {
  arrivalRadiusMeters: number; // Geofence threshold for arrival (default 75m)
  nearRadiusMeters: number; // "Near destination" threshold (default 200m)
  approachingRadiusMeters: number; // "Approaching" threshold (default 600m)
  maxAcceptableAccuracyMeters: number; // Reject fixes less accurate than this (default 100m)
  maxFixAgeMs: number; // Reject stale cached fixes older than this (default 15s)
  requiredConsecutiveFixes: number; // Debounce: consecutive valid fixes inside radius (default 3)
  maxJumpSpeedMps: number; // Reject implausible GPS teleport jumps (default 60 m/s = 216 km/h)
}

export const DEFAULT_ARRIVAL_CONFIG: ArrivalConfig = {
  arrivalRadiusMeters: 75,
  nearRadiusMeters: 200,
  approachingRadiusMeters: 600,
  maxAcceptableAccuracyMeters: 100,
  maxFixAgeMs: 15000,
  requiredConsecutiveFixes: 3,
  maxJumpSpeedMps: 60,
};

export interface ArrivalTrackerState {
  deliveryId: string;
  destination: { latitude: number; longitude: number };
  status: GpsArrivalState;
  consecutiveInsideCount: number;
  lastValidFix: GpsFix | null;
  lastDistanceMeters: number | null;
  lastAccuracyMeters: number | null;
  arrivalTriggered: boolean;
  arrivalTriggeredAt: number | null;
  arrivalFix: GpsFix | null;
  arrivalDistanceMeters: number | null;
  ignoredReason: string | null;
}

export function createArrivalTrackerState(input: {
  deliveryId: string;
  destination: { latitude: number; longitude: number };
  alreadyArrivedAt?: number | null;
  deliveryStatus?: string;
}): ArrivalTrackerState {
  const isDone = input.deliveryStatus === 'completed' || input.deliveryStatus === 'cancelled';
  const arrived = Boolean(input.alreadyArrivedAt);
  return {
    deliveryId: input.deliveryId,
    destination: {
      latitude: input.destination.latitude,
      longitude: input.destination.longitude,
    },
    status: isDone ? 'completed' : arrived ? 'arrival_detected' : 'en_route',
    consecutiveInsideCount: 0,
    lastValidFix: null,
    lastDistanceMeters: null,
    lastAccuracyMeters: null,
    arrivalTriggered: arrived,
    arrivalTriggeredAt: input.alreadyArrivedAt ?? null,
    arrivalFix: null,
    arrivalDistanceMeters: null,
    ignoredReason: null,
  };
}

export interface EvaluateArrivalFixResult {
  nextState: ArrivalTrackerState;
  didTriggerArrivalNow: boolean;
}

/**
 * Pure, deterministic, multi-fix debounced, accuracy-gated geofence evaluator.
 * NEVER auto-completes a delivery — only signals `didTriggerArrivalNow` once so the UI
 * can open the handover confirmation & payment capture workflow.
 */
export function evaluateArrivalFix(input: {
  state: ArrivalTrackerState;
  deliveryId: string;
  deliveryStatus: string;
  fix: GpsFix;
  nowMs?: number;
  config?: Partial<ArrivalConfig>;
}): EvaluateArrivalFixResult {
  const cfg: ArrivalConfig = { ...DEFAULT_ARRIVAL_CONFIG, ...(input.config || {}) };
  const now = input.nowMs ?? Date.now();
  const prev = input.state;

  // Never process fixes for a different delivery
  if (input.deliveryId !== prev.deliveryId) {
    return {
      nextState: { ...prev, ignoredReason: 'mismatched_delivery' },
      didTriggerArrivalNow: false,
    };
  }

  // Never trigger for completed or cancelled deliveries
  if (input.deliveryStatus === 'completed' || input.deliveryStatus === 'cancelled') {
    return {
      nextState: {
        ...prev,
        status: 'completed',
        consecutiveInsideCount: 0,
        ignoredReason: 'delivery_closed',
      },
      didTriggerArrivalNow: false,
    };
  }

  // Validate destination and incoming fix coordinates
  if (
    !isValidCoordinatePair(prev.destination.latitude, prev.destination.longitude) ||
    !isValidCoordinatePair(input.fix.latitude, input.fix.longitude)
  ) {
    return {
      nextState: {
        ...prev,
        status: 'gps_unavailable',
        consecutiveInsideCount: 0,
        ignoredReason: 'invalid_coordinates',
      },
      didTriggerArrivalNow: false,
    };
  }

  // Reject stale or cached fixes
  const fixAgeMs = now - input.fix.timestamp;
  if (input.fix.isCached || !Number.isFinite(input.fix.timestamp) || fixAgeMs > cfg.maxFixAgeMs) {
    return {
      nextState: {
        ...prev,
        consecutiveInsideCount: 0,
        ignoredReason: 'stale_fix',
      },
      didTriggerArrivalNow: false,
    };
  }

  // Reject future-dated fixes that indicate clock skew/spoofing beyond small tolerance
  if (fixAgeMs < -30000) {
    return {
      nextState: {
        ...prev,
        consecutiveInsideCount: 0,
        ignoredReason: 'invalid_timestamp',
      },
      didTriggerArrivalNow: false,
    };
  }

  const distMeters = calculateHaversineMeters(
    input.fix.latitude,
    input.fix.longitude,
    prev.destination.latitude,
    prev.destination.longitude
  );

  // Reject implausible accuracy / weak GPS signal
  const acc = input.fix.accuracyMeters;
  if (acc === null || !Number.isFinite(acc) || acc <= 0 || acc > cfg.maxAcceptableAccuracyMeters) {
    return {
      nextState: {
        ...prev,
        status: prev.arrivalTriggered ? 'arrival_detected' : 'gps_weak',
        consecutiveInsideCount: 0,
        lastDistanceMeters: distMeters,
        lastAccuracyMeters: acc,
        ignoredReason: 'weak_accuracy',
      },
      didTriggerArrivalNow: false,
    };
  }

  // Reject implausible GPS teleport jumps relative to previous valid fix
  if (prev.lastValidFix) {
    const dtSec = (input.fix.timestamp - prev.lastValidFix.timestamp) / 1000;
    if (dtSec > 0) {
      const jumpDist = calculateHaversineMeters(
        prev.lastValidFix.latitude,
        prev.lastValidFix.longitude,
        input.fix.latitude,
        input.fix.longitude
      );
      const speedMps = jumpDist / dtSec;
      if (jumpDist > 150 && speedMps > cfg.maxJumpSpeedMps) {
        return {
          nextState: {
            ...prev,
            consecutiveInsideCount: 0,
            lastAccuracyMeters: acc,
            ignoredReason: 'gps_jump',
          },
          didTriggerArrivalNow: false,
        };
      }
    }
  }

  // Reject older out-of-order fixes
  if (prev.lastValidFix && input.fix.timestamp < prev.lastValidFix.timestamp) {
    return {
      nextState: { ...prev, ignoredReason: 'out_of_order_fix' },
      didTriggerArrivalNow: false,
    };
  }

  // Once arrival has already triggered for this delivery, remain idempotent (do not re-open/spam)
  // while still updating live distance/accuracy for map display.
  if (prev.arrivalTriggered) {
    return {
      nextState: {
        ...prev,
        status: 'arrival_detected',
        lastValidFix: input.fix,
        lastDistanceMeters: distMeters,
        lastAccuracyMeters: acc,
        ignoredReason: null,
      },
      didTriggerArrivalNow: false,
    };
  }

  const insideRadius = distMeters <= cfg.arrivalRadiusMeters;
  const nextConsecutive = insideRadius ? prev.consecutiveInsideCount + 1 : 0;

  if (nextConsecutive >= cfg.requiredConsecutiveFixes) {
    return {
      nextState: {
        ...prev,
        status: 'arrival_detected',
        consecutiveInsideCount: nextConsecutive,
        lastValidFix: input.fix,
        lastDistanceMeters: distMeters,
        lastAccuracyMeters: acc,
        arrivalTriggered: true,
        arrivalTriggeredAt: now,
        arrivalFix: input.fix,
        arrivalDistanceMeters: distMeters,
        ignoredReason: null,
      },
      didTriggerArrivalNow: true,
    };
  }

  let status: GpsArrivalState = 'en_route';
  if (distMeters <= cfg.nearRadiusMeters) status = 'near_destination';
  else if (distMeters <= cfg.approachingRadiusMeters) status = 'approaching';

  return {
    nextState: {
      ...prev,
      status,
      consecutiveInsideCount: nextConsecutive,
      lastValidFix: input.fix,
      lastDistanceMeters: distMeters,
      lastAccuracyMeters: acc,
      ignoredReason: null,
    },
    didTriggerArrivalNow: false,
  };
}

export interface WatchGpsHandle {
  stop: () => void;
}

/**
 * Starts a foreground-only continuous GPS watch using navigator.geolocation.watchPosition().
 * Always call handle.stop() on delivery switch, completion, cancellation, or unmount.
 */
export function watchRiderPosition(callbacks: {
  onFix: (fix: GpsFix) => void;
  onError: (error: { kind: GpsErrorKind; message: string }) => void;
  timeoutMs?: number;
}): WatchGpsHandle {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    callbacks.onError({
      kind: 'unsupported',
      message: 'Location services are not supported on this device or browser.',
    });
    return { stop: () => {} };
  }

  let stopped = false;
  const watchId = navigator.geolocation.watchPosition(
    (pos) => {
      if (stopped) return;
      const accuracy = Number.isFinite(pos.coords.accuracy) ? Math.round(pos.coords.accuracy) : null;
      const fix: GpsFix = {
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
        accuracyMeters: accuracy,
        timestamp: pos.timestamp || Date.now(),
        isCached: false,
      };
      storeLastKnownFix(fix);
      callbacks.onFix(fix);
    },
    (err) => {
      if (stopped) return;
      let kind: GpsErrorKind = 'unknown';
      let message = 'Unable to track live GPS position.';
      if (err.code === err.PERMISSION_DENIED) {
        kind = 'permission_denied';
        message = 'Location permission denied. Enable foreground location access to detect arrival automatically, or confirm arrival manually.';
      } else if (err.code === err.POSITION_UNAVAILABLE) {
        kind = 'position_unavailable';
        message = 'GPS signal unavailable. Move to an open area or confirm arrival manually.';
      } else if (err.code === err.TIMEOUT) {
        kind = 'timeout';
        message = 'Waiting for a fresh GPS fix...';
      }
      callbacks.onError({ kind, message });
    },
    {
      enableHighAccuracy: true,
      timeout: callbacks.timeoutMs ?? 20000,
      maximumAge: 0,
    }
  );

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      try {
        navigator.geolocation.clearWatch(watchId);
      } catch {
        // Ignore clearWatch cleanup errors in synthetic environments
      }
    },
  };
}

