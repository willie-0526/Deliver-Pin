/**
 * Shared Production URL & API Base Resolver for DeliverPin
 *
 * Guarantees:
 * - Web / Cloud Run deployments leave VITE_API_BASE_URL empty and use relative `/api/...` paths.
 * - Standalone Android APK builds run on `https://appassets.androidplatform.net` and MUST prepend
 *   the configured HTTPS `VITE_API_BASE_URL` for backend API requests (never hitting appassets).
 * - Trailing slashes are always stripped so `${base}/api/...` and `${base}/invite/...` never double-slash.
 * - Never fabricates or falls back to an unverified placeholder domain or preview URL.
 */

export const ANDROID_ASSET_LOADER_HOST = 'appassets.androidplatform.net';

export function isStandaloneAndroidRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location?.hostname === ANDROID_ASSET_LOADER_HOST;
}

/**
 * Validates and normalizes an http(s) base URL, stripping trailing slashes and rejecting
 * non-http(s) schemes, embedded credentials, query strings, or hash fragments.
 */
export function normalizeBaseUrl(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return null;
  }
}

export interface ApiUrlResolution {
  url: string | null;
  mode: 'relative' | 'absolute' | 'unconfigured_android' | 'invalid_config';
  baseUrl: string | null;
  error?: string;
}

export interface ResolveApiUrlOptions {
  configuredApiBaseUrl?: string | null;
  isStandaloneAndroid?: boolean;
  currentOrigin?: string | null;
}

/**
 * Resolves a backend API path (e.g. `/api/health/integrations`) for the active runtime.
 * - On Web: returns a relative path when `VITE_API_BASE_URL` is empty or matches the current origin.
 * - On Standalone Android APK: requires a valid HTTPS `VITE_API_BASE_URL`; returns `url: null`
 *   with a clear error message if unset or invalid so callers never send broken requests to appassets.
 */
export function resolveApiUrl(
  apiPath: string,
  options?: ResolveApiUrlOptions
): ApiUrlResolution {
  const cleanPath = `/${apiPath.trim().replace(/^\/+/, '')}`;
  const isAndroid = options?.isStandaloneAndroid ?? isStandaloneAndroidRuntime();
  const rawConfigured =
    options?.configuredApiBaseUrl !== undefined
      ? options.configuredApiBaseUrl
      : ((import.meta.env?.VITE_API_BASE_URL as string | undefined) ?? '');
  const trimmedRaw = (rawConfigured || '').trim();
  const normalizedBase = normalizeBaseUrl(trimmedRaw);

  if (trimmedRaw && !normalizedBase) {
    return {
      url: null,
      mode: 'invalid_config',
      baseUrl: null,
      error: 'Invalid VITE_API_BASE_URL configuration. Expected a valid https:// origin without credentials.',
    };
  }

  if (isAndroid) {
    if (!normalizedBase) {
      return {
        url: null,
        mode: 'unconfigured_android',
        baseUrl: null,
        error:
          'Backend server URL (VITE_API_BASE_URL) is not configured for this standalone Android APK build.',
      };
    }
    if (!normalizedBase.startsWith('https://')) {
      return {
        url: null,
        mode: 'invalid_config',
        baseUrl: null,
        error:
          'Standalone Android APK builds require an https:// VITE_API_BASE_URL (cleartext HTTP is disabled).',
      };
    }
    return {
      url: `${normalizedBase}${cleanPath}`,
      mode: 'absolute',
      baseUrl: normalizedBase,
    };
  }

  // Web / Cloud Run runtime: preserve relative same-origin API requests
  if (!normalizedBase) {
    return {
      url: cleanPath,
      mode: 'relative',
      baseUrl: null,
    };
  }

  const currentOrigin =
    options?.currentOrigin !== undefined
      ? normalizeBaseUrl(options.currentOrigin)
      : typeof window !== 'undefined'
        ? normalizeBaseUrl(window.location?.origin)
        : null;

  if (currentOrigin && normalizedBase === currentOrigin) {
    return {
      url: cleanPath,
      mode: 'relative',
      baseUrl: null,
    };
  }

  return {
    url: `${normalizedBase}${cleanPath}`,
    mode: 'absolute',
    baseUrl: normalizedBase,
  };
}

export interface ResolvePublicAppUrlOptions {
  configuredPublicAppUrl?: string | null;
  isStandaloneAndroid?: boolean;
  currentOrigin?: string | null;
}

/**
 * Resolves the canonical public web origin for shareable `/invite/<TOKEN>` links.
 * - Uses `VITE_PUBLIC_APP_URL` when configured and valid (trailing slashes stripped).
 * - On Web, falls back to `window.location.origin` when unset.
 * - On Standalone Android APK with `VITE_PUBLIC_APP_URL` unset, returns `null`
 *   (never invents or falls back to an unverified placeholder domain).
 */
export function resolvePublicAppBaseUrl(
  options?: ResolvePublicAppUrlOptions
): string | null {
  const isAndroid = options?.isStandaloneAndroid ?? isStandaloneAndroidRuntime();
  const rawConfigured =
    options?.configuredPublicAppUrl !== undefined
      ? options.configuredPublicAppUrl
      : ((import.meta.env?.VITE_PUBLIC_APP_URL as string | undefined) ?? '');
  const normalizedConfigured = normalizeBaseUrl(rawConfigured);

  if (normalizedConfigured) {
    if (isAndroid && !normalizedConfigured.startsWith('https://')) {
      return null;
    }
    return normalizedConfigured;
  }

  if (!isAndroid) {
    const rawOrigin =
      options?.currentOrigin !== undefined
        ? options.currentOrigin
        : typeof window !== 'undefined'
          ? window.location?.origin
          : null;
    const normalizedOrigin = normalizeBaseUrl(rawOrigin);
    if (normalizedOrigin) {
      try {
        if (new URL(normalizedOrigin).hostname !== ANDROID_ASSET_LOADER_HOST) {
          return normalizedOrigin;
        }
      } catch {
        return null;
      }
    }
  }

  return null;
}

/**
 * Returns the configured HTTPS APK / Google Play download URL, or null when unset/empty.
 */
export function resolveAppDownloadUrl(rawOverride?: string | null): string | null {
  const raw =
    rawOverride !== undefined
      ? rawOverride
      : ((import.meta.env?.VITE_APP_DOWNLOAD_URL as string | undefined) ?? '');
  const normalized = (raw || '').trim();
  if (!normalized) return null;
  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}
