/**
 * DeliverPin Device-Local POS Security Service & State Machine
 *
 * Architecture (Zero Paid Infrastructure — No Cloud KMS / No Blaze / No firebase-admin):
 * - Business-and-device-scoped credential vault keyed by sanitized `businessId`.
 * - On Android WebView host (`window.DeliverPinPosSecurity`): delegates hashing,
 *   AndroidKeyStore AES-256-GCM wrapping, constant-time compare, and monotonic
 *   throttle persistence to Kotlin (`PosLocalAccessManager.kt`). Honestly reports
 *   TEE/StrongBox vs software-backed security from `KeyInfo`.
 * - On Web / Desktop browsers (lower-assurance fallback): uses Web Crypto API
 *   `PBKDF2` + `SHA-256` (310,000 iterations, 32-byte CSPRNG salt, 32-byte output)
 *   with constant-time comparison (`constantTimeEqualBytes`). NEVER stores plaintext
 *   credentials in localStorage, sessionStorage, IndexedDB, Firestore, or logs.
 *   Honestly labeled `web_lower_assurance` (not hardware-backed; not immune to
 *   browser DevTools or device owners).
 *
 * State Machine:
 *   NOT_CONFIGURED -> LOCKED -> VERIFYING -> UNLOCKED
 *                  -> TEMPORARILY_LOCKED (after 5+ failed attempts, progressive up to 24h)
 *                  -> RECOVERY_REQUIRED (corruption, missing record, clock tamper, or Keystore invalidation)
 */

import {
  validatePosCredential,
  type PosAssuranceTier,
  type PosCredentialMode,
} from './pinPolicy';
import { computeProgressiveLockoutMs, MAX_LOCAL_LOCKOUT_MS } from './throttleModel';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  constantTimeEqualBytes,
} from './transcript';

export type PosLockState =
  | 'NOT_CONFIGURED'
  | 'LOCKED'
  | 'UNLOCKED'
  | 'VERIFYING'
  | 'TEMPORARILY_LOCKED'
  | 'RECOVERY_REQUIRED';

export type PosAutoLockSeconds = 0 | 30 | 60 | 300 | 900 | -1;

export interface PosSecurityPolicy {
  requireOnEnter: boolean;
  requireOnExit: boolean;
  lockOnBackground: boolean;
  autoLockSeconds: PosAutoLockSeconds;
}

export const DEFAULT_POS_SECURITY_POLICY: PosSecurityPolicy = {
  requireOnEnter: true,
  requireOnExit: false,
  lockOnBackground: true,
  autoLockSeconds: 60,
};

export const POS_PBKDF2_ITERATIONS = 310_000;
export const POS_FAILED_ATTEMPT_ESCALATION_THRESHOLD = 8;
const POS_SALT_BYTES = 32;
const POS_HASH_BYTES = 32;
const VERIFIER_SCHEMA_VERSION = 1;
const POLICY_STORAGE_PREFIX = 'dp_pos_policy_v1_';
const WEB_VAULT_STORAGE_PREFIX = 'dp_pos_vault_v1_';
const WEB_THROTTLE_STORAGE_PREFIX = 'dp_pos_throttle_v1_';
const BUSINESS_ID_SAFE_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

export interface PosSecurityStatus {
  businessId: string;
  state: PosLockState;
  configured: boolean;
  mode: PosCredentialMode | null;
  platform: 'android_native' | 'web_browser';
  assuranceTier: PosAssuranceTier;
  assuranceLabel: string;
  rawAssuranceLevel: string;
  failedAttempts: number;
  remainingLockoutMs: number;
  recoveryReason: string | null;
  clockRollbackDetected: boolean;
  escalationRequired?: boolean;
  updatedAtMs: number;
  policy: PosSecurityPolicy;
}

export interface PosSecurityActionResult {
  ok: boolean;
  message: string;
  status: PosSecurityStatus;
  escalated?: boolean;
  escalationReason?: 'failed_attempts_exceeded' | 'recovery_required';
}

export interface AndroidPosSecurityBridge {
  getStatus: (businessId: string) => string;
  configureCredential: (businessId: string, mode: string, credential: string) => string;
  verifyCredential: (businessId: string, credential: string) => string;
  changeCredential: (
    businessId: string,
    currentCredential: string,
    nextMode: string,
    nextCredential: string
  ) => string;
  removeCredential: (businessId: string, currentCredential: string) => string;
  resetAfterOwnerRecovery: (businessId: string) => string;
  openNativeUnlockKeypad?: (businessId: string) => boolean;
}

interface StoredWebVerifier {
  schemaVersion: number;
  businessId: string;
  algorithm: 'PBKDF2-HMAC-SHA256';
  iterations: number;
  mode: PosCredentialMode;
  saltB64u: string;
  hashB64u: string;
  updatedAtMs: number;
  integrityCheck: string;
}

interface StoredWebThrottle {
  schemaVersion: number;
  businessId: string;
  failedAttempts: number;
  remainingLockoutMs: number;
  lockedUntilWallMs: number;
  lastWallClockMs: number;
  clockRollbackDetected: boolean;
  hardLocked: boolean;
  recoveryReason: string | null;
}

