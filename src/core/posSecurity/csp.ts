/**
 * DeliverPin POS Escape PIN — Phase A Content Security Policy (CSP) Builder & Validator
 *
 * SCOPE (Phase A only — Starter Tier project `spring-shuttle-94flp`):
 * - Defines and statically validates the strict isolated CSP for future POS keypad surfaces
 *   and the origin-aware CSP matching DeliverPin's verified external dependencies.
 * - NOTE: A blocking `<meta http-equiv="Content-Security-Policy">` is NOT injected into
 *   `index.html` in this turn because live browser verification is unavailable in this
 *   container and unverified enforcement could disrupt Google Fonts, Firebase Auth popups,
 *   or Leaflet map tiles. Apply at reverse-proxy / hosting header layer after browser QA.
 */

export type CspDirectives = Record<string, string[]>;

export interface CspAuditResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

export const STRICT_POS_KEYPAD_CSP: CspDirectives = {
  'default-src': ["'self'"],
  'script-src': ["'self'"],
  'style-src': ["'self'"],
  'img-src': ["'self'"],
  'connect-src': ["'self'"],
  'font-src': ["'self'"],
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
  'form-action': ["'self'"],
  'frame-ancestors': ["'none'"],
};

/**
 * Origin-aware DeliverPin Web/Android CSP reflecting verified origins from repo inspection.
 */
export const DELIVERPIN_APP_CSP: CspDirectives = {
  'default-src': ["'self'"],
  'script-src': [
    "'self'",
    'https://apis.google.com',
    'https://connect.facebook.net',
  ],
  'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
  'font-src': ["'self'", 'https://fonts.gstatic.com', 'data:'],
  'img-src': [
    "'self'",
    'data:',
    'blob:',
    'https://*.tile.openstreetmap.org',
    'https://tile.openstreetmap.org',
    'https://lh3.googleusercontent.com',
  ],
  'connect-src': [
    "'self'",
    'https://firestore.googleapis.com',
    'https://identitytoolkit.googleapis.com',
    'https://securetoken.googleapis.com',
    'https://firebaseinstallations.googleapis.com',
    'https://photon.komoot.io',
    'https://geocoding-api.open-meteo.com',
    'https://router.project-osrm.org',
    'https://*.tile.openstreetmap.org',
    'https://tile.openstreetmap.org',
    'https://appassets.androidplatform.net',
  ],
  'frame-src': [
    "'self'",
    'https://spring-shuttle-94flp.firebaseapp.com',
    'https://accounts.google.com',
  ],
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
  'form-action': ["'self'"],
};

export function serializeCsp(directives: CspDirectives): string {
  return Object.entries(directives)
    .map(([name, sources]) => `${name} ${sources.join(' ')}`)
    .join('; ');
}

export function auditCspDirectives(directives: CspDirectives): CspAuditResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const defaultSrc = directives['default-src'] || [];
  if (defaultSrc.length === 0) {
    errors.push('Missing default-src directive.');
  }

  const scriptSrc = directives['script-src'] || defaultSrc;
  for (const src of scriptSrc) {
    if (src === '*') errors.push('script-src must not allow wildcard "*".');
    if (src === "'unsafe-eval'") errors.push("script-src must not allow 'unsafe-eval'.");
    if (src === "'unsafe-inline'") errors.push("script-src must not allow 'unsafe-inline'.");
    if (src === 'data:' || src === 'javascript:') {
      errors.push(`script-src must not allow "${src}".`);
    }
  }

  const objectSrc = directives['object-src'] || [];
  if (!(objectSrc.length === 1 && objectSrc[0] === "'none'")) {
    errors.push("object-src must be explicitly set to 'none'.");
  }

  const baseUri = directives['base-uri'] || [];
  if (baseUri.length === 0) {
    warnings.push("Missing base-uri directive (recommend 'self' or 'none').");
  }

  const styleSrc = directives['style-src'] || [];
  if (styleSrc.includes("'unsafe-inline'")) {
    warnings.push("style-src includes 'unsafe-inline' (acceptable for Tailwind/dynamic glass styles; avoid in isolated keypad frame).");
  }

  if (!directives['frame-ancestors']) {
    warnings.push("Note: frame-ancestors is ignored inside <meta> tags; enforce via HTTP response headers in production.");
  }

  return { ok: errors.length === 0, errors, warnings };
}
