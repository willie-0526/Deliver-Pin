import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  decryptToken,
  deleteTenantConnection,
  encryptToken,
  getEncryptionKeyInfo,
  getTenantConnection,
  getTenantWebhookStatus,
  listTenantWebhookEvents,
  recordTenantWebhookStatus,
  saveTenantConnection,
  toPublicStatus,
  verifyBusinessAccess,
} from './server-whatsapp-store';
import { registerWhatsAppWebhookRoutes } from './server-whatsapp-webhook';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getEmailConfig() {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  const from = (process.env.EMAIL_FROM || '').trim();
  const appUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  return {
    configured: Boolean(apiKey && from),
    hasApiKey: Boolean(apiKey),
    hasFromAddress: Boolean(from),
    hasAppUrl: Boolean(appUrl),
    apiKey,
    from,
    appUrl,
  };
}

/**
 * Platform-level Meta App configuration ONLY.
 * NO global WhatsApp sender access token or shared Phone Number ID is stored here;
 * every DeliverPin business owns and isolates its own WABA + Phone Number ID + token.
 */
const ANDROID_ASSET_LOADER_ORIGIN = 'https://appassets.androidplatform.net';
const SHA256_FINGERPRINT_REGEX = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/i;
const ANDROID_PACKAGE_REGEX = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;

