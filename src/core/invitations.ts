/**
 * Secure Native-Email Team Invitation Helpers
 *
 * Design guarantees:
 * - Tokens are generated with CSPRNG (32 bytes = 256 bits of entropy) as URL-safe base64url.
 * - Only the SHA-256 hex digest (`tokenHash`) is ever persisted in Firestore or audit logs.
 * - Native email drafts open via RFC-compliant `mailto:` (routed to ACTION_SENDTO on Android)
 *   and DeliverPin NEVER auto-sends emails.
 * - Download links are strictly configurable via env vars — never fabricated Play Store URLs.
 * - Deferred pending invitation tokens survive app install/sign-in redirects via localStorage.
 */

import { resolveAppDownloadUrl, resolvePublicAppBaseUrl } from './apiConfig';

const PENDING_INVITE_STORAGE_KEY = 'deliverpin_pending_invite_token_v1';
const INVITE_TOKEN_REGEX = /^[A-Za-z0-9_-]{24,128}$/;
// Unambiguous Crockford-style alphabet (excludes 0, O, 1, I, L) — 31 chars ≈ 4.95 bits/char × 8 chars ≈ 39.6 bits entropy
const INVITE_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const INVITE_CODE_REGEX = /^DPIN-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/;

export function isValidInviteTokenFormat(token: string | null | undefined): token is string {
  if (!token || typeof token !== 'string') return false;
  return INVITE_TOKEN_REGEX.test(token.trim());
}

/**
 * Normalizes a user-typed invitation code to canonical uppercase `DPIN-XXXX-XXXX` form.
 * Returns null if the input does not match the required format.
 */
export function normalizeInviteCode(input: string | null | undefined): string | null {
  if (!input || typeof input !== 'string') return null;
  const compact = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const body = compact.startsWith('DPIN') ? compact.slice(4) : compact;
  if (body.length !== 8) return null;
  const candidate = `DPIN-${body.slice(0, 4)}-${body.slice(4, 8)}`;
  return INVITE_CODE_REGEX.test(candidate) ? candidate : null;
}