export interface KeyValueStorageAdapter {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

// In-memory unlocked session map keyed by businessId (cleared on lock, reload, or exit)
const unlockedSessions = new Map<string, number>();

export function sanitizePosBusinessId(raw: string | null | undefined): string {
  const value = (raw || 'local').trim();
  if (!BUSINESS_ID_SAFE_REGEX.test(value)) {
    throw new Error('Invalid workspace identifier for POS security.');
  }
  return value;
}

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

export function getAndroidPosSecurityBridge(): AndroidPosSecurityBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (
    window as unknown as { DeliverPinPosSecurity?: AndroidPosSecurityBridge }
  ).DeliverPinPosSecurity;
  return bridge && typeof bridge.getStatus === 'function' ? bridge : null;
}

function mapRawAssurance(raw: string, platform: 'android_native' | 'web_browser'): {
  tier: PosAssuranceTier;
  label: string;
} {
  if (platform === 'android_native') {
    if (raw === 'strongbox') {
      return {
        tier: 'hardware_backed_android',
        label: 'Hardware-backed Android Keystore (StrongBox)',
      };
    }
    if (raw === 'tee') {
      return {
        tier: 'hardware_backed_android',
        label: 'Hardware-backed Android Keystore (TEE)',
      };
    }
    if (raw === 'software_only') {
      return {
        tier: 'software_only_android',
        label: 'Software-backed Android Keystore',
      };
    }
    if (raw === 'strongbox_available') {
      return {
        tier: 'hardware_backed_android',
        label: 'Android Keystore (StrongBox available)',
      };
    }
    if (raw === 'android_keystore') {
      return {
        tier: 'software_only_android',
        label: 'Android Keystore (level verified after setup)',
      };
    }
    return {
      tier: 'software_only_android',
      label: 'Android Keystore (unverified backing)',
    };
  }
  return {
    tier: 'web_lower_assurance',
    label: 'Browser device lock',
  };
}

export function getPosSecurityAssurancePreview(): {
  platform: 'android_native' | 'web_browser';
  tier: PosAssuranceTier;
  label: string;
  description: string;
} {
  const androidBridge = getAndroidPosSecurityBridge();
  if (androidBridge) {
    return {
      platform: 'android_native',
      tier: 'hardware_backed_android',
      label: 'Android Keystore protection',
      description:
        'Credentials are hashed with PBKDF2-HMAC-SHA256 and wrapped with a non-exportable Android Keystore key. Actual TEE/StrongBox vs software backing is verified after setup.',
    };
  }
  return {
    platform: 'web_browser',
    tier: 'web_lower_assurance',
    label: 'Browser device lock',
    description:
      'Credentials are hashed with Web Crypto PBKDF2-HMAC-SHA256 (310,000 iterations) and salted locally on this device.',
  };
}

async function sha256Base64Url(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return bytesToBase64Url(new Uint8Array(digest));
}

export async function deriveWebPbkdf2Sha256(
  credential: string,
  salt: Uint8Array,
  iterations: number = POS_PBKDF2_ITERATIONS,
  lengthBytes: number = POS_HASH_BYTES
): Promise<Uint8Array> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Secure cryptography (Web Crypto API) is unavailable in this browser.');
  }
  const encoder = new TextEncoder();
  const keyBytes = encoder.encode(credential);
  try {
    const baseKey = await subtle.importKey('raw', keyBytes, 'PBKDF2', false, ['deriveBits']);
    const saltBuffer = salt.buffer.slice(
      salt.byteOffset,
      salt.byteOffset + salt.byteLength
    ) as ArrayBuffer;
    const bits = await subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: saltBuffer,
        iterations,
        hash: 'SHA-256',
      },
      baseKey,
      lengthBytes * 8
    );
    return new Uint8Array(bits);
  } finally {
    keyBytes.fill(0);
  }
}

async function computeWebVerifierIntegrity(v: Omit<StoredWebVerifier, 'integrityCheck'>): Promise<string> {
  const canonical = [
    v.schemaVersion,
    v.businessId,
    v.algorithm,
    v.iterations,
    v.mode,
    v.saltB64u,
    v.hashB64u,
    v.updatedAtMs,
  ].join('|');
  return sha256Base64Url(`DP-WEB-POS-VERIFIER-v1|${canonical}`);
}

export function loadPosSecurityPolicy(
  rawBusinessId: string | null | undefined,
  storage: KeyValueStorageAdapter | null = getDefaultStorage()
): PosSecurityPolicy {
  const businessId = sanitizePosBusinessId(rawBusinessId);
  if (!storage) return { ...DEFAULT_POS_SECURITY_POLICY };
  try {
    const raw = storage.getItem(POLICY_STORAGE_PREFIX + businessId);
    if (!raw) return { ...DEFAULT_POS_SECURITY_POLICY };
    const parsed = JSON.parse(raw) as Partial<PosSecurityPolicy>;
    const validTimeouts: PosAutoLockSeconds[] = [0, 30, 60, 300, 900, -1];
    const autoLockSeconds = validTimeouts.includes(parsed.autoLockSeconds as PosAutoLockSeconds)
      ? (parsed.autoLockSeconds as PosAutoLockSeconds)
      : DEFAULT_POS_SECURITY_POLICY.autoLockSeconds;
    return {
      requireOnEnter: parsed.requireOnEnter !== false,
      requireOnExit: parsed.requireOnExit === true,
      lockOnBackground: parsed.lockOnBackground !== false,
      autoLockSeconds,
    };
  } catch {
    return { ...DEFAULT_POS_SECURITY_POLICY };
  }
}

