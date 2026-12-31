/**
 * Global Offline Map Tile Caching Manager (Cache API)
 *
 * Supports worldwide searchable regions (neighbourhoods, estates, villages,
 * towns, cities, counties, states, provinces, regions, and countries) and
 * manual latitude/longitude bounding boxes.
 *
 * Strictly distinguishes:
 *   1. Online place search (Photon / Nominatim / Open-Meteo via server proxy)
 *   2. Offline map display tiles (Cache API PNG raster tiles — verified real responses)
 *   3. Offline road-network routing graphs (NOT available in browser PWA; requires native engine)
 *
 * Integrity guarantees:
 *   - Failed downloads (0 verified tiles cached) NEVER create false entries in Downloaded Regions.
 *   - Duplicate/overlapping region detection prevents wasteful re-downloads.
 *   - Reconciling against Cache API guarantees the list and count reflect real on-device tiles.
 *   - Tracks actual stored byte size alongside estimated size.
 */

import type { OfflineRegionDetailLevel, OfflineRegionInfo } from './types';

const TILE_CACHE_NAME = 'deliverpin-map-tiles-v1';
const META_STORAGE_KEY = 'deliverpin_offline_regions_meta';
const CUSTOM_REGIONS_KEY = 'deliverpin_custom_offline_regions_v2';
const AVG_TILE_BYTES = 22 * 1024; // ~22 KB average PNG raster tile

export const DETAIL_LEVEL_ZOOM_MAP: Record<
  OfflineRegionDetailLevel,
  { label: string; description: string; zoomLevels: number[]; maxTiles: number }
> = {
  basic: {
    label: 'Basic',
    description: 'Overview roads & districts (z10–11)',
    zoomLevels: [10, 11],
    maxTiles: 90,
  },
  standard: {
    label: 'Standard',
    description: 'Streets & neighbourhoods (z10–12)',
    zoomLevels: [10, 11, 12],
    maxTiles: 160,
  },
  detailed: {
    label: 'Detailed',
    description: 'Fine streets & landmarks (z11–13)',
    zoomLevels: [11, 12, 13],
    maxTiles: 220,
  },
};

export const PRESET_MAP_REGIONS: Omit<OfflineRegionInfo, 'cachedTileCount' | 'downloadedAt'>[] = [
  {
    id: 'nairobi_metro',
    name: 'Nairobi Metro',
    description: 'CBD, Kilimani, Westlands, Industrial Area, Kasarani, Embakasi & Karen.',
    country: 'Kenya',
    adminRegion: 'Nairobi County',
    placeType: 'metro',
    detailLevel: 'standard',
    bounds: [[-1.44, 36.65], [-1.15, 37.05]],
    zoomLevels: [10, 11, 12],
    totalEstimatedTiles: 0,
    hasRoadGraph: false,
  },
  {
    id: 'mombasa_coast',
    name: 'Mombasa & Coast',
    description: 'Mombasa Island, Nyali, Likoni, Bamburi & Changamwe.',
    country: 'Kenya',
    adminRegion: 'Mombasa County',
    placeType: 'metro',
    detailLevel: 'standard',
    bounds: [[-4.14, 39.56], [-3.95, 39.77]],
    zoomLevels: [10, 11, 12],
    totalEstimatedTiles: 0,
    hasRoadGraph: false,
  },
  {
    id: 'kisumu_western',
    name: 'Kisumu City',
    description: 'Kisumu CBD, Milimani, Kondele, Mamboleo & lakeside corridor.',
    country: 'Kenya',
    adminRegion: 'Kisumu County',
    placeType: 'city',
    detailLevel: 'standard',
    bounds: [[-0.18, 34.68], [-0.02, 34.84]],
    zoomLevels: [10, 11, 12],
    totalEstimatedTiles: 0,
    hasRoadGraph: false,
  },
  {
    id: 'nakuru_rift',
    name: 'Nakuru Town',
    description: 'Nakuru CBD, Milimani, Section 58, Pipeline & Lanet.',
    country: 'Kenya',
    adminRegion: 'Nakuru County',
    placeType: 'town',
    detailLevel: 'standard',
    bounds: [[-0.36, 36.0], [-0.22, 36.16]],
    zoomLevels: [10, 11, 12],
    totalEstimatedTiles: 0,
    hasRoadGraph: false,
  },
];

