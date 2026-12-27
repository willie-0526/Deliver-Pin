/**
 * Real road-network routing via OSRM and geocoding via OpenStreetMap Nominatim.
 * Never fabricates straight-line routes or travel-time estimates on failure.
 */

import { resolveApiUrl } from './apiConfig';
import type { ComputedRouteResult, RouteStop } from './types';
import { isValidCoordinates } from './validation';

export interface GeocodingResult {
  placeId: string;
  displayName: string;
  shortName: string;
  latitude: number;
  longitude: number;
  placeType?: string;
  country?: string;
  adminRegion?: string;
  bounds?: [[number, number], [number, number]]; // [[south, west], [north, east]]
}

function buildFallbackBounds(lat: number, lng: number, placeType?: string): [[number, number], [number, number]] {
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

export async function searchPlaces(query: string, signal?: AbortSignal): Promise<{
  results: GeocodingResult[];
  error: string | null;
  provider?: string;
}> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return { results: [], error: null };
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      results: [],
      error: 'Place search requires an internet connection. Enter coordinates manually or drag the map pin.',
    };
  }

  const errors: string[] = [];
  const proxyResolution = resolveApiUrl(`/api/geocode/search?q=${encodeURIComponent(trimmed)}`);

  // 1. Same-origin or configured HTTPS backend proxy (sets compliant User-Agent, caches, and avoids CORS/403 issues)
  if (proxyResolution.url) {
    try {
      const proxyRes = await fetch(proxyResolution.url, {
        signal,
        headers: { Accept: 'application/json' },
      });
      if (proxyRes.ok) {
        const data = (await proxyRes.json()) as {
          ok?: boolean;
          provider?: string;
          results?: GeocodingResult[];
          error?: string;
        };
        if (data.ok && Array.isArray(data.results)) {
          return {
            results: data.results.filter((item) => isValidCoordinates(item.latitude, item.longitude)),
            error: data.results.length === 0 ? 'No matching places found. Try a broader name or enter coordinates manually.' : null,
            provider: data.provider,
          };
        }
        if (data.error) errors.push(data.error);
      } else {
        const errBody = (await proxyRes.json().catch(() => ({}))) as { error?: string };
        errors.push(errBody.error || `Search proxy HTTP ${proxyRes.status}`);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { results: [], error: null };
      }
      errors.push(err instanceof Error ? `Proxy unreachable (${err.message})` : 'Proxy unreachable');
    }
  }

  // 2. Direct Photon fallback (useful for standalone Android APK or when proxy is unavailable)
  try {
    const photonUrl = `https://photon.komoot.io/api/?limit=8&q=${encodeURIComponent(trimmed)}`;
    const photonRes = await fetch(photonUrl, {
      signal,
      headers: { Accept: 'application/json' },
    });
    if (photonRes.ok) {
      const data = (await photonRes.json()) as {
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
      const results: GeocodingResult[] = (data.features || [])
        .map((f, idx) => {
          const [lng, lat] = f.geometry.coordinates;
          const p = f.properties || {};
          const shortName = p.name || p.street || p.district || p.city || trimmed;
          const placeType = p.type || p.osm_value || 'place';
          const adminRegion = p.state || p.county || p.city || '';
          const country = p.country || '';
          const parts = [p.name, p.street, p.district, p.city, p.county, p.state, p.country].filter(Boolean);
          let bounds: [[number, number], [number, number]] | undefined;
          if (Array.isArray(p.extent) && p.extent.length === 4) {
            const [west, north, east, south] = p.extent;
            if (isValidCoordinates(south, west) && isValidCoordinates(north, east) && north > south && east > west) {
              bounds = [[south, west], [north, east]];
            }
          }
          if (!bounds && isValidCoordinates(lat, lng)) {
            bounds = buildFallbackBounds(lat, lng, placeType);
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
        .filter((item) => isValidCoordinates(item.latitude, item.longitude));
      if (results.length > 0) {
        return { results, error: null, provider: 'photon' };
      }
    } else {
      errors.push(`Photon HTTP ${photonRes.status}`);
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { results: [], error: null };
    }
    errors.push(err instanceof Error ? `Photon: ${err.message}` : 'Photon unreachable');
  }

  // 3. Direct Open-Meteo geocoding fallback (keyless, CORS-enabled worldwide settlements)
  try {
    const omUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(trimmed)}&count=8&language=en&format=json`;
    const omRes = await fetch(omUrl, { signal, headers: { Accept: 'application/json' } });
    if (omRes.ok) {
      const data = (await omRes.json()) as {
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
      const results: GeocodingResult[] = (data.results || [])
        .filter((item) => isValidCoordinates(item.latitude, item.longitude))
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
            bounds: buildFallbackBounds(item.latitude, item.longitude, placeType),
          };
        });
      if (results.length > 0) {
        return { results, error: null, provider: 'open-meteo' };
      }
    } else {
      errors.push(`Open-Meteo HTTP ${omRes.status}`);
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { results: [], error: null };
    }
    errors.push(err instanceof Error ? `Open-Meteo: ${err.message}` : 'Open-Meteo unreachable');
  }

  return {
    results: [],
    error:
      errors.length > 0
        ? `Place search failed: ${errors[0]}. You can enter latitude and longitude coordinates manually below.`
        : 'Unable to reach place search service. Check connectivity or enter coordinates manually below.',
  };
}

export interface RouteCalculationOutcome {
  route: ComputedRouteResult | null;
  error: string | null;
  errorKind:
    | 'offline'
    | 'missing_depot'
    | 'no_stops'
    | 'invalid_coords'
    | 'unreachable'
    | 'timeout'
    | 'service_error'
    | null;
}

/**
 * Computes a real road-network multi-stop route starting from the saved Business Depot.
 * Preserves the exact visit sequence supplied in `stops`.
 * Never falls back to straight-line distance.
 */
export async function computeRoadRoute(
  depot: { latitude: number; longitude: number } | null,
  stops: RouteStop[],
  timeoutMs = 15000
): Promise<RouteCalculationOutcome> {
  if (!depot || !isValidCoordinates(depot.latitude, depot.longitude)) {
    return {
      route: null,
      error: 'Set your Business Depot Location first. Routes start from the saved depot, not your current phone location.',
      errorKind: 'missing_depot',
    };
  }
  if (stops.length === 0) {
    return {
      route: null,
      error: 'Select at least one customer stop with verified GPS coordinates.',
      errorKind: 'no_stops',
    };
  }
  for (const s of stops) {
    if (!isValidCoordinates(s.latitude, s.longitude)) {
      return {
        route: null,
        error: `Stop "${s.customerName}" has invalid coordinates.`,
        errorKind: 'invalid_coords',
      };
    }
  }
  if (!navigator.onLine) {
    return {
      route: null,
      error:
        'Offline road-network routing is unavailable in this web app because downloadable routing graphs require native device storage/engines. Reconnect to calculate real road routes.',
      errorKind: 'offline',
    };
  }

  const waypoints = [depot, ...stops];
  // OSRM expects lng,lat separated by semicolons
  const coordString = waypoints.map((w) => `${w.longitude.toFixed(6)},${w.latitude.toFixed(6)}`).join(';');
  const url = `https://router.project-osrm.org/route/v1/driving/${coordString}?overview=full&geometries=geojson&steps=false`;

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      return {
        route: null,
        error: `Road routing engine returned HTTP ${res.status}. Please retry shortly.`,
        errorKind: 'service_error',
      };
    }
    const json = (await res.json()) as {
      code: string;
      message?: string;
      routes?: Array<{
        distance: number;
        duration: number;
        geometry: { type: 'LineString'; coordinates: [number, number][] };
        legs: Array<{ distance: number; duration: number }>;
      }>;
    };

    if (json.code !== 'Ok' || !json.routes || json.routes.length === 0) {
      return {
        route: null,
        error: json.message || 'No drivable road route could be found between the depot and selected stops.',
        errorKind: 'unreachable',
      };
    }

    const best = json.routes[0];
    const geometry: [number, number][] = best.geometry.coordinates.map(([lng, lat]) => [lat, lng]);

    return {
      route: {
        geometry,
        distanceMeters: best.distance,
        durationSeconds: best.duration,
        legs: best.legs.map((l) => ({ distanceMeters: l.distance, durationSeconds: l.duration })),
        provider: 'OSRM (OpenStreetMap road network)',
        computedAt: Date.now(),
      },
      error: null,
      errorKind: null,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return {
        route: null,
        error: 'Road route calculation timed out. Check your connection and retry.',
        errorKind: 'timeout',
      };
    }
    return {
      route: null,
      error: 'Unable to reach the OSRM road-network routing server. Straight-line estimates are intentionally disabled.',
      errorKind: 'service_error',
    };
  } finally {
    window.clearTimeout(timer);
  }
}

export function formatDistanceKm(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '—';
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem === 0 ? `${hrs} hr` : `${hrs} hr ${rem} min`;
}
