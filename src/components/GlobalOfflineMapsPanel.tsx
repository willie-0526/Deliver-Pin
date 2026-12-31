import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Globe,
  Loader2,
  MapPin,
  Maximize2,
  Minimize2,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { ModalSheet } from './ModalSheet';
import { formatBytes } from '../core/imageCompression';
import {
  boundsAroundPointKm,
  clearOfflineTileCache,
  deleteOfflineRegion,
  DETAIL_LEVEL_ZOOM_MAP,
  downloadCustomGlobalRegion,
  downloadOfflineRegionTiles,
  estimateRegionDownload,
  findDuplicateOfflineRegion,
  getOfflineRegions,
  reconcileOfflineRegionsWithCache,
  scaleBoundsAroundCenter,
  validateManualCoordinates,
} from '../core/offlineMaps';
import { searchPlaces, type GeocodingResult } from '../core/routing';
import type { OfflineRegionDetailLevel, OfflineRegionInfo } from '../core/types';

export const GlobalOfflineMapsPanel: React.FC = () => {
  const [regions, setRegions] = useState<OfflineRegionInfo[]>(() => getOfflineRegions());
  const [totalStoredBytes, setTotalStoredBytes] = useState<number>(0);
  const [reconciling, setReconciling] = useState<boolean>(true);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<GeocodingResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchProvider, setSearchProvider] = useState<string | null>(null);

  // Manual coordinate entry (always available even when place search is offline)
  const [manualOpen, setManualOpen] = useState(false);
  const [manualLabel, setManualLabel] = useState('');
  const [manualLat, setManualLat] = useState('');
  const [manualLng, setManualLng] = useState('');
  const [manualRadiusKm, setManualRadiusKm] = useState('8');
  const [manualError, setManualError] = useState<string | null>(null);

  const [selectedPlace, setSelectedPlace] = useState<GeocodingResult | null>(null);
  const [customBounds, setCustomBounds] = useState<[[number, number], [number, number]] | null>(null);
  const [detailLevel, setDetailLevel] = useState<OfflineRegionDetailLevel>('standard');

  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number; cached: number } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearingMapData, setClearingMapData] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<'ok' | 'warn'>('ok');

  const downloadAbortRef = useRef<AbortController | null>(null);
  const previewMapEl = useRef<HTMLDivElement | null>(null);
  const previewMapRef = useRef<L.Map | null>(null);
  const rectRef = useRef<L.Rectangle | null>(null);

  // Reconcile stored metadata against actual Cache API entries on mount
  useEffect(() => {
    let active = true;
    void reconcileOfflineRegionsWithCache().then((result) => {
      if (!active) return;
      setRegions(result.regions);
      setTotalStoredBytes(result.totalStoredBytes);
      setReconciling(false);
    });
    return () => {
      active = false;
      downloadAbortRef.current?.abort();
    };
  }, []);

  // Debounced global autocomplete search via server proxy (Photon -> Nominatim -> Open-Meteo)
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (trimmed.length < 2) {
      setSearchResults([]);
      setSearchError(null);
      setSearchProvider(null);
      return;
    }
    const ctrl = new AbortController();
    const timer = window.setTimeout(async () => {
      setSearching(true);
      setSearchError(null);
      const res = await searchPlaces(trimmed, ctrl.signal);
      if (!ctrl.signal.aborted) {
        setSearchResults(res.results);
        setSearchError(res.error);
        setSearchProvider(res.provider || null);
        setSearching(false);
      }
    }, 380);
    return () => {
      ctrl.abort();
      window.clearTimeout(timer);
    };
  }, [searchQuery]);

  // Build / update preview map rectangle whenever selected bounds change
  useEffect(() => {
    if (!previewMapEl.current || !customBounds) return;
    if (!previewMapRef.current) {
      const map = L.map(previewMapEl.current, {
        zoomControl: true,
        attributionControl: true,
      });
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap',
        maxZoom: 18,
      }).addTo(map);
      previewMapRef.current = map;
    }
    const map = previewMapRef.current;
    if (rectRef.current) {
      rectRef.current.setBounds(customBounds);
    } else {
      rectRef.current = L.rectangle(customBounds, {
        color: '#FF6B00',
        weight: 2.5,
        fillColor: '#FF6B00',
        fillOpacity: 0.14,
      }).addTo(map);
    }
    map.fitBounds(customBounds, { padding: [18, 18] });
    window.setTimeout(() => map.invalidateSize(), 80);
  }, [customBounds]);

  useEffect(() => {
    if (!customBounds && previewMapRef.current) {
      previewMapRef.current.remove();
      previewMapRef.current = null;
      rectRef.current = null;
    }
  }, [customBounds]);

  useEffect(() => {
    return () => {
      if (previewMapRef.current) {
        previewMapRef.current.remove();
        previewMapRef.current = null;
        rectRef.current = null;
      }
    };
  }, []);

  const selectedEstimate = useMemo(() => {
    if (!customBounds) return null;
    return estimateRegionDownload(customBounds, detailLevel);
  }, [customBounds, detailLevel]);

  const duplicateRegion = useMemo(() => {
    if (!customBounds) return null;
    return findDuplicateOfflineRegion(customBounds, detailLevel, regions);
  }, [customBounds, detailLevel, regions]);

  const handleSelectPlace = (place: GeocodingResult) => {
    setSelectedPlace(place);
    setCustomBounds(place.bounds || boundsAroundPointKm(place.latitude, place.longitude, 8));
    setSearchResults([]);
    setManualError(null);
    setNotice(null);
  };

  const handlePreviewManualCoords = (e: React.FormEvent) => {
    e.preventDefault();
    const check = validateManualCoordinates(manualLat, manualLng);
    if (!check.valid) {
      setManualError(check.error);
      return;
    }
    const radius = Number(manualRadiusKm);
    const clampedRadius = Number.isFinite(radius) ? Math.max(1, Math.min(80, radius)) : 8;
    const label = manualLabel.trim() || `Area (${check.lat.toFixed(3)}, ${check.lng.toFixed(3)})`;
    setManualError(null);
    setSelectedPlace({
      placeId: `manual_${check.lat.toFixed(4)}_${check.lng.toFixed(4)}`,
      displayName: `${label} · ${check.lat.toFixed(5)}, ${check.lng.toFixed(5)}`,
      shortName: label,
      latitude: check.lat,
      longitude: check.lng,
      placeType: 'coordinates',
    });
    setCustomBounds(boundsAroundPointKm(check.lat, check.lng, clampedRadius));
    setNotice(null);
  };

  const handleScaleBounds = (factor: number) => {
    if (!customBounds) return;
    setCustomBounds(scaleBoundsAroundCenter(customBounds, factor));
  };

  const refreshAfterChange = async () => {
    const rec = await reconcileOfflineRegionsWithCache();
    setRegions(rec.regions);
    setTotalStoredBytes(rec.totalStoredBytes);
  };

  const handleDownloadSelected = async () => {
    if (!selectedPlace || !customBounds) return;
    const ctrl = new AbortController();
    downloadAbortRef.current = ctrl;
    const targetId = duplicateRegion ? duplicateRegion.id : undefined;

    setDownloadingId('__selected__');
    setProgress({ done: 0, total: selectedEstimate?.tileCount || 1, cached: 0 });
    setNotice(null);

    const res = await downloadCustomGlobalRegion(
      {
        id: targetId,
        name: duplicateRegion ? duplicateRegion.name : selectedPlace.shortName,
        description: selectedPlace.displayName,
        placeType: selectedPlace.placeType,
        country: selectedPlace.country,
        adminRegion: selectedPlace.adminRegion,
        bounds: customBounds,
        detailLevel,
      },
      (done, total, cached) => setProgress({ done, total, cached }),
      ctrl.signal
    );

    downloadAbortRef.current = null;
    setDownloadingId(null);
    setProgress(null);
    await refreshAfterChange();

    if (res.error) {
      setNoticeTone('warn');
      setNotice(res.error);
    } else {
      setNoticeTone('ok');
      setNotice(
        `Downloaded ${res.cachedCount} map tiles (${formatBytes(res.actualSizeBytes)}) for ${
          duplicateRegion ? duplicateRegion.name : selectedPlace.shortName
        } for offline use.`
      );
    }
  };

  const handleUpdateRegion = async (region: OfflineRegionInfo) => {
    const ctrl = new AbortController();
    downloadAbortRef.current = ctrl;
    setDownloadingId(region.id);
    setProgress({ done: 0, total: Math.max(1, region.totalEstimatedTiles), cached: region.cachedTileCount });
    setNotice(null);

    const res = await downloadOfflineRegionTiles(
      region.id,
      (done, total, cached) => setProgress({ done, total, cached }),
      ctrl.signal
    );

    downloadAbortRef.current = null;
    setDownloadingId(null);
    setProgress(null);
    await refreshAfterChange();

    if (res.error) {
      setNoticeTone('warn');
      setNotice(res.error);
    } else {
      setNoticeTone('ok');
      setNotice(
        `Updated ${region.name}: ${res.cachedCount}/${res.total} map tiles downloaded (${formatBytes(res.actualSizeBytes)}).`
      );
    }
  };

  const handleDeleteRegion = async (region: OfflineRegionInfo) => {
    setConfirmDeleteId(null);
    const { freedBytes } = await deleteOfflineRegion(region.id);
    await refreshAfterChange();
    setNoticeTone('ok');
    setNotice(
      `Removed downloaded map data for ${region.name}${
        freedBytes > 0 ? ` and freed ${formatBytes(freedBytes)} of storage` : ''
      }. Customer locations were preserved.`
    );
  };

  // Only count and show regions that have REAL verified cached tiles on disk!
  const downloadedRegions = regions.filter((r) => r.cachedTileCount > 0);
  const presetRegions = regions.filter((r) => !r.isCustom && r.cachedTileCount === 0);

  return (
    <div className="space-y-4 text-xs">
      {/* Intro section */}
      <div className="p-3.5 rounded-2xl dp-glass-regular space-y-2 text-slate-700">
        <p className="text-sm font-bold text-[#0A1C3F] flex items-center gap-1.5">
          <Globe className="w-4 h-4 text-[#FF6B00] shrink-0" />
          Download maps worldwide to use while offline.
        </p>
        <div className="text-[0.6875rem] text-slate-600 space-y-0.5 pt-1 border-t border-slate-200/70">
          <p>
            • Place search: <span className="font-semibold">Requires internet</span>
          </p>
          <p>
            • Map display tiles: <span className="font-semibold text-[#0D9488]">Available offline after downloading</span> (saved on this device)
          </p>
          <p>
            • Road-network routing graphs: <span className="font-semibold text-amber-800">Not included in browser or app-view downloads</span> (uses live routing when online; offline turn-by-turn routing is not included)
          </p>
        </div>
      </div>

      {/* Worldwide search bar + Manual coordinates toggle */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <label className="font-bold text-[#0A1C3F]">Search any place in the world</label>
          <button
            type="button"
            onClick={() => setManualOpen((v) => !v)}
            className="inline-flex items-center gap-1 text-[0.6875rem] font-semibold text-[#FF6B00] hover:underline"
          >
            <MapPin className="w-3 h-3" />
            {manualOpen ? 'Hide coordinates' : 'Enter coordinates manually'}
          </button>
        </div>

        <div className="relative">
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Town, city, county, neighbourhood, estate..."
            className="w-full h-11 pl-10 pr-10 rounded-full dp-glass-input text-xs"
          />
          {searching && (
            <Loader2 className="w-4 h-4 text-[#FF6B00] animate-spin absolute right-3 top-1/2 -translate-y-1/2" />
          )}
        </div>

        {searchError && (
          <div className="text-[0.6875rem] text-amber-900 bg-amber-50 border border-amber-300 rounded-lg px-2.5 py-2 space-y-1">
            <p>{searchError}</p>
            {!manualOpen && (
              <button
                type="button"
                onClick={() => setManualOpen(true)}
                className="font-bold underline text-[#0A1C3F]"
              >
                Open manual coordinate entry
              </button>
            )}
          </div>
        )}

        {searchResults.length > 0 && (
          <div className="rounded-xl border border-slate-300 bg-white divide-y divide-slate-200 max-h-56 overflow-y-auto shadow-sm">
            {searchResults.map((place) => (
              <button
                key={place.placeId}
                type="button"
                onClick={() => handleSelectPlace(place)}
                className="w-full text-left px-3 py-2.5 hover:bg-slate-50 transition-colors"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-[#0A1C3F] truncate">{place.shortName}</span>
                  {place.placeType && (
                    <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-300 text-[0.625rem] font-semibold text-slate-700 capitalize shrink-0">
                      {place.placeType.replace(/_/g, ' ')}
                    </span>
                  )}
                </div>
                <p className="text-[0.6875rem] text-slate-600 truncate mt-0.5">
                  {[place.adminRegion, place.country].filter(Boolean).join(', ') || place.displayName}
                </p>
              </button>
            ))}
            {searchProvider && (
              <p className="px-3 py-1.5 text-[0.625rem] text-slate-500 bg-slate-50">
                Suggestions via {searchProvider}
              </p>
            )}
          </div>
        )}

        {/* Manual coordinate entry form */}
        {manualOpen && (
          <form
            onSubmit={handlePreviewManualCoords}
            className="p-3 rounded-xl border border-slate-300 bg-slate-50 space-y-2.5"
          >
            <p className="font-bold text-[#0A1C3F] text-[0.6875rem]">Preview area by coordinates</p>
            <input
              type="text"
              value={manualLabel}
              onChange={(e) => setManualLabel(e.target.value)}
              placeholder="Area name (optional, e.g. Naivasha Town)"
              className="w-full h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-[#0A1C3F]"
            />
            <div className="grid grid-cols-3 gap-2">
              <input
                type="number"
                step="any"
                min={-90}
                max={90}
                required
                value={manualLat}
                onChange={(e) => setManualLat(e.target.value)}
                placeholder="Lat (-1.2921)"
                className="h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-mono tabular-nums"
              />
              <input
                type="number"
                step="any"
                min={-180}
                max={180}
                required
                value={manualLng}
                onChange={(e) => setManualLng(e.target.value)}
                placeholder="Lng (36.8219)"
                className="h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-mono tabular-nums"
              />
              <input
                type="number"
                step="1"
                min={1}
                max={80}
                value={manualRadiusKm}
                onChange={(e) => setManualRadiusKm(e.target.value)}
                placeholder="Radius km"
                className="h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-mono tabular-nums"
              />
            </div>
            {manualError && <p className="text-[0.6875rem] text-red-700 font-medium">{manualError}</p>}
            <button
              type="submit"
              className="w-full h-9 rounded-lg bg-[#0A1C3F] text-white text-xs font-semibold hover:bg-[#132B5C]"
            >
              Preview Area on Map
            </button>
          </form>
        )}
      </div>

      {/* Selected place preview & boundary / detail configuration */}
      {selectedPlace && customBounds && selectedEstimate && (
        <div className="p-3.5 rounded-xl border border-[#FF6B00]/50 bg-orange-50/40 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="font-bold text-[#0A1C3F] text-sm truncate">{selectedPlace.shortName}</p>
              <p className="text-[0.6875rem] text-slate-600 truncate">
                {[selectedPlace.placeType, selectedPlace.adminRegion, selectedPlace.country]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setSelectedPlace(null);
                setCustomBounds(null);
              }}
              className="text-[0.6875rem] font-semibold text-slate-600 hover:text-[#0A1C3F] shrink-0"
            >
              Clear
            </button>
          </div>

          <div
            ref={previewMapEl}
            className="w-full h-48 rounded-lg overflow-hidden border border-slate-300 bg-slate-100 z-0"
          />

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[0.6875rem] font-semibold text-[#0A1C3F]">Adjust region boundary</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleScaleBounds(0.75)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-[0.6875rem] font-semibold text-[#0A1C3F] hover:bg-slate-50"
              >
                <Minimize2 className="w-3 h-3" />
                Shrink
              </button>
              <button
                type="button"
                onClick={() => handleScaleBounds(1.35)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-[0.6875rem] font-semibold text-[#0A1C3F] hover:bg-slate-50"
              >
                <Maximize2 className="w-3 h-3" />
                Expand
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <p className="text-[0.6875rem] font-semibold text-[#0A1C3F]">Map detail level</p>
            <div className="grid grid-cols-3 gap-2">
              {(['basic', 'standard', 'detailed'] as OfflineRegionDetailLevel[]).map((lvl) => {
                const cfg = DETAIL_LEVEL_ZOOM_MAP[lvl];
                const active = detailLevel === lvl;
                return (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => setDetailLevel(lvl)}
                    className={`p-2 rounded-lg border text-left transition-colors ${
                      active
                        ? 'bg-[#0A1C3F] text-white border-[#0A1C3F]'
                        : 'bg-white text-[#0A1C3F] border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <p className="font-bold text-[0.6875rem]">{cfg.label}</p>
                    <p className={`text-[0.625rem] mt-0.5 ${active ? 'text-slate-200' : 'text-slate-600'}`}>
                      {cfg.description}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 p-2.5 rounded-lg bg-white border border-slate-300 text-center tabular-nums">
            <div>
              <p className="text-[0.625rem] uppercase tracking-wide text-slate-500">Area</p>
              <p className="font-bold text-[#0A1C3F]">{selectedEstimate.approxAreaKm2.toLocaleString()} km²</p>
            </div>
            <div>
              <p className="text-[0.625rem] uppercase tracking-wide text-slate-500">Tiles</p>
              <p className="font-bold text-[#0A1C3F]">{selectedEstimate.tileCount}</p>
            </div>
            <div>
              <p className="text-[0.625rem] uppercase tracking-wide text-slate-500">Est. Size</p>
              <p className="font-bold text-[#0A1C3F]">{formatBytes(selectedEstimate.estimatedSizeBytes)}</p>
            </div>
          </div>

          {duplicateRegion && (
            <div className="flex items-start gap-2 p-2.5 rounded-lg bg-sky-50 border border-sky-300 text-[0.6875rem] text-sky-900">
              <AlertTriangle className="w-3.5 h-3.5 text-sky-700 shrink-0 mt-0.5" />
              <span>
                This area overlaps an existing saved region (<strong>{duplicateRegion.name}</strong>,{' '}
                {duplicateRegion.cachedTileCount}/{duplicateRegion.totalEstimatedTiles} tiles). Downloading will resume/update it instead of creating a duplicate.
              </span>
            </div>
          )}

          {selectedEstimate.capped && (
            <div className="flex items-start gap-2 p-2.5 rounded-lg bg-amber-50 border border-amber-300 text-[0.6875rem] text-amber-900">
              <AlertTriangle className="w-3.5 h-3.5 text-[#FF6B00] shrink-0 mt-0.5" />
              <span>
                To respect OpenStreetMap tile usage limits, this download is capped at{' '}
                <strong>{selectedEstimate.tileCount} display tiles</strong>. Shrink the boundary or pick Basic detail for full area coverage.
              </span>
            </div>
          )}

          <div className="flex gap-2">
            <button
              type="button"
              disabled={Boolean(downloadingId)}
              onClick={() => void handleDownloadSelected()}
              className="flex-1 min-h-[44px] rounded-full dp-glass-orange-cta font-bold inline-flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {downloadingId === '__selected__' ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Downloading {progress ? `${progress.done}/${progress.total}` : '…'}
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  {duplicateRegion
                    ? `Update ${duplicateRegion.name}`
                    : `Download ${selectedPlace.shortName} Offline`}
                </>
              )}
            </button>
            {downloadingId === '__selected__' && (
              <button
                type="button"
                onClick={() => downloadAbortRef.current?.abort()}
                className="px-3 min-h-[42px] rounded-lg border border-slate-300 bg-white font-semibold text-slate-700 inline-flex items-center gap-1"
              >
                <X className="w-3.5 h-3.5" />
                Stop
              </button>
            )}
          </div>
        </div>
      )}

      {notice && (
        <div
          className={`p-2.5 rounded-lg border text-[0.6875rem] font-medium ${
            noticeTone === 'ok'
              ? 'bg-teal-50 border-teal-300 text-[#0F766E]'
              : 'bg-amber-50 border-amber-300 text-amber-900'
          }`}
        >
          {notice}
        </div>
      )}

      {/* Downloaded Regions */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <p className="font-bold text-[#0A1C3F]">
            Downloaded Regions ({downloadedRegions.length})
          </p>
          <span className="text-[0.6875rem] text-slate-500 tabular-nums">
            {reconciling ? 'Verifying downloads…' : `${formatBytes(totalStoredBytes)} stored`}
          </span>
        </div>

        {downloadedRegions.length === 0 ? (
          <p className="p-3 rounded-xl border border-slate-200 bg-slate-50 text-[0.6875rem] text-slate-600">
            No offline maps are downloaded on this device yet. Search for a place, enter coordinates manually, or download a preset below.
          </p>
        ) : (
          downloadedRegions.map((r) => {
            const isBusy = downloadingId === r.id;
            const isPartial = r.cachedTileCount < r.totalEstimatedTiles;
            const isConfirmingDelete = confirmDeleteId === r.id;
            return (
              <div
                key={r.id}
                className="p-3.5 rounded-2xl dp-glass-prominent space-y-2"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <p className="font-bold text-[#0A1C3F] truncate">{r.name}</p>
                      {!isPartial && (
                        <span className="inline-flex items-center gap-1 text-[0.625rem] font-semibold px-1.5 py-0.5 rounded bg-teal-50 border border-teal-200 text-[#0F766E]">
                          <CheckCircle2 className="w-3 h-3" />
                          Downloaded
                        </span>
                      )}
                    </div>
                    <p className="text-[0.6875rem] text-slate-600 truncate">
                      {[r.country, r.adminRegion, r.detailLevel ? `${r.detailLevel} detail` : null]
                        .filter(Boolean)
                        .join(' · ') || r.description}
                    </p>
                    <p className="text-[0.6875rem] text-slate-600 mt-0.5 tabular-nums">
                      {r.cachedTileCount}/{r.totalEstimatedTiles} tiles downloaded
                      {r.estimatedSizeBytes ? ` · ${formatBytes(r.estimatedSizeBytes)}` : ''}
                      {isPartial ? ' · Incomplete' : ' · Ready offline'}
                      {r.downloadedAt ? ` · ${new Date(r.downloadedAt).toLocaleDateString()}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={Boolean(downloadingId) && !isBusy}
                      onClick={() =>
                        isBusy ? downloadAbortRef.current?.abort() : void handleUpdateRegion(r)
                      }
                      aria-label={isBusy ? `Downloading ${r.name}, tap to stop` : `Download ${r.name} again`}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-[0.6875rem] font-semibold text-[#0A1C3F] hover:bg-slate-50 disabled:opacity-50"
                    >
                      {isBusy ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3 h-3" />
                      )}
                      {isBusy && progress
                        ? `Downloading ${Math.round((progress.done / progress.total) * 100)}%`
                        : 'Download Again'}
                    </button>
                    {isBusy && (
                      <button
                        type="button"
                        onClick={() => downloadAbortRef.current?.abort()}
                        aria-label={`Stop downloading ${r.name}`}
                        className="inline-flex items-center justify-center p-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(isConfirmingDelete ? null : r.id)}
                      className="inline-flex items-center justify-center p-1.5 rounded-lg border border-red-300 bg-white text-red-700 hover:bg-red-50"
                      aria-label={`Remove download for ${r.name}`}
                      title="Remove Download"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                {isConfirmingDelete && (
                  <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-red-50 border border-red-200 text-[0.6875rem]">
                    <span className="text-red-900">
                      Remove download for {r.name}? You can download it again later when online.
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-2.5 py-1 rounded border border-slate-300 bg-white font-semibold text-slate-700"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteRegion(r)}
                        className="px-2.5 py-1 rounded bg-red-700 text-white font-bold"
                      >
                        Remove Download
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Optional Quick-Start Presets */}
      {presetRegions.length > 0 && (
        <div className="space-y-2 pt-2 border-t border-slate-200">
          <p className="font-bold text-[#0A1C3F]">Quick-Start Regional Presets</p>
          <div className="space-y-2">
            {presetRegions.map((r) => {
              const isBusy = downloadingId === r.id;
              return (
                <div
                  key={r.id}
                  className="p-3 rounded-xl border border-slate-300 bg-white flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="font-bold text-[#0A1C3F]">{r.name}</p>
                    <p className="text-[0.6875rem] text-slate-600 truncate">{r.description}</p>
                    <p className="text-[0.6875rem] text-slate-600 mt-0.5 tabular-nums">
                      ~{r.totalEstimatedTiles} tiles · ~{formatBytes(r.estimatedSizeBytes || 0)}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={Boolean(downloadingId) && !isBusy}
                      onClick={() =>
                        isBusy ? downloadAbortRef.current?.abort() : void handleUpdateRegion(r)
                      }
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full dp-glass-navy-cta text-xs font-semibold shrink-0 disabled:opacity-50"
                    >
                      {isBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      {isBusy && progress
                        ? `Downloading ${Math.round((progress.done / progress.total) * 100)}%`
                        : 'Download'}
                    </button>
                    {isBusy && (
                      <button
                        type="button"
                        onClick={() => downloadAbortRef.current?.abort()}
                        aria-label={`Stop downloading ${r.name}`}
                        className="inline-flex items-center justify-center p-2 rounded-full border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {downloadedRegions.length > 0 && (
        <button
          type="button"
          onClick={() => setConfirmClearOpen(true)}
          className="inline-flex items-center gap-1.5 text-slate-600 hover:text-red-700 font-semibold"
        >
          <Trash2 className="w-3.5 h-3.5" />
          Clear Downloaded Map Data
        </button>
      )}

      {confirmClearOpen && (
        <ModalSheet
          open
          onClose={() => {
            if (!clearingMapData) setConfirmClearOpen(false);
          }}
          title="Clear Downloaded Map Data"
          subtitle="Remove offline maps from this device"
          size="sm"
          footer={
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={clearingMapData}
                onClick={() => setConfirmClearOpen(false)}
                className="min-h-[40px] px-4 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={clearingMapData}
                onClick={async () => {
                  setClearingMapData(true);
                  try {
                    await clearOfflineTileCache();
                    await refreshAfterChange();
                    setNoticeTone('ok');
                    setNotice(
                      'Downloaded map data cleared. All customer, sales, order, and delivery records were preserved.'
                    );
                    setConfirmClearOpen(false);
                  } finally {
                    setClearingMapData(false);
                  }
                }}
                className="min-h-[40px] px-4 rounded-full bg-red-700 hover:bg-red-800 text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {clearingMapData && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Clear Downloaded Map Data
              </button>
            </div>
          }
        >
          <div className="space-y-2.5 text-xs text-slate-700 leading-relaxed">
            <p>
              This will remove all downloaded map data from this device to free up storage space.
            </p>
            <p>
              You may need an internet connection to download these map regions again.
            </p>
            <p className="p-2.5 rounded-xl bg-teal-50 border border-teal-200 text-[#0F766E] font-medium">
              Your business records — including customers, deliveries, sales, and saved locations — will not be affected.
            </p>
          </div>
        </ModalSheet>
      )}
    </div>
  );
};