interface RegionMetaEntry {
  cachedTileCount: number;
  actualSizeBytes?: number;
  downloadedAt: number | null;
}

function lon2tile(lon: number, zoom: number): number {
  return Math.floor(((lon + 180) / 360) * Math.pow(2, zoom));
}

function lat2tile(lat: number, zoom: number): number {
  const clamped = Math.max(-85, Math.min(85, lat));
  return Math.floor(
    ((1 - Math.log(Math.tan((clamped * Math.PI) / 180) + 1 / Math.cos((clamped * Math.PI) / 180)) / Math.PI) / 2) *
      Math.pow(2, zoom)
  );
}

export function validateManualCoordinates(
  latRaw: string,
  lngRaw: string
): { valid: true; lat: number; lng: number } | { valid: false; error: string } {
  const latStr = latRaw.trim();
  const lngStr = lngRaw.trim();
  if (!latStr || !lngStr) {
    return { valid: false, error: 'Enter both latitude and longitude.' };
  }
  const lat = Number(latStr);
  const lng = Number(lngStr);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    return { valid: false, error: 'Latitude must be a number between -90 and 90.' };
  }
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
    return { valid: false, error: 'Longitude must be a number between -180 and 180.' };
  }
  return { valid: true, lat, lng };
}

export function boundsAroundPointKm(
  lat: number,
  lng: number,
  radiusKm = 8
): [[number, number], [number, number]] {
  const clampedRadius = Math.max(1, Math.min(80, radiusKm));
  const latDelta = clampedRadius / 111.32;
  const lngDelta = clampedRadius / (111.32 * Math.max(0.15, Math.cos((lat * Math.PI) / 180)));
  return [
    [Math.max(-85, lat - latDelta), Math.max(-180, lng - lngDelta)],
    [Math.min(85, lat + latDelta), Math.min(180, lng + lngDelta)],
  ];
}

export function estimateBoundsAreaKm2(bounds: [[number, number], [number, number]]): number {
  const [[south, west], [north, east]] = bounds;
  const latDiffKm = Math.abs(north - south) * 111.32;
  const midLatRad = (((south + north) / 2) * Math.PI) / 180;
  const lngDiffKm = Math.abs(east - west) * 111.32 * Math.max(0.1, Math.cos(midLatRad));
  return Math.max(0.1, Math.round(latDiffKm * lngDiffKm * 10) / 10);
}

export function scaleBoundsAroundCenter(
  bounds: [[number, number], [number, number]],
  scaleFactor: number
): [[number, number], [number, number]] {
  const [[south, west], [north, east]] = bounds;
  const centerLat = (south + north) / 2;
  const centerLng = (west + east) / 2;
  const halfLat = Math.max(0.008, Math.min(6, ((north - south) / 2) * scaleFactor));
  const halfLng = Math.max(0.008, Math.min(6, ((east - west) / 2) * scaleFactor));
  return [
    [Math.max(-85, centerLat - halfLat), Math.max(-180, centerLng - halfLng)],
    [Math.min(85, centerLat + halfLat), Math.min(180, centerLng + halfLng)],
  ];
}

export function enumerateRegionTileUrls(
  bounds: [[number, number], [number, number]],
  zoomLevels: number[],
  maxTiles = 160
): string[] {
  const [[south, west], [north, east]] = bounds;
  const urls: string[] = [];
  for (const z of zoomLevels) {
    const xMin = lon2tile(west, z);
    const xMax = lon2tile(east, z);
    const yMin = lat2tile(north, z);
    const yMax = lat2tile(south, z);
    for (let x = xMin; x <= xMax; x++) {
      for (let y = yMin; y <= yMax; y++) {
        urls.push(`https://tile.openstreetmap.org/${z}/${x}/${y}.png`);
        if (urls.length >= maxTiles) return urls;
      }
    }
  }
  return urls;
}

