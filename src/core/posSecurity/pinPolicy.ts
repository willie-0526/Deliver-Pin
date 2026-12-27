/**
 * DeliverPin POS Escape PIN — Phase A Shared Credential Validation & Normalization
 *
 * SCOPE (Phase A only — Starter Tier project `spring-shuttle-94flp`):
 * - Pure deterministic normalization & predictable-pattern rejection helpers.
 * - Zero Firestore writes, zero backend calls, zero server verification.
 * - Supplementary client-side hygiene ONLY; authoritative policy enforcement,
 *   scrypt hashing, KMS peppering, and rate limiting are deferred to Phase B
 *   (requires user-managed Google Cloud project with IAM & billing).
 */

export type PosAssuranceTier =
  | 'hardware_backed_android'
  | 'software_only_android'
  | 'web_lower_assurance';

export type PosCredentialMode = 'pin' | 'passphrase';

export type CredentialValidationResult =
  | {
      ok: true;
      mode: PosCredentialMode;
      normalized: string;
      utf8ByteLength: number;
      estimatedBitsNote: string;
      warnings: string[];
    }
  | {
      ok: false;
      code:
        | 'EMPTY'
        | 'CONTAINS_NUL'
        | 'NON_ASCII_DIGITS'
        | 'INVALID_WHITESPACE'
        | 'TOO_SHORT'
        | 'TOO_LONG'
        | 'REPEATING_PATTERN'
        | 'SEQUENTIAL_PATTERN'
        | 'REPEATED_BLOCK'
        | 'COMMON_PIN'
        | 'DATE_PATTERN'
        | 'PHONE_OVERLAP'
        | 'COMMON_PASSPHRASE'
        | 'LOW_VARIETY';
      message: string;
    };

export const POS_CREDENTIAL_LIMITS = {
  PIN_MIN_LENGTH: 8,
  PIN_MAX_LENGTH: 16,
  PASSPHRASE_MIN_LENGTH: 10,
  PASSPHRASE_MAX_LENGTH: 128,
} as const;

const ASCII_DIGIT_ONLY = /^[0-9]+$/;

const COMMON_WEAK_PINS = new Set([
  '00000000',
  '11111111',
  '12345678',
  '87654321',
  '12341234',
  '12344321',
  '01234567',
  '98765432',
  '11223344',
  '12121212',
  '00001234',
  '12340000',
  '25802580',
  '13791379',
  '14725836',
  '11112222',
  '00009999',
  '99990000',
  '123456789',
  '987654321',
  '1234567890',
  '0987654321',
]);

const COMMON_WEAK_WORDS = new Set([
  'password',
  'passcode',
  'deliverpin',
  'administrator',
  'welcome',
  'qwertyuiop',
  '1234567890',
  'letmein',
  'changeme',
  'shopowner',
  'business',
]);

/**
 * Strict numeric PIN normalization:
 * - Rejects leading/trailing whitespace (never silently trims).
 * - Rejects NUL bytes.
 * - Rejects non-ASCII numerals (e.g., Arabic-Indic ١٢٣٤٥٦٧٨ or fullwidth digits).
 */
export function normalizePinInput(
  raw: string
): { ok: true; value: string } | { ok: false; code: 'EMPTY' | 'CONTAINS_NUL' | 'INVALID_WHITESPACE' | 'NON_ASCII_DIGITS'; message: string } {
  if (raw.length === 0) {
    return { ok: false, code: 'EMPTY', message: 'Enter a PIN.' };
  }
  if (raw.includes('\u0000')) {
    return { ok: false, code: 'CONTAINS_NUL', message: 'PIN contains an invalid character.' };
  }
  if (raw !== raw.trim()) {
    return {
      ok: false,
      code: 'INVALID_WHITESPACE',
      message: 'PIN cannot start or end with spaces.',
    };
  }
  if (!ASCII_DIGIT_ONLY.test(raw)) {
    return {
      ok: false,
      code: 'NON_ASCII_DIGITS',
      message: 'PIN must contain standard digits (0–9) only.',
    };
  }
  return { ok: true, value: raw };
}

/**
 * Passphrase normalization:
 * - Applies Unicode NFKC normalization (consistent across Android/Web).
 * - Rejects NUL bytes.
 * - Rejects leading/trailing ASCII whitespace (does not silently trim).
 * - Preserves internal spaces verbatim.
 */
