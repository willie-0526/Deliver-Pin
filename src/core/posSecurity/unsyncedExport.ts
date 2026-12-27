/**
 * DeliverPin POS Escape PIN — Phase A Unsynced Record Export Validation (`dp-unsynced-export-v1`)
 *
 * SCOPE (Phase A only — Starter Tier project `spring-shuttle-94flp`):
 * - Pure validation, canonical hashing, signature input construction, DER<->P1363 helpers,
 *   and duplicate/anomaly flagging for unsynced offline POS records.
 * - Does NOT write to Firestore, does NOT delete local IndexedDB records, and NEVER
 *   auto-commits unverified exports into live accounting or financial reports.
 * - Server-side signature verification & cloud Quarantine Review Queue remain deferred to Phase B.
 */

import { canonicalizeJcs, DEFAULT_MAX_JCS_DEPTH, parseSafeJsonBytes } from './jcs';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  bytesToLowerHex,
  constantTimeEqualBytes,
  sha256Bytes,
} from './transcript';

export const EXPORT_FORMAT_ID = 'dp-unsynced-export-v1' as const;
export const EXPORT_SIG_DOMAIN = 'DP-UNSYNCED-EXPORT-SIG-v1\n' as const;

export const EXPORT_LIMITS = {
  MAX_FILE_BYTES: 10 * 1024 * 1024, // 10 MiB
  MAX_RECORDS: 5000,
  MAX_DEPTH: DEFAULT_MAX_JCS_DEPTH, // 16
  MAX_ID_LENGTH: 128,
  MAX_NOTE_LENGTH: 4096,
  FUTURE_CLOCK_TOLERANCE_MS: 24 * 60 * 60 * 1000, // 24h
} as const;

export type ExportEntityType = 'sales' | 'payments' | 'orders' | 'inventoryMovements';

export type ExportSignatureStatus =
  | 'signed_by_enrolled_key'
  | 'unsigned_key_unavailable'
  | 'signature_invalid_untrusted';

export interface UnsyncedExportRecord {
  entityType: ExportEntityType;
  originalRecordId: string;
  operationId: string;
  createdAt: number;
  payload: Record<string, unknown>;
  reconciliationStatus: 'pending_owner_review';
}

export interface UnsyncedExportEnvelope {
  format: typeof EXPORT_FORMAT_ID;
  exportId: string;
  businessId: string;
  sourceDeviceId: string;
  sourceUserUid: string;
  exportedAt: number;
  membershipStatusAtExport: 'active' | 'deactivated' | 'revoked' | 'unknown';
  records: UnsyncedExportRecord[];
  integrity: {
    payloadSha256Hex: string;
    deviceSignature: string | null;
    signatureEncoding: 'ieee_p1363_base64url';
    signatureStatus: 'signed_by_enrolled_key' | 'unsigned_key_unavailable';
  };
}

export interface ExistingRecordIndex {
  businessId: string;
  entityKeys: Set<string>; // `${entityType}:${originalRecordId}`
  operationIds: Set<string>;
}

export interface ValidatedExportRecordEntry {
  record: UnsyncedExportRecord;
  duplicate: boolean;
  clockAnomaly: boolean;
}

export type ExportValidationResult =
  | {
      action: 'reject';
      httpStatus: 400 | 403 | 413;
      code: string;
      message: string;
    }
  | {
      action: 'quarantine';
      reconciliationStatus: 'pending_owner_review';
      signatureStatus: ExportSignatureStatus;
      warnings: string[];
      envelope: UnsyncedExportEnvelope;
      entries: ValidatedExportRecordEntry[];
      duplicateCount: number;
      clockAnomalyCount: number;
      /** Always false — Phase A & Phase B never auto-commit exports to live ledgers. */
      autoCommitted: false;
    };

const TOP_LEVEL_KEYS = new Set([
  'format',
  'exportId',
  'businessId',
  'sourceDeviceId',
  'sourceUserUid',
  'exportedAt',
  'membershipStatusAtExport',
  'records',
  'integrity',
]);

const RECORD_KEYS = new Set([
  'entityType',
  'originalRecordId',
  'operationId',
  'createdAt',
  'payload',
  'reconciliationStatus',
]);

const INTEGRITY_KEYS = new Set([
  'payloadSha256Hex',
  'deviceSignature',
  'signatureEncoding',
  'signatureStatus',
]);

