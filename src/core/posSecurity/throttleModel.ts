/**
 * DeliverPin POS Escape PIN — Phase A Deterministic Throttle State Model
 *
 * Mirrors `android/app/src/main/java/com/deliverpin/app/possecurity/PosThrottleStore.kt`
 * purely for automated specification testing in Node.js (since this container has no
 * Kotlin/Gradle toolchain).
 *
 * IMPORTANT: This module is NOT tamper-proof browser rate-limit enforcement.
 * Authoritative browser & backend throttling requires Phase B (`spring-shuttle-94flp` upgrade).
 */

export const MAX_LOCAL_LOCKOUT_MS = 24 * 60 * 60 * 1000; // 24 hours
export const THROTTLE_SCHEMA_VERSION = 1;

export type LocalThrottleStatus =
  | 'OK'
  | 'LOCKED_OUT'
  | 'HARD_LOCKED_REAUTH_REQUIRED'
  | 'UNENROLLED_KEY_LOST'
  | 'UNENROLLED';

export interface LocalThrottleState {
  schemaVersion: number;
  failedAttempts: number;
  remainingLockoutMs: number;
  lastElapsedRealtimeMs: number;
  lastBootCount: number;
  lastWallClockMs: number;
  lastVerifiedServerTimeMs: number;
  lockoutActive: boolean;
  clockRollbackDetected: boolean;
  status: LocalThrottleStatus;
}

export function computeProgressiveLockoutMs(failedAttempts: number): number {
  if (failedAttempts < 5) return 0;
  if (failedAttempts === 5) return 60_000; // 1 min
  if (failedAttempts === 6) return 5 * 60_000; // 5 min
  if (failedAttempts === 7) return 15 * 60_000; // 15 min
  if (failedAttempts === 8) return 60 * 60_000; // 1 hr
  if (failedAttempts === 9) return 6 * 60 * 60_000; // 6 hr
  return MAX_LOCAL_LOCKOUT_MS; // 24 hr hard cap
}

export type ThrottleLoadObservation =
  | { kind: 'not_enrolled'; nowElapsedMs: number; nowBootCount: number; nowWallMs: number }
  | { kind: 'enrolled_key_lost'; nowElapsedMs: number; nowBootCount: number; nowWallMs: number }
  | { kind: 'enrolled_file_missing'; nowElapsedMs: number; nowBootCount: number; nowWallMs: number }
  | { kind: 'enrolled_corrupted_tag'; nowElapsedMs: number; nowBootCount: number; nowWallMs: number }
  | { kind: 'enrolled_bad_schema'; nowElapsedMs: number; nowBootCount: number; nowWallMs: number }
  | {
      kind: 'enrolled_ok';
      stored: LocalThrottleState;
      nowElapsedMs: number;
      nowBootCount: number;
      nowWallMs: number;
      verifiedServerNowMs?: number;
      interruptedTempFilePresent?: boolean;
    };

function hardLocked(nowElapsedMs: number, nowBootCount: number, nowWallMs: number): LocalThrottleState {
  return {
    schemaVersion: THROTTLE_SCHEMA_VERSION,
    failedAttempts: 10,
    remainingLockoutMs: MAX_LOCAL_LOCKOUT_MS,
    lastElapsedRealtimeMs: nowElapsedMs,
    lastBootCount: nowBootCount,
    lastWallClockMs: nowWallMs,
    lastVerifiedServerTimeMs: 0,
    lockoutActive: true,
    clockRollbackDetected: false,
    status: 'HARD_LOCKED_REAUTH_REQUIRED',
  };
}