export function normalizePassphraseInput(
  raw: string
): { ok: true; value: string } | { ok: false; code: 'EMPTY' | 'CONTAINS_NUL' | 'INVALID_WHITESPACE'; message: string } {
  if (raw.length === 0) {
    return { ok: false, code: 'EMPTY', message: 'Enter a passphrase.' };
  }
  if (raw.includes('\u0000')) {
    return { ok: false, code: 'CONTAINS_NUL', message: 'Passphrase contains an invalid character.' };
  }
  const normalized = raw.normalize('NFKC');
  if (normalized.includes('\u0000')) {
    return { ok: false, code: 'CONTAINS_NUL', message: 'Passphrase contains an invalid character.' };
  }
  if (normalized.length === 0) {
    return { ok: false, code: 'EMPTY', message: 'Enter a passphrase.' };
  }
  if (/^\s|\s$/.test(normalized)) {
    return {
      ok: false,
      code: 'INVALID_WHITESPACE',
      message: 'Passphrase cannot start or end with whitespace.',
    };
  }
  return { ok: true, value: normalized };
}

function isAllSameChar(value: string): boolean {
  return value.split('').every((ch) => ch === value[0]);
}

function isSequentialDigits(pin: string): boolean {
  if (pin.length < 4) return false;
  let asc = true;
  let desc = true;
  for (let i = 1; i < pin.length; i++) {
    const prev = pin.charCodeAt(i - 1) - 48;
    const curr = pin.charCodeAt(i) - 48;
    if ((prev + 1) % 10 !== curr) asc = false;
    if ((prev + 9) % 10 !== curr) desc = false;
  }
  return asc || desc;
}

function isRepeatedBlock(pin: string): boolean {
  for (let blockLen = 1; blockLen <= Math.floor(pin.length / 2); blockLen++) {
    if (pin.length % blockLen !== 0) continue;
    const block = pin.slice(0, blockLen);
    if (block.repeat(pin.length / blockLen) === pin) return true;
  }
  return false;
}

