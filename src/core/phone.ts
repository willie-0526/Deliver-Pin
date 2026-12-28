/**
 * Kenyan phone formatting, deep-linking, and coordinate/Maps URL parsing utilities.
 */

export function normalizeKenyanPhone(input: string): string {
  const cleaned = input.replace(/[^\d+]/g, '');
  if (!cleaned) return '';
  if (cleaned.startsWith('+254') && cleaned.length === 13) return cleaned;
  if (cleaned.startsWith('254') && cleaned.length === 12) return `+${cleaned}`;
  if (cleaned.startsWith('0') && cleaned.length === 10) return `+254${cleaned.slice(1)}`;
  if ((cleaned.startsWith('7') || cleaned.startsWith('1')) && cleaned.length === 9) {
    return `+254${cleaned}`;
  }
  return input.trim();
}

/**
 * Strictly validates and returns Kenyan E.164 format (+2547XXXXXXXX or +2541XXXXXXXX),
 * or null if the phone number is not a valid Kenyan mobile number.
 */
export function normalizeKenyaE164(input: string): string | null {
  const normalized = normalizeKenyanPhone(input).replace(/\s+/g, '');
  return /^\+254[17]\d{8}$/.test(normalized) ? normalized : null;
}

export function buildTelHref(phone: string): string {
  const normalized = normalizeKenyanPhone(phone);
  return `tel:${normalized.replace(/[^\d+]/g, '')}`;
}

export function buildWhatsAppHref(phone: string, text?: string): string {
  const digits = normalizeKenyanPhone(phone).replace(/[^\d]/g, '');
  const base = `https://wa.me/${digits}`;
  return text ? `${base}?text=${encodeURIComponent(text)}` : base;
}

