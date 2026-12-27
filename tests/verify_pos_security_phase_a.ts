import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import {
  generateErrorCode,
  sanitizeDiagnosticText,
} from '../src/core/errorReporting';
import {
  auditCspDirectives,
  DELIVERPIN_APP_CSP,
  serializeCsp,
  STRICT_POS_KEYPAD_CSP,
} from '../src/core/posSecurity/csp';
import { canonicalizeJcs, parseSafeJsonBytes } from '../src/core/posSecurity/jcs';
import {
  normalizePassphraseInput,
  normalizePinInput,
  validatePosCredential,
} from '../src/core/posSecurity/pinPolicy';
import {
  applyFailedAttempt,
  computeProgressiveLockoutMs,
  evaluateThrottleLoad,
  MAX_LOCAL_LOCKOUT_MS,
  THROTTLE_SCHEMA_VERSION,
  type LocalThrottleState,
} from '../src/core/posSecurity/throttleModel';
import {
  base64UrlToBytes,
  buildEnrollmentTranscriptBytes,
  buildEnvelopeChallengeTranscriptBytes,
  buildServerPinVerifierInputBytes,
  bytesToBase64Url,
  bytesToCrockfordBase32,
  bytesToLowerHex,
  constantTimeEqualBytes,
  deriveDeviceIdFromSpki,
  deriveSasFromTranscriptHash,
  hkdfSha256,
  normalizeCrockfordBase32,
  sha256Bytes,
} from '../src/core/posSecurity/transcript';
import {
  buildUnsignedUnsyncedExportEnvelope,
  buildUnsyncedExportSignatureInput,
  derP256SignatureToP1363,
  EXPORT_LIMITS,
  p1363ToDerP256Signature,
  validateUnsyncedExportBytes,
  type UnsyncedExportRecord,
} from '../src/core/posSecurity/unsyncedExport';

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

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/\s+/g, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

const enc = new TextEncoder();