const ALLOWED_ENTITY_TYPES = new Set<ExportEntityType>([
  'sales',
  'payments',
  'orders',
  'inventoryMovements',
]);

const ALLOWED_MEMBERSHIP_STATUS = new Set(['active', 'deactivated', 'revoked', 'unknown']);

const SAFE_ID_REGEX = /^[A-Za-z0-9_.:-]+$/;

const MINOR_UNIT_KEYS = new Set([
  'subtotalMinor',
  'discountMinor',
  'totalMinor',
  'amountPaidMinor',
  'amountReceivedMinor',
  'changeDueMinor',
  'amountMinor',
  'unitPriceMinor',
  'unitCostMinorSnapshot',
  'lineTotalMinor',
  'costMinor',
]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function hasOnlyKeys(obj: Record<string, unknown>, allowed: Set<string>): string | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return key;
  }
  return null;
}

function isValidBoundedId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= EXPORT_LIMITS.MAX_ID_LENGTH &&
    SAFE_ID_REGEX.test(value)
  );
}

function validatePayloadTree(
  node: unknown,
  expectedBusinessId: string,
  depth: number
): string | null {
  if (depth > EXPORT_LIMITS.MAX_DEPTH) {
    return `Record payload nesting exceeds maximum (${EXPORT_LIMITS.MAX_DEPTH}).`;
  }
  if (node === null || typeof node === 'boolean') return null;
  if (typeof node === 'string') {
    if (node.length > EXPORT_LIMITS.MAX_NOTE_LENGTH) {
      return `String field exceeds maximum length (${EXPORT_LIMITS.MAX_NOTE_LENGTH}).`;
    }
    return null;
  }
  if (typeof node === 'number') {
    if (!Number.isFinite(node)) return 'Non-finite number in record payload.';
    return null;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      const err = validatePayloadTree(item, expectedBusinessId, depth + 1);
      if (err) return err;
    }
    return null;
  }
  if (isPlainObject(node)) {
    for (const [key, val] of Object.entries(node)) {
      if (key === 'businessId' && typeof val === 'string' && val !== expectedBusinessId) {
        return 'CROSS_BUSINESS';
      }
      if (MINOR_UNIT_KEYS.has(key) && val !== null && val !== undefined) {
        if (typeof val !== 'number' || !Number.isSafeInteger(val)) {
          return `Invalid minor currency integer for field "${key}".`;
        }
      }
      const err = validatePayloadTree(val, expectedBusinessId, depth + 1);
      if (err) return err;
    }
    return null;
  }
  return 'Unsupported value type inside record payload.';
}

/**
 * Exact canonical signature input per Rev. 5 §12.1:
 * `"DP-UNSYNCED-EXPORT-SIG-v1\n" || JCS(header)`.
 */
export function buildUnsyncedExportSignatureInput(envelope: {
  format: typeof EXPORT_FORMAT_ID;
  exportId: string;
  businessId: string;
  sourceDeviceId: string;
  sourceUserUid: string;
  exportedAt: number;
  membershipStatusAtExport: UnsyncedExportEnvelope['membershipStatusAtExport'];
  recordCount: number;
  payloadSha256Hex: string;
}): Uint8Array {
  const headerJcs = canonicalizeJcs({
    format: envelope.format,
    exportId: envelope.exportId,
    businessId: envelope.businessId,
    sourceDeviceId: envelope.sourceDeviceId,
    sourceUserUid: envelope.sourceUserUid,
    exportedAt: envelope.exportedAt,
    membershipStatusAtExport: envelope.membershipStatusAtExport,
    recordCount: envelope.recordCount,
    payloadSha256Hex: envelope.payloadSha256Hex,
  });
  return new TextEncoder().encode(EXPORT_SIG_DOMAIN + headerJcs);
}

/**
 * Computes lowercase hex SHA-256 over `utf8(JCS(records))`.
 */
export async function computeRecordsPayloadSha256Hex(records: UnsyncedExportRecord[]): Promise<string> {
  const canonical = canonicalizeJcs(records);
  const digest = await sha256Bytes(new TextEncoder().encode(canonical));
  return bytesToLowerHex(digest);
}

/**
 * Converts an ASN.1 DER ECDSA P-256 signature into raw IEEE P1363 64-byte `r || s`.
 * Ensures interoperability between Node/Android DER signatures and WebCrypto raw P1363.
 */
