/**
 * DeliverPin POS Security Escalation & Strict Google Recovery Engine
 *
 * Implements failed-attempt escalation, persistent mandatory Google Account
 * recovery state, strict Firebase identity verification, offline failure
 * handling, and post-recovery membership/role revalidation without paid
 * infrastructure (no Blaze, no Identity Platform, no Cloud KMS).
 *
 * HONEST LIMITATIONS (Documented for security reviewers):
 * - On Google AI Studio / Firebase Starter Tier, authentication verification
 *   runs in the client SDK using Firebase Auth's official Google Sign-In flow
 *   (`signInWithPopup` + `getIdTokenResult(true)`).
 * - Google controls whether a password, passkey, or 2-Step Verification prompt
 *   is displayed. DeliverPin never asks for, stores, logs, or simulates Gmail
 *   passwords and cannot claim to force both password and 2SV on every attempt.
 * - On web browsers, localStorage and IndexedDB cannot stop a determined user
 *   with DevTools/device-owner access from modifying local state. On Android,
 *   local vault & throttle state remain backed by PosLocalAccessManager.kt and
 *   Android Keystore.
 */

import {
  normalizeStaffPermissions,
  OWNER_PERMISSIONS,
  RIDER_PERMISSIONS,
  type BusinessMembership,
  type MemberRole,
  type StaffPermissions,
} from '../types';
import type { KeyValueStorageAdapter } from './posAccessService';

/**
 * Progressive cooldown starts at attempt 5 (60s, 5m, 15m).
 * Reaching attempt 8 triggers Mandatory Google Authentication Recovery
 * for authenticated accounts with a linked Google provider.
 */
export const POS_ESCALATION_THRESHOLD = 8;

/**
 * Maximum age of a Firebase `auth_time` claim accepted for fresh Google
 * recovery verification (5 minutes).
 */
export const AUTH_FRESHNESS_MAX_AGE_MS = 5 * 60 * 1000;

/**
 * Allowed forward clock skew when validating `auth_time` against local clock.
 */
export const AUTH_FUTURE_SKEW_MS = 60 * 1000;

/**
 * Deduplication window to prevent repeated forced-logout loops from disrupting
 * legitimate owners while keeping counters and mandatory recovery active.
 */
export const FORCED_LOGOUT_DEDUP_WINDOW_MS = 15 * 1000;

/**
 * Base cooldown after repeated failed Google recovery attempts (doubles up to 60s).
 */
export const RECOVERY_ATTEMPT_BASE_COOLDOWN_MS = 5 * 1000;
export const RECOVERY_ATTEMPT_MAX_COOLDOWN_MS = 60 * 1000;

export const POS_LINKED_IDENTITY_KEY = 'dp_pos_linked_identity_v1';
export const POS_RECOVERY_STATE_KEY = 'dp_pos_recovery_v1';

export type PosRecoveryReason =
  | 'failed_attempts_exceeded'
  | 'recovery_required'
  | 'forced_reauth';

export interface LinkedGoogleIdentity {
  firebaseUid: string;
  googleProviderUid: string;
  email: string;
  businessId: string;
  role: MemberRole;
  capturedAtMs: number;
}

export interface PosRecoveryState {
  schemaVersion: 1;
  active: boolean;
  businessId: string;
  businessName: string;
  expectedUid: string;
  expectedGoogleProviderUid: string;
  expectedEmail: string;
  previousRole: MemberRole;
  reason: PosRecoveryReason;
  escalatedAtMs: number;
  failedAttempts: number;
  cooldownUntilMs: number;
  lastForcedLogoutAtMs: number;
  recoveryAttempts: number;
  lastRecoveryAttemptAtMs: number;
  lastError: string | null;
  /**
   * True after Google recovery completes until the user enters a valid POS
   * passcode again or an Owner explicitly sets up/resets the passcode.
   */
  pendingPasscodeReverify: boolean;
}

export interface GoogleProviderInfoLike {
  providerId: string;
  uid?: string | null;
  email?: string | null;
}

export interface FirebaseUserLike {
  uid: string;
  email?: string | null;
  isAnonymous?: boolean;
  providerData: GoogleProviderInfoLike[];
}

export interface IdTokenResultLike {
  signInProvider?: string | null;
  authTime?: string | number | null;
  expirationTime?: string | number | null;
}

export type RecoveryIdentityRejectionCode =
  | 'offline'
  | 'missing_recovery_state'
  | 'missing_user'
  | 'account_anonymous'
  | 'uid_mismatch'
  | 'google_not_linked'
  | 'google_identity_mismatch'
  | 'wrong_provider'
  | 'missing_auth_time'
  | 'stale_auth'
  | 'expired_token'
  | 'clock_skew';