export function estimateRegionDownload(
  bounds: [[number, number], [number, number]],
  detailLevel: OfflineRegionDetailLevel
): { tileCount: number; estimatedSizeBytes: number; approxAreaKm2: number; zoomLevels: number[]; capped: boolean } {
  const cfg = DETAIL_LEVEL_ZOOM_MAP[detailLevel];
  const rawCount = enumerateRegionTileUrls(bounds, cfg.zoomLevels, cfg.maxTiles + 1).length;
  const capped = rawCount > cfg.maxTiles;
  const tileCount = Math.min(rawCount, cfg.maxTiles);
  return {
    tileCount,
    estimatedSizeBytes: tileCount * AVG_TILE_BYTES,
    approxAreaKm2: estimateBoundsAreaKm2(bounds),
    zoomLevels: cfg.zoomLevels,
    capped,
  };
}

function loadRegionMeta(): Record<string, RegionMetaEntry> {
  try {
    const raw = localStorage.getItem(META_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveRegionMeta(meta: Record<string, RegionMetaEntry>): void {
  try {
    localStorage.setItem(META_STORAGE_KEY, JSON.stringify(meta));
  } catch {
    // Ignore storage error
  }
}

function loadCustomRegions(): Omit<OfflineRegionInfo, 'cachedTileCount' | 'downloadedAt'>[] {
  try {
    const raw = localStorage.getItem(CUSTOM_REGIONS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveCustomRegions(regions: Omit<OfflineRegionInfo, 'cachedTileCount' | 'downloadedAt'>[]): void {
  try {
    localStorage.setItem(CUSTOM_REGIONS_KEY, JSON.stringify(regions));
  } catch {
    // Ignore storage error
  }
}

export function buildRegionId(
  name: string,
  detailLevel: OfflineRegionDetailLevel,
  bounds: [[number, number], [number, number]]
): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 28) || 'area';
  return `global_${slug}_${detailLevel}_${bounds[0][0].toFixed(2)}_${bounds[0][1].toFixed(2)}`;
}

/**
 * Computes intersection-over-union (IoU) for two lat/lng bounding boxes.
 * Used to detect duplicate/overlapping offline downloads before fetching tiles again.
 */
export function boundsIoU(
  a: [[number, number], [number, number]],
  b: [[number, number], [number, number]]
): number {
  const s = Math.max(a[0][0], b[0][0]);
  const w = Math.max(a[0][1], b[0][1]);
  const n = Math.min(a[1][0], b[1][0]);
  const e = Math.min(a[1][1], b[1][1]);
  if (n <= s || e <= w) return 0;
  const inter = (n - s) * (e - w);
  const areaA = Math.max(1e-9, (a[1][0] - a[0][0]) * (a[1][1] - a[0][1]));
  const areaB = Math.max(1e-9, (b[1][0] - b[0][0]) * (b[1][1] - b[0][1]));
  return inter / (areaA + areaB - inter);
}

export function findDuplicateOfflineRegion(
  bounds: [[number, number], [number, number]],
  detailLevel: OfflineRegionDetailLevel,
  existingRegions?: OfflineRegionInfo[]
): OfflineRegionInfo | null {
  const list = (existingRegions || getOfflineRegions()).filter((r) => r.cachedTileCount > 0);
  for (const r of list) {
    if ((r.detailLevel || 'standard') === detailLevel && boundsIoU(r.bounds, bounds) >= 0.72) {
      return r;
    }
  }
  return null;
}

export function getOfflineRegions(): OfflineRegionInfo[] {
  const meta = loadRegionMeta();
  const custom = loadCustomRegions();
  const combined = [...custom, ...PRESET_MAP_REGIONS];

  return combined.map((region) => {
    const detail = region.detailLevel || 'standard';
    const maxTiles = DETAIL_LEVEL_ZOOM_MAP[detail].maxTiles;
    const total = enumerateRegionTileUrls(region.bounds, region.zoomLevels, maxTiles).length;
    const saved = meta[region.id];
    const cachedTileCount = saved?.cachedTileCount || 0;
    return {
      ...region,
      approxAreaKm2: region.approxAreaKm2 ?? estimateBoundsAreaKm2(region.bounds),
      estimatedSizeBytes:
        cachedTileCount > 0 && typeof saved?.actualSizeBytes === 'number' && saved.actualSizeBytes > 0
          ? saved.actualSizeBytes
          : region.estimatedSizeBytes ?? total * AVG_TILE_BYTES,
      totalEstimatedTiles: total,
      cachedTileCount,
      downloadedAt: cachedTileCount > 0 ? saved?.downloadedAt || null : null,
    };
  });
}

/**
 * Reconciles metadata strictly against the real Cache API store.
 * Removes phantom 0-tile entries from failed downloads so "Downloaded Regions"
 * always reflects actual map tiles stored on the device.
 */
export async function reconcileOfflineRegionsWithCache(): Promise<{
  regions: OfflineRegionInfo[];
  totalStoredBytes: number;
  removedPhantomCount: number;
}> {
  if (typeof caches === 'undefined') {
    return { regions: getOfflineRegions(), totalStoredBytes: 0, removedPhantomCount: 0 };
  }

  let cache: Cache;
  try {
    cache = await caches.open(TILE_CACHE_NAME);
  } catch {
    return { regions: getOfflineRegions(), totalStoredBytes: 0, removedPhantomCount: 0 };
  }

  const meta = loadRegionMeta();
  const custom = loadCustomRegions();
  const combined = [...custom, ...PRESET_MAP_REGIONS];
  const nextMeta: Record<string, RegionMetaEntry> = {};
  const validCustom: Omit<OfflineRegionInfo, 'cachedTileCount' | 'downloadedAt'>[] = [];
  let removedPhantomCount = 0;
  let totalStoredBytes = 0;

  for (const region of combined) {
    const detail = region.detailLevel || 'standard';
    const maxTiles = DETAIL_LEVEL_ZOOM_MAP[detail].maxTiles;
    const urls = enumerateRegionTileUrls(region.bounds, region.zoomLevels, maxTiles);
    let verifiedCount = 0;
    let verifiedBytes = 0;

    for (const url of urls) {
      try {
        const match = await cache.match(url);
        if (match) {
          verifiedCount++;
          const cl = Number(match.headers.get('content-length') || 0);
          if (cl > 0) {
            verifiedBytes += cl;
          } else {
            const blob = await match.clone().blob();
            verifiedBytes += blob.size;
          }
        }
      } catch {
        // Ignore single entry read error
      }
    }

    if (verifiedCount > 0) {
      nextMeta[region.id] = {
        cachedTileCount: verifiedCount,
        actualSizeBytes: verifiedBytes || verifiedCount * AVG_TILE_BYTES,
        downloadedAt: meta[region.id]?.downloadedAt || Date.now(),
      };
      if (region.isCustom) validCustom.push(region);
    } else if (region.isCustom) {
      removedPhantomCount++;
    }
  }

  try {
    const allKeys = await cache.keys();
    for (const req of allKeys) {
      try {
        const res = await cache.match(req);
        if (!res) continue;
        const cl = Number(res.headers.get('content-length') || 0);
        if (cl > 0) {
          totalStoredBytes += cl;
        } else {
          const blob = await res.clone().blob();
          totalStoredBytes += blob.size;
        }
      } catch {
        // Ignore individual entry
      }
    }
  } catch {
    totalStoredBytes = Object.values(nextMeta).reduce((sum, e) => sum + (e.actualSizeBytes || 0), 0);
  }

  saveRegionMeta(nextMeta);
  if (validCustom.length !== custom.length) {
    saveCustomRegions(validCustom);
  }

  return { regions: getOfflineRegions(), totalStoredBytes, removedPhantomCount };
}

export async function downloadCustomGlobalRegion(
  input: {
    id?: string;
    name: string;
    description: string;
    placeType?: string;
    country?: string;
    adminRegion?: string;
    bounds: [[number, number], [number, number]];
    detailLevel: OfflineRegionDetailLevel;
  },
  onProgress: (completed: number, total: number, cachedSoFar: number) => void,
  signal?: AbortSignal
): Promise<{
  region: OfflineRegionInfo | null;
  cachedCount: number;
  failedCount: number;
  total: number;
  actualSizeBytes: number;
  cancelled: boolean;
  error: string | null;
}> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      region: null,
      cachedCount: 0,
      failedCount: 0,
      total: 0,
      actualSizeBytes: 0,
      cancelled: false,
      error: 'Internet connection required to download map display tiles.',
    };
  }
  if (typeof caches === 'undefined') {
    return {
      region: null,
      cachedCount: 0,
      failedCount: 0,
      total: 0,
      actualSizeBytes: 0,
      cancelled: false,
      error: 'Offline map downloads are not supported in this browser or app view.',
    };
  }

  const estimate = estimateRegionDownload(input.bounds, input.detailLevel);
  const regionId = input.id || buildRegionId(input.name, input.detailLevel, input.bounds);
  const urls = enumerateRegionTileUrls(
    input.bounds,
    estimate.zoomLevels,
    DETAIL_LEVEL_ZOOM_MAP[input.detailLevel].maxTiles
  );

  const cache = await caches.open(TILE_CACHE_NAME);
  let completed = 0;
  let cachedCount = 0;
  let failedCount = 0;
  let actualSizeBytes = 0;
  let lastHttpStatus: number | null = null;
  let cancelled = false;

  // Throttle gently (4 concurrent requests) to respect OpenStreetMap tile usage policy
  const batchSize = 4;
  for (let i = 0; i < urls.length; i += batchSize) {
    if (signal?.aborted) {
      cancelled = true;
      break;
    }
    const batch = urls.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (url) => {
        try {
          const existing = await cache.match(url);
          if (existing) {
            cachedCount++;
            const cl = Number(existing.headers.get('content-length') || 0);
            if (cl > 0) {
              actualSizeBytes += cl;
            } else {
              const blob = await existing.clone().blob();
              actualSizeBytes += blob.size;
            }
          } else {
            if (signal?.aborted) return;
            const res = await fetch(url, { mode: 'cors', signal });
            if (res.ok) {
              const contentType = (res.headers.get('content-type') || '').toLowerCase();
              if (!contentType.startsWith('image/')) {
                failedCount++;
                return;
              }
              const blob = await res.clone().blob();
              if (blob.size < 100) {
                failedCount++;
                return;
              }
              await cache.put(url, res);
              cachedCount++;
              actualSizeBytes += blob.size;
            } else {
              failedCount++;
              lastHttpStatus = res.status;
            }
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            cancelled = true;
            return;
          }
          failedCount++;
        } finally {
          completed++;
          onProgress(completed, urls.length, cachedCount);
        }
      })
    );
  }

  // ONLY persist metadata if at least 1 real map tile was verified in Cache API!
  if (cachedCount > 0) {
    const isPreset = PRESET_MAP_REGIONS.some((p) => p.id === regionId);
    if (!isPreset) {
      const existingCustom = loadCustomRegions().filter((r) => r.id !== regionId);
      existingCustom.unshift({
        id: regionId,
        name: input.name,
        description: input.description,
        placeType: input.placeType,
        country: input.country,
        adminRegion: input.adminRegion,
        isCustom: true,
        detailLevel: input.detailLevel,
        approxAreaKm2: estimate.approxAreaKm2,
        estimatedSizeBytes: actualSizeBytes,
        bounds: input.bounds,
        zoomLevels: estimate.zoomLevels,
        totalEstimatedTiles: estimate.tileCount,
        hasRoadGraph: false,
      });
      saveCustomRegions(existingCustom);
    }

    const meta = loadRegionMeta();
    meta[regionId] = {
      cachedTileCount: cachedCount,
      actualSizeBytes,
      downloadedAt: Date.now(),
    };
    saveRegionMeta(meta);
  }

  const saved = getOfflineRegions().find((r) => r.id === regionId) || null;
  let error: string | null = null;
  if (cachedCount === 0 && !cancelled) {
    error = lastHttpStatus
      ? `No map tiles could be downloaded (tile server returned HTTP ${lastHttpStatus}). No false entry was saved.`
      : 'No map tiles could be downloaded due to network or tile-server restrictions. No false entry was saved.';
  } else if (cancelled && cachedCount > 0) {
    error = `Download paused with ${cachedCount}/${urls.length} tiles saved. Tap Download Again anytime to finish.`;
  } else if (failedCount > 0 && cachedCount < urls.length) {
    error = `Downloaded ${cachedCount}/${urls.length} tiles (${failedCount} failed). Tap Download Again later to get the missing tiles.`;
  }

  return {
    region: saved,
    cachedCount,
    failedCount,
    total: urls.length,
    actualSizeBytes,
    cancelled,
    error,
  };
}