export function buildWhatsAppShareTextHref(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

export function buildSmsShareHref(text: string, phone?: string): string {
  const cleaned = phone ? normalizeKenyanPhone(phone).replace(/[^\d+]/g, '') : '';
  return cleaned
    ? `sms:${cleaned}?body=${encodeURIComponent(text)}`
    : `sms:?body=${encodeURIComponent(text)}`;
}

export function buildEmailHref(email: string, subject: string, body: string): string {
  const cleanEmail = email.trim();
  const params = new URLSearchParams({ subject, body });
  return `mailto:${cleanEmail}?${params.toString().replace(/\+/g, '%20')}`;
}

export function buildNavigationHref(lat: number, lng: number, app: 'google_maps' | 'osm' = 'google_maps'): string {
  if (app === 'osm') {
    return `https://www.openstreetmap.org/directions?to=${lat.toFixed(6)},${lng.toFixed(6)}`;
  }
  return `https://www.google.com/maps/dir/?api=1&destination=${lat.toFixed(6)},${lng.toFixed(6)}`;
}

export interface OpenMapsNavigationResult {
  launched: boolean;
  method: 'android_native' | 'anchor_link' | 'failed';
  url: string;
  error?: string;
}

/**
 * Safely validates coordinates and opens external turn-by-turn navigation using
 * the immutable delivery destination snapshot coordinates.
 */
export function openGoogleMapsNavigation(
  lat: unknown,
  lng: unknown,
  app: 'google_maps' | 'osm' = 'google_maps'
): OpenMapsNavigationResult {
  if (
    typeof lat !== 'number' ||
    typeof lng !== 'number' ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    return {
      launched: false,
      method: 'failed',
      url: '',
      error: 'Delivery destination coordinates are missing or invalid.',
    };
  }

  const url = buildNavigationHref(lat, lng, app);
  const host = getDeliverPinHost();
  if (host?.openMapsNavigation) {
    try {
      const ok = Boolean(host.openMapsNavigation(url));
      if (ok) {
        return { launched: true, method: 'android_native', url };
      }
      return {
        launched: false,
        method: 'failed',
        url,
        error: 'Could not launch a maps app on this device. Use the Open Navigation button below to retry.',
      };
    } catch {
      return {
        launched: false,
        method: 'failed',
        url,
        error: 'Failed to launch Google Maps. Use the Open Navigation link below.',
      };
    }
  }

  if (typeof document !== 'undefined') {
    try {
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      anchor.style.display = 'none';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      return { launched: true, method: 'anchor_link', url };
    } catch {
      return {
        launched: false,
        method: 'failed',
        url,
        error: 'Unable to open navigation automatically. Tap Open Google Maps to launch manually.',
      };
    }
  }

  return {
    launched: false,
    method: 'failed',
    url,
    error: 'External navigation is unavailable in this environment.',
  };
}

/**
 * Builds a multi-stop Google Maps directions URL starting from the saved Business Depot.
 * Google Maps supports up to 9 waypoints + 1 final destination (10 stops per leg).
 */
export function buildMultiStopRouteHref(
  depot: { latitude: number; longitude: number },
  stops: Array<{ latitude: number; longitude: number }>
): string[] {
  if (stops.length === 0) return [];
  const chunks: Array<Array<{ latitude: number; longitude: number }>> = [];
  for (let i = 0; i < stops.length; i += 10) {
    chunks.push(stops.slice(i, i + 10));
  }
  return chunks.map((chunk, chunkIdx) => {
    const origin =
      chunkIdx === 0
        ? depot
        : stops[chunkIdx * 10 - 1];
    const destination = chunk[chunk.length - 1];
    const waypoints = chunk.slice(0, -1);
    const params = new URLSearchParams({
      api: '1',
      origin: `${origin.latitude.toFixed(6)},${origin.longitude.toFixed(6)}`,
      destination: `${destination.latitude.toFixed(6)},${destination.longitude.toFixed(6)}`,
      travelmode: 'driving',
    });
    if (waypoints.length > 0) {
      params.set(
        'waypoints',
        waypoints.map((w) => `${w.latitude.toFixed(6)},${w.longitude.toFixed(6)}`).join('|')
      );
    }
    return `https://www.google.com/maps/dir/?${params.toString()}`;
  });
}

export interface ShareLocationMessageOptions {
  name: string;
  latitude: number;
  longitude: number;
  phone?: string;
  landmark?: string;
  notes?: string;
  includePhone: boolean;
  includeLandmark: boolean;
  includeNotes: boolean;
}

export function buildStructuredShareMessage(opts: ShareLocationMessageOptions): string {
  const directionsUrl = `https://www.google.com/maps/dir/?api=1&destination=${opts.latitude.toFixed(6)},${opts.longitude.toFixed(6)}`;
  const lines: string[] = [`Delivery to: ${opts.name}`];
  if (opts.includeLandmark && opts.landmark?.trim()) {
    lines.push(`Landmark: ${opts.landmark.trim()}`);
  }
  if (opts.includeNotes && opts.notes?.trim()) {
    lines.push(`Notes: ${opts.notes.trim()}`);
  }
  if (opts.includePhone && opts.phone?.trim()) {
    lines.push(`Phone: ${opts.phone.trim()}`);
  }
  lines.push(`Directions: ${directionsUrl}`);
  return lines.join('\n');
}

export function buildShareLocationText(name: string, lat: number, lng: number, address?: string): string {
  return buildStructuredShareMessage({
    name,
    latitude: lat,
    longitude: lng,
    landmark: address,
    includePhone: false,
    includeLandmark: Boolean(address),
    includeNotes: false,
  });
}

export interface DeliveryAssignmentMessageOptions {
  businessName: string;
  deliveryNumber: string;
  orderReference?: string | null;
  customerName: string;
  customerPhone?: string | null;
  address?: string | null;
  neighbourhood?: string | null;
  landmark?: string | null;
  locationDescription?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  instructions?: string | null;
  amountToCollectMinor?: number;
  offlinePendingSync?: boolean;
}

export function buildDeliveryAssignmentMessage(opts: DeliveryAssignmentMessageOptions): string {
  const lines: string[] = [];
  lines.push(`${opts.businessName} — Delivery Assignment ${opts.deliveryNumber}`);
  if (opts.orderReference) {
    lines.push(`Order Ref: ${opts.orderReference}`);
  }
  lines.push(`Customer: ${opts.customerName}`);
  if (opts.customerPhone?.trim()) {
    lines.push(`Phone: ${normalizeKenyanPhone(opts.customerPhone)}`);
  }
  const locationParts = [opts.address, opts.neighbourhood].filter((v) => v && v.trim());
  if (locationParts.length > 0) {
    lines.push(`Address: ${locationParts.join(', ')}`);
  }
  if (opts.landmark?.trim()) {
    lines.push(`Landmark: ${opts.landmark.trim()}`);
  }
  if (opts.locationDescription?.trim()) {
    lines.push(`Location Note: ${opts.locationDescription.trim()}`);
  }
  if (
    typeof opts.latitude === 'number' &&
    typeof opts.longitude === 'number' &&
    Number.isFinite(opts.latitude) &&
    Number.isFinite(opts.longitude)
  ) {
    lines.push(`GPS: ${opts.latitude.toFixed(6)}, ${opts.longitude.toFixed(6)}`);
    lines.push(
      `Maps: https://www.google.com/maps/dir/?api=1&destination=${opts.latitude.toFixed(6)},${opts.longitude.toFixed(6)}`
    );
  }
  if (opts.instructions?.trim()) {
    lines.push(`Instructions: ${opts.instructions.trim()}`);
  }
  if (typeof opts.amountToCollectMinor === 'number' && opts.amountToCollectMinor > 0) {
    const kes = (opts.amountToCollectMinor / 100).toLocaleString('en-KE', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    lines.push(`Amount to Collect: KES ${kes}`);
  }
  if (opts.offlinePendingSync) {
    lines.push('Note: This assignment was saved on this device and is waiting to upload.');
  }
  return lines.join('\n');
}

export interface DeliverPinHostBridge {
  isPackageInstalled?: (pkg: string) => boolean;
  openWhatsApp?: (url: string, pkg: string) => boolean;
  openMapsNavigation?: (url: string) => boolean;
  exitApp?: () => void;
}

export function getDeliverPinHost(): DeliverPinHostBridge | null {
  if (typeof window === 'undefined') return null;
  const host = (window as unknown as { DeliverPinHost?: DeliverPinHostBridge }).DeliverPinHost;
  return host ?? null;
}

export function getAvailableWhatsAppApps(): { whatsapp: boolean; whatsappBusiness: boolean; isAndroidHost: boolean } {
  const host = getDeliverPinHost();
  if (!host?.isPackageInstalled) {
    return { whatsapp: false, whatsappBusiness: false, isAndroidHost: false };
  }
  try {
    return {
      whatsapp: Boolean(host.isPackageInstalled('com.whatsapp')),
      whatsappBusiness: Boolean(host.isPackageInstalled('com.whatsapp.w4b')),
      isAndroidHost: true,
    };
  } catch {
    return { whatsapp: false, whatsappBusiness: false, isAndroidHost: false };
  }
}

export interface OpenWhatsAppResult {
  opened: boolean;
  usedApp: 'whatsapp' | 'whatsapp_business' | 'web' | 'none';
  fallbackNotice?: string;
}

export function openWhatsAppUrl(
  url: string,
  target: 'whatsapp' | 'whatsapp_business' | 'auto' = 'auto'
): OpenWhatsAppResult {
  const trimmed = url.trim();
  if (!trimmed.startsWith('https://wa.me/') && !trimmed.startsWith('https://api.whatsapp.com/')) {
    return { opened: false, usedApp: 'none', fallbackNotice: 'Invalid WhatsApp link.' };
  }
  const host = getDeliverPinHost();
  if (host?.openWhatsApp && target !== 'auto') {
    const pkg = target === 'whatsapp_business' ? 'com.whatsapp.w4b' : 'com.whatsapp';
    try {
      const launched = host.openWhatsApp(trimmed, pkg);
      if (launched) {
        return { opened: true, usedApp: target };
      }
      const otherTarget: 'whatsapp' | 'whatsapp_business' =
        target === 'whatsapp_business' ? 'whatsapp' : 'whatsapp_business';
      const otherPkg = otherTarget === 'whatsapp_business' ? 'com.whatsapp.w4b' : 'com.whatsapp';
      if (host.isPackageInstalled?.(otherPkg) && host.openWhatsApp(trimmed, otherPkg)) {
        return {
          opened: true,
          usedApp: otherTarget,
          fallbackNotice:
            target === 'whatsapp_business'
              ? 'WhatsApp Business is not installed. Opened in WhatsApp instead.'
              : 'WhatsApp is not installed. Opened in WhatsApp Business instead.',
        };
      }
    } catch {
      // Fall through to standard link opening below
    }
  }
  if (typeof window !== 'undefined') {
    window.open(trimmed, '_blank', 'noopener,noreferrer');
    return { opened: true, usedApp: 'web' };
  }
  return { opened: false, usedApp: 'none' };
}

export function haversineDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

export interface ParsedCoordinates {
  latitude: number;
  longitude: number;
}

/**
 * Parses raw "lat, lng" pairs or pasted Google Maps / OpenStreetMap URLs.
 * Returns null if invalid or out of valid WGS84 bounds.
 */
export function parseCoordinatesOrMapsUrl(input: string): ParsedCoordinates | null {
  const raw = input.trim();
  if (!raw) return null;

  const isValidLatLng = (lat: number, lng: number) =>
    Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;

  // Pattern 1: Exact pinned place Google Maps !3dLAT!4dLNG (must precede viewport @lat,lng)
  const placeMatch = raw.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
  if (placeMatch) {
    const lat = parseFloat(placeMatch[1]);
    const lng = parseFloat(placeMatch[2]);
    if (isValidLatLng(lat, lng)) return { latitude: lat, longitude: lng };
  }

  // Pattern 2: query=lat,lng or q=lat,lng or ll=lat,lng or destination=lat,lng
  const queryMatch = raw.match(/[?&](?:q|query|ll|destination)=(-?\d+(?:\.\d+)?)(?:%2C|,)\s*(-?\d+(?:\.\d+)?)/i);
  if (queryMatch) {
    const lat = parseFloat(queryMatch[1]);
    const lng = parseFloat(queryMatch[2]);
    if (isValidLatLng(lat, lng)) return { latitude: lat, longitude: lng };
  }

  // Pattern 3: OpenStreetMap #map=zoom/lat/lng
  const osmMatch = raw.match(/#map=\d+(?:\.\d+)?\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)/i);
  if (osmMatch) {
    const lat = parseFloat(osmMatch[1]);
    const lng = parseFloat(osmMatch[2]);
    if (isValidLatLng(lat, lng)) return { latitude: lat, longitude: lng };
  }

  // Pattern 4: Google Maps viewport @lat,lng fallback
  const atMatch = raw.match(/@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/);
  if (atMatch) {
    const lat = parseFloat(atMatch[1]);
    const lng = parseFloat(atMatch[2]);
    if (isValidLatLng(lat, lng)) return { latitude: lat, longitude: lng };
  }

  // Pattern 5: Plain "lat, lng" or "lat lng"
  const plainMatch = raw.match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/);
  if (plainMatch) {
    const lat = parseFloat(plainMatch[1]);
    const lng = parseFloat(plainMatch[2]);
    if (isValidLatLng(lat, lng)) return { latitude: lat, longitude: lng };
  }

  return null;
}

export function formatCoords(lat: number | null, lng: number | null): string {
  if (lat === null || lng === null || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    return 'No coordinates';
  }
  return `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
}

export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'DP';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}