export function savePosSecurityPolicy(
  rawBusinessId: string | null | undefined,
  patch: Partial<PosSecurityPolicy>,
  storage: KeyValueStorageAdapter | null = getDefaultStorage()
): PosSecurityPolicy {
  const businessId = sanitizePosBusinessId(rawBusinessId);
  const next: PosSecurityPolicy = {
    ...loadPosSecurityPolicy(businessId, storage),
    ...patch,
  };
  if (storage) {
    storage.setItem(POLICY_STORAGE_PREFIX + businessId, JSON.stringify(next));
  }
  return next;
}

export function isPosSessionUnlocked(rawBusinessId: string | null | undefined): boolean {
  const businessId = sanitizePosBusinessId(rawBusinessId);
  return unlockedSessions.has(businessId);
}

export function markPosSessionLocked(rawBusinessId: string | null | undefined): void {
  const businessId = sanitizePosBusinessId(rawBusinessId);
  unlockedSessions.delete(businessId);
}

export function markPosSessionUnlocked(rawBusinessId: string | null | undefined, nowMs = Date.now()): void {
  const businessId = sanitizePosBusinessId(rawBusinessId);
  unlockedSessions.set(businessId, nowMs);
}

export function clearAllPosSessionsForTest(): void {
  unlockedSessions.clear();
}

export function shouldAutoLockAfterElapsed(
  policy: PosSecurityPolicy,
  elapsedBackgroundMs: number
): boolean {
  if (!policy.lockOnBackground) return false;
  if (policy.autoLockSeconds === -1) return false;
  if (policy.autoLockSeconds === 0) return true;
  return elapsedBackgroundMs >= policy.autoLockSeconds * 1000;
}