export type RecoveryIdentityValidationResult =
  | {
      ok: true;
      firebaseUid: string;
      googleProviderUid: string;
      email: string;
      authTimeMs: number;
    }
  | {
      ok: false;
      code: RecoveryIdentityRejectionCode;
      message: string;
    };

function getDefaultStorage(): KeyValueStorageAdapter | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function extractGoogleProvider(
  user: Pick<FirebaseUserLike, 'providerData'> | null | undefined
): GoogleProviderInfoLike | null {
  if (!user || !Array.isArray(user.providerData)) return null;
  const entry = user.providerData.find(
    (p) => p && p.providerId === 'google.com' && typeof p.uid === 'string' && p.uid.trim().length > 0
  );
  return entry || null;
}

export function hasLinkedGoogleProvider(
  user: Pick<FirebaseUserLike, 'providerData'> | null | undefined
): boolean {
  return extractGoogleProvider(user) !== null;
}

export function parseTokenTimestampMs(value: string | number | null | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Handle Unix seconds vs milliseconds cleanly
    return value > 10_000_000_000 ? value : value * 1000;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function saveLinkedGoogleIdentity(
  identity: LinkedGoogleIdentity,
  storage?: KeyValueStorageAdapter | null
): void {
  const store = storage !== undefined ? storage : getDefaultStorage();
  if (!store) return;
  try {
    store.setItem(POS_LINKED_IDENTITY_KEY, JSON.stringify(identity));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadLinkedGoogleIdentity(
  storage?: KeyValueStorageAdapter | null
): LinkedGoogleIdentity | null {
  const store = storage !== undefined ? storage : getDefaultStorage();
  if (!store) return null;
  try {
    const raw = store.getItem(POS_LINKED_IDENTITY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LinkedGoogleIdentity>;
    if (
      typeof parsed.firebaseUid !== 'string' ||
      !parsed.firebaseUid ||
      typeof parsed.googleProviderUid !== 'string' ||
      !parsed.googleProviderUid ||
      typeof parsed.businessId !== 'string' ||
      !parsed.businessId
    ) {
      return null;
    }
    return {
      firebaseUid: parsed.firebaseUid,
      googleProviderUid: parsed.googleProviderUid,
      email: typeof parsed.email === 'string' ? parsed.email : '',
      businessId: parsed.businessId,
      role:
        parsed.role === 'owner' || parsed.role === 'staff' || parsed.role === 'rider'
          ? parsed.role
          : 'staff',
      capturedAtMs: typeof parsed.capturedAtMs === 'number' ? parsed.capturedAtMs : 0,
    };
  } catch {
    return null;
  }
}

export function savePosRecoveryState(
  state: PosRecoveryState,
  storage?: KeyValueStorageAdapter | null
): void {
  const store = storage !== undefined ? storage : getDefaultStorage();
  if (!store) return;
  try {
    store.setItem(POS_RECOVERY_STATE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadPosRecoveryState(
  storage?: KeyValueStorageAdapter | null
): PosRecoveryState | null {
  const store = storage !== undefined ? storage : getDefaultStorage();
  if (!store) return null;
  try {
    const raw = store.getItem(POS_RECOVERY_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PosRecoveryState>;
    if (
      parsed.schemaVersion !== 1 ||
      typeof parsed.active !== 'boolean' ||
      typeof parsed.businessId !== 'string' ||
      !parsed.businessId
    ) {
      return null;
    }
    return {
      schemaVersion: 1,
      active: parsed.active,
      businessId: parsed.businessId,
      businessName: typeof parsed.businessName === 'string' ? parsed.businessName : 'DeliverPin Business',
      expectedUid: typeof parsed.expectedUid === 'string' ? parsed.expectedUid : '',
      expectedGoogleProviderUid:
        typeof parsed.expectedGoogleProviderUid === 'string'
          ? parsed.expectedGoogleProviderUid
          : '',
      expectedEmail: typeof parsed.expectedEmail === 'string' ? parsed.expectedEmail : '',
      previousRole:
        parsed.previousRole === 'owner' ||
        parsed.previousRole === 'staff' ||
        parsed.previousRole === 'rider'
          ? parsed.previousRole
          : 'staff',
      reason:
        parsed.reason === 'failed_attempts_exceeded' ||
        parsed.reason === 'recovery_required' ||
        parsed.reason === 'forced_reauth'
          ? parsed.reason
          : 'failed_attempts_exceeded',
      escalatedAtMs: typeof parsed.escalatedAtMs === 'number' ? parsed.escalatedAtMs : 0,
      failedAttempts: typeof parsed.failedAttempts === 'number' ? parsed.failedAttempts : 0,
      cooldownUntilMs: typeof parsed.cooldownUntilMs === 'number' ? parsed.cooldownUntilMs : 0,
      lastForcedLogoutAtMs:
        typeof parsed.lastForcedLogoutAtMs === 'number' ? parsed.lastForcedLogoutAtMs : 0,
      recoveryAttempts: typeof parsed.recoveryAttempts === 'number' ? parsed.recoveryAttempts : 0,
      lastRecoveryAttemptAtMs:
        typeof parsed.lastRecoveryAttemptAtMs === 'number' ? parsed.lastRecoveryAttemptAtMs : 0,
      lastError: typeof parsed.lastError === 'string' ? parsed.lastError : null,
      pendingPasscodeReverify: Boolean(parsed.pendingPasscodeReverify),
    };
  } catch {
    return null;
  }
}

export function clearPosRecoveryState(storage?: KeyValueStorageAdapter | null): void {
  const store = storage !== undefined ? storage : getDefaultStorage();
  if (!store) return;
  try {
    store.removeItem(POS_RECOVERY_STATE_KEY);
  } catch {
    // Ignore storage error
  }
}

export function shouldTriggerPosEscalation(params: {
  failedAttempts: number;
  hasLinkedAuthAccount: boolean;
  threshold?: number;
}): boolean {
  if (!params.hasLinkedAuthAccount) return false;
  const threshold = params.threshold ?? POS_ESCALATION_THRESHOLD;
  return params.failedAttempts >= threshold;
}

export function canTriggerForcedLogout(params: {
  currentState: PosRecoveryState | null;
  nowMs: number;
  dedupWindowMs?: number;
}): boolean {
  const windowMs = params.dedupWindowMs ?? FORCED_LOGOUT_DEDUP_WINDOW_MS;
  const prev = params.currentState;
  if (!prev || !prev.active) return true;
  if (prev.lastForcedLogoutAtMs <= 0) return true;
  return params.nowMs - prev.lastForcedLogoutAtMs >= windowMs;
}

export function buildPosRecoveryState(params: {
  businessId: string;
  businessName: string;
  expectedUid: string;
  expectedGoogleProviderUid: string;
  expectedEmail: string;
  previousRole: MemberRole;
  reason: PosRecoveryReason;
  failedAttempts: number;
  cooldownUntilMs?: number;
  nowMs?: number;
  existing?: PosRecoveryState | null;
}): PosRecoveryState {
  const nowMs = params.nowMs ?? Date.now();
  const prev = params.existing;
  // Preserve higher failed-attempt count and original escalation timestamp if already active
  const preserveExisting = Boolean(
    prev && prev.active && prev.businessId === params.businessId && prev.expectedUid === params.expectedUid
  );
  return {
    schemaVersion: 1,
    active: true,
    businessId: params.businessId,
    businessName: params.businessName || prev?.businessName || 'DeliverPin Business',
    expectedUid: params.expectedUid,
    expectedGoogleProviderUid: params.expectedGoogleProviderUid,
    expectedEmail: params.expectedEmail,
    previousRole: preserveExisting && prev ? prev.previousRole : params.previousRole,
    reason: params.reason,
    escalatedAtMs: preserveExisting && prev ? Math.min(prev.escalatedAtMs, nowMs) : nowMs,
    failedAttempts: Math.max(params.failedAttempts, preserveExisting && prev ? prev.failedAttempts : 0),
    cooldownUntilMs: Math.max(params.cooldownUntilMs ?? 0, preserveExisting && prev ? prev.cooldownUntilMs : 0),
    lastForcedLogoutAtMs: nowMs,
    recoveryAttempts: preserveExisting && prev ? prev.recoveryAttempts : 0,
    lastRecoveryAttemptAtMs: preserveExisting && prev ? prev.lastRecoveryAttemptAtMs : 0,
    lastError: preserveExisting && prev ? prev.lastError : null,
    pendingPasscodeReverify: true,
  };
}

export function recordFailedRecoveryAttempt(
  state: PosRecoveryState,
  errorMessage: string,
  nowMs: number = Date.now()
): PosRecoveryState {
  const nextAttempts = state.recoveryAttempts + 1;
  const backoffMs = Math.min(
    RECOVERY_ATTEMPT_MAX_COOLDOWN_MS,
    nextAttempts >= 2 ? RECOVERY_ATTEMPT_BASE_COOLDOWN_MS * Math.pow(2, nextAttempts - 2) : 0
  );
  return {
    ...state,
    active: true,
    recoveryAttempts: nextAttempts,
    lastRecoveryAttemptAtMs: nowMs,
    cooldownUntilMs: Math.max(state.cooldownUntilMs, nowMs + backoffMs),
    lastError: errorMessage,
    pendingPasscodeReverify: true,
  };
}

export function getRecoveryCooldownRemainingMs(
  state: PosRecoveryState | null | undefined,
  nowMs: number = Date.now()
): number {
  if (!state || !state.active) return 0;
  // Never allow a backward clock jump to bypass recovery backoff; use only positive remaining delta
  return Math.max(0, state.cooldownUntilMs - nowMs);
}

/**
 * Strictly validates that a freshly completed Firebase Google authentication
 * event matches the originally linked DeliverPin account. Email matching alone
 * is NEVER accepted.
 */
export function validateRecoveryIdentity(params: {
  firebaseUser: FirebaseUserLike | null | undefined;
  idTokenResult: IdTokenResultLike | null | undefined;
  recoveryState: PosRecoveryState | null | undefined;
  isOnline: boolean;
  nowMs?: number;
  maxAuthAgeMs?: number;
}): RecoveryIdentityValidationResult {
  const nowMs = params.nowMs ?? Date.now();
  const maxAuthAgeMs = params.maxAuthAgeMs ?? AUTH_FRESHNESS_MAX_AGE_MS;

  if (!params.isOnline) {
    return {
      ok: false,
      code: 'offline',
      message: 'An active internet connection is required to verify your Google account and restore access.',
    };
  }

  const rs = params.recoveryState;
  if (!rs || !rs.active || !rs.expectedUid || !rs.expectedGoogleProviderUid) {
    return {
      ok: false,
      code: 'missing_recovery_state',
      message: 'No linked Google recovery identity is recorded for this account.',
    };
  }

  const user = params.firebaseUser;
  if (!user || !user.uid) {
    return {
      ok: false,
      code: 'missing_user',
      message: 'Google sign-in did not return an authenticated account.',
    };
  }

  if (user.isAnonymous) {
    return {
      ok: false,
      code: 'account_anonymous',
      message: 'Anonymous sessions cannot recover POS access. Sign in with the linked Google account.',
    };
  }

  // 1. Firebase Auth UID must match the original signed-in account
  if (user.uid !== rs.expectedUid) {
    return {
      ok: false,
      code: 'uid_mismatch',
      message:
        'This Google account does not match the DeliverPin account that was locked. Sign in with the original linked Google account.',
    };
  }

  // 2. User must still have a linked google.com provider entry
  const googleProvider = extractGoogleProvider(user);
  if (!googleProvider || !googleProvider.uid) {
    return {
      ok: false,
      code: 'google_not_linked',
      message:
        'No Google provider is linked to this DeliverPin account. Recovery requires the originally linked Google account.',
    };
  }

  // 3. Google provider UID must match strictly (never email alone!)
  if (googleProvider.uid !== rs.expectedGoogleProviderUid) {
    return {
      ok: false,
      code: 'google_identity_mismatch',
      message:
        'The Google identity returned does not match the originally linked Google account ID.',
    };
  }

  // 4. Active sign-in method must be google.com (reject password or other providers)
  const token = params.idTokenResult;
  if (!token || token.signInProvider !== 'google.com') {
    return {
      ok: false,
      code: 'wrong_provider',
      message: 'Recovery requires authentication through Google Sign-In only.',
    };
  }

  // 5. Verify fresh authentication time strictly after escalation and within freshness window
  const authTimeMs = parseTokenTimestampMs(token.authTime);
  if (authTimeMs === null) {
    return {
      ok: false,
      code: 'missing_auth_time',
      message: 'Could not verify when this Google sign-in occurred. Please try again.',
    };
  }
  if (authTimeMs > nowMs + AUTH_FUTURE_SKEW_MS) {
    return {
      ok: false,
      code: 'clock_skew',
      message: 'Device clock appears ahead of server authentication time. Check your date & time and try again.',
    };
  }
  if (authTimeMs < rs.escalatedAtMs) {
    return {
      ok: false,
      code: 'stale_auth',
      message:
        'A saved offline sign-in session cannot be used for recovery. Please complete a fresh Google Sign-In.',
    };
  }
  if (nowMs - authTimeMs > maxAuthAgeMs) {
    return {
      ok: false,
      code: 'expired_token',
      message: 'Google authentication expired before recovery completed. Please sign in with Google again.',
    };
  }

  // 6. Verify token has not already expired
  const expMs = parseTokenTimestampMs(token.expirationTime);
  if (expMs !== null && expMs <= nowMs) {
    return {
      ok: false,
      code: 'expired_token',
      message: 'Your Google session token expired. Please sign in with Google again.',
    };
  }

  return {
    ok: true,
    firebaseUid: user.uid,
    googleProviderUid: googleProvider.uid,
    email: googleProvider.email || user.email || rs.expectedEmail,
    authTimeMs,
  };
}

export interface MembershipRevalidationResult {
  ok: boolean;
  membership?: BusinessMembership;
  effectivePermissions?: StaffPermissions;
  roleChanged?: boolean;
  reason?: 'membership_missing' | 'membership_inactive' | 'role_elevation_blocked';
  message?: string;
}

const ROLE_RANK: Record<MemberRole, number> = {
  rider: 1,
  staff: 2,
  owner: 3,
};

/**
 * Revalidates the recovered user's access to the original business workspace
 * without ever silently elevating Staff or Rider privileges.
 */
export function revalidateRecoveredMembership(params: {
  memberships: BusinessMembership[];
  expectedBusinessId: string;
  previousRole: MemberRole;
}): MembershipRevalidationResult {
  const match = params.memberships.find((m) => m.businessId === params.expectedBusinessId);
  if (!match) {
    return {
      ok: false,
      reason: 'membership_missing',
      message: 'You no longer have access to this business workspace.',
    };
  }
  if (match.status !== 'active' || Boolean(match.removedAt)) {
    return {
      ok: false,
      reason: 'membership_inactive',
      message: 'Your membership for this business is no longer active. Contact the business Owner.',
    };
  }

  const prevRank = ROLE_RANK[params.previousRole] ?? 0;
  const nextRank = ROLE_RANK[match.role] ?? 0;
  if (nextRank > prevRank) {
    return {
      ok: false,
      reason: 'role_elevation_blocked',
      message:
        'Your business role changed during recovery. Access restoration requires a standard fresh sign-in for safety.',
    };
  }

  const effectivePermissions: StaffPermissions =
    match.role === 'owner'
      ? { ...OWNER_PERMISSIONS }
      : match.role === 'rider'
        ? { ...RIDER_PERMISSIONS }
        : normalizeStaffPermissions(match.permissions);

  return {
    ok: true,
    membership: match,
    effectivePermissions,
    roleChanged: match.role !== params.previousRole,
  };
}

export function mapFirebaseRecoveryAuthError(err: unknown): {
  cancelled: boolean;
  message: string;
} {
  const code =
    typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string'
      ? err.code
      : '';
  const rawMsg = err instanceof Error ? err.message : '';

  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return {
      cancelled: true,
      message: 'Google Sign-In was cancelled. Mandatory recovery remains active.',
    };
  }
  if (code === 'auth/popup-blocked') {
    return {
      cancelled: false,
      message: 'The Google Sign-In popup was blocked by your browser. Allow popups and try again.',
    };
  }
  if (code === 'auth/network-request-failed') {
    return {
      cancelled: false,
      message: 'Network error while verifying your Google account. Check your connection and try again.',
    };
  }
  if (code === 'auth/user-disabled') {
    return {
      cancelled: false,
      message: 'This Google/DeliverPin account has been disabled. Contact support or your administrator.',
    };
  }
  if (code === 'auth/user-token-expired' || code === 'auth/requires-recent-login') {
    return {
      cancelled: false,
      message: 'Your Google credentials expired. Sign in with Google again to continue.',
    };
  }
  if (code === 'auth/too-many-requests') {
    return {
      cancelled: false,
      message: 'Too many sign-in attempts right now. Wait a moment before trying Google Sign-In again.',
    };
  }
  if (code === 'auth/credential-already-in-use') {
    return {
      cancelled: false,
      message: 'That Google account is already linked to a different DeliverPin user.',
    };
  }
  if (code === 'auth/provider-already-linked') {
    return {
      cancelled: false,
      message: 'A Google account is already linked to this DeliverPin profile.',
    };
  }
  if (rawMsg.toLowerCase().includes('popup-closed')) {
    return {
      cancelled: true,
      message: 'Google Sign-In was cancelled. Mandatory recovery remains active.',
    };
  }
  return {
    cancelled: false,
    message: rawMsg || 'Google verification failed. Please try again.',
  };
}
