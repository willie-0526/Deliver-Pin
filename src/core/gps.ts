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