export function formatLockoutRemaining(ms: number): string {
  const totalSec = Math.max(1, Math.ceil(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.ceil(totalSec / 60);
  if (totalMin < 60) return `${totalMin} min`;
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
}

export function getRecoveryReasonMessage(reason: string | null): string {
  switch (reason) {
    case 'keystore_invalidated':
      return 'The device security key was reset or invalidated. The Owner must reset and set a new POS lock.';
    case 'verifier_missing':
    case 'throttle_missing':
      return 'Protected POS security data is missing. The Owner must reset and set a new POS lock.';
    case 'record_tampered':
    case 'verifier_corrupted':
    case 'throttle_corrupted':
    case 'record_corrupted':
    case 'integrity_mismatch':
      return 'Stored POS security data is damaged or unreadable. Failed attempts were not silently cleared — Owner recovery is required.';
    case 'keystore_error':
    case 'bridge_error':
      return 'Android Keystore returned an unexpected error. Owner recovery is required to restore POS access.';
    default:
      return 'POS lock recovery is required. An Owner must confirm resetting this device lock.';
  }
}

export function getPosSecurityStatus(
  rawBusinessId: string | null | undefined,
  options?: {
    storage?: KeyValueStorageAdapter | null;
    nowMs?: number;
    androidBridge?: AndroidPosSecurityBridge | null;
  }
): PosSecurityStatus {
  const businessId = sanitizePosBusinessId(rawBusinessId);
  const storage = options?.storage !== undefined ? options.storage : getDefaultStorage();
  const nowMs = options?.nowMs ?? Date.now();
  const policy = loadPosSecurityPolicy(businessId, storage);
  const bridge = options?.androidBridge !== undefined ? options.androidBridge : getAndroidPosSecurityBridge();

  if (bridge) {
    try {
      const parsed = JSON.parse(bridge.getStatus(businessId)) as {
        state?: string;
        configured?: boolean;
        mode?: PosCredentialMode | null;
        assuranceLevel?: string;
        failedAttempts?: number;
        remainingLockoutMs?: number;
        recoveryReason?: string | null;
        updatedAtMs?: number;
        clockRollbackDetected?: boolean;
      };
      const rawAssurance = parsed.assuranceLevel || 'unknown_unverified';
      const assurance = mapRawAssurance(rawAssurance, 'android_native');
      const nativeState = parsed.state as PosLockState;
      let state: PosLockState =
        nativeState === 'NOT_CONFIGURED' ||
        nativeState === 'TEMPORARILY_LOCKED' ||
        nativeState === 'RECOVERY_REQUIRED' ||
        nativeState === 'LOCKED'
          ? nativeState
          : 'RECOVERY_REQUIRED';
      if (state === 'LOCKED' && unlockedSessions.has(businessId)) {
        state = 'UNLOCKED';
      } else {
        unlockedSessions.delete(businessId);
      }
      return {
        businessId,
        state,
        configured: Boolean(parsed.configured),
        mode: parsed.mode || null,
        platform: 'android_native',
        assuranceTier: assurance.tier,
        assuranceLabel: assurance.label,
        rawAssuranceLevel: rawAssurance,
        failedAttempts: Number(parsed.failedAttempts || 0),
        remainingLockoutMs: Number(parsed.remainingLockoutMs || 0),
        recoveryReason: parsed.recoveryReason || null,
        clockRollbackDetected: Boolean(parsed.clockRollbackDetected),
        escalationRequired:
          state === 'RECOVERY_REQUIRED' ||
          Number(parsed.failedAttempts || 0) >= POS_FAILED_ATTEMPT_ESCALATION_THRESHOLD,
        updatedAtMs: Number(parsed.updatedAtMs || 0),
        policy,
      };
    } catch {
      unlockedSessions.delete(businessId);
      const assurance = mapRawAssurance('unknown_unverified', 'android_native');
      return {
        businessId,
        state: 'RECOVERY_REQUIRED',
        configured: true,
        mode: null,
        platform: 'android_native',
        assuranceTier: assurance.tier,
        assuranceLabel: assurance.label,
        rawAssuranceLevel: 'unknown_unverified',
        failedAttempts: 10,
        remainingLockoutMs: MAX_LOCAL_LOCKOUT_MS,
        recoveryReason: 'bridge_error',
        clockRollbackDetected: false,
        updatedAtMs: 0,
        policy,
      };
    }
  }

  // Web / Desktop browser fallback (lower assurance, honestly labeled)
  const webAssurance = mapRawAssurance('web_lower_assurance', 'web_browser');
  if (!storage) {
    return {
      businessId,
      state: 'NOT_CONFIGURED',
      configured: false,
      mode: null,
      platform: 'web_browser',
      assuranceTier: webAssurance.tier,
      assuranceLabel: webAssurance.label,
      rawAssuranceLevel: 'web_lower_assurance',
      failedAttempts: 0,
      remainingLockoutMs: 0,
      recoveryReason: null,
      clockRollbackDetected: false,
      updatedAtMs: 0,
      policy,
    };
  }

  const rawVerifier = storage.getItem(WEB_VAULT_STORAGE_PREFIX + businessId);
  const rawThrottle = storage.getItem(WEB_THROTTLE_STORAGE_PREFIX + businessId);

  if (!rawVerifier && !rawThrottle) {
    unlockedSessions.delete(businessId);
    return {
      businessId,
      state: 'NOT_CONFIGURED',
      configured: false,
      mode: null,
      platform: 'web_browser',
      assuranceTier: webAssurance.tier,
      assuranceLabel: webAssurance.label,
      rawAssuranceLevel: 'web_lower_assurance',
      failedAttempts: 0,
      remainingLockoutMs: 0,
      recoveryReason: null,
      clockRollbackDetected: false,
      updatedAtMs: 0,
      policy,
    };
  }

  if (!rawVerifier || !rawThrottle) {
    unlockedSessions.delete(businessId);
    return {
      businessId,
      state: 'RECOVERY_REQUIRED',
      configured: true,
      mode: null,
      platform: 'web_browser',
      assuranceTier: webAssurance.tier,
      assuranceLabel: webAssurance.label,
      rawAssuranceLevel: 'web_lower_assurance',
      failedAttempts: 10,
      remainingLockoutMs: MAX_LOCAL_LOCKOUT_MS,
      recoveryReason: !rawVerifier ? 'verifier_missing' : 'throttle_missing',
      clockRollbackDetected: false,
      updatedAtMs: 0,
      policy,
    };
  }

  try {
    const v = JSON.parse(rawVerifier) as StoredWebVerifier;
    const t = JSON.parse(rawThrottle) as StoredWebThrottle;
    if (
      v.schemaVersion !== VERIFIER_SCHEMA_VERSION ||
      v.businessId !== businessId ||
      (v.mode !== 'pin' && v.mode !== 'passphrase') ||
      typeof v.saltB64u !== 'string' ||
      typeof v.hashB64u !== 'string' ||
      typeof v.integrityCheck !== 'string'
    ) {
      throw new Error('Malformed verifier record');
    }
    if (
      t.schemaVersion !== VERIFIER_SCHEMA_VERSION ||
      t.businessId !== businessId ||
      typeof t.failedAttempts !== 'number' ||
      !Number.isFinite(t.failedAttempts) ||
      typeof t.remainingLockoutMs !== 'number' ||
      !Number.isFinite(t.remainingLockoutMs)
    ) {
      throw new Error('Malformed throttle record');
    }

    if (t.hardLocked) {
      unlockedSessions.delete(businessId);
      return {
        businessId,
        state: 'RECOVERY_REQUIRED',
        configured: true,
        mode: v.mode,
        platform: 'web_browser',
        assuranceTier: webAssurance.tier,
        assuranceLabel: webAssurance.label,
        rawAssuranceLevel: 'web_lower_assurance',
        failedAttempts: Math.max(10, t.failedAttempts),
        remainingLockoutMs: MAX_LOCAL_LOCKOUT_MS,
        recoveryReason: t.recoveryReason || 'record_corrupted',
        clockRollbackDetected: Boolean(t.clockRollbackDetected),
        updatedAtMs: v.updatedAtMs || 0,
        policy,
      };
    }

    const rollbackDetected = Boolean(t.clockRollbackDetected) || nowMs < (t.lastWallClockMs || 0);
    let remaining = Math.min(MAX_LOCAL_LOCKOUT_MS, Math.max(0, t.remainingLockoutMs));

    if (remaining > 0) {
      if (nowMs >= t.lastWallClockMs && t.lastWallClockMs > 0) {
        const elapsed = nowMs - t.lastWallClockMs;
        remaining = Math.max(0, remaining - elapsed);
      }
      // If wall clock rolled backward, DO NOT shorten remaining lockout (fail closed).
    }

    const updatedThrottle: StoredWebThrottle = {
      ...t,
      remainingLockoutMs: remaining,
      lockedUntilWallMs: remaining > 0 ? Math.max(t.lockedUntilWallMs || 0, nowMs + remaining) : 0,
      lastWallClockMs: Math.max(t.lastWallClockMs || 0, nowMs),
      clockRollbackDetected: rollbackDetected,
    };
    storage.setItem(WEB_THROTTLE_STORAGE_PREFIX + businessId, JSON.stringify(updatedThrottle));

    let state: PosLockState = remaining > 0 ? 'TEMPORARILY_LOCKED' : 'LOCKED';
    if (state === 'LOCKED' && unlockedSessions.has(businessId)) {
      state = 'UNLOCKED';
    } else {
      unlockedSessions.delete(businessId);
    }

    return {
      businessId,
      state,
      configured: true,
      mode: v.mode,
      platform: 'web_browser',
      assuranceTier: webAssurance.tier,
      assuranceLabel: webAssurance.label,
      rawAssuranceLevel: 'web_lower_assurance',
      failedAttempts: t.failedAttempts,
      remainingLockoutMs: remaining,
      recoveryReason: null,
      clockRollbackDetected: rollbackDetected,
      escalationRequired: t.failedAttempts >= POS_FAILED_ATTEMPT_ESCALATION_THRESHOLD,
      updatedAtMs: v.updatedAtMs || 0,
      policy,
    };
  } catch {
    unlockedSessions.delete(businessId);
    return {
      businessId,
      state: 'RECOVERY_REQUIRED',
      configured: true,
      mode: null,
      platform: 'web_browser',
      assuranceTier: webAssurance.tier,
      assuranceLabel: webAssurance.label,
      rawAssuranceLevel: 'web_lower_assurance',
      failedAttempts: 10,
      remainingLockoutMs: MAX_LOCAL_LOCKOUT_MS,
      recoveryReason: 'record_corrupted',
      clockRollbackDetected: false,
      updatedAtMs: 0,
      policy,
    };
  }
}

export async function configurePosCredential(params: {
  businessId: string | null | undefined;
  mode: PosCredentialMode;
  credential: string;
  confirmCredential: string;
  canManage: boolean;
  businessPhones?: string[];
  iterationsOverrideForTest?: number;
  storage?: KeyValueStorageAdapter | null;
  nowMs?: number;
  androidBridge?: AndroidPosSecurityBridge | null;
}): Promise<PosSecurityActionResult> {
  const businessId = sanitizePosBusinessId(params.businessId);
  const storage = params.storage !== undefined ? params.storage : getDefaultStorage();
  const nowMs = params.nowMs ?? Date.now();
  const bridge = params.androidBridge !== undefined ? params.androidBridge : getAndroidPosSecurityBridge();
  const currentStatus = getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge });

  if (!params.canManage) {
    return {
      ok: false,
      message: 'Only the business Owner can set up POS lock credentials.',
      status: currentStatus,
    };
  }
  if (params.credential !== params.confirmCredential) {
    return {
      ok: false,
      message: 'The two entries do not match.',
      status: currentStatus,
    };
  }

  const tier: PosAssuranceTier = bridge ? 'hardware_backed_android' : 'web_lower_assurance';
  const validation = validatePosCredential({
    raw: params.credential,
    mode: params.mode,
    tier,
    businessPhones: params.businessPhones,
  });
  if (!validation.ok) {
    return {
      ok: false,
      message: validation.message,
      status: currentStatus,
    };
  }

  if (bridge) {
    try {
      const parsed = JSON.parse(
        bridge.configureCredential(businessId, params.mode, validation.normalized)
      ) as { ok?: boolean; message?: string };
      if (!parsed.ok) {
        return {
          ok: false,
          message: parsed.message || 'Could not configure POS lock on this device.',
          status: getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge }),
        };
      }
      unlockedSessions.set(businessId, nowMs);
      return {
        ok: true,
        message: 'POS lock saved securely in Android Keystore.',
        status: getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge }),
      };
    } catch {
      return {
        ok: false,
        message: 'Could not reach Android Keystore to configure POS lock.',
        status: getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge }),
      };
    }
  }

  if (!storage) {
    return {
      ok: false,
      message: 'Device storage is unavailable.',
      status: currentStatus,
    };
  }

  const iterations = params.iterationsOverrideForTest ?? POS_PBKDF2_ITERATIONS;
  const salt = new Uint8Array(POS_SALT_BYTES);
  crypto.getRandomValues(salt);
  const hash = await deriveWebPbkdf2Sha256(validation.normalized, salt, iterations, POS_HASH_BYTES);

  const core: Omit<StoredWebVerifier, 'integrityCheck'> = {
    schemaVersion: VERIFIER_SCHEMA_VERSION,
    businessId,
    algorithm: 'PBKDF2-HMAC-SHA256',
    iterations,
    mode: params.mode,
    saltB64u: bytesToBase64Url(salt),
    hashB64u: bytesToBase64Url(hash),
    updatedAtMs: nowMs,
  };
  salt.fill(0);
  hash.fill(0);

  const verifier: StoredWebVerifier = {
    ...core,
    integrityCheck: await computeWebVerifierIntegrity(core),
  };
  const throttle: StoredWebThrottle = {
    schemaVersion: VERIFIER_SCHEMA_VERSION,
    businessId,
    failedAttempts: 0,
    remainingLockoutMs: 0,
    lockedUntilWallMs: 0,
    lastWallClockMs: nowMs,
    clockRollbackDetected: false,
    hardLocked: false,
    recoveryReason: null,
  };

  storage.setItem(WEB_VAULT_STORAGE_PREFIX + businessId, JSON.stringify(verifier));
  storage.setItem(WEB_THROTTLE_STORAGE_PREFIX + businessId, JSON.stringify(throttle));
  unlockedSessions.set(businessId, nowMs);

  return {
    ok: true,
    message: 'POS lock saved on this device.',
    status: getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge }),
  };
}