export function derP256SignatureToP1363(der: Uint8Array): Uint8Array {
  let offset = 0;
  if (der.byteLength < 8 || der[offset++] !== 0x30) {
    throw new Error('Invalid DER ECDSA signature header.');
  }
  const seqLen = der[offset++];
  if (seqLen & 0x80 || offset + seqLen !== der.byteLength) {
    throw new Error('Invalid DER ECDSA signature length.');
  }
  const readInt = (): Uint8Array => {
    if (der[offset++] !== 0x02) throw new Error('Invalid DER INTEGER tag.');
    const intLen = der[offset++];
    if (intLen === 0 || intLen > 33 || offset + intLen > der.byteLength) {
      throw new Error('Invalid DER INTEGER length.');
    }
    let slice = der.slice(offset, offset + intLen);
    offset += intLen;
    if (slice.byteLength === 33) {
      if (slice[0] !== 0x00) throw new Error('DER P-256 integer overflows 32 bytes.');
      slice = slice.slice(1);
    } else if (slice[0] & 0x80) {
      throw new Error('Negative DER integer is invalid for ECDSA.');
    }
    const out = new Uint8Array(32);
    out.set(slice, 32 - slice.byteLength);
    return out;
  };
  const r = readInt();
  const s = readInt();
  if (offset !== der.byteLength) {
    throw new Error('Trailing bytes in DER ECDSA signature.');
  }
  const out = new Uint8Array(64);
  out.set(r, 0);
  out.set(s, 32);
  return out;
}

/**
 * Converts raw IEEE P1363 64-byte `r || s` ECDSA P-256 signature to ASN.1 DER.
 */
export function p1363ToDerP256Signature(raw: Uint8Array): Uint8Array {
  if (raw.byteLength !== 64) {
    throw new Error('IEEE P1363 P-256 signature must be exactly 64 bytes.');
  }
  const encodeInt = (bytes32: Uint8Array): Uint8Array => {
    let start = 0;
    while (start < 31 && bytes32[start] === 0) start++;
    const trimmed = bytes32.slice(start);
    const needsPad = (trimmed[0] & 0x80) !== 0;
    const out = new Uint8Array(2 + (needsPad ? 1 : 0) + trimmed.byteLength);
    out[0] = 0x02;
    out[1] = trimmed.byteLength + (needsPad ? 1 : 0);
    if (needsPad) {
      out[2] = 0x00;
      out.set(trimmed, 3);
    } else {
      out.set(trimmed, 2);
    }
    return out;
  };
  const rDer = encodeInt(raw.slice(0, 32));
  const sDer = encodeInt(raw.slice(32, 64));
  const totalLen = rDer.byteLength + sDer.byteLength;
  const out = new Uint8Array(2 + totalLen);
  out[0] = 0x30;
  out[1] = totalLen;
  out.set(rDer, 2);
  out.set(sDer, 2 + rDer.byteLength);
  return out;
}

/**
 * Builds an unsigned local preview envelope for unsynced offline records.
 * Original local IndexedDB records MUST remain intact and untouched.
 */
export async function buildUnsignedUnsyncedExportEnvelope(params: {
  exportId: string;
  businessId: string;
  sourceDeviceId: string;
  sourceUserUid: string;
  exportedAt: number;
  membershipStatusAtExport: UnsyncedExportEnvelope['membershipStatusAtExport'];
  records: UnsyncedExportRecord[];
}): Promise<UnsyncedExportEnvelope> {
  const payloadSha256Hex = await computeRecordsPayloadSha256Hex(params.records);
  return {
    format: EXPORT_FORMAT_ID,
    exportId: params.exportId,
    businessId: params.businessId,
    sourceDeviceId: params.sourceDeviceId,
    sourceUserUid: params.sourceUserUid,
    exportedAt: params.exportedAt,
    membershipStatusAtExport: params.membershipStatusAtExport,
    records: params.records,
    integrity: {
      payloadSha256Hex,
      deviceSignature: null,
      signatureEncoding: 'ieee_p1363_base64url',
      signatureStatus: 'unsigned_key_unavailable',
    },
  };
}

/**
 * Validates raw UTF-8 bytes of a `dp-unsynced-export-v1` export file per Rev. 5 §12.
 * Optional `verifySignature` callback lets callers supply a trusted historical
 * `posDevices/{deviceId}.ecdsaPubKey` verifier (deferred to Phase B in cloud).
 */
