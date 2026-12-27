/**
 * DeliverPin POS Escape PIN — Phase A Binary Encoding, Transcript & SAS Contracts
 *
 * SCOPE (Phase A only — Starter Tier project `spring-shuttle-94flp`):
 * - Pure cryptographic encoding/formatting contracts matching Rev. 5 §§6.2 & 7.
 * - Uses WebCrypto SubtleCrypto (works in browsers and Node.js 18+).
 * - Zero Firestore writes, zero KMS calls, zero enrollment activation.
 * - Server-side scrypt/KMS peppering & bound approval transactions remain deferred to Phase B.
 */

const textEncoder = new TextEncoder();

export const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const CROCKFORD_DECODE_MAP = new Map<string, number>();
for (let i = 0; i < CROCKFORD_ALPHABET.length; i++) {
  CROCKFORD_DECODE_MAP.set(CROCKFORD_ALPHABET[i], i);
}

/**
 * Encodes raw bytes as RFC 4648 §5 base64url without padding (`=`).
 */
export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const base64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(bytes).toString('base64');
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Decodes strict RFC 4648 §5 unpadded base64url into raw bytes.
 * Rejects invalid characters, whitespace, and non-canonical padding.
 */
export function base64UrlToBytes(input: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(input)) {
    throw new Error('Invalid base64url characters.');
  }
  if (input.length % 4 === 1) {
    throw new Error('Invalid base64url length.');
  }
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (input.length % 4)) % 4);
  if (typeof atob === 'function') {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  return new Uint8Array(Buffer.from(padded, 'base64'));
}

export function bytesToLowerHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Encodes arbitrary bytes using Crockford Base32 (excludes I, L, O, U).
 */
export function bytesToCrockfordBase32(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  let bits = 0;
  let value = 0;
  let output = '';
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;
    while (bits >= 5) {
      output += CROCKFORD_ALPHABET[(value >>> (bits - 5)) & 0x1f];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += CROCKFORD_ALPHABET[(value << (5 - bits)) & 0x1f];
  }
  return output;
}

/**
 * Normalizes human-entered Crockford Base32 codes (SAS / recovery codes).
 * Maps I/L -> 1, O -> 0, strips hyphens and spaces, uppercases.
 */
export function normalizeCrockfordBase32(input: string): string {
  return input
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0');
}

export function isValidCrockfordBase32(input: string): boolean {
  const norm = normalizeCrockfordBase32(input);
  if (norm.length === 0) return false;
  for (const ch of norm) {
    if (!CROCKFORD_DECODE_MAP.has(ch)) return false;
  }
  return true;
}

export function uint32be(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new RangeError(`uint32be out of range: ${value}`);
  }
  const buf = new Uint8Array(4);
  const view = new DataView(buf.buffer);
  view.setUint32(0, value, false);
  return buf;
}

export function uint64be(value: number | bigint): Uint8Array {
  const big = typeof value === 'bigint' ? value : BigInt(value);
  if (big < 0n || big > 0xffffffffffffffffn) {
    throw new RangeError(`uint64be out of range: ${big.toString()}`);
  }
  const buf = new Uint8Array(8);
  const view = new DataView(buf.buffer);
  view.setBigUint64(0, big, false);
  return buf;
}

export function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export function encodeLengthPrefixedBytes(bytes: Uint8Array): Uint8Array {
  return concatBytes([uint32be(bytes.byteLength), bytes]);
}

export function encodeLengthPrefixedUtf8(value: string): Uint8Array {
  return encodeLengthPrefixedBytes(textEncoder.encode(value));
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', toArrayBuffer(data));
  return new Uint8Array(digest);
}