export function isValidInviteCodeFormat(input: string | null | undefined): input is string {
  return normalizeInviteCode(input) !== null;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const base64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(bytes).toString('base64');
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Computes lowercase SHA-256 hex digest of a raw invitation token.
 */
export async function hashInviteToken(rawToken: string): Promise<string> {
  const clean = rawToken.trim();
  if (!clean) {
    throw new Error('Invitation token cannot be empty.');
  }
  if (typeof globalThis.crypto?.subtle?.digest === 'function') {
    const encoded = new TextEncoder().encode(clean);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  throw new Error('Web Crypto SHA-256 is unavailable in this environment.');
}

/**
 * Generates a cryptographically secure random 256-bit invitation token and its SHA-256 hash.
 */
export async function generateInviteTokenPair(): Promise<{
  rawToken: string;
  tokenHash: string;
}> {
  if (typeof globalThis.crypto?.getRandomValues !== 'function') {
    throw new Error('Secure random generator is unavailable in this environment.');
  }
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  const rawToken = bytesToBase64Url(bytes);
  const tokenHash = await hashInviteToken(rawToken);
  return { rawToken, tokenHash };
}

/**
 * Computes lowercase SHA-256 hex digest of a normalized invitation code (`DPIN-XXXX-XXXX`).
 */
export async function hashInviteCode(rawCode: string): Promise<string> {
  const normalized = normalizeInviteCode(rawCode);
  if (!normalized) {
    throw new Error('Invitation code must follow the DPIN-XXXX-XXXX format.');
  }
  return hashInviteToken(normalized);
}

/**
 * Generates a CSPRNG short invitation code (`DPIN-XXXX-XXXX`) and its SHA-256 hash.
 * Uses rejection-free power-of-two masking over a 31/32-char safe loop (modulo bias avoided via rejection sampling).
 */
export async function generateInviteCodePair(): Promise<{
  rawCode: string;
  codeHash: string;
}> {
  if (typeof globalThis.crypto?.getRandomValues !== 'function') {
    throw new Error('Secure random generator is unavailable in this environment.');
  }
  const alphabetLen = INVITE_CODE_ALPHABET.length; // 31
  const maxUnbiased = Math.floor(256 / alphabetLen) * alphabetLen; // 248
  const chars: string[] = [];
  const buf = new Uint8Array(16);
  while (chars.length < 8) {
    globalThis.crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && chars.length < 8; i++) {
      if (buf[i] < maxUnbiased) {
        chars.push(INVITE_CODE_ALPHABET[buf[i] % alphabetLen]);
      }
    }
  }
  const rawCode = `DPIN-${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}`;
  const codeHash = await hashInviteCode(rawCode);
  return { rawCode, codeHash };
}

/**
 * Masks an email address for display in Team Management lists (e.g., "jo***@example.com").
 */
export function maskEmail(email: string | null | undefined): string {
  if (!email || typeof email !== 'string') return '—';
  const trimmed = email.trim();
  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 0) return '***';
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

export function formatInviteRoleLabel(role: 'staff' | 'rider', hasRiderAccess?: boolean): string {
  if (role === 'rider') return 'Rider';
  return hasRiderAccess ? 'Staff and Rider' : 'Staff';
}

export function getPublicAppBaseUrl(): string | null {
  return resolvePublicAppBaseUrl();
}

/**
 * Returns the configured APK / app download URL, or null when none is configured.
 * Never fabricates a Play Store listing URL.
 */
export function getConfiguredAppDownloadUrl(): string | null {
  return resolveAppDownloadUrl();
}

/**
 * Builds the team invitation acceptance link:
 * - Uses `<VITE_PUBLIC_APP_URL>/invite/<TOKEN>` (or live web origin) when available.
 * - On standalone Android APK builds with no confirmed `VITE_PUBLIC_APP_URL`, falls back to
 *   the registered `deliverpin://invite/<TOKEN>` deep link instead of an unverified domain.
 */
export function buildInvitationAcceptUrl(rawToken: string): string {
  const encodedToken = encodeURIComponent(rawToken.trim());
  const base = getPublicAppBaseUrl();
  if (base) {
    return `${base}/invite/${encodedToken}`;
  }
  return `deliverpin://invite/${encodedToken}`;
}

export interface InvitationEmailDraft {
  to: string;
  subject: string;
  body: string;
  mailtoUrl: string;
  inviteUrl: string;
  inviteCode?: string;
  downloadUrl: string | null;
  usesCustomAppScheme: boolean;
}

export function buildInvitationEmailDraft(input: {
  recipientEmail: string;
  recipientName?: string;
  businessName: string;
  ownerName: string;
  roleLabel: string;
  message?: string;
  rawToken: string;
  rawCode?: string;
  expiresAt: number;
}): InvitationEmailDraft {
  const to = input.recipientEmail.trim().toLowerCase();
  const recipientGreeting = input.recipientName?.trim() || 'there';
  const inviteUrl = buildInvitationAcceptUrl(input.rawToken);
  const usesCustomAppScheme = inviteUrl.startsWith('deliverpin://');
  const inviteCode = input.rawCode ? normalizeInviteCode(input.rawCode) || undefined : undefined;
  const downloadUrl = getConfiguredAppDownloadUrl();
  const expiryText = new Date(input.expiresAt).toLocaleString('en-KE', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const note = input.message?.trim();

  const subject = `Invitation to join ${input.businessName} on DeliverPin`;
  const lines = [
    `Hi ${recipientGreeting},`,
    '',
    `${input.ownerName} has invited you to join ${input.businessName} on DeliverPin as ${input.roleLabel}.`,
    ...(note ? ['', `Message from ${input.ownerName}:`, note] : []),
    '',
    ...(inviteCode
      ? [
          '1. Open DeliverPin, sign in with this email address, and enter your invitation code:',
          inviteCode,
          '',
          `2. Or use this direct invitation link:`,
          inviteUrl,
          '',
        ]
      : ['1. Accept your invitation:', inviteUrl, '']),
    ...(downloadUrl
      ? ['Download DeliverPin for Android:', downloadUrl, '']
      : usesCustomAppScheme && !inviteCode
        ? ['2. Open the invitation link above on a device with the DeliverPin Android app installed.', '']
        : []),
    `Important: Sign in with this email address (${to}) to accept or decline.`,
    `This invitation expires on ${expiryText} and can only be used once.`,
    '',
    '— Sent via DeliverPin',
  ];

  const body = lines.join('\n');
  const mailtoUrl = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

  return { to, subject, body, mailtoUrl, inviteUrl, inviteCode, downloadUrl, usesCustomAppScheme };
}

/**
 * Triggers the device's default email app with a pre-filled draft (user must review & send).
 * Uses an anchor click rather than window.open to remain compatible with mobile WebViews & iframes.
 */
export function openNativeEmailComposer(mailtoUrl: string): boolean {
  if (typeof document === 'undefined' || !mailtoUrl.startsWith('mailto:')) {
    return false;
  }
  try {
    const a = document.createElement('a');
    a.href = mailtoUrl;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return true;
  } catch {
    return false;
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Extracts a raw invitation token from `/invite/<TOKEN>` path or `?invite_token=<TOKEN>` query.
 */
export function extractInviteTokenFromLocation(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const url = new URL(window.location.href);
    const queryToken = url.searchParams.get('invite_token');
    if (isValidInviteTokenFormat(queryToken)) {
      return queryToken.trim();
    }
    const pathMatch = url.pathname.match(/^\/invite\/([^/]+)\/?$/);
    if (pathMatch?.[1]) {
      const decoded = decodeURIComponent(pathMatch[1]).trim();
      if (isValidInviteTokenFormat(decoded)) {
        return decoded;
      }
    }
  } catch {
    // Ignore malformed URL
  }
  return null;
}

export function savePendingInviteToken(rawToken: string): void {
  if (!isValidInviteTokenFormat(rawToken)) return;
  try {
    localStorage.setItem(PENDING_INVITE_STORAGE_KEY, rawToken.trim());
  } catch {
    // Ignore storage error
  }
}

export function getPendingInviteToken(): string | null {
  try {
    const val = localStorage.getItem(PENDING_INVITE_STORAGE_KEY);
    return isValidInviteTokenFormat(val) ? val.trim() : null;
  } catch {
    return null;
  }
}

export function clearPendingInviteToken(): void {
  try {
    localStorage.removeItem(PENDING_INVITE_STORAGE_KEY);
  } catch {
    // Ignore storage error
  }
}