export async function verifyPosCredential(params: {
  businessId: string | null | undefined;
  credential: string;
  unlockSession?: boolean;
  storage?: KeyValueStorageAdapter | null;
  nowMs?: number;
  androidBridge?: AndroidPosSecurityBridge | null;
}): Promise<PosSecurityActionResult> {
  const businessId = sanitizePosBusinessId(params.businessId);
  const storage = params.storage !== undefined ? params.storage : getDefaultStorage();
  const nowMs = params.nowMs ?? Date.now();
  const bridge = params.androidBridge !== undefined ? params.androidBridge : getAndroidPosSecurityBridge();
  const unlockSession = params.unlockSession !== false;

  const status = getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge });
  if (status.state === 'NOT_CONFIGURED') {
    return { ok: false, message: 'POS lock is not configured.', status };
  }
  if (status.state === 'RECOVERY_REQUIRED') {
    return {
      ok: false,
      message: getRecoveryReasonMessage(status.recoveryReason),
      status,
    };
  }
  if (status.state === 'TEMPORARILY_LOCKED') {
    return {
      ok: false,
      message: `Too many failed attempts. Wait ${formatLockoutRemaining(status.remainingLockoutMs)} before trying again.`,
      status,
    };
  }

  if (bridge) {
    try {
      const normalized =
        status.mode === 'passphrase' ? params.credential.normalize('NFKC') : params.credential;
      const parsed = JSON.parse(bridge.verifyCredential(businessId, normalized)) as {
        ok?: boolean;
        message?: string;
      };
      if (parsed.ok) {
        if (unlockSession) unlockedSessions.set(businessId, nowMs);
        return {
          ok: true,
          message: parsed.message || 'Unlocked.',
          status: getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge }),
        };
      }
      unlockedSessions.delete(businessId);
      const nextStatus = getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge });
      const escalated =
        nextStatus.state === 'RECOVERY_REQUIRED' ||
        nextStatus.failedAttempts >= POS_FAILED_ATTEMPT_ESCALATION_THRESHOLD;
      return {
        ok: false,
        message: parsed.message || 'Incorrect credential.',
        status: nextStatus,
        escalated,
        escalationReason: escalated
          ? nextStatus.state === 'RECOVERY_REQUIRED'
            ? 'recovery_required'
            : 'failed_attempts_exceeded'
          : undefined,
      };
    } catch {
      unlockedSessions.delete(businessId);
      return {
        ok: false,
        message: 'Could not verify credential via Android Keystore.',
        status: getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge }),
      };
    }
  }

  if (!storage) {
    return { ok: false, message: 'Device storage is unavailable.', status };
  }

  try {
    const rawVerifier = storage.getItem(WEB_VAULT_STORAGE_PREFIX + businessId);
    const rawThrottle = storage.getItem(WEB_THROTTLE_STORAGE_PREFIX + businessId);
    if (!rawVerifier || !rawThrottle) throw new Error('missing');
    const v = JSON.parse(rawVerifier) as StoredWebVerifier;
    const t = JSON.parse(rawThrottle) as StoredWebThrottle;

    const expectedIntegrity = await computeWebVerifierIntegrity({
      schemaVersion: v.schemaVersion,
      businessId: v.businessId,
      algorithm: v.algorithm,
      iterations: v.iterations,
      mode: v.mode,
      saltB64u: v.saltB64u,
      hashB64u: v.hashB64u,
      updatedAtMs: v.updatedAtMs,
    });
    if (
      !constantTimeEqualBytes(
        new TextEncoder().encode(v.integrityCheck),
        new TextEncoder().encode(expectedIntegrity)
      )
    ) {
      const hard: StoredWebThrottle = {
        ...t,
        hardLocked: true,
        recoveryReason: 'integrity_mismatch',
        lastWallClockMs: Math.max(t.lastWallClockMs || 0, nowMs),
      };
      storage.setItem(WEB_THROTTLE_STORAGE_PREFIX + businessId, JSON.stringify(hard));
      unlockedSessions.delete(businessId);
      const nextStatus = getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge });
      return {
        ok: false,
        message: getRecoveryReasonMessage('integrity_mismatch'),
        status: { ...nextStatus, escalationRequired: true },
        escalated: true,
        escalationReason: 'recovery_required',
      };
    }

    const candidate = v.mode === 'passphrase' ? params.credential.normalize('NFKC') : params.credential;
    const salt = base64UrlToBytes(v.saltB64u);
    const expectedHash = base64UrlToBytes(v.hashB64u);
    const computedHash = await deriveWebPbkdf2Sha256(
      candidate,
      salt,
      v.iterations,
      expectedHash.byteLength
    );
    const matched = constantTimeEqualBytes(computedHash, expectedHash);
    salt.fill(0);
    expectedHash.fill(0);
    computedHash.fill(0);

    if (matched) {
      const resetThrottle: StoredWebThrottle = {
        schemaVersion: VERIFIER_SCHEMA_VERSION,
        businessId,
        failedAttempts: 0,
        remainingLockoutMs: 0,
        lockedUntilWallMs: 0,
        lastWallClockMs: Math.max(t.lastWallClockMs || 0, nowMs),
        clockRollbackDetected: false,
        hardLocked: false,
        recoveryReason: null,
      };
      storage.setItem(WEB_THROTTLE_STORAGE_PREFIX + businessId, JSON.stringify(resetThrottle));
      if (unlockSession) unlockedSessions.set(businessId, nowMs);
      return {
        ok: true,
        message: 'Unlocked.',
        status: getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge }),
      };
    }

    const nextFailures = Math.min(1000, t.failedAttempts + 1);
    const penalty = Math.min(MAX_LOCAL_LOCKOUT_MS, computeProgressiveLockoutMs(nextFailures));
    const remaining = Math.max(t.remainingLockoutMs, penalty);
    const failedThrottle: StoredWebThrottle = {
      ...t,
      failedAttempts: nextFailures,
      remainingLockoutMs: remaining,
      lockedUntilWallMs: remaining > 0 ? nowMs + remaining : 0,
      lastWallClockMs: Math.max(t.lastWallClockMs || 0, nowMs),
    };
    storage.setItem(WEB_THROTTLE_STORAGE_PREFIX + businessId, JSON.stringify(failedThrottle));
    unlockedSessions.delete(businessId);
    const updatedStatus = getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge });
    const escalated = nextFailures >= POS_FAILED_ATTEMPT_ESCALATION_THRESHOLD;
    const leftUntilLockout = Math.max(0, 5 - nextFailures);
    const leftUntilEscalation = Math.max(0, POS_FAILED_ATTEMPT_ESCALATION_THRESHOLD - nextFailures);
    return {
      ok: false,
      message: escalated
        ? `Too many failed attempts (${nextFailures}). Google Account verification is required to restore access.`
        : updatedStatus.state === 'TEMPORARILY_LOCKED'
          ? `Incorrect credential. Locked for ${formatLockoutRemaining(updatedStatus.remainingLockoutMs)}. ${leftUntilEscalation} attempt(s) left before Google verification is required.`
          : leftUntilLockout > 0
            ? `Incorrect credential. ${leftUntilLockout} attempt(s) left before temporary lockout.`
            : 'Incorrect credential.',
      status: updatedStatus,
      escalated,
      escalationReason: escalated ? 'failed_attempts_exceeded' : undefined,
    };
  } catch {
    unlockedSessions.delete(businessId);
    const corrupt: StoredWebThrottle = {
      schemaVersion: VERIFIER_SCHEMA_VERSION,
      businessId,
      failedAttempts: 10,
      remainingLockoutMs: MAX_LOCAL_LOCKOUT_MS,
      lockedUntilWallMs: nowMs + MAX_LOCAL_LOCKOUT_MS,
      lastWallClockMs: nowMs,
      clockRollbackDetected: false,
      hardLocked: true,
      recoveryReason: 'record_corrupted',
    };
    storage.setItem(WEB_THROTTLE_STORAGE_PREFIX + businessId, JSON.stringify(corrupt));
    const nextStatus = getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge });
    return {
      ok: false,
      message: getRecoveryReasonMessage('record_corrupted'),
      status: { ...nextStatus, escalationRequired: true },
      escalated: true,
      escalationReason: 'recovery_required',
    };
  }
}

