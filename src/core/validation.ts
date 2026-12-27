/**
 * Centralized validation constants synchronized with firebase-blueprint.json and firestore.rules.
 */

export const LIMITS = {
  ID_MAX: 128,
  NAME_MAX: 160,
  PHONE_MAX: 40,
  EMAIL_MAX: 160,
  ADDRESS_MAX: 240,
  DESCRIPTION_MAX: 1000,
  NOTES_MAX: 1000,
  TAG_MAX: 40,
  TAGS_COUNT_MAX: 12,
  ITEMS_COUNT_MAX: 100,
  SKU_MAX: 64,
  UNIT_MAX: 32,
  URL_MAX: 300,
  LOGO_DATA_URL_MAX: 220_000, // Keep well under Firestore 1MB limit
  DISPATCH_EXPIRY_MIN: 30,
  DISPATCH_EXPIRY_MAX: 300,
  DISPATCH_EXPIRY_DEFAULT: 60,
  STALE_RIDER_MS: 5 * 60 * 1000, // 5 minutes without heartbeat -> stale/offline
} as const;

export const ID_REGEX = /^[a-zA-Z0-9_-]+$/;

export function generateId(prefix?: string): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
  const raw = prefix ? `${prefix}_${random}` : random;
  return raw.slice(0, LIMITS.ID_MAX);
}

export function clampString(value: string | undefined | null, maxLen: number): string {
  if (!value) return '';
  return value.trim().slice(0, maxLen);
}

export function isValidCoordinates(lat: number | null, lng: number | null): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

export function generateSequenceNumber(prefix: string): string {
  const now = new Date();
  const y = now.getFullYear().toString().slice(-2);
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${prefix}-${y}${m}${d}-${rand}`;
}