function looksLikeCalendarDate(pin: string): boolean {
  if (pin.length !== 8) return false;
  // YYYYMMDD (1900-2099)
  if (/^(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/.test(pin)) return true;
  // DDMMYYYY (1900-2099)
  if (/^(0[1-9]|[12]\d|3[01])(0[1-9]|1[0-2])(19|20)\d{2}$/.test(pin)) return true;
  // MMDDYYYY (1900-2099)
  if (/^(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(19|20)\d{2}$/.test(pin)) return true;
  return false;
}

function overlapsPhoneDigits(pin: string, businessPhones?: string[]): boolean {
  if (!businessPhones || businessPhones.length === 0) return false;
  for (const rawPhone of businessPhones) {
    const digits = rawPhone.replace(/[^0-9]/g, '');
    if (digits.length < 6) continue;
    for (let i = 0; i <= digits.length - 6; i++) {
      if (pin.includes(digits.slice(i, i + 6))) {
        return true;
      }
    }
  }
  return false;
}

export function utf8Length(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

/**
 * Validates a candidate POS Escape credential against tiered Rev. 5 rules.
 *
 * NOTE: Policy option `requirePassphraseOnNonHardware` defaults to `false`
 * (emitting a warning instead) because Rev. 5 §17 #2 leaves hard enforcement
 * vs. warning as an explicit Owner/product decision.
 */
export function validatePosCredential(params: {
  raw: string;
  mode: PosCredentialMode;
  tier: PosAssuranceTier;
  businessPhones?: string[];
  requirePassphraseOnNonHardware?: boolean;
}): CredentialValidationResult {
  const { raw, mode, tier, businessPhones, requirePassphraseOnNonHardware = false } = params;
  const warnings: string[] = [];

  if (mode === 'pin') {
    if (requirePassphraseOnNonHardware && tier !== 'hardware_backed_android') {
      return {
        ok: false,
        code: 'LOW_VARIETY',
        message: 'A passphrase of at least 10 characters is required on non-hardware-backed devices.',
      };
    }

    const norm = normalizePinInput(raw);
    if (!norm.ok) return norm;
    const pin = norm.value;

    if (pin.length < POS_CREDENTIAL_LIMITS.PIN_MIN_LENGTH) {
      return {
        ok: false,
        code: 'TOO_SHORT',
        message: `PIN must be at least ${POS_CREDENTIAL_LIMITS.PIN_MIN_LENGTH} digits.`,
      };
    }
    if (pin.length > POS_CREDENTIAL_LIMITS.PIN_MAX_LENGTH) {
      return {
        ok: false,
        code: 'TOO_LONG',
        message: `PIN must be at most ${POS_CREDENTIAL_LIMITS.PIN_MAX_LENGTH} digits.`,
      };
    }
    if (isAllSameChar(pin)) {
      return { ok: false, code: 'REPEATING_PATTERN', message: 'PIN cannot repeat a single digit.' };
    }
    if (isRepeatedBlock(pin)) {
      return {
        ok: false,
        code: 'REPEATED_BLOCK',
        message: 'PIN cannot be a simple repeated digit pattern.',
      };
    }
    if (isSequentialDigits(pin)) {
      return {
        ok: false,
        code: 'SEQUENTIAL_PATTERN',
        message: 'PIN cannot be a sequential run of digits.',
      };
    }
    if (COMMON_WEAK_PINS.has(pin)) {
      return { ok: false, code: 'COMMON_PIN', message: 'That PIN is too common. Choose a less predictable PIN.' };
    }
    if (looksLikeCalendarDate(pin)) {
      return { ok: false, code: 'DATE_PATTERN', message: 'PIN cannot be a calendar date.' };
    }
    if (overlapsPhoneDigits(pin, businessPhones)) {
      return {
        ok: false,
        code: 'PHONE_OVERLAP',
        message: 'PIN cannot contain digits from your business phone number.',
      };
    }

    if (tier === 'software_only_android') {
      warnings.push('Software-backed Android storage is lower assurance than TEE/StrongBox. Consider a passphrase.');
    } else if (tier === 'web_lower_assurance') {
      warnings.push(
        'Browser Mode is a lower-assurance workflow lock, not equivalent to Android Keystore. Consider a passphrase.'
      );
    }

    const approxBits = (pin.length * Math.log2(10)).toFixed(1);
    return {
      ok: true,
      mode: 'pin',
      normalized: pin,
      utf8ByteLength: utf8Length(pin),
      estimatedBitsNote: `Numeric space ~${approxBits} bits (unweighted; pattern checks applied).`,
      warnings,
    };
  }

  // Passphrase mode
  const norm = normalizePassphraseInput(raw);
  if (!norm.ok) return norm;
  const pass = norm.value;
  const minLen =
    tier === 'web_lower_assurance'
      ? Math.max(POS_CREDENTIAL_LIMITS.PASSPHRASE_MIN_LENGTH, 12)
      : POS_CREDENTIAL_LIMITS.PASSPHRASE_MIN_LENGTH;

  if ([...pass].length < minLen) {
    return {
      ok: false,
      code: 'TOO_SHORT',
      message: `Passphrase must be at least ${minLen} characters for this device tier.`,
    };
  }
  if (utf8Length(pass) > POS_CREDENTIAL_LIMITS.PASSPHRASE_MAX_LENGTH * 4) {
    return {
      ok: false,
      code: 'TOO_LONG',
      message: 'Passphrase is too long.',
    };
  }
  if (isAllSameChar(pass)) {
    return { ok: false, code: 'REPEATING_PATTERN', message: 'Passphrase cannot repeat a single character.' };
  }
  const loweredCompact = pass.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (COMMON_WEAK_WORDS.has(loweredCompact)) {
    return {
      ok: false,
      code: 'COMMON_PASSPHRASE',
      message: 'Choose a less predictable passphrase.',
    };
  }
  const distinctChars = new Set([...pass]).size;
  if (distinctChars < 4) {
    return {
      ok: false,
      code: 'LOW_VARIETY',
      message: 'Passphrase should use at least 4 distinct characters.',
    };
  }

  if (tier === 'web_lower_assurance') {
    warnings.push('Browser Mode is a lower-assurance workflow lock, not equivalent to Android Keystore.');
  }

  return {
    ok: true,
    mode: 'passphrase',
    normalized: pass,
    utf8ByteLength: utf8Length(pass),
    estimatedBitsNote: `Length ${[...pass].length} codepoints, ${distinctChars} distinct (entropy depends on unpredictability).`,
    warnings,
  };
}