export function evaluateThrottleLoad(obs: ThrottleLoadObservation): LocalThrottleState {
  if (obs.kind === 'not_enrolled') {
    return {
      schemaVersion: THROTTLE_SCHEMA_VERSION,
      failedAttempts: 0,
      remainingLockoutMs: 0,
      lastElapsedRealtimeMs: obs.nowElapsedMs,
      lastBootCount: obs.nowBootCount,
      lastWallClockMs: obs.nowWallMs,
      lastVerifiedServerTimeMs: 0,
      lockoutActive: false,
      clockRollbackDetected: false,
      status: 'UNENROLLED',
    };
  }
  if (obs.kind === 'enrolled_key_lost') {
    return {
      ...hardLocked(obs.nowElapsedMs, obs.nowBootCount, obs.nowWallMs),
      status: 'UNENROLLED_KEY_LOST',
    };
  }
  if (
    obs.kind === 'enrolled_file_missing' ||
    obs.kind === 'enrolled_corrupted_tag' ||
    obs.kind === 'enrolled_bad_schema'
  ) {
    return hardLocked(obs.nowElapsedMs, obs.nowBootCount, obs.nowWallMs);
  }

  const prev = obs.stored;
  if (prev.schemaVersion !== THROTTLE_SCHEMA_VERSION) {
    return hardLocked(obs.nowElapsedMs, obs.nowBootCount, obs.nowWallMs);
  }
  if (prev.status === 'HARD_LOCKED_REAUTH_REQUIRED') {
    return {
      ...prev,
      lockoutActive: true,
      lastElapsedRealtimeMs: obs.nowElapsedMs,
      lastBootCount: obs.nowBootCount,
      lastWallClockMs: Math.max(obs.nowWallMs, prev.lastWallClockMs),
    };
  }

  const rollback = obs.nowWallMs < prev.lastWallClockMs;
  let remaining = Math.min(MAX_LOCAL_LOCKOUT_MS, Math.max(0, prev.remainingLockoutMs));
  let latestServer = prev.lastVerifiedServerTimeMs;

  const sameBoot =
    obs.nowBootCount !== -1 &&
    obs.nowBootCount === prev.lastBootCount &&
    obs.nowElapsedMs >= prev.lastElapsedRealtimeMs;

  if (remaining > 0) {
    if (sameBoot) {
      remaining = Math.max(0, remaining - (obs.nowElapsedMs - prev.lastElapsedRealtimeMs));
    } else if (
      obs.verifiedServerNowMs !== undefined &&
      prev.lastVerifiedServerTimeMs > 0 &&
      obs.verifiedServerNowMs > prev.lastVerifiedServerTimeMs
    ) {
      remaining = Math.max(0, remaining - (obs.verifiedServerNowMs - prev.lastVerifiedServerTimeMs));
    }
    // Offline reboot / missing BOOT_COUNT / elapsed jump backward: FAIL CLOSED (no shortening)
  }

  if (obs.verifiedServerNowMs !== undefined && obs.verifiedServerNowMs > latestServer) {
    latestServer = obs.verifiedServerNowMs;
  }

  const active = remaining > 0;
  return {
    ...prev,
    remainingLockoutMs: remaining,
    lastElapsedRealtimeMs: obs.nowElapsedMs,
    lastBootCount: obs.nowBootCount,
    lastWallClockMs: Math.max(obs.nowWallMs, prev.lastWallClockMs),
    lastVerifiedServerTimeMs: latestServer,
    lockoutActive: active,
    clockRollbackDetected: prev.clockRollbackDetected || rollback,
    status: active ? 'LOCKED_OUT' : 'OK',
  };
}

export function applyFailedAttempt(current: LocalThrottleState): LocalThrottleState {
  if (
    current.status === 'HARD_LOCKED_REAUTH_REQUIRED' ||
    current.status === 'UNENROLLED_KEY_LOST' ||
    current.status === 'UNENROLLED'
  ) {
    return current;
  }
  const failedAttempts = Math.min(1000, current.failedAttempts + 1);
  const penalty = Math.min(MAX_LOCAL_LOCKOUT_MS, computeProgressiveLockoutMs(failedAttempts));
  const remainingLockoutMs = Math.max(current.remainingLockoutMs, penalty);
  return {
    ...current,
    failedAttempts,
    remainingLockoutMs,
    lockoutActive: remainingLockoutMs > 0,
    status: remainingLockoutMs > 0 ? 'LOCKED_OUT' : 'OK',
  };
}