export async function changePosCredential(params: {
  businessId: string | null | undefined;
  currentCredential: string;
  nextMode: PosCredentialMode;
  nextCredential: string;
  confirmNextCredential: string;
  canManage: boolean;
  businessPhones?: string[];
  iterationsOverrideForTest?: number;
  storage?: KeyValueStorageAdapter | null;
  nowMs?: number;
  androidBridge?: AndroidPosSecurityBridge | null;
}): Promise<PosSecurityActionResult> {
  const businessId = sanitizePosBusinessId(params.businessId);
  const storage = params.storage !== undefined ? params.storage : getDefaultStorage();
  const nowMs = params.nowMs ?? Date.now();
  const bridge = params.androidBridge !== undefined ? params.androidBridge : getAndroidPosSecurityBridge();

  if (!params.canManage) {
    return {
      ok: false,
      message: 'Only the business Owner can change POS lock credentials.',
      status: getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge }),
    };
  }
  if (params.nextCredential !== params.confirmNextCredential) {
    return {
      ok: false,
      message: 'The new entries do not match.',
      status: getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge }),
    };
  }

  const tier: PosAssuranceTier = bridge ? 'hardware_backed_android' : 'web_lower_assurance';
  const validation = validatePosCredential({
    raw: params.nextCredential,
    mode: params.nextMode,
    tier,
    businessPhones: params.businessPhones,
  });
  if (!validation.ok) {
    return {
      ok: false,
      message: validation.message,
      status: getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge }),
    };
  }

  if (bridge) {
    const parsed = JSON.parse(
      bridge.changeCredential(
        businessId,
        params.currentCredential,
        params.nextMode,
        validation.normalized
      )
    ) as { ok?: boolean; message?: string };
    return {
      ok: Boolean(parsed.ok),
      message: parsed.message || (parsed.ok ? 'POS credential updated.' : 'Could not update POS credential.'),
      status: getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge }),
    };
  }

  const verified = await verifyPosCredential({
    businessId,
    credential: params.currentCredential,
    unlockSession: false,
    storage,
    nowMs,
    androidBridge: bridge,
  });
  if (!verified.ok) return verified;

  return configurePosCredential({
    businessId,
    mode: params.nextMode,
    credential: params.nextCredential,
    confirmCredential: params.confirmNextCredential,
    canManage: true,
    businessPhones: params.businessPhones,
    iterationsOverrideForTest: params.iterationsOverrideForTest,
    storage,
    nowMs,
    androidBridge: bridge,
  });
}

