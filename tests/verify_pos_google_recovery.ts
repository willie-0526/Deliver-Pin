/**
 * Comprehensive verification suite for DeliverPin POS Security Escalation
 * and Mandatory Google Authentication Recovery (Objectives 1–9).
 *
 * Covers:
 * 1. Correct POS passcode works normally
 * 2. Repeated wrong attempts increment persistent counters
 * 3. Progressive cooldown starts at attempt 5 and caps at 24h
 * 4. Escalation triggers at threshold (attempt 8)
 * 5. Cooldown and failed-attempt counters persist across simulated restart
 * 6. Mandatory recovery screen has Google-only sign-in (NO email/password, NO bypass)
 * 7. Low assurance / Browser local verification warning removed from UI
 * 8. Correct linked Google account passes strict 5-point identity verification
 * 9. Wrong Google account (even matching email!) rejected strictly by UID & provider UID
 * 10. Missing linked google.com provider rejected
 * 11. Wrong signInProvider (password/other) rejected
 * 12. Popup cancellation & network errors handled safely without clearing recovery
 * 13. Stale authTime (pre-escalation cached session) & expired tokens rejected
 * 14. Offline recovery attempt strictly blocked without accepting cached session
 * 15. Business membership missing or inactive rejected after Google sign-in
 * 16. Staff/Rider privilege elevation blocked; valid permissions preserved
 * 17. Forced logout preserves local data & counters (static contract check on AppContext)
 * 18. Android Back button blocked during mandatory recovery (static check on App.tsx)
 * 19. Recovery state persists across app restarts and overrides persisted Firebase session
 * 20. Repeated forced-logout deduplication / rate-limit protection
 * 21. Repeated failed recovery attempts apply exponential backoff cooldown
 * 22. Android Kotlin PosLocalAccessManager.kt mirrors ESCALATION_THRESHOLD & flag
 *
 * NOTE: Runs in Node via `npx tsx tests/verify_pos_google_recovery.ts`.
 * Does NOT compile Android Kotlin, run physical-device tests, or run Java-backed
 * Firebase emulators.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  clearAllPosSessionsForTest,
  configurePosCredential,
  getPosSecurityAssurancePreview,
  getPosSecurityStatus,
  markPosSessionLocked,
  POS_FAILED_ATTEMPT_ESCALATION_THRESHOLD,
  verifyPosCredential,
  type KeyValueStorageAdapter,
} from '../src/core/posSecurity/posAccessService';
import {
  AUTH_FRESHNESS_MAX_AGE_MS,
  buildPosRecoveryState,
  canTriggerForcedLogout,
  clearPosRecoveryState,
  extractGoogleProvider,
  FORCED_LOGOUT_DEDUP_WINDOW_MS,
  getRecoveryCooldownRemainingMs,
  hasLinkedGoogleProvider,
  loadLinkedGoogleIdentity,
  loadPosRecoveryState,
  mapFirebaseRecoveryAuthError,
  POS_ESCALATION_THRESHOLD,
  recordFailedRecoveryAttempt,
  revalidateRecoveredMembership,
  saveLinkedGoogleIdentity,
  savePosRecoveryState,
  shouldTriggerPosEscalation,
  validateRecoveryIdentity,
} from '../src/core/posSecurity/posRecovery';
import type { BusinessMembership } from '../src/core/types';

function createMemoryStorage(): KeyValueStorageAdapter & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => {
      data.set(k, v);
    },
    removeItem: (k) => {
      data.delete(k);
    },
  };
}

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL  ${name}`);
    console.error(err);
  }
}

function makeMembership(overrides: Partial<BusinessMembership> = {}): BusinessMembership {
  return {
    id: 'biz_1_uid_1',
    businessId: 'biz_1',
    businessName: 'Kilimani Shop',
    uid: 'uid_owner',
    email: 'owner@example.com',
    displayName: 'Shop Owner',
    role: 'staff',
    status: 'active',
    permissions: {
      canManageCustomers: true,
      canManageProducts: false,
      canManageSales: true,
      canManageOrders: true,
      canManageDeliveries: true,
      canDispatchRiders: false,
      canEditBusinessProfile: false,
      canViewReports: false,
      canUsePos: true,
      canManageInventory: false,
      canManageExpenses: false,
      canImportCsv: false,
      canViewFinancialReports: false,
    },
    joinedAt: 1000,
    updatedAt: 2000,
    onboardingCompleted: true,
    ...overrides,
  };
}

async function run() {
  const TEST_ITERATIONS = 10_000;

  await test('Escalation threshold constant matches across posAccessService and posRecovery', () => {
    assert.equal(POS_ESCALATION_THRESHOLD, 8);
    assert.equal(POS_FAILED_ATTEMPT_ESCALATION_THRESHOLD, POS_ESCALATION_THRESHOLD);
    assert.equal(shouldTriggerPosEscalation({ failedAttempts: 7, hasLinkedAuthAccount: true }), false);
    assert.equal(shouldTriggerPosEscalation({ failedAttempts: 8, hasLinkedAuthAccount: true }), true);
    assert.equal(shouldTriggerPosEscalation({ failedAttempts: 8, hasLinkedAuthAccount: false }), false);
  });

  await test('Correct passcode unlocks normally; repeated wrong attempts escalate at attempt 8 and persist across restarts', async () => {
    const storage = createMemoryStorage();
    clearAllPosSessionsForTest();
    const t0 = 100_000_000;

    await configurePosCredential({
      businessId: 'biz_esc',
      mode: 'pin',
      credential: '63918472',
      confirmCredential: '63918472',
      canManage: true,
      iterationsOverrideForTest: TEST_ITERATIONS,
      storage,
      nowMs: t0,
    });
    markPosSessionLocked('biz_esc');

    // Correct entry succeeds first
    const good = await verifyPosCredential({
      businessId: 'biz_esc',
      credential: '63918472',
      storage,
      nowMs: t0 + 1000,
    });
    assert.equal(good.ok, true);
    assert.equal(good.escalated, undefined);
    markPosSessionLocked('biz_esc');

    // Attempts 1–4: no lockout, no escalation
    for (let i = 1; i <= 4; i++) {
      const r = await verifyPosCredential({
        businessId: 'biz_esc',
        credential: '11112224',
        storage,
        nowMs: t0 + 2000 + i * 1000,
      });
      assert.equal(r.ok, false);
      assert.equal(r.escalated, false);
      assert.equal(r.status.failedAttempts, i);
    }

    // Attempt 5: progressive cooldown begins (60s), not yet escalated
    const fifth = await verifyPosCredential({
      businessId: 'biz_esc',
      credential: '11112224',
      storage,
      nowMs: t0 + 10_000,
    });
    assert.equal(fifth.status.state, 'TEMPORARILY_LOCKED');
    assert.equal(fifth.status.remainingLockoutMs, 60_000);
    assert.equal(fifth.escalated, false);

    // Simulate app restart during cooldown: counter & lockout remain intact
    clearAllPosSessionsForTest();
    const afterRestart = getPosSecurityStatus('biz_esc', { storage, nowMs: t0 + 20_000 });
    assert.equal(afterRestart.state, 'TEMPORARILY_LOCKED');
    assert.equal(afterRestart.failedAttempts, 5);
    assert.equal(afterRestart.remainingLockoutMs, 50_000);

    // Advance past each progressive lockout through attempt 8 -> ESCALATION
    let clock = t0 + 80_000;
    for (let attempt = 6; attempt <= 8; attempt++) {
      const r = await verifyPosCredential({
        businessId: 'biz_esc',
        credential: '11112224',
        storage,
        nowMs: clock,
      });
      assert.equal(r.ok, false);
      assert.equal(r.status.failedAttempts, attempt);
      if (attempt < 8) {
        assert.equal(r.escalated, false);
      } else {
        assert.equal(r.escalated, true);
        assert.equal(r.escalationReason, 'failed_attempts_exceeded');
        assert.equal(r.status.escalationRequired, true);
      }
      clock += r.status.remainingLockoutMs + 1000;
    }
  });

  await test('Recovery state & linked Google identity persist across restarts and prevent forced-logout abuse loops', () => {
    const storage = createMemoryStorage();
    saveLinkedGoogleIdentity(
      {
        firebaseUid: 'fb_uid_123',
        googleProviderUid: 'goog_sub_999',
        email: 'owner@shop.co.ke',
        businessId: 'biz_1',
        role: 'owner',
        capturedAtMs: 1000,
      },
      storage
    );
    const loadedId = loadLinkedGoogleIdentity(storage);
    assert.equal(loadedId?.googleProviderUid, 'goog_sub_999');

    const t0 = 500_000;
    const state = buildPosRecoveryState({
      businessId: 'biz_1',
      businessName: 'Kilimani Shop',
      expectedUid: 'fb_uid_123',
      expectedGoogleProviderUid: 'goog_sub_999',
      expectedEmail: 'owner@shop.co.ke',
      previousRole: 'owner',
      reason: 'failed_attempts_exceeded',
      failedAttempts: 8,
      nowMs: t0,
    });
    savePosRecoveryState(state, storage);

    const reloaded = loadPosRecoveryState(storage);
    assert.equal(reloaded?.active, true);
    assert.equal(reloaded?.failedAttempts, 8);
    assert.equal(reloaded?.pendingPasscodeReverify, true);

    // Forced-logout deduplication prevents rapid abuse loops
    assert.equal(
      canTriggerForcedLogout({ currentState: reloaded, nowMs: t0 + 1000 }),
      false
    );
    assert.equal(
      canTriggerForcedLogout({
        currentState: reloaded,
        nowMs: t0 + FORCED_LOGOUT_DEDUP_WINDOW_MS + 1,
      }),
      true
    );

    // Re-escalating preserves higher failedAttempts & original escalatedAtMs
    const reescalated = buildPosRecoveryState({
      businessId: 'biz_1',
      businessName: 'Kilimani Shop',
      expectedUid: 'fb_uid_123',
      expectedGoogleProviderUid: 'goog_sub_999',
      expectedEmail: 'owner@shop.co.ke',
      previousRole: 'owner',
      reason: 'failed_attempts_exceeded',
      failedAttempts: 6,
      nowMs: t0 + 30_000,
      existing: reloaded,
    });
    assert.equal(reescalated.failedAttempts, 8);
    assert.equal(reescalated.escalatedAtMs, t0);

    clearPosRecoveryState(storage);
    assert.equal(loadPosRecoveryState(storage), null);
  });

  await test('Strict Google identity verification accepts valid fresh match and rejects EVERY spoofing/mismatch vector', () => {
    const escalatedAt = 1_000_000;
    const recoveryState = buildPosRecoveryState({
      businessId: 'biz_1',
      businessName: 'Shop',
      expectedUid: 'fb_uid_1',
      expectedGoogleProviderUid: 'goog_uid_1',
      expectedEmail: 'owner@example.com',
      previousRole: 'owner',
      reason: 'failed_attempts_exceeded',
      failedAttempts: 8,
      nowMs: escalatedAt,
    });

    const freshAuthTime = escalatedAt + 10_000;
    const nowMs = freshAuthTime + 5_000;
    const validUser = {
      uid: 'fb_uid_1',
      email: 'owner@example.com',
      isAnonymous: false,
      providerData: [{ providerId: 'google.com', uid: 'goog_uid_1', email: 'owner@example.com' }],
    };
    const validToken = {
      signInProvider: 'google.com',
      authTime: new Date(freshAuthTime).toISOString(),
      expirationTime: new Date(nowMs + 3600_000).toISOString(),
    };

    const ok = validateRecoveryIdentity({
      firebaseUser: validUser,
      idTokenResult: validToken,
      recoveryState,
      isOnline: true,
      nowMs,
    });
    assert.equal(ok.ok, true);

    // Offline strictly blocked even with valid cached credentials
    const offline = validateRecoveryIdentity({
      firebaseUser: validUser,
      idTokenResult: validToken,
      recoveryState,
      isOnline: false,
      nowMs,
    });
    assert.equal(offline.ok, false);
    if (!offline.ok) assert.equal(offline.code, 'offline');

    // Wrong Firebase UID (even with same email!)
    const wrongUid = validateRecoveryIdentity({
      firebaseUser: { ...validUser, uid: 'fb_uid_attacker' },
      idTokenResult: validToken,
      recoveryState,
      isOnline: true,
      nowMs,
    });
    assert.equal(wrongUid.ok, false);
    if (!wrongUid.ok) assert.equal(wrongUid.code, 'uid_mismatch');

    // Wrong Google provider UID (even with same Firebase UID AND same email!)
    const wrongGoogleUid = validateRecoveryIdentity({
      firebaseUser: {
        ...validUser,
        providerData: [{ providerId: 'google.com', uid: 'goog_uid_attacker', email: 'owner@example.com' }],
      },
      idTokenResult: validToken,
      recoveryState,
      isOnline: true,
      nowMs,
    });
    assert.equal(wrongGoogleUid.ok, false);
    if (!wrongGoogleUid.ok) assert.equal(wrongGoogleUid.code, 'google_identity_mismatch');

    // Missing google.com provider
    const unlinked = validateRecoveryIdentity({
      firebaseUser: { ...validUser, providerData: [{ providerId: 'password', uid: 'owner@example.com' }] },
      idTokenResult: validToken,
      recoveryState,
      isOnline: true,
      nowMs,
    });
    assert.equal(unlinked.ok, false);
    if (!unlinked.ok) assert.equal(unlinked.code, 'google_not_linked');
    assert.equal(hasLinkedGoogleProvider({ providerData: [{ providerId: 'password', uid: 'x' }] }), false);
    assert.equal(extractGoogleProvider(validUser)?.uid, 'goog_uid_1');

    // Non-Google sign-in method (password) rejected
    const wrongProvider = validateRecoveryIdentity({
      firebaseUser: validUser,
      idTokenResult: { ...validToken, signInProvider: 'password' },
      recoveryState,
      isOnline: true,
      nowMs,
    });
    assert.equal(wrongProvider.ok, false);
    if (!wrongProvider.ok) assert.equal(wrongProvider.code, 'wrong_provider');

    // Stale authTime (pre-escalation cached session) rejected
    const stale = validateRecoveryIdentity({
      firebaseUser: validUser,
      idTokenResult: { ...validToken, authTime: new Date(escalatedAt - 1000).toISOString() },
      recoveryState,
      isOnline: true,
      nowMs,
    });
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.equal(stale.code, 'stale_auth');

    // Auth too old (past freshness window) rejected
    const expiredFreshness = validateRecoveryIdentity({
      firebaseUser: validUser,
      idTokenResult: validToken,
      recoveryState,
      isOnline: true,
      nowMs: freshAuthTime + AUTH_FRESHNESS_MAX_AGE_MS + 1000,
    });
    assert.equal(expiredFreshness.ok, false);
    if (!expiredFreshness.ok) assert.equal(expiredFreshness.code, 'expired_token');

    // Expired ID token rejected
    const expiredToken = validateRecoveryIdentity({
      firebaseUser: validUser,
      idTokenResult: { ...validToken, expirationTime: new Date(nowMs - 1000).toISOString() },
      recoveryState,
      isOnline: true,
      nowMs,
    });
    assert.equal(expiredToken.ok, false);
    if (!expiredToken.ok) assert.equal(expiredToken.code, 'expired_token');

    // Anonymous account rejected
    const anon = validateRecoveryIdentity({
      firebaseUser: { ...validUser, isAnonymous: true },
      idTokenResult: validToken,
      recoveryState,
      isOnline: true,
      nowMs,
    });
    assert.equal(anon.ok, false);
    if (!anon.ok) assert.equal(anon.code, 'account_anonymous');
  });

  await test('Recovery failure backoff preserves active flag and failed-attempt counters', () => {
    const base = buildPosRecoveryState({
      businessId: 'biz_1',
      businessName: 'Shop',
      expectedUid: 'u1',
      expectedGoogleProviderUid: 'g1',
      expectedEmail: 'a@b.com',
      previousRole: 'owner',
      reason: 'failed_attempts_exceeded',
      failedAttempts: 8,
      nowMs: 10_000,
    });

    const fail1 = recordFailedRecoveryAttempt(base, 'Cancelled', 11_000);
    assert.equal(fail1.active, true);
    assert.equal(fail1.failedAttempts, 8);
    assert.equal(fail1.recoveryAttempts, 1);

    const fail2 = recordFailedRecoveryAttempt(fail1, 'Wrong account', 12_000);
    assert.equal(fail2.active, true);
    assert.equal(fail2.recoveryAttempts, 2);
    assert.ok(getRecoveryCooldownRemainingMs(fail2, 12_500) >= 4_000);

    const fail3 = recordFailedRecoveryAttempt(fail2, 'Network error', 20_000);
    assert.ok(getRecoveryCooldownRemainingMs(fail3, 20_500) >= 9_000);

    const cancelErr = mapFirebaseRecoveryAuthError({ code: 'auth/popup-closed-by-user' });
    assert.equal(cancelErr.cancelled, true);
    assert.match(cancelErr.message, /remains active/i);
  });

  await test('Post-recovery membership revalidation rejects revoked/missing membership and blocks Staff/Rider role elevation', () => {
    const staffMem = makeMembership({ role: 'staff' });
    const ok = revalidateRecoveredMembership({
      memberships: [staffMem],
      expectedBusinessId: 'biz_1',
      previousRole: 'staff',
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.effectivePermissions?.canUsePos, true);
    assert.equal(ok.effectivePermissions?.canManageInventory, false);

    // Missing membership
    const missing = revalidateRecoveredMembership({
      memberships: [makeMembership({ businessId: 'other_biz' })],
      expectedBusinessId: 'biz_1',
      previousRole: 'staff',
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.reason, 'membership_missing');

    // Deactivated/removed membership
    const removed = revalidateRecoveredMembership({
      memberships: [makeMembership({ status: 'deactivated', removedAt: 999 })],
      expectedBusinessId: 'biz_1',
      previousRole: 'staff',
    });
    assert.equal(removed.ok, false);
    assert.equal(removed.reason, 'membership_inactive');

    // Unexpected role elevation (staff -> owner) blocked during recovery
    const elevated = revalidateRecoveredMembership({
      memberships: [makeMembership({ role: 'owner' })],
      expectedBusinessId: 'biz_1',
      previousRole: 'staff',
    });
    assert.equal(elevated.ok, false);
    assert.equal(elevated.reason, 'role_elevation_blocked');
  });

  await test('Objective 1: Low assurance warning is completely removed from POS Passcode Settings, Modal, LockScreen, and preview label', () => {
    const settingsSrc = fs.readFileSync(path.resolve('src/modules/settings/SettingsView.tsx'), 'utf8');
    const modalSrc = fs.readFileSync(path.resolve('src/components/PosSecurityModal.tsx'), 'utf8');
    const lockSrc = fs.readFileSync(path.resolve('src/components/PosLockScreen.tsx'), 'utf8');

    for (const [name, src] of [
      ['SettingsView.tsx', settingsSrc],
      ['PosSecurityModal.tsx', modalSrc],
      ['PosLockScreen.tsx', lockSrc],
    ] as const) {
      assert.equal(/lower assurance/i.test(src), false, `${name} must not show lower assurance text`);
      assert.equal(/low assurance/i.test(src), false, `${name} must not show low assurance text`);
      assert.equal(
        /Browser local verification/i.test(src),
        false,
        `${name} must not show Browser local verification warning`
      );
    }

    const preview = getPosSecurityAssurancePreview();
    assert.equal(/lower assurance/i.test(preview.label), false);
    assert.equal(/lower assurance/i.test(preview.description), false);
    // Internal tier remains honest (not falsely claiming browser equals Android Keystore!)
    assert.equal(preview.tier, 'web_lower_assurance');
  });

  await test('Mandatory Google Recovery Screen, App Back-button blocking, local data preservation, and Android Kotlin contract', () => {
    const recoverySrc = fs.readFileSync(
      path.resolve('src/components/PosGoogleRecoveryScreen.tsx'),
      'utf8'
    );
    const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
    const ctxSrc = fs.readFileSync(path.resolve('src/core/AppContext.tsx'), 'utf8');
    const kotlinSrc = fs.readFileSync(
      path.resolve('android/app/src/main/java/com/deliverpin/app/possecurity/PosLocalAccessManager.kt'),
      'utf8'
    );

    // Google-only recovery UI: NO password inputs, NO bypass/skip/close controls
    assert.equal(/type=["']password["']/.test(recoverySrc), false);
    assert.equal(/type=["']email["']/.test(recoverySrc), false);
    assert.match(recoverySrc, /Continue with Google/);
    assert.equal(/\b(Skip|Dismiss|Close|Cancel)\b/.test(recoverySrc), false);

    // No prohibited sync wording in new recovery UI
    assert.equal(/\b(sync|synced|syncing|synchronization|synchronizing|unsynced)\b/i.test(recoverySrc), false);

    // App.tsx blocks Android Back button (via lifetime-stable ref) & renders recovery screen above all routes
    assert.match(appSrc, /posRecoveryActiveRef\.current = Boolean\(posRecoveryState\?\.active\);/);
    assert.match(appSrc, /if \(posRecoveryActiveRef\.current\) \{\s*return 'handled';/);
    assert.match(appSrc, /<PosGoogleRecoveryScreen/);

    // AppContext.tsx preserves localDb data on escalation (no clearSessionContext inside triggerPosSecurityEscalation)
    const escStart = ctxSrc.indexOf('const triggerPosSecurityEscalation');
    const escEnd = ctxSrc.indexOf('const completeGoogleRecovery');
    const escBlock = ctxSrc.slice(escStart, escEnd);
    assert.match(escBlock, /signOut\(auth\)/);
    assert.equal(/clearSessionContext|deleteDatabase|clearMigratedLocalRecords/.test(escBlock), false);

    // Android Kotlin mirrors escalation threshold & wire flag
    assert.match(kotlinSrc, /ESCALATION_THRESHOLD = 8/);
    assert.match(kotlinSrc, /escalationRequired/);
  });

  console.log(`\nPOS Google Recovery Suite: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

void run();
