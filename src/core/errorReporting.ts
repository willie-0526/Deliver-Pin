/**
 * User-Friendly Error Handling, Error Reference Codes & Sanitized Support Diagnostics
 * - Generates unique reference codes in format DP-ERR-YYYY-NNNNNN
 * - Strips secrets, tokens, emails, PINs, stack traces, and raw SQL/Firestore dumps
 * - Never invents a support email address (reads VITE_SUPPORT_EMAIL strictly)
 * - Never claims mailto: links attach files automatically
 */

const COUNTER_KEY = 'deliverpin_err_seq';

export function generateErrorCode(now = new Date()): string {
  const year = now.getFullYear();
  let seq = 1;
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(COUNTER_KEY) : null;
    const prev = raw ? Number(raw) : 0;
    seq = Number.isFinite(prev) && prev >= 0 ? (prev % 999999) + 1 : 1;
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(COUNTER_KEY, String(seq));
    }
  } catch {
    seq = Math.floor((now.getTime() % 899999) + 100000);
  }
  const padded = String(seq).padStart(6, '0');
  return `DP-ERR-${year}-${padded}`;
}

export function isValidErrorCode(code: string): boolean {
  return /^DP-ERR-\d{4}-\d{6}$/.test(code);
}

/**
 * Translates technical errors into calm, actionable user-facing copy.
 * Never exposes stack traces, SQL, or internal SDK tokens.
 */
export function toFriendlyErrorMessage(err: unknown, fallback = 'Something went wrong. Please try again.'): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const lower = raw.toLowerCase();
  if (!raw) return fallback;
  if (lower.includes('permission') || lower.includes('insufficient')) {
    return 'You do not have permission to perform this action in the selected workspace.';
  }
  if (lower.includes('quota')) {
    return 'Cloud storage limit reached temporarily. Your work is saved on this device and will upload later.';
  }
  if (lower.includes('network') || lower.includes('offline') || lower.includes('failed to fetch')) {
    return 'No internet connection detected. Your local changes are safe and will upload when you reconnect.';
  }
  if (lower.includes('timeout')) {
    return 'The connection took too long to respond. Please check your signal and try again.';
  }
  if (lower.includes('not found') || lower.includes('no such')) {
    return 'The requested record could not be found. It may have been removed or moved.';
  }
  if (raw.length > 220 || raw.includes('\n    at ') || /SELECT |INSERT |UPDATE |DELETE /i.test(raw)) {
    return fallback;
  }
  return raw;
}

const SECRET_PATTERNS = [
  /bearer\s+[a-zA-Z0-9\-._~+/]+=*/gi,
  /eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{5,}/g, // JWT
  /AIza[0-9A-Za-z\-_]{20,}/g, // Google API key
  /\b[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){4}-[0-9A-HJKMNP-TV-Z]{2}\b/gi, // 26-char Crockford recovery code
  /(["']?(?:password|currentpin|newpin|pin|passcode|passphrase|recoverycode|recovery_code|sas|x-pin|secret|token|apikey|api_key)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}\]]+)/gi,
  /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, // Emails
];

export function sanitizeDiagnosticText(input: string): string {
  let out = input;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '[REDACTED]');
  }
  // Remove stack frames
  out = out.replace(/\n\s+at\s+.*/g, '');
  return out.slice(0, 600).trim();
}

export function collectSanitizedDiagnostics(extra?: {
  role?: string | null;
  businessLoaded?: boolean;
  isOnline?: boolean;
  pendingSyncCount?: number;
  screen?: string;
}): Record<string, string | number | boolean | null> {
  const safeUa =
    typeof navigator !== 'undefined' && navigator.userAgent
      ? navigator.userAgent.slice(0, 140)
      : 'unknown';
  const viewport =
    typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : 'unknown';

  return {
    appVersion: '2.0.0',
    platform: typeof window !== 'undefined' && (window as { Capacitor?: unknown }).Capacitor ? 'android' : 'web',
    userAgent: safeUa,
    viewport,
    online: extra?.isOnline ?? (typeof navigator !== 'undefined' ? navigator.onLine : null),
    role: extra?.role || 'local',
    businessLoaded: Boolean(extra?.businessLoaded),
    pendingSyncCount: extra?.pendingSyncCount ?? 0,
    screen: extra?.screen ? sanitizeDiagnosticText(extra.screen) : 'app',
    capturedAt: new Date().toISOString(),
  };
}

export function getConfiguredSupportEmail(): string | null {
  try {
    const raw = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_SUPPORT_EMAIL;
    if (typeof raw === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw.trim())) {
      return raw.trim();
    }
  } catch {
    // Running outside Vite (e.g., node test runner)
  }
  return null;
}

export function buildSupportMailtoUrl(params: {
  supportEmail: string;
  errorCode: string;
  description: string;
  category: string;
  diagnostics: Record<string, string | number | boolean | null>;
}): string {
  const subject = `Re: [${params.errorCode}] DeliverPin Support (${params.category})`;
  const diagLines = Object.entries(params.diagnostics)
    .map(([k, v]) => `${k}: ${String(v)}`)
    .join('\n');
  const body = [
    `Reference Code: ${params.errorCode}`,
    `Category: ${params.category}`,
    '',
    'Problem Description:',
    sanitizeDiagnosticText(params.description),
    '',
    'Sanitized Diagnostics (no passwords, PINs, tokens, or personal emails included):',
    diagLines,
    '',
    'Note: Please attach any screenshots manually in your email app before sending.',
  ].join('\n');
  return `mailto:${encodeURIComponent(params.supportEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