export async function disablePosCredential(params: {
  businessId: string | null | undefined;
  currentCredential: string;
  canManage: boolean;
  storage?: KeyValueStorageAdapter | null;
  nowMs?: number;
  androidBridge?: AndroidPosSecurityBridge | null;
}): Promise<PosSecurityActionResult> {
  const businessId = sanitizePosBusinessId(params.businessId);
  const storage = params.storage !== undefined ? params.storage : getDefaultStorage();
  const nowMs = params.nowMs ?? Date.now();
  const bridge = params.androidBridge !== undefined ? params.androidBridge : getAndroidPosSecurityBridge();

  if (!params.canManage) {
    return {
      ok: false,
      message: 'Only the business Owner can disable POS lock.',
      status: getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge }),
    };
  }

  if (bridge) {
    const parsed = JSON.parse(bridge.removeCredential(businessId, params.currentCredential)) as {
      ok?: boolean;
      message?: string;
    };
    if (parsed.ok) unlockedSessions.delete(businessId);
    return {
      ok: Boolean(parsed.ok),
      message: parsed.message || (parsed.ok ? 'POS lock disabled.' : 'Could not disable POS lock.'),
      status: getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge }),
    };
  }

  const verified = await verifyPosCredential({
    businessId,
    credential: params.currentCredential,
    unlockSession: false,
    storage,
    nowMs,
    androidBridge: bridge,
  });
  if (!verified.ok) return verified;

  storage?.removeItem(WEB_VAULT_STORAGE_PREFIX + businessId);
  storage?.removeItem(WEB_THROTTLE_STORAGE_PREFIX + businessId);
  unlockedSessions.delete(businessId);
  return {
    ok: true,
    message: 'POS lock disabled for this workspace on this device.',
    status: getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge }),
  };
}

