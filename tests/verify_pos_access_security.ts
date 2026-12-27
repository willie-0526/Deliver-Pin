/**
 * Comprehensive verification suite for DeliverPin Device-Local POS Security:
 * - Setup, confirm mismatch, weak/common/date/phone-overlap credential rejection
 * - Web Crypto PBKDF2-HMAC-SHA256 salted verifier roundtrip (zero plaintext storage)
 * - Wrong credential, progressive lockout ladder, 24h cap, wall-clock rollback guard
 * - Persistence across simulated app restart (in-memory session cleared, storage retained)
 * - Corruption / missing record / integrity mismatch -> RECOVERY_REQUIRED
 * - AndroidKeyStore bridge adapter contract, Keystore invalidation -> RECOVERY_REQUIRED
 * - Owner-only recovery vs Staff/Rider block
 * - Multi-business isolation (separate vaults/throttles/policies per businessId)
 * - Auto-lock timeout policy evaluation
 * - Static audit of Android Kotlin native vault & MainActivity bridge
 *
 * Runs in Node via `npx tsx tests/verify_pos_access_security.ts`
 * NOTE: Does NOT compile Kotlin or run Android/Playwright/Firebase emulators.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  changePosCredential,
  clearAllPosSessionsForTest,
  configurePosCredential,
  DEFAULT_POS_SECURITY_POLICY,
  deriveWebPbkdf2Sha256,
  disablePosCredential,
  formatLockoutRemaining,
  getPosSecurityStatus,
  loadPosSecurityPolicy,
  markPosSessionLocked,
  resetPosSecurityAsOwner,
  savePosSecurityPolicy,
  shouldAutoLockAfterElapsed,
  verifyPosCredential,
  type AndroidPosSecurityBridge,
  type KeyValueStorageAdapter,
} from '../src/core/posSecurity/posAccessService';
import { MAX_LOCAL_LOCKOUT_MS } from '../src/core/posSecurity/throttleModel';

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

async function run() {
  // Fast iteration override purely for unit tests (production default is 310,000)
  const TEST_ITERATIONS = 10_000;

  await test('Web Crypto PBKDF2-HMAC-SHA256 produces deterministic 32-byte output and rejects wrong input', async () => {
    const salt = new Uint8Array(32).fill(0x5a);
    const a = await deriveWebPbkdf2Sha256('49281736', salt, 1000, 32);
    const b = await deriveWebPbkdf2Sha256('49281736', salt, 1000, 32);
    const c = await deriveWebPbkdf2Sha256('49281737', salt, 1000, 32);
    assert.equal(a.byteLength, 32);
    assert.deepEqual(a, b);
    assert.notDeepEqual(a, c);
  });

  await test('Setup rejects non-owner, mismatch, weak/common/sequential/date/phone-overlap credentials', async () => {
    const storage = createMemoryStorage();
    clearAllPosSessionsForTest();

    const nonOwner = await configurePosCredential({
      businessId: 'biz_alpha',
      mode: 'pin',
      credential: '49281736',
      confirmCredential: '49281736',
      canManage: false,
      iterationsOverrideForTest: TEST_ITERATIONS,
      storage,
    });
    assert.equal(nonOwner.ok, false);
    assert.equal(nonOwner.status.state, 'NOT_CONFIGURED');

    const mismatch = await configurePosCredential({
      businessId: 'biz_alpha',
      mode: 'pin',
      credential: '49281736',
      confirmCredential: '49281735',
      canManage: true,
      iterationsOverrideForTest: TEST_ITERATIONS,
      storage,
    });
    assert.equal(mismatch.ok, false);

    for (const weak of ['12345678', '11111111', '20250115', '1234', '71234567']) {
      const res = await configurePosCredential({
        businessId: 'biz_alpha',
        mode: 'pin',
        credential: weak,
        confirmCredential: weak,
        canManage: true,
        businessPhones: ['+254712345678'],
        iterationsOverrideForTest: TEST_ITERATIONS,
        storage,
      });
      assert.equal(res.ok, false, `Weak PIN ${weak} should be rejected`);
    }
  });

  await test('Setup stores zero plaintext and verifies correctly across simulated app restart', async () => {
    const storage = createMemoryStorage();
    clearAllPosSessionsForTest();
    const secret = '58392047';

    const setup = await configurePosCredential({
      businessId: 'biz_alpha',
      mode: 'pin',
      credential: secret,
      confirmCredential: secret,
      canManage: true,
      iterationsOverrideForTest: TEST_ITERATIONS,
      storage,
      nowMs: 1_000_000,
    });
    assert.equal(setup.ok, true);
    assert.equal(setup.status.platform, 'web_browser');
    assert.equal(setup.status.assuranceTier, 'web_lower_assurance');
    assert.equal(setup.status.state, 'UNLOCKED');

    // Assert zero plaintext in storage
    for (const [k, v] of storage.data.entries()) {
      assert.equal(v.includes(secret), false, `Plaintext leaked in key ${k}`);
    }

    // Simulate app restart (clear in-memory unlocked session)
    clearAllPosSessionsForTest();
    const afterRestart = getPosSecurityStatus('biz_alpha', { storage, nowMs: 1_005_000 });
    assert.equal(afterRestart.state, 'LOCKED');

    const bad = await verifyPosCredential({
      businessId: 'biz_alpha',
      credential: '99998888',
      storage,
      nowMs: 1_006_000,
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.status.failedAttempts, 1);

    const good = await verifyPosCredential({
      businessId: 'biz_alpha',
      credential: secret,
      storage,
      nowMs: 1_007_000,
    });
    assert.equal(good.ok, true);
    assert.equal(good.status.state, 'UNLOCKED');
    assert.equal(good.status.failedAttempts, 0);
  });

  await test('Progressive lockout ladder, 24h cap, persistence, and wall-clock rollback protection', async () => {
    const storage = createMemoryStorage();
    clearAllPosSessionsForTest();
    const t0 = 10_000_000;

    await configurePosCredential({
      businessId: 'biz_lock',
      mode: 'pin',
      credential: '73915284',
      confirmCredential: '73915284',
      canManage: true,
      iterationsOverrideForTest: TEST_ITERATIONS,
      storage,
      nowMs: t0,
    });
    markPosSessionLocked('biz_lock');

    // 4 wrong attempts: still allowed
    for (let i = 1; i <= 4; i++) {
      const r = await verifyPosCredential({
        businessId: 'biz_lock',
        credential: '11112223',
        storage,
        nowMs: t0 + i * 1000,
      });
      assert.equal(r.ok, false);
      assert.equal(r.status.state, 'LOCKED');
      assert.equal(r.status.failedAttempts, i);
    }

    // 5th wrong attempt triggers 60s lockout
    const fifth = await verifyPosCredential({
      businessId: 'biz_lock',
      credential: '11112223',
      storage,
      nowMs: t0 + 5000,
    });
    assert.equal(fifth.status.state, 'TEMPORARILY_LOCKED');
    assert.equal(fifth.status.remainingLockoutMs, 60_000);

    // Wall-clock rollback MUST NOT shorten remaining lockout
    const rolledBack = getPosSecurityStatus('biz_lock', { storage, nowMs: t0 - 500_000 });
    assert.equal(rolledBack.state, 'TEMPORARILY_LOCKED');
    assert.equal(rolledBack.clockRollbackDetected, true);
    assert.equal(rolledBack.remainingLockoutMs, 60_000);

    // Wait past 60s -> unlocks verification attempt again
    const afterWait = getPosSecurityStatus('biz_lock', { storage, nowMs: t0 + 66_000 });
    assert.equal(afterWait.state, 'LOCKED');
    assert.equal(afterWait.remainingLockoutMs, 0);

    // 10th wrong attempt hits 24h cap
    for (let i = 6; i <= 10; i++) {
      const statusBefore = getPosSecurityStatus('biz_lock', {
        storage,
        nowMs: t0 + i * 100_000_000,
      });
      assert.equal(statusBefore.state, 'LOCKED');
      const r = await verifyPosCredential({
        businessId: 'biz_lock',
        credential: '11112223',
        storage,
        nowMs: t0 + i * 100_000_000 + 1000,
      });
      assert.equal(r.status.state, 'TEMPORARILY_LOCKED');
      assert.ok(r.status.remainingLockoutMs <= MAX_LOCAL_LOCKOUT_MS);
      if (i === 10) {
        assert.equal(r.status.remainingLockoutMs, MAX_LOCAL_LOCKOUT_MS);
      }
    }
  });

  await test('Missing record, corrupted JSON, or integrity tamper forces RECOVERY_REQUIRED', async () => {
    // Missing throttle file
    const s1 = createMemoryStorage();
    clearAllPosSessionsForTest();
    await configurePosCredential({
      businessId: 'biz_corrupt1',
      mode: 'pin',
      credential: '84629173',
      confirmCredential: '84629173',
      canManage: true,
      iterationsOverrideForTest: TEST_ITERATIONS,
      storage: s1,
    });
    s1.removeItem('dp_pos_throttle_v1_biz_corrupt1');
    const missingThrottle = getPosSecurityStatus('biz_corrupt1', { storage: s1 });
    assert.equal(missingThrottle.state, 'RECOVERY_REQUIRED');
    assert.equal(missingThrottle.recoveryReason, 'throttle_missing');

    // Corrupted JSON
    const s2 = createMemoryStorage();
    await configurePosCredential({
      businessId: 'biz_corrupt2',
      mode: 'pin',
      credential: '84629173',
      confirmCredential: '84629173',
      canManage: true,
      iterationsOverrideForTest: TEST_ITERATIONS,
      storage: s2,
    });
    s2.setItem('dp_pos_vault_v1_biz_corrupt2', '{bad-json');
    assert.equal(getPosSecurityStatus('biz_corrupt2', { storage: s2 }).state, 'RECOVERY_REQUIRED');

    // Tampered verifier hash (integrity mismatch)
    const s3 = createMemoryStorage();
    await configurePosCredential({
      businessId: 'biz_tamper',
      mode: 'pin',
      credential: '84629173',
      confirmCredential: '84629173',
      canManage: true,
      iterationsOverrideForTest: TEST_ITERATIONS,
      storage: s3,
    });
    const parsed = JSON.parse(s3.getItem('dp_pos_vault_v1_biz_tamper')!);
    parsed.hashB64u = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    s3.setItem('dp_pos_vault_v1_biz_tamper', JSON.stringify(parsed));
    const tamperRes = await verifyPosCredential({
      businessId: 'biz_tamper',
      credential: '84629173',
      storage: s3,
    });
    assert.equal(tamperRes.ok, false);
    assert.equal(tamperRes.status.state, 'RECOVERY_REQUIRED');
    assert.equal(tamperRes.status.recoveryReason, 'integrity_mismatch');
  });

  await test('Owner recovery clears only scoped business; Staff/Rider cannot reset', async () => {
    const storage = createMemoryStorage();
    clearAllPosSessionsForTest();
    await configurePosCredential({
      businessId: 'biz_one',
      mode: 'pin',
      credential: '62947183',
      confirmCredential: '62947183',
      canManage: true,
      iterationsOverrideForTest: TEST_ITERATIONS,
      storage,
    });
    await configurePosCredential({
      businessId: 'biz_two',
      mode: 'passphrase',
      credential: 'BlueMango!2026',
      confirmCredential: 'BlueMango!2026',
      canManage: true,
      iterationsOverrideForTest: TEST_ITERATIONS,
      storage,
    });

    const staffAttempt = resetPosSecurityAsOwner({
      businessId: 'biz_one',
      isOwner: false,
      isStandaloneLocalWorkspace: false,
      confirmedConsequences: true,
      storage,
    });
    assert.equal(staffAttempt.ok, false);
    assert.equal(getPosSecurityStatus('biz_one', { storage }).configured, true);

    const unconfirmed = resetPosSecurityAsOwner({
      businessId: 'biz_one',
      isOwner: true,
      isStandaloneLocalWorkspace: false,
      confirmedConsequences: false,
      storage,
    });
    assert.equal(unconfirmed.ok, false);

    const ownerReset = resetPosSecurityAsOwner({
      businessId: 'biz_one',
      isOwner: true,
      isStandaloneLocalWorkspace: false,
      confirmedConsequences: true,
      storage,
    });
    assert.equal(ownerReset.ok, true);
    assert.equal(getPosSecurityStatus('biz_one', { storage }).state, 'NOT_CONFIGURED');
    // biz_two remains completely untouched
    assert.equal(getPosSecurityStatus('biz_two', { storage }).configured, true);
  });

  await test('Change and disable credential require current credential verification', async () => {
    const storage = createMemoryStorage();
    clearAllPosSessionsForTest();
    await configurePosCredential({
      businessId: 'biz_chg',
      mode: 'pin',
      credential: '48291736',
      confirmCredential: '48291736',
      canManage: true,
      iterationsOverrideForTest: TEST_ITERATIONS,
      storage,
    });

    const badChange = await changePosCredential({
      businessId: 'biz_chg',
      currentCredential: '00009999',
      nextMode: 'pin',
      nextCredential: '93847162',
      confirmNextCredential: '93847162',
      canManage: true,
      iterationsOverrideForTest: TEST_ITERATIONS,
      storage,
    });
    assert.equal(badChange.ok, false);

    const goodChange = await changePosCredential({
      businessId: 'biz_chg',
      currentCredential: '48291736',
      nextMode: 'passphrase',
      nextCredential: 'KilimaniShop#99',
      confirmNextCredential: 'KilimaniShop#99',
      canManage: true,
      iterationsOverrideForTest: TEST_ITERATIONS,
      storage,
    });
    assert.equal(goodChange.ok, true);
    assert.equal(goodChange.status.mode, 'passphrase');

    const badDisable = await disablePosCredential({
      businessId: 'biz_chg',
      currentCredential: '48291736',
      canManage: true,
      storage,
    });
    assert.equal(badDisable.ok, false);

    const goodDisable = await disablePosCredential({
      businessId: 'biz_chg',
      currentCredential: 'KilimaniShop#99',
      canManage: true,
      storage,
    });
    assert.equal(goodDisable.ok, true);
    assert.equal(goodDisable.status.state, 'NOT_CONFIGURED');
  });

  await test('Android bridge reports hardware/software honestly and handles Keystore invalidation', () => {
    const storage = createMemoryStorage();
    clearAllPosSessionsForTest();

    const makeBridge = (state: string, assuranceLevel: string, recoveryReason: string | null = null): AndroidPosSecurityBridge => ({
      getStatus: () =>
        JSON.stringify({
          state,
          configured: state !== 'NOT_CONFIGURED',
          mode: 'pin',
          assuranceLevel,
          failedAttempts: 0,
          remainingLockoutMs: 0,
          recoveryReason,
        }),
      configureCredential: () => JSON.stringify({ ok: true }),
      verifyCredential: () => JSON.stringify({ ok: true, message: 'Unlocked.' }),
      changeCredential: () => JSON.stringify({ ok: true }),
      removeCredential: () => JSON.stringify({ ok: true }),
      resetAfterOwnerRecovery: () => JSON.stringify({ ok: true }),
    });

    const sb = getPosSecurityStatus('biz_and', {
      storage,
      androidBridge: makeBridge('LOCKED', 'strongbox'),
    });
    assert.equal(sb.assuranceTier, 'hardware_backed_android');
    assert.match(sb.assuranceLabel, /StrongBox/);

    const sw = getPosSecurityStatus('biz_and', {
      storage,
      androidBridge: makeBridge('LOCKED', 'software_only'),
    });
    assert.equal(sw.assuranceTier, 'software_only_android');
    assert.match(sw.assuranceLabel, /Software-backed/);

    const inv = getPosSecurityStatus('biz_and', {
      storage,
      androidBridge: makeBridge('RECOVERY_REQUIRED', 'tee', 'keystore_invalidated'),
    });
    assert.equal(inv.state, 'RECOVERY_REQUIRED');
    assert.equal(inv.recoveryReason, 'keystore_invalidated');
  });

  await test('Policy persistence and auto-lock timeout evaluation', () => {
    const storage = createMemoryStorage();
    const def = loadPosSecurityPolicy('biz_pol', storage);
    assert.deepEqual(def, DEFAULT_POS_SECURITY_POLICY);

    savePosSecurityPolicy('biz_pol', { requireOnExit: true, autoLockSeconds: 30 }, storage);
    const saved = loadPosSecurityPolicy('biz_pol', storage);
    assert.equal(saved.requireOnExit, true);
    assert.equal(saved.autoLockSeconds, 30);

    assert.equal(shouldAutoLockAfterElapsed(saved, 29_999), false);
    assert.equal(shouldAutoLockAfterElapsed(saved, 30_000), true);
    assert.equal(shouldAutoLockAfterElapsed({ ...saved, autoLockSeconds: 0 }, 0), true);
    assert.equal(shouldAutoLockAfterElapsed({ ...saved, autoLockSeconds: -1 }, 999_999_999), false);
    assert.equal(shouldAutoLockAfterElapsed({ ...saved, lockOnBackground: false }, 999_999), false);
    assert.equal(formatLockoutRemaining(60_000), '1 min');
    assert.equal(formatLockoutRemaining(5_000), '5s');
    assert.equal(formatLockoutRemaining(3_600_000), '1h');
  });

  await test('Static contract audit of Android PosLocalAccessManager.kt & MainActivity.kt', () => {
    const mgrPath = path.resolve('android/app/src/main/java/com/deliverpin/app/possecurity/PosLocalAccessManager.kt');
    const mainPath = path.resolve('android/app/src/main/java/com/deliverpin/app/MainActivity.kt');
    const mgr = fs.readFileSync(mgrPath, 'utf8');
    const main = fs.readFileSync(mainPath, 'utf8');

    assert.match(mgr, /PBKDF2WithHmacSHA256/);
    assert.match(mgr, /HmacSHA256/); // API 24-25 fallback
    assert.match(mgr, /SecureRandom/);
    assert.match(mgr, /MessageDigest\.isEqual/);
    assert.match(mgr, /KeyPermanentlyInvalidatedException/);
    assert.match(mgr, /AEADBadTagException/);
    assert.match(mgr, /RECOVERY_REQUIRED/);
    assert.match(mgr, /Arrays\.fill/);
    assert.match(main, /DeliverPinPosSecurity/);
    assert.match(main, /deliverpin:lifecycle/);
    assert.match(main, /deliverpin:pos-native-unlock/);
    assert.match(main, /openNativeUnlockKeypad/);
    assert.match(main, /api\.whatsapp\.com/);
  });

  console.log(`\nPOS Access Security Suite: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

void run();
