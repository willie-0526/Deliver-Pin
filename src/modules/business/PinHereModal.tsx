import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Crosshair,
  Loader2,
  MapPin,
  RefreshCw,
  Search,
} from 'lucide-react';
import { MapView } from '../../components/MapView';
import { LocationPhotoField, type PendingLocationPhoto } from '../../components/LocationPhotoField';
import { ModalSheet } from '../../components/ModalSheet';
import { useApp } from '../../core/AppContext';
import {
  captureFreshGpsFix,
  formatFixAge,
  getLastKnownGpsFix,
  type GpsErrorKind,
} from '../../core/gps';
import { formatCoords, normalizeKenyanPhone, parseCoordinatesOrMapsUrl } from '../../core/phone';
import { searchPlaces, type GeocodingResult } from '../../core/routing';
import type { Customer, CustomerLocationHistory, GpsFix, PinLabel } from '../../core/types';
import { clampString, generateId, LIMITS } from '../../core/validation';

const PIN_LABELS: PinLabel[] = ['Shop', 'Main entrance', 'Gate', 'Home', 'Warehouse', 'Other'];

interface PinHereModalProps {
  open: boolean;
  onClose: () => void;
  onSaved?: (customer: Customer) => void;
}

export const PinHereModal: React.FC<PinHereModalProps> = ({ open, onClose, onSaved }) => {
  const { workspaceId, user, saveCustomer, triggerOpenAuthInvite } = useApp();

  const [gpsStatus, setGpsStatus] = useState<'idle' | 'loading' | 'acquired' | 'error'>('idle');
  const [gpsFix, setGpsFix] = useState<GpsFix | null>(null);
  const [lastKnown, setLastKnown] = useState<GpsFix | null>(null);
  const [gpsError, setGpsError] = useState<{ kind: GpsErrorKind; message: string } | null>(null);

  const [coords, setCoords] = useState<{ latitude: number; longitude: number } | null>(null);
  const [coordSource, setCoordSource] = useState<'gps' | 'manual' | 'search' | 'cached_gps'>('gps');
  const [showManual, setShowManual] = useState(false);
  const [manualInput, setManualInput] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);

  const [placeQuery, setPlaceQuery] = useState('');
  const [placeResults, setPlaceResults] = useState<GeocodingResult[]>([]);
  const [searchingPlaces, setSearchingPlaces] = useState(false);
  const [placeError, setPlaceError] = useState<string | null>(null);

  const [customerName, setCustomerName] = useState('');
  const [businessName, setBusinessName] = useState('');
  const [phone, setPhone] = useState('');
  const [neighbourhood, setNeighbourhood] = useState('');
  const [landmark, setLandmark] = useState('');
  const [notes, setNotes] = useState('');
  const [pinLabel, setPinLabel] = useState<PinLabel>('Shop');
  const [locationPhoto, setLocationPhoto] = useState<PendingLocationPhoto | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [photoUploadError, setPhotoUploadError] = useState<string | null>(null);
  const wasOpenRef = useRef(false);

  const requestGps = async () => {
    setGpsStatus('loading');
    setGpsError(null);
    const result = await captureFreshGpsFix();
    if (result.fix) {
      setGpsFix(result.fix);
      setCoords({ latitude: result.fix.latitude, longitude: result.fix.longitude });
      setCoordSource('gps');
      setGpsStatus('acquired');
    } else {
      setGpsError(result.error);
      setGpsStatus('error');
      setShowManual(true);
    }
  };

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    setLastKnown(getLastKnownGpsFix());
    setFormError(null);
    setPhotoUploadError(null);
    setManualError(null);
    setPlaceError(null);
    setPlaceResults([]);
    setCustomerName('');
    setBusinessName('');
    setPhone('');
    setNeighbourhood('');
    setLandmark('');
    setNotes('');
    setPinLabel('Shop');
    setLocationPhoto(null);
    setManualInput('');
    setCoords(null);
    setGpsFix(null);
    void requestGps();
  }, [open]);

  const applyManualCoords = () => {
    setManualError(null);
    const parsed = parseCoordinatesOrMapsUrl(manualInput);
    if (!parsed) {
      setManualError('Enter valid "latitude, longitude" (e.g. -1.2925, 36.7879) or paste a Google Maps URL.');
      return;
    }
    setCoords(parsed);
    setCoordSource('manual');
  };

  const useLastKnownFix = () => {
    if (!lastKnown) return;
    setCoords({ latitude: lastKnown.latitude, longitude: lastKnown.longitude });
    setCoordSource('cached_gps');
    setGpsError(null);
  };

  const handlePlaceSearch = async () => {
    setSearchingPlaces(true);
    setPlaceError(null);
    const res = await searchPlaces(placeQuery);
    setPlaceResults(res.results);
    setPlaceError(res.error);
    setSearchingPlaces(false);
  };

  const performSave = async (allowOfflineQueueOnFailure: boolean) => {
    if (!customerName.trim()) {
      setFormError('Enter a customer name.');
      return;
    }
    setFormError(null);
    setPhotoUploadError(null);
    setSaving(true);
    try {
      const now = Date.now();
      const id = generateId('cust');
      const hasPin = coords !== null;
      const customer: Customer = {
        id,
        businessId: workspaceId,
        name: clampString(customerName, LIMITS.NAME_MAX),
        businessName: clampString(businessName, LIMITS.NAME_MAX),
        phone: normalizeKenyanPhone(clampString(phone, LIMITS.PHONE_MAX)),
        alternativePhone: '',
        email: '',
        category: 'Regular Customer',
        notes: clampString(notes, LIMITS.NOTES_MAX),
        tags: [],
        hasPin,
        latitude: hasPin ? coords.latitude : null,
        longitude: hasPin ? coords.longitude : null,
        accuracyMeters: coordSource === 'gps' ? gpsFix?.accuracyMeters ?? null : coordSource === 'cached_gps' ? lastKnown?.accuracyMeters ?? null : null,
        locationSource: hasPin ? coordSource : null,
        pinLabel,
        physicalAddress: '',
        neighbourhood: clampString(neighbourhood, LIMITS.NAME_MAX),
        landmark: clampString(landmark, LIMITS.ADDRESS_MAX),
        locationDescription: '',
        locationPhoto: locationPhoto
          ? {
              ...locationPhoto,
              customerId: id,
              businessId: workspaceId,
              uploadedBy: user?.uid || 'local',
            }
          : null,
        outstandingBalanceMinor: 0,
        createdAt: now,
        updatedAt: now,
        createdBy: user?.uid || 'local',
        updatedBy: user?.uid || 'local',
        version: 1,
      };

      const history: CustomerLocationHistory | undefined = hasPin
        ? {
            id: generateId('lh'),
            businessId: workspaceId,
            customerId: id,
            previousLat: null,
            previousLng: null,
            newLat: coords.latitude,
            newLng: coords.longitude,
            accuracyMeters: customer.accuracyMeters,
            source: coordSource,
            changedBy: user?.uid || 'local',
            changedByName: user?.displayName || user?.email || 'Local device user',
            reason: 'Initial pin saved via Pin Here',
            timestamp: now,
          }
        : undefined;

      const result = await saveCustomer(customer, history, {
        waitForCloudUpload: Boolean(locationPhoto),
        allowOfflineQueueOnFailure,
      });
      onSaved?.(result.customer);
      onClose();

      // Exact Scenario A / B / C logic:
      // - Offline save: NEVER triggers auth invite (Scenario A)
      // - Online unauthenticated save: Optional invite AFTER successful save (Scenario B/C)
      // - Authenticated user: NEVER shows invite (Scenario D)
      triggerOpenAuthInvite(result.customer.name);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save customer location.';
      if (locationPhoto) {
        setPhotoUploadError(msg);
      } else {
        setFormError(msg);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    await performSave(false);
  };

  const handleCloseSafe = () => {
    if (saving) return;
    onClose();
  };

  return (
    <ModalSheet
      open={open}
      onClose={handleCloseSafe}
      title="Pin Here"
      subtitle="Saves on this device first"
      headerTheme="navy"
      size="lg"
      footer={
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={saving}
            onClick={handleCloseSafe}
            className="min-h-[46px] px-5 rounded-full dp-glass-control text-sm font-semibold disabled:opacity-50"
          >
            Cancel
          </button>
          {photoUploadError && locationPhoto && (
            <button
              type="button"
              disabled={saving}
              onClick={() => void performSave(true)}
              className="min-h-[46px] px-4 rounded-full dp-glass-navy-cta text-xs font-bold disabled:opacity-50"
            >
              Save on Device
            </button>
          )}
          <button
            type="submit"
            form="pin-here-form"
            disabled={saving}
            className="flex-1 min-h-[46px] px-5 rounded-full dp-glass-orange-cta text-sm font-bold disabled:opacity-60"
          >
            {saving
              ? locationPhoto
                ? 'Uploading & Saving...'
                : 'Saving...'
              : photoUploadError && locationPhoto
                ? 'Retry Save & Upload'
                : 'Save Customer'}
          </button>
        </div>
      }
    >
      <form id="pin-here-form" onSubmit={handleSave} className="space-y-4">
        {/* GPS status panel */}
        <div className="rounded-[22px] dp-glass-regular p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              {gpsStatus === 'loading' ? (
                <Loader2 className="w-4 h-4 text-[#FF6B00] animate-spin shrink-0" />
              ) : coords ? (
                <MapPin className="w-4 h-4 text-[#0D9488] shrink-0" />
              ) : (
                <Crosshair className="w-4 h-4 text-slate-500 shrink-0" />
              )}
              <div className="min-w-0">
                <p className="text-xs font-bold text-[#0A1C3F] truncate">
                  {gpsStatus === 'loading'
                    ? 'Waiting for real location coordinates...'
                    : coords
                      ? coordSource === 'gps'
                        ? `Fresh GPS fix${gpsFix?.accuracyMeters ? ` (±${gpsFix.accuracyMeters} m)` : ''}`
                        : coordSource === 'cached_gps'
                          ? `Last-known cached fix (${lastKnown ? formatFixAge(lastKnown.timestamp) : 'old'})`
                          : coordSource === 'search'
                            ? 'Selected from place search'
                            : 'Manually placed coordinates'
                      : 'No location captured yet'}
                </p>
                <p className="text-[0.6875rem] font-mono text-slate-600 tabular-nums">
                  {coords ? formatCoords(coords.latitude, coords.longitude) : 'Tap Retry or enter coordinates / search below'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void requestGps()}
              disabled={gpsStatus === 'loading'}
              className="inline-flex items-center gap-1.5 min-h-[36px] px-3.5 rounded-full dp-glass-control text-xs font-semibold shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${gpsStatus === 'loading' ? 'animate-spin' : ''}`} />
              Retry
            </button>
          </div>

          {gpsError && (
            <div className="flex items-start gap-2 rounded-2xl dp-glass-amber p-3 text-xs">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
              <div className="space-y-1.5">
                <p>{gpsError.message}</p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setShowManual(true)}
                    className="font-semibold underline text-[#0A1C3F]"
                  >
                    Enter coordinates manually
                  </button>
                  {lastKnown && (
                    <button
                      type="button"
                      onClick={useLastKnownFix}
                      className="font-semibold underline text-[#0A1C3F]"
                    >
                      Use last-known fix ({formatFixAge(lastKnown.timestamp)})
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {gpsFix && gpsFix.accuracyMeters !== null && gpsFix.accuracyMeters > 60 && (
            <p className="text-[0.6875rem] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5">
              GPS accuracy is low (±{gpsFix.accuracyMeters} m). Drag the pin on the map below to fine-tune the exact entrance.
            </p>
          )}

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <button
              type="button"
              onClick={() => setShowManual((v) => !v)}
              className="text-[#0A1C3F] font-medium underline underline-offset-2"
            >
              {showManual ? 'Hide manual coordinate entry' : 'Enter coordinates or Maps URL'}
            </button>
          </div>

          {showManual && (
            <div className="space-y-2 pt-1">
              <div className="flex gap-2">
                <input
                  type="text"
                  value={manualInput}
                  onChange={(e) => setManualInput(e.target.value)}
                  placeholder="-1.2925, 36.7879 or Google Maps URL"
                  className="flex-1 h-10 px-4 rounded-full dp-glass-input text-xs font-mono"
                />
                <button
                  type="button"
                  onClick={applyManualCoords}
                  className="px-4 h-10 rounded-full dp-glass-navy-cta text-xs font-semibold"
                >
                  Apply
                </button>
              </div>
              {manualError && <p className="text-[0.6875rem] text-red-600">{manualError}</p>}

              <div className="flex gap-2 pt-1">
                <input
                  type="text"
                  value={placeQuery}
                  onChange={(e) => setPlaceQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handlePlaceSearch();
                    }
                  }}
                  placeholder="Search place, road or neighbourhood"
                  className="flex-1 h-10 px-4 rounded-full dp-glass-input text-xs"
                />
                <button
                  type="button"
                  disabled={searchingPlaces}
                  onClick={() => void handlePlaceSearch()}
                  className="px-4 h-10 rounded-full dp-glass-control text-xs font-semibold inline-flex items-center gap-1"
                >
                  <Search className="w-3.5 h-3.5" />
                  Find
                </button>
              </div>
              {placeError && <p className="text-[0.6875rem] text-amber-700">{placeError}</p>}
              {placeResults.length > 0 && (
                <div className="border border-slate-200 rounded-lg bg-white divide-y divide-slate-100 max-h-36 overflow-y-auto">
                  {placeResults.map((r) => (
                    <button
                      key={r.placeId}
                      type="button"
                      onClick={() => {
                        setCoords({ latitude: r.latitude, longitude: r.longitude });
                        setCoordSource('search');
                        if (!neighbourhood) setNeighbourhood(r.shortName);
                        setPlaceResults([]);
                      }}
                      className="w-full text-left px-3 py-2 text-xs hover:bg-slate-50"
                    >
                      <div className="font-semibold text-[#0A1C3F] truncate">{r.shortName}</div>
                      <div className="text-[0.6875rem] text-slate-500 truncate">{r.displayName}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {coords && (
            <div className="space-y-1">
              <MapView
                draggablePin={coords}
                allowTapToPlace
                onPinMove={(lat, lng) => {
                  setCoords({ latitude: lat, longitude: lng });
                  setCoordSource('manual');
                }}
                heightClass="h-44"
              />
              <p className="text-[0.6875rem] text-slate-500">
                Drag the pin or tap the map to adjust the exact entrance position.
              </p>
            </div>
          )}
        </div>

        {formError && (
          <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
            {formError}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Customer name *</label>
            <input
              type="text"
              required
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="e.g. Mama Njeri Shop"
              className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Phone number (optional)</label>
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="07XX XXX XXX"
              className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Business name (optional)</label>
            <input
              type="text"
              value={businessName}
              onChange={(e) => setBusinessName(e.target.value)}
              placeholder="e.g. Njeri Fresh Mart"
              className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Area / estate (optional)</label>
            <input
              type="text"
              value={neighbourhood}
              onChange={(e) => setNeighbourhood(e.target.value)}
              placeholder="e.g. Kilimani"
              className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Landmark (optional)</label>
            <input
              type="text"
              value={landmark}
              onChange={(e) => setLandmark(e.target.value)}
              placeholder="e.g. Opposite petrol station"
              className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Customer notes (optional)</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Gate instructions or preferred delivery hours"
              className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-[#0A1C3F] mb-2 px-1">Pin label</label>
          <div className="grid grid-cols-3 gap-2">
            {PIN_LABELS.map((lbl) => (
              <button
                key={lbl}
                type="button"
                aria-pressed={pinLabel === lbl}
                onClick={() => setPinLabel(lbl)}
                className={`min-h-[40px] px-3 py-2 rounded-full text-xs font-semibold transition-all ${
                  pinLabel === lbl
                    ? 'dp-glass-pill-active'
                    : 'dp-glass-pill-idle'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <LocationPhotoField
          value={locationPhoto}
          onChange={(next) => {
            setLocationPhoto(next);
            setPhotoUploadError(null);
          }}
          uploading={saving && Boolean(locationPhoto)}
          uploadError={photoUploadError}
          onRetryUpload={() => void performSave(false)}
          disabled={saving}
          label="Add Location Photo (Optional)"
        />
      </form>
    </ModalSheet>
  );
};