export async function downloadOfflineRegionTiles(
  regionId: string,
  onProgress: (completed: number, total: number, cachedSoFar: number) => void,
  signal?: AbortSignal
): Promise<{ cachedCount: number; failedCount: number; total: number; actualSizeBytes: number; cancelled: boolean; error: string | null }> {
  const region = getOfflineRegions().find((r) => r.id === regionId);
  if (!region) {
    return { cachedCount: 0, failedCount: 0, total: 0, actualSizeBytes: 0, cancelled: false, error: 'Region not found.' };
  }
  const res = await downloadCustomGlobalRegion(
    {
      id: region.id,
      name: region.name,
      description: region.description,
      placeType: region.placeType,
      country: region.country,
      adminRegion: region.adminRegion,
      bounds: region.bounds,
      detailLevel: region.detailLevel || 'standard',
    },
    onProgress,
    signal
  );
  return {
    cachedCount: res.cachedCount,
    failedCount: res.failedCount,
    total: res.total,
    actualSizeBytes: res.actualSizeBytes,
    cancelled: res.cancelled,
    error: res.error,
  };
}

export async function deleteOfflineRegion(regionId: string): Promise<{ freedBytes: number }> {
  const region = getOfflineRegions().find((r) => r.id === regionId);
  let freedBytes = 0;

  if (region && typeof caches !== 'undefined') {
    const cache = await caches.open(TILE_CACHE_NAME);
    const maxTiles = DETAIL_LEVEL_ZOOM_MAP[region.detailLevel || 'standard'].maxTiles;
    const urls = enumerateRegionTileUrls(region.bounds, region.zoomLevels, maxTiles);

    // Keep tiles still referenced by another downloaded region
    const otherTileUrls = new Set<string>();
    for (const other of getOfflineRegions()) {
      if (other.id === regionId || other.cachedTileCount <= 0) continue;
      const otherMax = DETAIL_LEVEL_ZOOM_MAP[other.detailLevel || 'standard'].maxTiles;
      for (const u of enumerateRegionTileUrls(other.bounds, other.zoomLevels, otherMax)) {
        otherTileUrls.add(u);
      }
    }

    for (const u of urls) {
      if (otherTileUrls.has(u)) continue;
      try {
        const existing = await cache.match(u);
        if (existing) {
          const cl = Number(existing.headers.get('content-length') || 0);
          freedBytes += cl > 0 ? cl : (await existing.clone().blob()).size;
          await cache.delete(u);
        }
      } catch {
        // Ignore single delete error
      }
    }
  }

  const meta = loadRegionMeta();
  delete meta[regionId];
  saveRegionMeta(meta);
  const custom = loadCustomRegions().filter((r) => r.id !== regionId);
  saveCustomRegions(custom);

  return { freedBytes };
}

export async function clearOfflineTileCache(): Promise<void> {
  if (typeof caches !== 'undefined') {
    await caches.delete(TILE_CACHE_NAME);
  }
  saveRegionMeta({});
  saveCustomRegions([]);
  // Never touches customer records, sales, orders, or deliveries!
}

/**
 * Checks whether a latitude/longitude falls inside ANY locally downloaded offline region (global or preset).
 */
export function findDownloadedRegionForLocation(lat: number, lng: number): OfflineRegionInfo | null {
  const downloaded = getOfflineRegions().filter((r) => r.cachedTileCount > 0);
  for (const r of downloaded) {
    const [[south, west], [north, east]] = r.bounds;
    if (lat >= south && lat <= north && lng >= west && lng <= east) {
      return r;
    }
  }
  return null;
}