function normalizeOrigin(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function getAllowedCorsOrigins(): Set<string> {
  const allowed = new Set<string>([ANDROID_ASSET_LOADER_ORIGIN]);
  const publicOrigin = normalizeOrigin(process.env.PUBLIC_APP_URL);
  if (publicOrigin) allowed.add(publicOrigin);
  const appOrigin = normalizeOrigin(process.env.APP_URL);
  if (appOrigin) allowed.add(appOrigin);
  const extraRaw = (process.env.ALLOWED_CORS_ORIGINS || '').trim();
  if (extraRaw) {
    for (const part of extraRaw.split(',')) {
      const origin = normalizeOrigin(part);
      if (origin) allowed.add(origin);
    }
  }
  return allowed;
}

function getAndroidAppLinksConfig() {
  const rawPkg = (process.env.ANDROID_PACKAGE_NAME || 'com.deliverpin.app').trim();
  const packageName = ANDROID_PACKAGE_REGEX.test(rawPkg) ? rawPkg : 'com.deliverpin.app';
  const rawFingerprints = [
    process.env.ANDROID_SHA256_CERT_FINGERPRINTS || '',
    process.env.ANDROID_DEBUG_SHA256_CERT_FINGERPRINTS || '',
  ]
    .join(',')
    .split(',')
    .map((fp) => fp.trim().toUpperCase())
    .filter((fp) => SHA256_FINGERPRINT_REGEX.test(fp));
  const sha256Fingerprints = Array.from(new Set(rawFingerprints));
  const publicOrigin = normalizeOrigin(process.env.PUBLIC_APP_URL);
  const publicAppHostConfigured = Boolean(publicOrigin && publicOrigin.startsWith('https://'));
  return {
    configured: sha256Fingerprints.length > 0,
    endpoint: '/.well-known/assetlinks.json',
    packageName,
    sha256Fingerprints,
    publicAppOrigin: publicOrigin,
    publicAppHostConfigured,
    hasSha256Fingerprints: sha256Fingerprints.length > 0,
    missingEnvVars: [
      ...(sha256Fingerprints.length === 0 ? ['ANDROID_SHA256_CERT_FINGERPRINTS'] : []),
      ...(!publicAppHostConfigured ? ['PUBLIC_APP_URL'] : []),
    ],
  };
}

function getMetaPlatformConfig() {
  const appId = (process.env.META_APP_ID || '').trim();
  const embeddedSignupConfigId = (process.env.META_EMBEDDED_SIGNUP_CONFIG_ID || '').trim();
  const appSecret = (process.env.META_APP_SECRET || '').trim();
  const webhookVerifyToken = (process.env.META_WEBHOOK_VERIFY_TOKEN || '').trim();
  const encInfo = getEncryptionKeyInfo();
  return {
    embeddedSignupConfigured: Boolean(appId && embeddedSignupConfigId && appSecret),
    hasAppId: Boolean(appId),
    hasEmbeddedSignupConfigId: Boolean(embeddedSignupConfigId),
    hasAppSecret: Boolean(appSecret),
    hasWebhookVerifyToken: Boolean(webhookVerifyToken),
    hasEncryptionKey: encInfo.configured,
    persistenceMode: encInfo.persistenceMode,
    appId,
    embeddedSignupConfigId,
    appSecret,
    webhookVerifyToken,
  };
}

async function fetchMetaPhoneMetadata(
  phoneNumberId: string,
  accessToken: string
): Promise<{
  ok: boolean;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  qualityRating: string | null;
  error?: string;
}> {
  try {
    const url = `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}?fields=display_phone_number,verified_name,quality_rating`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const data = (await res.json().catch(() => ({}))) as {
      display_phone_number?: string;
      verified_name?: string;
      quality_rating?: string;
      error?: { message?: string };
    };
    if (!res.ok) {
      return {
        ok: false,
        displayPhoneNumber: null,
        verifiedName: null,
        qualityRating: null,
        error: data.error?.message || `Meta Graph API returned HTTP ${res.status}.`,
      };
    }
    return {
      ok: true,
      displayPhoneNumber: data.display_phone_number || null,
      verifiedName: data.verified_name || null,
      qualityRating: data.quality_rating || null,
    };
  } catch (err) {
    return {
      ok: false,
      displayPhoneNumber: null,
      verifiedName: null,
      qualityRating: null,
      error: err instanceof Error ? err.message : 'Unable to reach Meta Graph API.',
    };
  }
}

async function startServer() {
  const app = express();

  // Preserve raw body for Meta WhatsApp webhook HMAC-SHA256 verification
  app.use(
    express.json({
      limit: '1mb',
      verify: (req: Request & { rawBody?: Buffer }, _res, buf) => {
        req.rawBody = buf;
      },
    })
  );

  // Strict allowlisted CORS for cross-origin standalone Android APK requests (never wildcard on auth APIs)
  app.use('/api', (req: Request, res: Response, next) => {
    const reqOrigin = normalizeOrigin(typeof req.headers.origin === 'string' ? req.headers.origin : null);
    const allowedOrigins = getAllowedCorsOrigins();
    if (reqOrigin && allowedOrigins.has(reqOrigin)) {
      res.setHeader('Access-Control-Allow-Origin', reqOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept');
      res.setHeader('Access-Control-Max-Age', '600');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    } else if (req.method === 'OPTIONS') {
      res.status(403).json({ ok: false, error: 'Cross-origin request denied.' });
      return;
    }
    next();
  });

  // --- Android Digital Asset Links (App Links verification for /invite/<TOKEN>) ---
  // Serves real SHA-256 signing fingerprints strictly from server env vars (never fabricates fingerprints).
  app.get('/.well-known/assetlinks.json', (_req: Request, res: Response) => {
    const appLinks = getAndroidAppLinksConfig();
    if (!appLinks.configured) {
      res.status(404).json({
        ok: false,
        configured: false,
        packageName: appLinks.packageName,
        error:
          'Android Digital Asset Links are not configured yet. Set ANDROID_SHA256_CERT_FINGERPRINTS to your signing keystore SHA-256 certificate fingerprint(s).',
        missingEnvVars: appLinks.missingEnvVars,
      });
      return;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.status(200).json([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: appLinks.packageName,
          sha256_cert_fingerprints: appLinks.sha256Fingerprints,
        },
      },
    ]);
  });

  // --- Integration Health Endpoint (boolean flags ONLY — never leaks credentials) ---
  app.get('/api/health/integrations', (_req: Request, res: Response) => {
    const email = getEmailConfig();
    const meta = getMetaPlatformConfig();
    const appLinks = getAndroidAppLinksConfig();
    res.json({
      email: {
        provider: 'Resend',
        configured: email.configured,
        hasApiKey: email.hasApiKey,
        hasFromAddress: email.hasFromAddress,
        hasAppUrl: email.hasAppUrl,
        missingEnvVars: [
          ...(!email.hasApiKey ? ['RESEND_API_KEY'] : []),
          ...(!email.hasFromAddress ? ['EMAIL_FROM'] : []),
        ],
      },
      whatsappPlatform: {
        architecture: 'multi_tenant_per_business',
        provider: 'Meta WhatsApp Business Platform (Embedded Signup + Cloud API)',
        webhookEndpoint: '/webhooks/whatsapp',
        embeddedSignupConfigured: meta.embeddedSignupConfigured,
        hasAppId: meta.hasAppId,
        hasEmbeddedSignupConfigId: meta.hasEmbeddedSignupConfigId,
        hasAppSecret: meta.hasAppSecret,
        hasWebhookVerifyToken: meta.hasWebhookVerifyToken,
        hasEncryptionKey: meta.hasEncryptionKey,
        persistenceMode: meta.persistenceMode,
        missingPlatformEnvVars: [
          ...(!meta.hasAppId ? ['META_APP_ID'] : []),
          ...(!meta.hasEmbeddedSignupConfigId ? ['META_EMBEDDED_SIGNUP_CONFIG_ID'] : []),
          ...(!meta.hasAppSecret ? ['META_APP_SECRET'] : []),
          ...(!meta.hasWebhookVerifyToken ? ['META_WEBHOOK_VERIFY_TOKEN'] : []),
          ...(!meta.hasEncryptionKey ? ['WHATSAPP_TOKEN_ENCRYPTION_KEY'] : []),
        ],
      },
      appLinks: {
        configured: appLinks.configured,
        endpoint: appLinks.endpoint,
        packageName: appLinks.packageName,
        publicAppHostConfigured: appLinks.publicAppHostConfigured,
        hasSha256Fingerprints: appLinks.hasSha256Fingerprints,
        missingEnvVars: appLinks.missingEnvVars,
      },
    });
  });

  // --- Public non-secret platform config for Meta Embedded Signup JS SDK ---
  app.get('/api/whatsapp/platform-config', (_req: Request, res: Response) => {
    const meta = getMetaPlatformConfig();
    res.json({
      embeddedSignupConfigured: meta.embeddedSignupConfigured,
      metaAppId: meta.hasAppId ? meta.appId : null,
      embeddedSignupConfigId: meta.hasEmbeddedSignupConfigId ? meta.embeddedSignupConfigId : null,
      missingPlatformEnvVars: [
        ...(!meta.hasAppId ? ['META_APP_ID'] : []),
        ...(!meta.hasEmbeddedSignupConfigId ? ['META_EMBEDDED_SIGNUP_CONFIG_ID'] : []),
        ...(!meta.hasAppSecret ? ['META_APP_SECRET'] : []),
      ],
    });
  });

  // --- Server-side Multi-Provider Place Search Proxy (Photon -> Nominatim -> Open-Meteo) ---
  const geocodeCache = new Map<string, { expiresAt: number; payload: unknown }>();
  const GEOCODE_TTL_MS = 10 * 60 * 1000;

  function isValidCoord(lat: number, lng: number): boolean {
    return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
  }

  function fallbackBounds(lat: number, lng: number, placeType?: string): [[number, number], [number, number]] {
    const t = (placeType || '').toLowerCase();
    const delta =
      t.includes('country') ? 2.0 :
      t.includes('state') || t.includes('county') || t.includes('region') || t.includes('province') ? 0.35 :
      t.includes('city') ? 0.12 :
      t.includes('town') || t.includes('district') ? 0.06 :
      0.03;
    return [
      [Math.max(-85, lat - delta), Math.max(-180, lng - delta)],
      [Math.min(85, lat + delta), Math.min(180, lng + delta)],
    ];
  }

  async function fetchWithTimeout(url: string, headers: Record<string, string>, timeoutMs = 8000): Promise<globalThis.Response> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await fetch(url, { headers, signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  app.get('/api/geocode/search', async (req: Request, res: Response) => {
    const rawQ = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (rawQ.length < 2) {
      res.json({ ok: true, results: [], provider: null });
      return;
    }
    if (rawQ.length > 160) {
      res.status(400).json({ ok: false, results: [], error: 'Search query is too long.' });
      return;
    }

    const cacheKey = rawQ.toLowerCase();
    const cached = geocodeCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      res.json(cached.payload);
      return;
    }

    const publicOrigin = normalizeOrigin(process.env.PUBLIC_APP_URL) || normalizeOrigin(process.env.APP_URL);
    const ua = publicOrigin ? `DeliverPin/1.0 (+${publicOrigin})` : 'DeliverPin/1.0';
    const providerErrors: string[] = [];

    // 1. Photon (OpenStreetMap-powered global geocoder)
    try {
      const photonUrl = `https://photon.komoot.io/api/?limit=8&q=${encodeURIComponent(rawQ)}`;
      const r = await fetchWithTimeout(photonUrl, { Accept: 'application/json', 'User-Agent': ua }, 7000);
      if (r.ok) {
        const data = (await r.json()) as {
          features?: Array<{
            geometry: { coordinates: [number, number] };
            properties: {
              osm_id?: number;
              name?: string;
              street?: string;
              district?: string;
              city?: string;
              county?: string;
              state?: string;
              country?: string;
              type?: string;
              osm_value?: string;
              extent?: [number, number, number, number];
            };
          }>;
        };
        const results = (data.features || [])
          .map((f, idx) => {
            const [lng, lat] = f.geometry.coordinates;
            const p = f.properties || {};
            const shortName = p.name || p.street || p.district || p.city || rawQ;
            const placeType = p.type || p.osm_value || 'place';
            const adminRegion = p.state || p.county || p.city || '';
            const country = p.country || '';
            const parts = [p.name, p.street, p.district, p.city, p.county, p.state, p.country].filter(Boolean);
            let bounds: [[number, number], [number, number]] | undefined;
            if (Array.isArray(p.extent) && p.extent.length === 4) {
              const [west, north, east, south] = p.extent;
              if (isValidCoord(south, west) && isValidCoord(north, east) && north > south && east > west) {
                bounds = [[south, west], [north, east]];
              }
            }
            if (!bounds && isValidCoord(lat, lng)) {
              bounds = fallbackBounds(lat, lng, placeType);
            }
            return {
              placeId: String(p.osm_id || `ph_${idx}_${lat}_${lng}`),
              displayName: Array.from(new Set(parts)).join(', ') || shortName,
              shortName,
              latitude: lat,
              longitude: lng,
              placeType,
              country,
              adminRegion,
              bounds,
            };
          })
          .filter((item) => isValidCoord(item.latitude, item.longitude));
        if (results.length > 0) {
          const payload = { ok: true, provider: 'photon', results };
          if (geocodeCache.size > 250) geocodeCache.clear();
          geocodeCache.set(cacheKey, { expiresAt: Date.now() + GEOCODE_TTL_MS, payload });
          res.json(payload);
          return;
        }
      } else {
        providerErrors.push(`Photon HTTP ${r.status}`);
      }
    } catch (err) {
      providerErrors.push(`Photon: ${err instanceof Error ? err.message : 'unreachable'}`);
    }

    // 2. OpenStreetMap Nominatim (server-side with compliant User-Agent header)
    try {
      const nomUrl = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=8&q=${encodeURIComponent(rawQ)}`;
      const r = await fetchWithTimeout(nomUrl, { Accept: 'application/json', 'User-Agent': ua }, 8000);
      if (r.ok) {
        const data = (await r.json()) as Array<{
          place_id: number;
          display_name: string;
          name?: string;
          lat: string;
          lon: string;
          addresstype?: string;
          type?: string;
          boundingbox?: [string, string, string, string];
          address?: { state?: string; county?: string; city?: string; country?: string };
        }>;
        const results = data
          .map((item) => {
            const lat = parseFloat(item.lat);
            const lng = parseFloat(item.lon);
            const placeType = item.addresstype || item.type || 'place';
            let bounds: [[number, number], [number, number]] | undefined;
            if (item.boundingbox && item.boundingbox.length === 4) {
              const south = parseFloat(item.boundingbox[0]);
              const north = parseFloat(item.boundingbox[1]);
              const west = parseFloat(item.boundingbox[2]);
              const east = parseFloat(item.boundingbox[3]);
              if (isValidCoord(south, west) && isValidCoord(north, east) && north > south && east > west) {
                bounds = [[south, west], [north, east]];
              }
            }
            if (!bounds && isValidCoord(lat, lng)) {
              bounds = fallbackBounds(lat, lng, placeType);
            }
            return {
              placeId: String(item.place_id),
              displayName: item.display_name,
              shortName: item.name || item.display_name.split(',')[0] || item.display_name,
              latitude: lat,
              longitude: lng,
              placeType,
              country: item.address?.country || '',
              adminRegion: item.address?.state || item.address?.county || item.address?.city || '',
              bounds,
            };
          })
          .filter((item) => isValidCoord(item.latitude, item.longitude));
        if (results.length > 0) {
          const payload = { ok: true, provider: 'nominatim', results };
          if (geocodeCache.size > 250) geocodeCache.clear();
          geocodeCache.set(cacheKey, { expiresAt: Date.now() + GEOCODE_TTL_MS, payload });
          res.json(payload);
          return;
        }
      } else {
        providerErrors.push(`Nominatim HTTP ${r.status}`);
      }
    } catch (err) {
      providerErrors.push(`Nominatim: ${err instanceof Error ? err.message : 'unreachable'}`);
    }

    // 3. Open-Meteo Geocoding fallback (keyless, fast worldwide cities & towns)
    try {
      const omUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(rawQ)}&count=8&language=en&format=json`;
      const r = await fetchWithTimeout(omUrl, { Accept: 'application/json', 'User-Agent': ua }, 7000);
      if (r.ok) {
        const data = (await r.json()) as {
          results?: Array<{
            id: number;
            name: string;
            latitude: number;
            longitude: number;
            country?: string;
            admin1?: string;
            admin2?: string;
            feature_code?: string;
          }>;
        };
        const results = (data.results || [])
          .filter((item) => isValidCoord(item.latitude, item.longitude))
          .map((item) => {
            const placeType = item.feature_code?.startsWith('PPL') ? 'city' : 'place';
            const adminRegion = item.admin1 || item.admin2 || '';
            const country = item.country || '';
            return {
              placeId: `om_${item.id}`,
              displayName: [item.name, adminRegion, country].filter(Boolean).join(', '),
              shortName: item.name,
              latitude: item.latitude,
              longitude: item.longitude,
              placeType,
              country,
              adminRegion,
              bounds: fallbackBounds(item.latitude, item.longitude, placeType),
            };
          });
        const payload = { ok: true, provider: 'open-meteo', results };
        if (geocodeCache.size > 250) geocodeCache.clear();
        geocodeCache.set(cacheKey, { expiresAt: Date.now() + GEOCODE_TTL_MS, payload });
        res.json(payload);
        return;
      } else {
        providerErrors.push(`Open-Meteo HTTP ${r.status}`);
      }
    } catch (err) {
      providerErrors.push(`Open-Meteo: ${err instanceof Error ? err.message : 'unreachable'}`);
    }

    res.status(502).json({
      ok: false,
      results: [],
      error:
        providerErrors.length > 0
          ? `Place search providers failed (${providerErrors.join('; ')}). Check connectivity or enter coordinates manually.`
          : 'No matching places were found. Try a different name or enter coordinates manually.',
      providerErrors,
    });
  });

  // --- Deprecated Resend Team Invitation Email Route ---
  // Team invitations now use native device email composition with secure /invite/:token links.
  app.post('/api/invitations/send-email', (_req: Request, res: Response) => {
    res.status(410).json({
      ok: false,
      emailStatus: 'not_configured',
      error: 'Automated invitation email sending has been retired. DeliverPin now prepares a native email draft with a secure invitation link for the business owner to send directly.',
    });
  });

  // --- Backend-Validated Short Invitation Code Endpoint (DPIN-XXXX-XXXX) ---
  // Verifies caller's Firebase ID token + email_verified, rate-limits attempts per UID,
  // computes SHA-256 hash server-side, and reads Firestore REST with the caller's own
  // Bearer token so firestore.rules remains the authoritative RBAC gate.
  const INVITE_CODE_REGEX = /^DPIN-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/;
  const CODE_RATE_LIMIT_MAX = 15;
  const CODE_RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
  const codeAttemptBuckets = new Map<string, number[]>();

  function normalizeServerInviteCode(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const compact = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const body = compact.startsWith('DPIN') ? compact.slice(4) : compact;
    if (body.length !== 8) return null;
    const candidate = `DPIN-${body.slice(0, 4)}-${body.slice(4, 8)}`;
    return INVITE_CODE_REGEX.test(candidate) ? candidate : null;
  }

  function isCodeRateLimited(uid: string): boolean {
    const now = Date.now();
    if (codeAttemptBuckets.size > 2000) {
      for (const [k, ts] of codeAttemptBuckets) {
        const recent = ts.filter((t) => now - t < CODE_RATE_LIMIT_WINDOW_MS);
        if (recent.length === 0) codeAttemptBuckets.delete(k);
        else codeAttemptBuckets.set(k, recent);
      }
    }
    const existing = (codeAttemptBuckets.get(uid) || []).filter((t) => now - t < CODE_RATE_LIMIT_WINDOW_MS);
    if (existing.length >= CODE_RATE_LIMIT_MAX) {
      codeAttemptBuckets.set(uid, existing);
      return true;
    }
    existing.push(now);
    codeAttemptBuckets.set(uid, existing);
    return false;
  }

  function readFirebaseAppletConfig(): { apiKey: string; projectId: string; firestoreDatabaseId: string } | null {
    try {
      const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
      if (!fs.existsSync(cfgPath)) return null;
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
        apiKey?: string;
        projectId?: string;
        firestoreDatabaseId?: string;
      };
      if (!parsed.apiKey || !parsed.projectId || !parsed.firestoreDatabaseId) return null;
      return {
        apiKey: parsed.apiKey,
        projectId: parsed.projectId,
        firestoreDatabaseId: parsed.firestoreDatabaseId,
      };
    } catch {
      return null;
    }
  }

  function fsStr(fields: Record<string, any> | undefined, key: string): string | undefined {
    const v = fields?.[key]?.stringValue;
    return typeof v === 'string' ? v : undefined;
  }

  function fsNum(fields: Record<string, any> | undefined, key: string): number | undefined {
    const entry = fields?.[key];
    if (!entry) return undefined;
    if (typeof entry.integerValue === 'string') return Number(entry.integerValue);
    if (typeof entry.doubleValue === 'number') return entry.doubleValue;
    if (typeof entry.integerValue === 'number') return entry.integerValue;
    return undefined;
  }

  function fsBool(fields: Record<string, any> | undefined, key: string): boolean | undefined {
    const v = fields?.[key]?.booleanValue;
    return typeof v === 'boolean' ? v : undefined;
  }

  function hashesEqualHex(a: string, b: string): boolean {
    if (a.length !== b.length || a.length !== 64) return false;
    try {
      return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
    } catch {
      return false;
    }
  }

  app.post('/api/invitations/validate-code', async (req: Request, res: Response) => {
    const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
    if (!authHeader.startsWith('Bearer ')) {
      res.status(401).json({
        ok: false,
        reason: 'unauthenticated',
        error: 'Sign in with Google to validate an invitation code.',
      });
      return;
    }
    const idToken = authHeader.slice(7).trim();
    if (!idToken) {
      res.status(401).json({
        ok: false,
        reason: 'unauthenticated',
        error: 'Missing authentication token. Please sign in again.',
      });
      return;
    }

    const fb = readFirebaseAppletConfig();
    if (!fb) {
      res.status(503).json({
        ok: false,
        reason: 'not_configured',
        error: 'Firebase configuration is unavailable on the server.',
      });
      return;
    }

    let callerUid = '';
    let callerEmail = '';
    try {
      const lookupRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(fb.apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken }),
        }
      );
      if (!lookupRes.ok) {
        res.status(401).json({
          ok: false,
          reason: 'unauthenticated',
          error: 'Your sign-in session has expired. Please sign in again.',
        });
        return;
      }
      const lookupData = (await lookupRes.json()) as {
        users?: Array<{ localId?: string; email?: string; emailVerified?: boolean }>;
      };
      const account = lookupData.users?.[0];
      if (!account?.localId || !account.email) {
        res.status(401).json({
          ok: false,
          reason: 'unauthenticated',
          error: 'Unable to verify your signed-in Google account.',
        });
        return;
      }
      if (!account.emailVerified) {
        res.status(403).json({
          ok: false,
          reason: 'email_unverified',
          error: 'Verify your Google email address before redeeming an invitation code.',
        });
        return;
      }
      callerUid = account.localId;
      callerEmail = account.email.trim().toLowerCase();
    } catch {
      res.status(502).json({
        ok: false,
        reason: 'network_error',
        error: 'Unable to verify authentication right now. Please try again.',
      });
      return;
    }

    if (isCodeRateLimited(callerUid)) {
      res.status(429).json({
        ok: false,
        reason: 'rate_limited',
        error: 'Too many invitation code attempts. Please wait a few minutes and try again.',
      });
      return;
    }

    const normalizedCode = normalizeServerInviteCode(req.body?.code);
    if (!normalizedCode) {
      res.status(400).json({
        ok: false,
        reason: 'invalid_format',
        error: 'Enter a valid invitation code in the format DPIN-XXXX-XXXX.',
      });
      return;
    }

    const codeHash = crypto.createHash('sha256').update(normalizedCode, 'utf8').digest('hex');
    const docBase = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(fb.projectId)}/databases/${encodeURIComponent(fb.firestoreDatabaseId)}/documents`;

    try {
      // 1. Lookup non-PII preview keyed strictly by SHA-256 hash of normalized code
      const previewRes = await fetch(`${docBase}/invitationPreviews/${encodeURIComponent(codeHash)}`, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (previewRes.status === 404) {
        res.status(404).json({
          ok: false,
          reason: 'invalid_code',
          error: 'Invitation code not found. Double-check the code or ask the business owner for a new one.',
        });
        return;
      }
      if (previewRes.status === 403) {
        res.status(403).json({
          ok: false,
          reason: 'email_mismatch',
          error: 'This invitation code cannot be accessed by your signed-in account.',
        });
        return;
      }
      if (!previewRes.ok) {
        res.status(502).json({
          ok: false,
          reason: 'network_error',
          error: 'Unable to validate this invitation code right now. Please try again.',
        });
        return;
      }

      const previewDoc = (await previewRes.json()) as { fields?: Record<string, any> };
      const pf = previewDoc.fields || {};
      const entryType = fsStr(pf, 'entryType');
      if (entryType && entryType !== 'code') {
        res.status(404).json({
          ok: false,
          reason: 'invalid_code',
          error: 'Invitation code not found. Double-check the code or ask the business owner for a new one.',
        });
        return;
      }

      const previewInvitationId = fsStr(pf, 'invitationId') || '';
      const previewBusinessId = fsStr(pf, 'businessId') || '';
      const previewBusinessName = fsStr(pf, 'businessName') || '';
      const previewInvitedByName = fsStr(pf, 'invitedByName') || '';
      const previewRoleLabel = fsStr(pf, 'roleLabel') || '';
      const previewMaskedEmail = fsStr(pf, 'maskedEmail') || '';
      const previewLogoUrl = fsStr(pf, 'businessLogoUrl') || null;
      const previewStatus = fsStr(pf, 'status') || 'expired';
      const previewExpiresAt = fsNum(pf, 'expiresAt') || 0;
      const previewCreatedAt = fsNum(pf, 'createdAt') || 0;

      if (previewStatus === 'accepted') {
        res.status(409).json({
          ok: false,
          reason: 'already_used',
          error: 'This invitation code has already been used.',
        });
        return;
      }
      if (previewStatus === 'revoked' || previewStatus === 'rejected') {
        res.status(410).json({
          ok: false,
          reason: 'revoked',
          error: 'This invitation code has been revoked, declined, or replaced by a newer code.',
        });
        return;
      }
      if (previewStatus !== 'pending' || !previewExpiresAt || previewExpiresAt <= Date.now()) {
        res.status(410).json({
          ok: false,
          reason: 'expired',
          error: 'This invitation code has expired. Ask the business owner to renew the invitation.',
        });
        return;
      }

      if (!previewInvitationId || !previewBusinessId) {
        res.status(404).json({
          ok: false,
          reason: 'invalid_code',
          error: 'Invitation code record is incomplete.',
        });
        return;
      }

      // 2. Authoritative invitation lookup under caller's Bearer token (firestore.rules enforces email match!)
      const invRes = await fetch(`${docBase}/invitations/${encodeURIComponent(previewInvitationId)}`, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (invRes.status === 403) {
        res.status(403).json({
          ok: false,
          reason: 'email_mismatch',
          maskedEmail: previewMaskedEmail,
          error: `This invitation belongs to ${previewMaskedEmail || 'a different email address'}. Sign in with that account to accept.`,
        });
        return;
      }
      if (invRes.status === 404) {
        res.status(404).json({
          ok: false,
          reason: 'invalid_code',
          error: 'Invitation record could not be found. It may have been revoked or replaced.',
        });
        return;
      }
      if (!invRes.ok) {
        res.status(502).json({
          ok: false,
          reason: 'network_error',
          error: 'Unable to verify invitation details right now.',
        });
        return;
      }

      const invDoc = (await invRes.json()) as { fields?: Record<string, any> };
      const inf = invDoc.fields || {};
      const invCodeHash = fsStr(inf, 'codeHash') || '';
      const invBusinessId = fsStr(inf, 'businessId') || '';
      const invRole = fsStr(inf, 'role') || '';
      const invStatus = fsStr(inf, 'status') || 'expired';
      const invExpiresAt = fsNum(inf, 'expiresAt') || 0;
      const invEmail = (fsStr(inf, 'inviteeEmail') || '').trim().toLowerCase();
      const invHasRiderAccess = fsBool(inf, 'hasRiderAccess') ?? false;

      if (!invCodeHash || !hashesEqualHex(invCodeHash, codeHash) || invBusinessId !== previewBusinessId) {
        res.status(410).json({
          ok: false,
          reason: 'revoked',
          error: 'This invitation code has been replaced by a newer invitation.',
        });
        return;
      }
      if (invRole !== 'staff' && invRole !== 'rider') {
        res.status(403).json({
          ok: false,
          reason: 'invalid_code',
          error: 'This invitation does not assign a valid team role.',
        });
        return;
      }
      if (invEmail !== callerEmail) {
        res.status(403).json({
          ok: false,
          reason: 'email_mismatch',
          maskedEmail: previewMaskedEmail,
          error: `This invitation belongs to ${previewMaskedEmail || 'a different email address'}. Sign in with that account to accept.`,
        });
        return;
      }
      if (invStatus === 'accepted') {
        res.status(409).json({
          ok: false,
          reason: 'already_used',
          error: 'This invitation code has already been used.',
        });
        return;
      }
      if (invStatus === 'revoked' || invStatus === 'rejected') {
        res.status(410).json({
          ok: false,
          reason: 'revoked',
          error: 'This invitation code has been revoked or declined.',
        });
        return;
      }
      if (invStatus !== 'pending' || invExpiresAt <= Date.now()) {
        res.status(410).json({
          ok: false,
          reason: 'expired',
          error: 'This invitation code has expired. Ask the business owner to renew it.',
        });
        return;
      }

      res.status(200).json({
        ok: true,
        preview: {
          tokenHash: codeHash,
          entryType: 'code',
          invitationId: previewInvitationId,
          businessId: previewBusinessId,
          businessName: previewBusinessName,
          businessLogoUrl: previewLogoUrl,
          invitedByName: previewInvitedByName,
          roleLabel: previewRoleLabel,
          maskedEmail: previewMaskedEmail,
          status: 'pending',
          createdAt: previewCreatedAt,
          expiresAt: invExpiresAt,
        },
        invitationSummary: {
          invitationId: previewInvitationId,
          businessId: previewBusinessId,
          role: invRole,
          hasRiderAccess: invHasRiderAccess,
          expiresAt: invExpiresAt,
        },
      });
    } catch {
      res.status(502).json({
        ok: false,
        reason: 'network_error',
        error: 'Unable to validate invitation code right now. Check connectivity and try again.',
      });
    }
  });

  // =========================================================================
  // MULTI-TENANT PER-BUSINESS WHATSAPP ROUTES (Strictly isolated by businessId)
  // =========================================================================

  // 1. Read non-secret connection status for a specific business
  app.get('/api/businesses/:businessId/whatsapp/connection', async (req: Request, res: Response) => {
    const businessId = String(req.params.businessId || '');
    const auth = await verifyBusinessAccess(req, businessId, ['owner', 'staff']);
    if (auth.error) {
      res.status(auth.statusCode || 401).json({ ok: false, error: auth.error });
      return;
    }
    res.json({ ok: true, connection: toPublicStatus(businessId) });
  });

  // 2. Owner-only Meta Embedded Signup OAuth code exchange
  app.post(
    '/api/businesses/:businessId/whatsapp/embedded-signup/exchange',
    async (req: Request, res: Response) => {
      const businessId = String(req.params.businessId || '');
      const auth = await verifyBusinessAccess(req, businessId, ['owner']);
      if (auth.error || !auth.caller) {
        res.status(auth.statusCode || 401).json({ ok: false, error: auth.error || 'Unauthorized.' });
        return;
      }

      const meta = getMetaPlatformConfig();
      if (!meta.embeddedSignupConfigured) {
        const missing = [
          ...(!meta.hasAppId ? ['META_APP_ID'] : []),
          ...(!meta.hasEmbeddedSignupConfigId ? ['META_EMBEDDED_SIGNUP_CONFIG_ID'] : []),
          ...(!meta.hasAppSecret ? ['META_APP_SECRET'] : []),
        ];
        res.status(503).json({
          ok: false,
          status: 'not_configured',
          missingPlatformEnvVars: missing,
          error: `Meta Embedded Signup is not configured at the platform level. Missing: ${missing.join(', ')}.`,
        });
        return;
      }

      const { code, wabaId, phoneNumberId } = req.body || {};
      if (typeof code !== 'string' || code.trim().length < 10) {
        res.status(400).json({ ok: false, error: 'A valid Meta Embedded Signup authorization code is required.' });
        return;
      }
      if (typeof wabaId !== 'string' || !/^\d{5,25}$/.test(wabaId.trim())) {
        res.status(400).json({ ok: false, error: 'A valid WhatsApp Business Account ID (wabaId) is required.' });
        return;
      }
      if (typeof phoneNumberId !== 'string' || !/^\d{5,25}$/.test(phoneNumberId.trim())) {
        res.status(400).json({ ok: false, error: 'A valid WhatsApp Phone Number ID is required.' });
        return;
      }

      const cleanWabaId = wabaId.trim();
      const cleanPhoneId = phoneNumberId.trim();

      try {
        // Exchange short-lived Embedded Signup code server-side using platform META_APP_SECRET
        const tokenUrl =
          `https://graph.facebook.com/v21.0/oauth/access_token` +
          `?client_id=${encodeURIComponent(meta.appId)}` +
          `&client_secret=${encodeURIComponent(meta.appSecret)}` +
          `&code=${encodeURIComponent(code.trim())}`;
        const tokenRes = await fetch(tokenUrl);
        const tokenData = (await tokenRes.json().catch(() => ({}))) as {
          access_token?: string;
          error?: { message?: string };
        };
        if (!tokenRes.ok || !tokenData.access_token) {
          res.status(400).json({
            ok: false,
            error: tokenData.error?.message || 'Meta rejected the Embedded Signup authorization code.',
          });
          return;
        }

        const bizAccessToken = tokenData.access_token;

        // Verify ownership & fetch live display phone metadata from Graph API
        const phoneMeta = await fetchMetaPhoneMetadata(cleanPhoneId, bizAccessToken);
        if (!phoneMeta.ok) {
          res.status(400).json({
            ok: false,
            error: phoneMeta.error || 'Could not verify the selected Phone Number ID with Meta.',
          });
          return;
        }

        // Subscribe this business's WABA to DeliverPin's shared platform webhook
        let webhookSubscribed = false;
        try {
          const subRes = await fetch(
            `https://graph.facebook.com/v21.0/${encodeURIComponent(cleanWabaId)}/subscribed_apps`,
            {
              method: 'POST',
              headers: { Authorization: `Bearer ${bizAccessToken}` },
            }
          );
          webhookSubscribed = subRes.ok;
        } catch {
          webhookSubscribed = false;
        }

        const now = Date.now();
        saveTenantConnection({
          businessId,
          connectionMethod: 'embedded_signup',
          wabaId: cleanWabaId,
          phoneNumberId: cleanPhoneId,
          displayPhoneNumber: phoneMeta.displayPhoneNumber,
          verifiedName: phoneMeta.verifiedName,
          qualityRating: phoneMeta.qualityRating,
          encryptedAccessToken: encryptToken(bizAccessToken),
          webhookSubscribed,
          connectedByUid: auth.caller.uid,
          connectedAt: now,
          updatedAt: now,
          lastError: null,
        });

        res.json({ ok: true, connection: toPublicStatus(businessId) });
      } catch (err) {
        res.status(409).json({
          ok: false,
          error: err instanceof Error ? err.message : 'Unable to save business WhatsApp connection.',
        });
      }
    }
  );

  // 3. Owner-only Bring-Your-Own Meta Business credentials (isolated per business, verified live)
  app.post(
    '/api/businesses/:businessId/whatsapp/connect-manual',
    async (req: Request, res: Response) => {
      const businessId = String(req.params.businessId || '');
      const auth = await verifyBusinessAccess(req, businessId, ['owner']);
      if (auth.error || !auth.caller) {
        res.status(auth.statusCode || 401).json({ ok: false, error: auth.error || 'Unauthorized.' });
        return;
      }

      const { wabaId, phoneNumberId, accessToken } = req.body || {};
      if (typeof wabaId !== 'string' || !/^\d{5,25}$/.test(wabaId.trim())) {
        res.status(400).json({ ok: false, error: 'A valid WhatsApp Business Account ID (digits) is required.' });
        return;
      }
      if (typeof phoneNumberId !== 'string' || !/^\d{5,25}$/.test(phoneNumberId.trim())) {
        res.status(400).json({ ok: false, error: 'A valid Phone Number ID (digits) is required.' });
        return;
      }
      if (typeof accessToken !== 'string' || accessToken.trim().length < 20) {
        res.status(400).json({ ok: false, error: 'A valid Meta System User access token is required.' });
        return;
      }

      const cleanWabaId = wabaId.trim();
      const cleanPhoneId = phoneNumberId.trim();
      const cleanToken = accessToken.trim();

      // Verify credentials LIVE against Meta Graph API before storing
      const phoneMeta = await fetchMetaPhoneMetadata(cleanPhoneId, cleanToken);
      if (!phoneMeta.ok) {
        res.status(400).json({
          ok: false,
          error: phoneMeta.error || 'Meta rejected these WhatsApp Business credentials.',
        });
        return;
      }

      // Attempt webhook subscription for this business's WABA
      let webhookSubscribed = false;
      try {
        const subRes = await fetch(
          `https://graph.facebook.com/v21.0/${encodeURIComponent(cleanWabaId)}/subscribed_apps`,
          {
            method: 'POST',
            headers: { Authorization: `Bearer ${cleanToken}` },
          }
        );
        webhookSubscribed = subRes.ok;
      } catch {
        webhookSubscribed = false;
      }

      try {
        const now = Date.now();
        saveTenantConnection({
          businessId,
          connectionMethod: 'byo_meta_credentials',
          wabaId: cleanWabaId,
          phoneNumberId: cleanPhoneId,
          displayPhoneNumber: phoneMeta.displayPhoneNumber,
          verifiedName: phoneMeta.verifiedName,
          qualityRating: phoneMeta.qualityRating,
          encryptedAccessToken: encryptToken(cleanToken),
          webhookSubscribed,
          connectedByUid: auth.caller.uid,
          connectedAt: now,
          updatedAt: now,
          lastError: null,
        });
        res.json({ ok: true, connection: toPublicStatus(businessId) });
      } catch (err) {
        res.status(409).json({
          ok: false,
          error: err instanceof Error ? err.message : 'Unable to save business WhatsApp credentials.',
        });
      }
    }
  );

  // 4. Owner-only disconnect (removes ONLY this business's encrypted credentials)
  app.delete(
    '/api/businesses/:businessId/whatsapp/connection',
    async (req: Request, res: Response) => {
      const businessId = String(req.params.businessId || '');
      const auth = await verifyBusinessAccess(req, businessId, ['owner']);
      if (auth.error) {
        res.status(auth.statusCode || 401).json({ ok: false, error: auth.error });
        return;
      }
      deleteTenantConnection(businessId);
      res.json({ ok: true, connection: toPublicStatus(businessId) });
    }
  );

  // 5. Business-isolated Cloud API Send (uses ONLY this business's own decrypted token & Phone Number ID)
  app.post(
    '/api/businesses/:businessId/whatsapp/send',
    async (req: Request, res: Response) => {
      const businessId = String(req.params.businessId || '');
      const auth = await verifyBusinessAccess(req, businessId, ['owner', 'staff']);
      if (auth.error) {
        res.status(auth.statusCode || 401).json({
          ok: false,
          status: 'failed',
          error: auth.error,
        });
        return;
      }

      const { to, message, templateName, templateLanguage, consentConfirmed } = req.body || {};
      if (!consentConfirmed) {
        res.status(400).json({
          ok: false,
          status: 'failed',
          error: 'Recipient consent confirmation is required before sending via WhatsApp Business Cloud API.',
        });
        return;
      }

      const cleanTo = typeof to === 'string' ? to.replace(/[^\d]/g, '') : '';
      if (!cleanTo || cleanTo.length < 9 || cleanTo.length > 15) {
        res.status(400).json({
          ok: false,
          status: 'failed',
          error: 'A valid recipient phone number in international format (e.g. +2547XXXXXXXX) is required.',
        });
        return;
      }

      const tenant = getTenantConnection(businessId);
      if (!tenant) {
        res.status(409).json({
          ok: false,
          status: 'not_connected',
          error:
            'This business has not connected its own WhatsApp Business Account yet. Connect it in Business Profile → Communication Settings.',
        });
        return;
      }

      let decryptedToken = '';
      try {
        decryptedToken = decryptToken(tenant.encryptedAccessToken);
      } catch {
        res.status(500).json({
          ok: false,
          status: 'failed',
          error: 'Unable to decrypt this business’s WhatsApp token. Please reconnect your WhatsApp Business Account.',
        });
        return;
      }

      const bodyPayload: Record<string, unknown> = templateName
        ? {
            messaging_product: 'whatsapp',
            to: cleanTo,
            type: 'template',
            template: {
              name: String(templateName),
              language: { code: typeof templateLanguage === 'string' ? templateLanguage : 'en_US' },
            },
          }
        : {
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to: cleanTo,
            type: 'text',
            text: {
              preview_url: true,
              body: typeof message === 'string' ? message.slice(0, 4096) : '',
            },
          };

      if (!templateName && (!message || typeof message !== 'string' || !message.trim())) {
        res.status(400).json({
          ok: false,
          status: 'failed',
          error: 'Message text or approved template name is required.',
        });
        return;
      }

      try {
        const graphRes = await fetch(
          `https://graph.facebook.com/v21.0/${encodeURIComponent(tenant.phoneNumberId)}/messages`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${decryptedToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(bodyPayload),
          }
        );

        const data = (await graphRes.json().catch(() => ({}))) as {
          messages?: Array<{ id?: string }>;
          error?: { message?: string; code?: number };
        };

        if (!graphRes.ok) {
          res.status(graphRes.status >= 400 && graphRes.status < 600 ? graphRes.status : 502).json({
            ok: false,
            status: 'failed',
            provider: 'Meta WhatsApp Cloud API',
            providerCode: data.error?.code || graphRes.status,
            error: data.error?.message || `Meta Graph API returned HTTP ${graphRes.status}.`,
          });
          return;
        }

        const msgId = data.messages?.[0]?.id || null;
        if (msgId) {
          recordTenantWebhookStatus({
            businessId,
            phoneNumberId: tenant.phoneNumberId,
            messageId: msgId,
            recipientId: cleanTo,
            status: 'accepted_by_provider',
            timestamp: Date.now(),
          });
        }

        res.json({
          ok: true,
          status: 'accepted_by_provider',
          provider: 'Meta WhatsApp Cloud API',
          senderPhoneNumber: tenant.displayPhoneNumber || tenant.phoneNumberId,
          providerMessageId: msgId,
          acceptedAt: Date.now(),
        });
      } catch (err) {
        res.status(502).json({
          ok: false,
          status: 'failed',
          provider: 'Meta WhatsApp Cloud API',
          error: err instanceof Error ? err.message : 'Network error reaching Meta Graph API.',
        });
      }
    }
  );

  // 6. Business-isolated delivery status lookup
  app.get(
    '/api/businesses/:businessId/whatsapp/status/:messageId',
    async (req: Request, res: Response) => {
      const businessId = String(req.params.businessId || '');
      const auth = await verifyBusinessAccess(req, businessId, ['owner', 'staff']);
      if (auth.error) {
        res.status(auth.statusCode || 401).json({ ok: false, error: auth.error });
        return;
      }
      const evt = getTenantWebhookStatus(businessId, String(req.params.messageId));
      if (!evt) {
        res.status(404).json({ ok: false, error: 'No webhook status found for this business and message ID.' });
        return;
      }
      res.json({ ok: true, event: evt });
    }
  );

  // 7. Business-isolated webhook events log (incoming messages & status updates)
  app.get(
    '/api/businesses/:businessId/whatsapp/events',
    async (req: Request, res: Response) => {
      const businessId = String(req.params.businessId || '');
      const auth = await verifyBusinessAccess(req, businessId, ['owner', 'staff']);
      if (auth.error) {
        res.status(auth.statusCode || 401).json({ ok: false, error: auth.error });
        return;
      }
      const rawType = typeof req.query.type === 'string' ? req.query.type : '';
      const type = rawType === 'message' || rawType === 'status' ? rawType : undefined;
      const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
      const events = listTenantWebhookEvents(businessId, { type, limit });
      res.json({ ok: true, businessId, events });
    }
  );

  // --- Shared Platform Meta Webhook: /webhooks/whatsapp (plus /api/whatsapp/webhook alias) ---
  registerWhatsAppWebhookRoutes(app, () => {
    const meta = getMetaPlatformConfig();
    return {
      appSecret: meta.appSecret,
      webhookVerifyToken: meta.webhookVerifyToken,
    };
  });

  // --- Mount Vite middleware in dev or static dist in production ---
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`DeliverPin server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start DeliverPin server:', err);
  process.exit(1);
});