export async function validateUnsyncedExportBytes(
  rawBytes: Uint8Array,
  options: {
    expectedBusinessId: string;
    nowMs: number;
    existingIndex?: ExistingRecordIndex;
    verifyDeviceSignature?: (params: {
      sourceDeviceId: string;
      sigInput: Uint8Array;
      rawP1363Signature: Uint8Array;
    }) => Promise<boolean>;
  }
): Promise<ExportValidationResult> {
  const parsed = parseSafeJsonBytes(rawBytes, {
    maxBytes: EXPORT_LIMITS.MAX_FILE_BYTES,
    maxDepth: EXPORT_LIMITS.MAX_DEPTH,
  });

  if (!parsed.ok) {
    return {
      action: 'reject',
      httpStatus: parsed.code === 'SIZE_EXCEEDED' ? 413 : 400,
      code: parsed.code,
      message: parsed.message,
    };
  }

  if (!isPlainObject(parsed.value)) {
    return { action: 'reject', httpStatus: 400, code: 'INVALID_ROOT', message: 'Export root must be a JSON object.' };
  }

  const root = parsed.value;
  const extraTop = hasOnlyKeys(root, TOP_LEVEL_KEYS);
  if (extraTop) {
    return {
      action: 'reject',
      httpStatus: 400,
      code: 'UNKNOWN_FIELD',
      message: `Unexpected top-level field: ${extraTop}`,
    };
  }

  if (root.format !== EXPORT_FORMAT_ID) {
    return { action: 'reject', httpStatus: 400, code: 'UNSUPPORTED_FORMAT', message: 'Unsupported export format version.' };
  }
  if (!isValidBoundedId(root.exportId) || !isValidBoundedId(root.businessId) || !isValidBoundedId(root.sourceDeviceId) || !isValidBoundedId(root.sourceUserUid)) {
    return { action: 'reject', httpStatus: 400, code: 'INVALID_HEADER_ID', message: 'Invalid export header identifier.' };
  }
  if (root.businessId !== options.expectedBusinessId) {
    return { action: 'reject', httpStatus: 403, code: 'CROSS_BUSINESS_MISMATCH', message: 'Export belongs to a different business.' };
  }
  if (typeof root.exportedAt !== 'number' || !Number.isSafeInteger(root.exportedAt) || root.exportedAt < 0) {
    return { action: 'reject', httpStatus: 400, code: 'INVALID_TIMESTAMP', message: 'Invalid exportedAt timestamp.' };
  }
  if (typeof root.membershipStatusAtExport !== 'string' || !ALLOWED_MEMBERSHIP_STATUS.has(root.membershipStatusAtExport)) {
    return { action: 'reject', httpStatus: 400, code: 'INVALID_MEMBERSHIP_STATUS', message: 'Invalid membershipStatusAtExport.' };
  }
  if (!Array.isArray(root.records)) {
    return { action: 'reject', httpStatus: 400, code: 'INVALID_RECORDS', message: 'records must be an array.' };
  }
  if (root.records.length > EXPORT_LIMITS.MAX_RECORDS) {
    return {
      action: 'reject',
      httpStatus: 413,
      code: 'TOO_MANY_RECORDS',
      message: `Export exceeds maximum of ${EXPORT_LIMITS.MAX_RECORDS} records.`,
    };
  }
  if (!isPlainObject(root.integrity)) {
    return { action: 'reject', httpStatus: 400, code: 'INVALID_INTEGRITY', message: 'integrity object is required.' };
  }
  const extraIntegrity = hasOnlyKeys(root.integrity, INTEGRITY_KEYS);
  if (extraIntegrity) {
    return { action: 'reject', httpStatus: 400, code: 'UNKNOWN_FIELD', message: `Unexpected integrity field: ${extraIntegrity}` };
  }
  if (typeof root.integrity.payloadSha256Hex !== 'string' || !/^[0-9a-f]{64}$/.test(root.integrity.payloadSha256Hex)) {
    return { action: 'reject', httpStatus: 400, code: 'INVALID_CHECKSUM', message: 'Invalid payloadSha256Hex checksum format.' };
  }
  if (root.integrity.signatureEncoding !== 'ieee_p1363_base64url') {
    return { action: 'reject', httpStatus: 400, code: 'UNSUPPORTED_SIG_ENCODING', message: 'Only ieee_p1363_base64url signature encoding is supported.' };
  }
  if (
    root.integrity.signatureStatus !== 'signed_by_enrolled_key' &&
    root.integrity.signatureStatus !== 'unsigned_key_unavailable'
  ) {
    return { action: 'reject', httpStatus: 400, code: 'INVALID_SIG_STATUS', message: 'Invalid signatureStatus.' };
  }

  const warnings: string[] = [];
  const entries: ValidatedExportRecordEntry[] = [];
  let duplicateCount = 0;
  let clockAnomalyCount = 0;

  if (root.exportedAt > options.nowMs + EXPORT_LIMITS.FUTURE_CLOCK_TOLERANCE_MS) {
    warnings.push('Export header timestamp is more than 24 hours in the future (clock anomaly).');
  }

  const normalizedRecords: UnsyncedExportRecord[] = [];
  for (let i = 0; i < root.records.length; i++) {
    const rec = root.records[i];
    if (!isPlainObject(rec)) {
      return { action: 'reject', httpStatus: 400, code: 'INVALID_RECORD', message: `Record at index ${i} must be an object.` };
    }
    const extraRec = hasOnlyKeys(rec, RECORD_KEYS);
    if (extraRec) {
      return { action: 'reject', httpStatus: 400, code: 'UNKNOWN_FIELD', message: `Unexpected field "${extraRec}" in record ${i}.` };
    }
    if (typeof rec.entityType !== 'string' || !ALLOWED_ENTITY_TYPES.has(rec.entityType as ExportEntityType)) {
      return { action: 'reject', httpStatus: 400, code: 'INVALID_ENTITY_TYPE', message: `Invalid entityType at record ${i}.` };
    }
    if (!isValidBoundedId(rec.originalRecordId) || !isValidBoundedId(rec.operationId)) {
      return { action: 'reject', httpStatus: 400, code: 'INVALID_RECORD_ID', message: `Invalid ID at record ${i}.` };
    }
    if (typeof rec.createdAt !== 'number' || !Number.isSafeInteger(rec.createdAt) || rec.createdAt < 0) {
      return { action: 'reject', httpStatus: 400, code: 'INVALID_TIMESTAMP', message: `Invalid createdAt at record ${i}.` };
    }
    if (rec.reconciliationStatus !== 'pending_owner_review') {
      return { action: 'reject', httpStatus: 400, code: 'INVALID_RECONCILIATION_STATUS', message: `Record ${i} must have reconciliationStatus "pending_owner_review".` };
    }
    if (!isPlainObject(rec.payload)) {
      return { action: 'reject', httpStatus: 400, code: 'INVALID_PAYLOAD', message: `Record ${i} payload must be an object.` };
    }
    const payloadErr = validatePayloadTree(rec.payload, options.expectedBusinessId, 2);
    if (payloadErr === 'CROSS_BUSINESS') {
      return { action: 'reject', httpStatus: 403, code: 'CROSS_BUSINESS_MISMATCH', message: `Record ${i} payload references a different business.` };
    }
    if (payloadErr) {
      return { action: 'reject', httpStatus: 400, code: 'INVALID_PAYLOAD', message: `Record ${i}: ${payloadErr}` };
    }

    const typed: UnsyncedExportRecord = {
      entityType: rec.entityType as ExportEntityType,
      originalRecordId: rec.originalRecordId,
      operationId: rec.operationId,
      createdAt: rec.createdAt,
      payload: rec.payload,
      reconciliationStatus: 'pending_owner_review',
    };
    normalizedRecords.push(typed);

    const entityKey = `${typed.entityType}:${typed.originalRecordId}`;
    const duplicate = Boolean(
      options.existingIndex &&
        options.existingIndex.businessId === options.expectedBusinessId &&
        (options.existingIndex.entityKeys.has(entityKey) ||
          options.existingIndex.operationIds.has(typed.operationId))
    );
    if (duplicate) duplicateCount++;

    const clockAnomaly = typed.createdAt > options.nowMs + EXPORT_LIMITS.FUTURE_CLOCK_TOLERANCE_MS;
    if (clockAnomaly) clockAnomalyCount++;

    entries.push({ record: typed, duplicate, clockAnomaly });
  }

  // Verify SHA-256 payload checksum over JCS(records)
  const computedHex = await computeRecordsPayloadSha256Hex(normalizedRecords);
  const enc = new TextEncoder();
  if (!constantTimeEqualBytes(enc.encode(computedHex), enc.encode(root.integrity.payloadSha256Hex))) {
    return {
      action: 'reject',
      httpStatus: 400,
      code: 'CHECKSUM_MISMATCH',
      message: 'Payload SHA-256 checksum does not match canonical record contents.',
    };
  }

  // Determine signature status (never rejects unsigned; quarantines with clear warnings)
  let signatureStatus: ExportSignatureStatus = 'unsigned_key_unavailable';
  const rawSigStr = root.integrity.deviceSignature;
  if (root.integrity.signatureStatus === 'unsigned_key_unavailable' || rawSigStr === null) {
    signatureStatus = 'unsigned_key_unavailable';
    warnings.push('UNSIGNED: File has no device signature. Owner must verify receipts/drawer before importing.');
  } else if (typeof rawSigStr === 'string') {
    let rawSigBytes: Uint8Array | null = null;
    try {
      rawSigBytes = base64UrlToBytes(rawSigStr);
      if (rawSigBytes.byteLength !== 64) rawSigBytes = null;
    } catch {
      rawSigBytes = null;
    }

    if (!rawSigBytes) {
      signatureStatus = 'signature_invalid_untrusted';
      warnings.push('SIGNATURE_INVALID_UNTRUSTED: Device signature encoding is malformed (expected 64-byte raw P1363 base64url).');
    } else if (!options.verifyDeviceSignature) {
      signatureStatus = 'unsigned_key_unavailable';
      warnings.push('Signature not yet verified against a trusted server device key (verification requires Phase B).');
    } else {
      const sigInput = buildUnsyncedExportSignatureInput({
        format: EXPORT_FORMAT_ID,
        exportId: root.exportId,
        businessId: root.businessId,
        sourceDeviceId: root.sourceDeviceId,
        sourceUserUid: root.sourceUserUid,
        exportedAt: root.exportedAt,
        membershipStatusAtExport: root.membershipStatusAtExport as UnsyncedExportEnvelope['membershipStatusAtExport'],
        recordCount: normalizedRecords.length,
        payloadSha256Hex: computedHex,
      });
      const verified = await options.verifyDeviceSignature({
        sourceDeviceId: root.sourceDeviceId,
        sigInput,
        rawP1363Signature: rawSigBytes,
      });
      if (verified) {
        signatureStatus = 'signed_by_enrolled_key';
      } else {
        signatureStatus = 'signature_invalid_untrusted';
        warnings.push('SIGNATURE_INVALID_UNTRUSTED: Device signature verification failed.');
      }
    }
  } else {
    signatureStatus = 'signature_invalid_untrusted';
    warnings.push('SIGNATURE_INVALID_UNTRUSTED: Invalid signature field type.');
  }

  if (duplicateCount > 0) {
    warnings.push(`${duplicateCount} record(s) match existing IDs or operationIds and are flagged as duplicates.`);
  }
  if (clockAnomalyCount > 0) {
    warnings.push(`${clockAnomalyCount} record(s) have timestamps more than 24 hours in the future.`);
  }

  const envelope: UnsyncedExportEnvelope = {
    format: EXPORT_FORMAT_ID,
    exportId: root.exportId,
    businessId: root.businessId,
    sourceDeviceId: root.sourceDeviceId,
    sourceUserUid: root.sourceUserUid,
    exportedAt: root.exportedAt,
    membershipStatusAtExport: root.membershipStatusAtExport as UnsyncedExportEnvelope['membershipStatusAtExport'],
    records: normalizedRecords,
    integrity: {
      payloadSha256Hex: computedHex,
      deviceSignature: typeof rawSigStr === 'string' ? rawSigStr : null,
      signatureEncoding: 'ieee_p1363_base64url',
      signatureStatus: root.integrity.signatureStatus,
    },
  };

  return {
    action: 'quarantine',
    reconciliationStatus: 'pending_owner_review',
    signatureStatus,
    warnings,
    envelope,
    entries,
    duplicateCount,
    clockAnomalyCount,
    autoCommitted: false,
  };
}

/**
 * Convenience helper for UI previews: returns an unverified, base64url-safe summary.
 */
export function encodeBytesForExportDownload(envelope: UnsyncedExportEnvelope): string {
  return canonicalizeJcs(envelope);
}

export { bytesToBase64Url };