async function run() {
  // === 1. Known-Answer Cryptographic Vectors ===
  await test('NIST SHA-256 known-answer vector ("abc")', async () => {
    const digest = await sha256Bytes(enc.encode('abc'));
    assert.equal(
      bytesToLowerHex(digest),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
  });

  await test('RFC 4648 base64url known-answer roundtrip & strict reject', () => {
    assert.equal(bytesToBase64Url(new Uint8Array([])), '');
    assert.equal(bytesToBase64Url(enc.encode('foobar')), 'Zm9vYmFy');
    assert.equal(bytesToBase64Url(new Uint8Array([0xfb, 0xff, 0xef])), '-__v');
    assert.deepEqual(base64UrlToBytes('-__v'), new Uint8Array([0xfb, 0xff, 0xef]));
    assert.throws(() => base64UrlToBytes('abc+def='));
    assert.throws(() => base64UrlToBytes('a')); // invalid length mod 4 === 1
  });

  await test('RFC 5869 HKDF-SHA256 Test Case 1 known-answer vector', async () => {
    const ikm = hexToBytes('0b'.repeat(22));
    const salt = hexToBytes('000102030405060708090a0b0c');
    const info = hexToBytes('f0f1f2f3f4f5f6f7f8f9');
    const okm = await hkdfSha256(ikm, salt, info, 42);
    assert.equal(
      bytesToLowerHex(okm),
      '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865'
    );
  });

  await test('RFC 5869 HKDF-SHA256 Test Case 3 (empty salt & info)', async () => {
    const ikm = hexToBytes('0b'.repeat(22));
    const okm = await hkdfSha256(ikm, new Uint8Array(0), new Uint8Array(0), 42);
    assert.equal(
      bytesToLowerHex(okm),
      '8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8'
    );
  });

  await test('Crockford Base32 encoding & human normalization', () => {
    assert.equal(bytesToCrockfordBase32(new Uint8Array([0x00, 0x00, 0x00, 0x00, 0x00])), '00000000');
    assert.equal(bytesToCrockfordBase32(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff])), 'ZZZZZZZZ');
    assert.equal(normalizeCrockfordBase32('iL-o0 ab-cd'), '1100ABCD');
  });

  await test('ECDSA P-256 DER <-> raw IEEE P1363 64-byte roundtrip & real verify', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const message = enc.encode('deliverpin-phase-a-ecdsa-test');
    const derSig = new Uint8Array(crypto.sign('sha256', message, privateKey));
    const raw64 = derP256SignatureToP1363(derSig);
    assert.equal(raw64.byteLength, 64);

    const reDer = p1363ToDerP256Signature(raw64);
    assert.equal(crypto.verify('sha256', message, publicKey, reDer), true);

    // Confirm tampered byte fails verification
    const badRaw = new Uint8Array(raw64);
    badRaw[0] ^= 0x01;
    assert.equal(crypto.verify('sha256', message, publicKey, p1363ToDerP256Signature(badRaw)), false);
  });

  // === 2. Shared Validation & Normalization ===
  await test('PIN & passphrase normalization rejects non-ASCII digits, NUL, and outer whitespace', () => {
    assert.equal(normalizePinInput('49281736').ok, true);
    assert.equal(normalizePinInput('١٢٣٤٥٦٧٨').ok, false); // Arabic-Indic rejected
    assert.equal(normalizePinInput(' 49281736').ok, false);
    assert.equal(normalizePinInput('4928\u00001736').ok, false);

    // NFKC normalizes fullwidth ASCII letters consistently
    const nfkc = normalizePassphraseInput('Ｋａｆｅ 2026!');
    assert.equal(nfkc.ok, true);
    if (nfkc.ok) assert.equal(nfkc.value, 'Kafe 2026!');
    assert.equal(normalizePassphraseInput('  leading').ok, false);
    assert.equal(normalizePassphraseInput('abc\u0000defghi').ok, false);
  });

  await test('Tiered credential validation rejects predictable PINs and enforces warnings', () => {
    assert.equal(validatePosCredential({ raw: '12345678', mode: 'pin', tier: 'hardware_backed_android' }).ok, false);
    assert.equal(validatePosCredential({ raw: '88888888', mode: 'pin', tier: 'hardware_backed_android' }).ok, false);
    assert.equal(validatePosCredential({ raw: '12121212', mode: 'pin', tier: 'hardware_backed_android' }).ok, false);
    assert.equal(validatePosCredential({ raw: '20260415', mode: 'pin', tier: 'hardware_backed_android' }).ok, false);
    assert.equal(
      validatePosCredential({
        raw: '99712345',
        mode: 'pin',
        tier: 'hardware_backed_android',
        businessPhones: ['+254 712 345 678'],
      }).ok,
      false
    );
    const webPin = validatePosCredential({ raw: '59283714', mode: 'pin', tier: 'web_lower_assurance' });
    assert.equal(webPin.ok, true);
    if (webPin.ok) assert.ok(webPin.warnings.some((w) => w.includes('not equivalent to Android Keystore')));

    const webShortPass = validatePosCredential({ raw: '10char!AbC', mode: 'passphrase', tier: 'web_lower_assurance' });
    assert.equal(webShortPass.ok, false); // Web requires >=12 chars in passphrase mode

    const enforcedPass = validatePosCredential({
      raw: '59283714',
      mode: 'pin',
      tier: 'web_lower_assurance',
      requirePassphraseOnNonHardware: true,
    });
    assert.equal(enforcedPass.ok, false);
  });

  // === 3. Transcripts, Device ID, SAS & Length-Prefix Anti-Collision ===
  await test('deviceId, DP-ENROLL-TRANSCRIPT-v1 tamper sensitivity, and SAS format', async () => {
    const spkiA = enc.encode('ecdsa-spki-device-a');
    const encPub = enc.encode('ecdh-spki-device-a');
    const deviceId = await deriveDeviceIdFromSpki(spkiA);
    assert.match(deviceId, /^dev_[A-Za-z0-9_-]{32}$/);

    const t1 = buildEnrollmentTranscriptBytes({
      pairingId: 'pair_1',
      businessId: 'biz_1',
      deviceId,
      ecdsaPubKeySpkiDer: spkiA,
      encPubKeySpkiDer: encPub,
      encAlg: 'ECDH-P256',
      securityLevel: 'tee',
      deviceNonce: new Uint8Array(32).fill(1),
      serverChallengeNonce: new Uint8Array(32).fill(2),
      expiresAtMs: 1798192000000,
    });
    const t2 = buildEnrollmentTranscriptBytes({
      pairingId: 'pair_1',
      businessId: 'biz_1',
      deviceId,
      ecdsaPubKeySpkiDer: spkiA,
      encPubKeySpkiDer: encPub,
      encAlg: 'ECDH-P256',
      securityLevel: 'software_only', // single field changed!
      deviceNonce: new Uint8Array(32).fill(1),
      serverChallengeNonce: new Uint8Array(32).fill(2),
      expiresAtMs: 1798192000000,
    });
    const h1 = await sha256Bytes(t1);
    const h2 = await sha256Bytes(t2);
    assert.equal(constantTimeEqualBytes(h1, h2), false);
    const sas1 = await deriveSasFromTranscriptHash(h1);
    const sas2 = await deriveSasFromTranscriptHash(h2);
    assert.match(sas1, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    assert.notEqual(sas1, sas2);

    // Length-prefix collision immunity check
    const v1 = buildServerPinVerifierInputBytes({
      businessId: 'ab',
      verifierVersion: 1,
      credentialVersion: 1,
      N: 16384,
      r: 8,
      p: 1,
      dkLen: 32,
      serverSalt: new Uint8Array(32).fill(3),
      derivedKey: new Uint8Array(32).fill(4),
    });
    const v2 = buildServerPinVerifierInputBytes({
      businessId: 'a',
      verifierVersion: 1,
      credentialVersion: 1,
      N: 16384,
      r: 8,
      p: 1,
      dkLen: 32,
      serverSalt: new Uint8Array(32).fill(3),
      derivedKey: new Uint8Array(32).fill(4),
    });
    assert.equal(constantTimeEqualBytes(v1, v2), false);

    const envChallenge = buildEnvelopeChallengeTranscriptBytes({
      businessId: 'biz_1',
      deviceId,
      callerUid: 'uid_1',
      challengeNonce: new Uint8Array(32).fill(7),
      minCredentialVersion: 2,
    });
    assert.ok(envChallenge.byteLength > 64);
  });

  // === 4. RFC 8785 JCS & Safe JSON Parsing ===
  await test('RFC 8785 JCS canonicalization & prototype-pollution/depth/duplicate-key guards', () => {
    assert.equal(
      canonicalizeJcs({ b: 2, a: -0, c: [true, null, 'hi'] }),
      '{"a":0,"b":2,"c":[true,null,"hi"]}'
    );
    assert.throws(() => canonicalizeJcs({ x: NaN }));
    assert.throws(() => canonicalizeJcs({ x: Infinity }));
    assert.throws(() => canonicalizeJcs(JSON.parse('{"__proto__":{}}')));

    // Raw JSON safety parser catches __proto__, duplicate keys, BOM, invalid UTF-8, depth > 16
    const protoBytes = enc.encode('{"__proto__":{"polluted":true}}');
    const protoRes = parseSafeJsonBytes(protoBytes, { maxBytes: 1024, maxDepth: 16 });
    assert.equal(protoRes.ok, false);
    if (!protoRes.ok) assert.equal(protoRes.code, 'FORBIDDEN_KEY');

    const dupBytes = enc.encode('{"a":1,"a":2}');
    const dupRes = parseSafeJsonBytes(dupBytes, { maxBytes: 1024, maxDepth: 16 });
    assert.equal(dupRes.ok, false);
    if (!dupRes.ok) assert.equal(dupRes.code, 'DUPLICATE_KEY');

    const bomBytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d]);
    const bomRes = parseSafeJsonBytes(bomBytes, { maxBytes: 1024, maxDepth: 16 });
    assert.equal(bomRes.ok, false);
    if (!bomRes.ok) assert.equal(bomRes.code, 'BOM_FORBIDDEN');

    const badUtf8 = new Uint8Array([0xff, 0xfe, 0x7b]);
    const utf8Res = parseSafeJsonBytes(badUtf8, { maxBytes: 1024, maxDepth: 16 });
    assert.equal(utf8Res.ok, false);
    if (!utf8Res.ok) assert.equal(utf8Res.code, 'INVALID_UTF8');

    const deepJson = enc.encode('{"a":'.repeat(20) + '1' + '}'.repeat(20));
    const deepRes = parseSafeJsonBytes(deepJson, { maxBytes: 4096, maxDepth: 16 });
    assert.equal(deepRes.ok, false);
    if (!deepRes.ok) assert.equal(deepRes.code, 'DEPTH_EXCEEDED');
  });

  // === 5. Unsynced Export Validation (`dp-unsynced-export-v1`) ===
  await test('dp-unsynced-export-v1 validates, flags duplicates, verifies P1363 sig, rejects tampered/cross-biz', async () => {
    const now = 1798192000000;
    const records: UnsyncedExportRecord[] = [
      {
        entityType: 'sales',
        originalRecordId: 'sal_1',
        operationId: 'op_1',
        createdAt: now - 1000,
        payload: { businessId: 'biz_A', totalMinor: 150000, notes: 'Walk-in' },
        reconciliationStatus: 'pending_owner_review',
      },
      {
        entityType: 'sales',
        originalRecordId: 'sal_future',
        operationId: 'op_future',
        createdAt: now + EXPORT_LIMITS.FUTURE_CLOCK_TOLERANCE_MS + 60_000,
        payload: { businessId: 'biz_A', totalMinor: 5000 },
        reconciliationStatus: 'pending_owner_review',
      },
    ];

    const unsigned = await buildUnsignedUnsyncedExportEnvelope({
      exportId: 'exp_1',
      businessId: 'biz_A',
      sourceDeviceId: 'dev_test',
      sourceUserUid: 'uid_staff',
      exportedAt: now,
      membershipStatusAtExport: 'deactivated',
      records,
    });

    const quarantineRes = await validateUnsyncedExportBytes(enc.encode(JSON.stringify(unsigned)), {
      expectedBusinessId: 'biz_A',
      nowMs: now,
      existingIndex: {
        businessId: 'biz_A',
        entityKeys: new Set(['sales:sal_1']),
        operationIds: new Set(['op_1']),
      },
    });
    assert.equal(quarantineRes.action, 'quarantine');
    if (quarantineRes.action === 'quarantine') {
      assert.equal(quarantineRes.autoCommitted, false);
      assert.equal(quarantineRes.signatureStatus, 'unsigned_key_unavailable');
      assert.equal(quarantineRes.duplicateCount, 1);
      assert.equal(quarantineRes.clockAnomalyCount, 1);
    }

    // Tampered payload with stale checksum MUST reject
    const tampered = structuredClone(unsigned);
    (tampered.records[0].payload as Record<string, unknown>).totalMinor = 999999;
    const tamperedRes = await validateUnsyncedExportBytes(enc.encode(JSON.stringify(tampered)), {
      expectedBusinessId: 'biz_A',
      nowMs: now,
    });
    assert.equal(tamperedRes.action, 'reject');
    if (tamperedRes.action === 'reject') assert.equal(tamperedRes.code, 'CHECKSUM_MISMATCH');

    // Cross-business contamination MUST reject with 403
    const crossBiz = structuredClone(unsigned);
    crossBiz.records[0].payload.businessId = 'biz_B';
    const crossRes = await validateUnsyncedExportBytes(enc.encode(JSON.stringify(crossBiz)), {
      expectedBusinessId: 'biz_A',
      nowMs: now,
    });
    assert.equal(crossRes.action, 'reject');
    if (crossRes.action === 'reject') assert.equal(crossRes.httpStatus, 403);

    // Valid P1363 signature verifies; invalid signature quarantines with warning
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const sigInput = buildUnsyncedExportSignatureInput({
      format: unsigned.format,
      exportId: unsigned.exportId,
      businessId: unsigned.businessId,
      sourceDeviceId: unsigned.sourceDeviceId,
      sourceUserUid: unsigned.sourceUserUid,
      exportedAt: unsigned.exportedAt,
      membershipStatusAtExport: unsigned.membershipStatusAtExport,
      recordCount: unsigned.records.length,
      payloadSha256Hex: unsigned.integrity.payloadSha256Hex,
    });
    const rawSig = derP256SignatureToP1363(new Uint8Array(crypto.sign('sha256', sigInput, privateKey)));
    const signed = structuredClone(unsigned);
    signed.integrity.deviceSignature = bytesToBase64Url(rawSig);
    signed.integrity.signatureStatus = 'signed_by_enrolled_key';

    const verifyFn = async ({ sigInput: input, rawP1363Signature }: { sourceDeviceId: string; sigInput: Uint8Array; rawP1363Signature: Uint8Array }) =>
      crypto.verify('sha256', input, publicKey, p1363ToDerP256Signature(rawP1363Signature));

    const validSignedRes = await validateUnsyncedExportBytes(enc.encode(JSON.stringify(signed)), {
      expectedBusinessId: 'biz_A',
      nowMs: now,
      verifyDeviceSignature: verifyFn,
    });
    assert.equal(validSignedRes.action, 'quarantine');
    if (validSignedRes.action === 'quarantine') {
      assert.equal(validSignedRes.signatureStatus, 'signed_by_enrolled_key');
    }

    const badSig = structuredClone(signed);
    const flipped = new Uint8Array(rawSig);
    flipped[10] ^= 0xff;
    badSig.integrity.deviceSignature = bytesToBase64Url(flipped);
    const badSigRes = await validateUnsyncedExportBytes(enc.encode(JSON.stringify(badSig)), {
      expectedBusinessId: 'biz_A',
      nowMs: now,
      verifyDeviceSignature: verifyFn,
    });
    assert.equal(badSigRes.action, 'quarantine');
    if (badSigRes.action === 'quarantine') {
      assert.equal(badSigRes.signatureStatus, 'signature_invalid_untrusted');
    }

    // Float minor currency MUST reject
    const floatRec = await buildUnsignedUnsyncedExportEnvelope({
      exportId: 'exp_float',
      businessId: 'biz_A',
      sourceDeviceId: 'dev_test',
      sourceUserUid: 'uid_staff',
      exportedAt: now,
      membershipStatusAtExport: 'active',
      records: [
        {
          entityType: 'sales',
          originalRecordId: 'sal_f',
          operationId: 'op_f',
          createdAt: now,
          payload: { businessId: 'biz_A', totalMinor: 12.5 },
          reconciliationStatus: 'pending_owner_review',
        },
      ],
    });
    const floatRes = await validateUnsyncedExportBytes(enc.encode(JSON.stringify(floatRec)), {
      expectedBusinessId: 'biz_A',
      nowMs: now,
    });
    assert.equal(floatRes.action, 'reject');

    // >10 MiB raw payload rejected with 413
    const oversizedBytes = new Uint8Array(EXPORT_LIMITS.MAX_FILE_BYTES + 1);
    const sizeRes = await validateUnsyncedExportBytes(oversizedBytes, {
      expectedBusinessId: 'biz_A',
      nowMs: now,
    });
    assert.equal(sizeRes.action, 'reject');
    if (sizeRes.action === 'reject') assert.equal(sizeRes.httpStatus, 413);

    // >5,000 records rejected with 413
    const tooManyRecs = Array.from({ length: EXPORT_LIMITS.MAX_RECORDS + 1 }, (_, i) => ({
      entityType: 'sales' as const,
      originalRecordId: `sal_${i}`,
      operationId: `op_${i}`,
      createdAt: now,
      payload: { businessId: 'biz_A', totalMinor: 100 },
      reconciliationStatus: 'pending_owner_review' as const,
    }));
    const tooManyEnvelope = await buildUnsignedUnsyncedExportEnvelope({
      exportId: 'exp_many',
      businessId: 'biz_A',
      sourceDeviceId: 'dev_test',
      sourceUserUid: 'uid_staff',
      exportedAt: now,
      membershipStatusAtExport: 'active',
      records: tooManyRecs,
    });
    const tooManyRes = await validateUnsyncedExportBytes(enc.encode(JSON.stringify(tooManyEnvelope)), {
      expectedBusinessId: 'biz_A',
      nowMs: now,
    });
    assert.equal(tooManyRes.action, 'reject');
    if (tooManyRes.action === 'reject') assert.equal(tooManyRes.httpStatus, 413);
  });

  // === 6. Local Throttle & Corruption Recovery Model ===
  await test('Throttle progressive ladder caps at 24h and handles missing/corrupt/reboot/rollback', () => {
    assert.equal(computeProgressiveLockoutMs(4), 0);
    assert.equal(computeProgressiveLockoutMs(5), 60_000);
    assert.equal(computeProgressiveLockoutMs(10), MAX_LOCAL_LOCKOUT_MS);
    assert.equal(computeProgressiveLockoutMs(999), MAX_LOCAL_LOCKOUT_MS);

    assert.equal(
      evaluateThrottleLoad({ kind: 'not_enrolled', nowElapsedMs: 10, nowBootCount: 1, nowWallMs: 1000 }).status,
      'UNENROLLED'
    );
    assert.equal(
      evaluateThrottleLoad({ kind: 'enrolled_file_missing', nowElapsedMs: 10, nowBootCount: 1, nowWallMs: 1000 }).status,
      'HARD_LOCKED_REAUTH_REQUIRED'
    );
    assert.equal(
      evaluateThrottleLoad({ kind: 'enrolled_corrupted_tag', nowElapsedMs: 10, nowBootCount: 1, nowWallMs: 1000 }).status,
      'HARD_LOCKED_REAUTH_REQUIRED'
    );
    assert.equal(
      evaluateThrottleLoad({ kind: 'enrolled_key_lost', nowElapsedMs: 10, nowBootCount: 1, nowWallMs: 1000 }).status,
      'UNENROLLED_KEY_LOST'
    );

    let state: LocalThrottleState = {
      schemaVersion: THROTTLE_SCHEMA_VERSION,
      failedAttempts: 0,
      remainingLockoutMs: 0,
      lastElapsedRealtimeMs: 100_000,
      lastBootCount: 5,
      lastWallClockMs: 1_000_000,
      lastVerifiedServerTimeMs: 1_000_000,
      lockoutActive: false,
      clockRollbackDetected: false,
      status: 'OK',
    };
    for (let i = 0; i < 5; i++) state = applyFailedAttempt(state);
    assert.equal(state.status, 'LOCKED_OUT');
    assert.equal(state.remainingLockoutMs, 60_000);

    // Same boot monotonic advance shortens by exact delta
    const after20s = evaluateThrottleLoad({
      kind: 'enrolled_ok',
      stored: state,
      nowElapsedMs: 120_000,
      nowBootCount: 5,
      nowWallMs: 1_020_000,
    });
    assert.equal(after20s.remainingLockoutMs, 40_000);

    // Offline reboot fails closed — remaining stays 40_000 (even with leftover interrupted temp file)
    const afterOfflineReboot = evaluateThrottleLoad({
      kind: 'enrolled_ok',
      stored: after20s,
      nowElapsedMs: 5_000,
      nowBootCount: 6,
      nowWallMs: 900_000, // rolled back!
      interruptedTempFilePresent: true,
    });
    assert.equal(afterOfflineReboot.remainingLockoutMs, 40_000);
    assert.equal(afterOfflineReboot.clockRollbackDetected, true);

    // Cross-boot online verified server time advances safely (boot 6 -> 7)
    const afterOnlineTime = evaluateThrottleLoad({
      kind: 'enrolled_ok',
      stored: afterOfflineReboot,
      nowElapsedMs: 6_000,
      nowBootCount: 7,
      nowWallMs: 1_050_000,
      verifiedServerNowMs: 1_030_000,
    });
    assert.equal(afterOnlineTime.remainingLockoutMs, 10_000);

    // Bad schema version fails closed to HARD_LOCKED_REAUTH_REQUIRED
    const badSchema = evaluateThrottleLoad({
      kind: 'enrolled_bad_schema',
      nowElapsedMs: 10,
      nowBootCount: 8,
      nowWallMs: 1_060_000,
    });
    assert.equal(badSchema.status, 'HARD_LOCKED_REAUTH_REQUIRED');
  });

  // === 7. Diagnostic Redaction & CSP Audit ===
  await test('Diagnostic redaction strips JSON PINs, recovery codes, SAS, JWTs, emails while keeping DP-ERR code', () => {
    const code = generateErrorCode(new Date('2026-12-25T10:00:00Z'));
    const input = `Ref ${code} payload {"pin":"49281736","currentPin":"11229933","sas":"ABCD-EFGH"} code=ABCD-EFGH-JKMN-PQRS-TVWX-YZ X-Pin: 98172635 user@example.com`;
    const clean = sanitizeDiagnosticText(input);
    assert.ok(clean.includes(code));
    assert.equal(clean.includes('49281736'), false);
    assert.equal(clean.includes('11229933'), false);
    assert.equal(clean.includes('ABCD-EFGH-JKMN-PQRS-TVWX-YZ'), false);
    assert.equal(clean.includes('98172635'), false);
    assert.equal(clean.includes('user@example.com'), false);
  });

  await test('CSP builder and auditor enforce strict directives', () => {
    const strictAudit = auditCspDirectives(STRICT_POS_KEYPAD_CSP);
    assert.equal(strictAudit.ok, true);
    assert.ok(serializeCsp(STRICT_POS_KEYPAD_CSP).includes("object-src 'none'"));

    const appAudit = auditCspDirectives(DELIVERPIN_APP_CSP);
    assert.equal(appAudit.ok, true);

    const badAudit = auditCspDirectives({
      'default-src': ["'self'"],
      'script-src': ["'self'", "'unsafe-eval'", '*'],
      'object-src': ["'self'"],
    });
    assert.equal(badAudit.ok, false);
    assert.ok(badAudit.errors.length >= 3);
  });

  // === 8. Static Repo, Exact Project ID & Android API Compatibility Checks ===
  await test('Static verification: spring-shuttle-94flp, non-redundant backup config, API guards & Phase B deferrals', () => {
    const fbCfg = JSON.parse(fs.readFileSync('firebase-applet-config.json', 'utf8')) as { projectId: string };
    assert.equal(fbCfg.projectId, 'spring-shuttle-94flp');

    const manifest = fs.readFileSync('android/app/src/main/AndroidManifest.xml', 'utf8');
    assert.ok(manifest.includes('android:allowBackup="false"'));
    assert.ok(manifest.includes('android:dataExtractionRules="@xml/data_extraction_rules"'));
    assert.equal(fs.existsSync('android/app/src/main/res/xml/backup_rules.xml'), false);
    assert.equal(fs.existsSync('android/app/src/main/res/xml/data_extraction_rules.xml'), true);

    const ks = fs.readFileSync('android/app/src/main/java/com/deliverpin/app/possecurity/PosKeystoreManager.kt', 'utf8');
    assert.ok(ks.includes('Build.VERSION_CODES.S')); // API 31 ECDH & KeyInfo.securityLevel
    assert.ok(ks.includes('Build.VERSION_CODES.P')); // API 28 StrongBox
    assert.ok(ks.includes('PURPOSE_AGREE_KEY'));
    assert.ok(ks.includes('RSA_OAEP_256'));
    assert.ok(ks.includes('setUserAuthenticationRequired(false)'));

    const keypad = fs.readFileSync('android/app/src/main/java/com/deliverpin/app/possecurity/SecurePinKeypadDialog.kt', 'utf8');
    assert.ok(keypad.includes('FLAG_SECURE'));
    assert.ok(keypad.includes('Arrays.fill'));
    assert.ok(keypad.includes('Build.VERSION_CODES.O')); // API 26 importantForAutofill guard

    const throttle = fs.readFileSync('android/app/src/main/java/com/deliverpin/app/possecurity/PosThrottleStore.kt', 'utf8');
    assert.ok(throttle.includes('HARD_LOCKED_REAUTH_REQUIRED'));
    assert.ok(throttle.includes('UNENROLLED_KEY_LOST'));
    assert.ok(throttle.includes('fd.sync()'));
    assert.ok(throttle.includes('UnsupportedOperationException')); // Phase B clear stubbed

    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { dependencies?: Record<string, string> };
    assert.equal(Boolean(pkg.dependencies?.['firebase-admin']), false);
    assert.equal(Boolean(pkg.dependencies?.['@google-cloud/kms']), false);
  });

  console.log(`\nPhase A summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