export async function hmacSha256(keyBytes: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    toArrayBuffer(keyBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await globalThis.crypto.subtle.sign('HMAC', key, toArrayBuffer(message));
  return new Uint8Array(sig);
}

/**
 * RFC 5869 HKDF-SHA256 implementation over WebCrypto SubtleCrypto.
 */
export async function hkdfSha256(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  length: number
): Promise<Uint8Array> {
  const hashLen = 32;
  if (!Number.isInteger(length) || length < 0 || length > 255 * hashLen) {
    throw new RangeError(`Invalid HKDF output length: ${length}`);
  }
  const effectiveSalt = salt.byteLength > 0 ? salt : new Uint8Array(hashLen);
  const prk = await hmacSha256(effectiveSalt, ikm);
  const n = Math.ceil(length / hashLen);
  const blocks: Uint8Array[] = [];
  let prev = new Uint8Array(0);
  for (let i = 1; i <= n; i++) {
    const input = concatBytes([prev, info, new Uint8Array([i])]);
    prev = new Uint8Array(await hmacSha256(prk, input));
    blocks.push(prev);
  }
  return concatBytes(blocks).slice(0, length);
}

/**
 * Constant-time byte comparison via XOR accumulator.
 * NOTE: In JavaScript, garbage collection and JIT optimizations limit strict
 * hardware side-channel guarantees compared to native HSM/C/Kotlin MessageDigest.isEqual.
 */
export function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Self-certifying device ID per Rev. 5 §7:
 * `dev_` + first 32 chars of base64url(SHA-256(DER_SPKI(ecdsaPubKey))).
 */
export async function deriveDeviceIdFromSpki(ecdsaSpkiDer: Uint8Array): Promise<string> {
  if (ecdsaSpkiDer.byteLength === 0) {
    throw new Error('ECDSA SPKI public key bytes cannot be empty.');
  }
  const digest = await sha256Bytes(ecdsaSpkiDer);
  return `dev_${bytesToBase64Url(digest).slice(0, 32)}`;
}

export interface EnrollmentTranscriptInput {
  pairingId: string;
  businessId: string;
  deviceId: string;
  ecdsaPubKeySpkiDer: Uint8Array;
  encPubKeySpkiDer: Uint8Array;
  encAlg: 'ECDH-P256' | 'RSA-OAEP-256';
  securityLevel: 'strongbox' | 'tee' | 'software_only' | 'web_lower_assurance';
  deviceNonce: Uint8Array;
  serverChallengeNonce: Uint8Array;
  expiresAtMs: number;
}

/**
 * Exact length-prefixed canonical enrollment transcript (`DP-ENROLL-TRANSCRIPT-v1`).
 * Contract only — actual server-side enrollment & approval remain deferred to Phase B.
 */
export function buildEnrollmentTranscriptBytes(input: EnrollmentTranscriptInput): Uint8Array {
  if (input.deviceNonce.byteLength !== 32) {
    throw new Error('deviceNonce must be 32 bytes.');
  }
  if (input.serverChallengeNonce.byteLength !== 32) {
    throw new Error('serverChallengeNonce must be 32 bytes.');
  }
  if (!Number.isSafeInteger(input.expiresAtMs) || input.expiresAtMs < 0) {
    throw new Error('expiresAtMs must be a non-negative safe integer.');
  }
  return concatBytes([
    encodeLengthPrefixedUtf8('DP-ENROLL-TRANSCRIPT-v1'),
    encodeLengthPrefixedUtf8(input.pairingId),
    encodeLengthPrefixedUtf8(input.businessId),
    encodeLengthPrefixedUtf8(input.deviceId),
    encodeLengthPrefixedBytes(input.ecdsaPubKeySpkiDer),
    encodeLengthPrefixedBytes(input.encPubKeySpkiDer),
    encodeLengthPrefixedUtf8(input.encAlg),
    encodeLengthPrefixedUtf8(input.securityLevel),
    encodeLengthPrefixedBytes(input.deviceNonce),
    encodeLengthPrefixedBytes(input.serverChallengeNonce),
    uint64be(input.expiresAtMs),
  ]);
}

/**
 * Derives the 40-bit (8 Crockford Base32 char) Short Authentication String `XXXX-XXXX`.
 */
export async function deriveSasFromTranscriptHash(transcriptHash: Uint8Array): Promise<string> {
  if (transcriptHash.byteLength !== 32) {
    throw new Error('transcriptHash must be 32 bytes (SHA-256).');
  }
  const sasBytes = await hkdfSha256(
    transcriptHash,
    new Uint8Array(0),
    textEncoder.encode('DP-SAS-v1'),
    5
  );
  const encoded = bytesToCrockfordBase32(sasBytes).slice(0, 8);
  return `${encoded.slice(0, 4)}-${encoded.slice(4, 8)}`;
}

/**
 * Length-prefixed PoP challenge transcript for future Phase B envelope retrieval (`DP-GET-ENV-v1`).
 */
export function buildEnvelopeChallengeTranscriptBytes(params: {
  businessId: string;
  deviceId: string;
  callerUid: string;
  challengeNonce: Uint8Array;
  minCredentialVersion: number;
}): Uint8Array {
  if (params.challengeNonce.byteLength !== 32) {
    throw new Error('challengeNonce must be 32 bytes.');
  }
  return concatBytes([
    encodeLengthPrefixedUtf8('DP-GET-ENV-v1'),
    encodeLengthPrefixedUtf8(params.businessId),
    encodeLengthPrefixedUtf8(params.deviceId),
    encodeLengthPrefixedUtf8(params.callerUid),
    encodeLengthPrefixedBytes(params.challengeNonce),
    uint64be(params.minCredentialVersion),
  ]);
}

/**
 * Exact byte-layout contract for future Phase B server PIN verifier HMAC input
 * (`DP-POS-SERVER-PIN-VERIFIER-v1`, Rev. 5 §6.2). Pure serializer only — NO server
 * peppering or scrypt verification runs on Starter Tier!
 */
export function buildServerPinVerifierInputBytes(params: {
  businessId: string;
  verifierVersion: number;
  credentialVersion: number;
  N: number;
  r: number;
  p: number;
  dkLen: number;
  serverSalt: Uint8Array;
  derivedKey: Uint8Array;
}): Uint8Array {
  if (params.serverSalt.byteLength !== 32) {
    throw new Error('serverSalt must be 32 bytes.');
  }
  if (params.derivedKey.byteLength !== params.dkLen) {
    throw new Error('derivedKey byte length must match dkLen.');
  }
  return concatBytes([
    encodeLengthPrefixedUtf8('DP-POS-SERVER-PIN-VERIFIER-v1'),
    encodeLengthPrefixedUtf8(params.businessId),
    uint32be(params.verifierVersion),
    uint64be(params.credentialVersion),
    uint32be(params.N),
    uint32be(params.r),
    uint32be(params.p),
    uint32be(params.dkLen),
    encodeLengthPrefixedBytes(params.serverSalt),
    encodeLengthPrefixedBytes(params.derivedKey),
  ]);
}