/**
 * Local-only Owner recovery reset.
 * Explicitly restricted to the authenticated business Owner (or standalone local device mode).
 * Staff and Riders cannot invoke this reset to bypass a POS lock or lockout.
 */
export function resetPosSecurityAsOwner(params: {
  businessId: string | null | undefined;
  isOwner: boolean;
  isStandaloneLocalWorkspace: boolean;
  confirmedConsequences: boolean;
  storage?: KeyValueStorageAdapter | null;
  nowMs?: number;
  androidBridge?: AndroidPosSecurityBridge | null;
}): PosSecurityActionResult {
  const businessId = sanitizePosBusinessId(params.businessId);
  const storage = params.storage !== undefined ? params.storage : getDefaultStorage();
  const nowMs = params.nowMs ?? Date.now();
  const bridge = params.androidBridge !== undefined ? params.androidBridge : getAndroidPosSecurityBridge();

  if (!params.isOwner && !params.isStandaloneLocalWorkspace) {
    return {
      ok: false,
      message: 'Only the business Owner can reset POS lock recovery state.',
      status: getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge }),
    };
  }
  if (!params.confirmedConsequences) {
    return {
      ok: false,
      message: 'Confirm that you understand this resets only this device’s local POS lock.',
      status: getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge }),
    };
  }

  if (bridge) {
    try {
      const parsed = JSON.parse(bridge.resetAfterOwnerRecovery(businessId)) as {
        ok?: boolean;
        message?: string;
      };
      if (parsed.ok) unlockedSessions.delete(businessId);
      return {
        ok: Boolean(parsed.ok),
        message: parsed.ok
          ? 'Local POS lock cleared for this workspace. Set a new credential to re-enable protection.'
          : parsed.message || 'Could not reset local POS lock.',
        status: getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge }),
      };
    } catch {
      return {
        ok: false,
        message: 'Could not reach Android Keystore to reset POS lock.',
        status: getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge }),
      };
    }
  }

  storage?.removeItem(WEB_VAULT_STORAGE_PREFIX + businessId);
  storage?.removeItem(WEB_THROTTLE_STORAGE_PREFIX + businessId);
  unlockedSessions.delete(businessId);
  return {
    ok: true,
    message: 'Local POS lock cleared for this workspace. Set a new credential to re-enable protection.',
    status: getPosSecurityStatus(businessId, { storage, nowMs, androidBridge: bridge }),
  };
}
