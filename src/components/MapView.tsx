import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';

export interface MapMarkerItem {
  id: string;
  latitude: number;
  longitude: number;
  title: string;
  subtitle?: string;
  variant: 'customer' | 'verified' | 'depot' | 'stop' | 'device';
  stopNumber?: number;
}

interface MapViewProps {
  markers?: MapMarkerItem[];
  routeGeometry?: [number, number][];
  draggablePin?: { latitude: number; longitude: number } | null;
  onPinMove?: (lat: number, lng: number) => void;
  allowTapToPlace?: boolean;
  heightClass?: string;
  interactive?: boolean;
  showRecenterButton?: boolean;
  devicePosition?: { latitude: number; longitude: number } | null;
  deviceAccuracyMeters?: number | null;
  geofenceCircle?: {
    latitude: number;
    longitude: number;
    radiusMeters: number;
    variant?: 'default' | 'approaching' | 'arrived' | 'weak';
  } | null;
  onMarkerClick?: (id: string) => void;
  className?: string;
}

// Purely visual regional framing when no markers or GPS fix exist yet.
// Never saved as a user, customer, or depot coordinate.
const EMPTY_MAP_VIEW: { center: [number, number]; zoom: number } = {
  center: [0.35, 37.9],
  zoom: 6,
};

function createMarkerIcon(marker: MapMarkerItem): L.DivIcon {
  if (marker.variant === 'device') {
    return L.divIcon({
      className: 'dp-pin-marker',
      iconSize: [18, 18],
      iconAnchor: [9, 9],
      html: `<div style="width:18px;height:18px;border-radius:9999px;background:#2563EB;border:3px solid #FFFFFF;box-shadow:0 2px 6px rgba(10,28,63,0.35);"></div>`,
    });
  }
  if (marker.variant === 'depot') {
    return L.divIcon({
      className: 'dp-pin-marker',
      iconSize: [32, 32],
      iconAnchor: [16, 16],
      html: `<div style="width:32px;height:32px;border-radius:8px;background:#0A1C3F;border:2.5px solid #FFFFFF;color:#FF6B00;font-weight:700;font-size:13px;display:flex;align-items:center;justify-content:center;box-shadow:0 3px 10px rgba(10,28,63,0.38);">D</div>`,
    });
  }
  if (marker.variant === 'stop') {
    const label = marker.stopNumber ?? '•';
    return L.divIcon({
      className: 'dp-pin-marker',
      iconSize: [28, 28],
      iconAnchor: [14, 14],
      html: `<div style="width:28px;height:28px;border-radius:9999px;background:#FF6B00;border:2.5px solid #FFFFFF;color:#0A1C3F;font-weight:700;font-size:12px;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(10,28,63,0.3);">${label}</div>`,
    });
  }
  const color = marker.variant === 'verified' ? '#0D9488' : '#FF6B00';
  return L.divIcon({
    className: 'dp-pin-marker',
    iconSize: [28, 36],
    iconAnchor: [14, 34],
    popupAnchor: [0, -30],
    html: `<svg width="28" height="36" viewBox="0 0 28 36" fill="none" xmlns="http://www.w3.org/2000/svg" style="filter:drop-shadow(0 2px 4px rgba(10,28,63,0.32));">
      <path d="M14 1C6.82 1 1 6.82 1 14c0 9.1 11.4 19.6 12.15 20.28a1.25 1.25 0 0 0 1.7 0C15.6 33.6 27 23.1 27 14 27 6.82 21.18 1 14 1Z" fill="${color}" stroke="#FFFFFF" stroke-width="2"/>
      <circle cx="14" cy="14" r="5" fill="#0A1C3F"/>
    </svg>`,
  });
}

function createDraggableIcon(): L.DivIcon {
  return L.divIcon({
    className: 'dp-pin-marker',
    iconSize: [34, 42],
    iconAnchor: [17, 40],
    html: `<svg width="34" height="42" viewBox="0 0 28 36" fill="none" xmlns="http://www.w3.org/2000/svg" style="filter:drop-shadow(0 3px 6px rgba(10,28,63,0.4));cursor:grab;">
      <path d="M14 1C6.82 1 1 6.82 1 14c0 9.1 11.4 19.6 12.15 20.28a1.25 1.25 0 0 0 1.7 0C15.6 33.6 27 23.1 27 14 27 6.82 21.18 1 14 1Z" fill="#FF6B00" stroke="#0A1C3F" stroke-width="2"/>
      <circle cx="14" cy="14" r="5" fill="#FFFFFF"/>
    </svg>`,
  });
}

export const MapView: React.FC<MapViewProps> = ({
  markers = [],
  routeGeometry,
  draggablePin,
  onPinMove,
  allowTapToPlace = false,
  heightClass = 'h-72',
  interactive = true,
  devicePosition,
  deviceAccuracyMeters,
  geofenceCircle,
  onMarkerClick,
  className = '',
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const draggableMarkerRef = useRef<L.Marker | null>(null);
  const routeLayerRef = useRef<L.Polyline | null>(null);
  const onPinMoveRef = useRef(onPinMove);
  const onMarkerClickRef = useRef(onMarkerClick);
  const [tileErrors, setTileErrors] = useState(0);

  onPinMoveRef.current = onPinMove;
  onMarkerClickRef.current = onMarkerClick;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: EMPTY_MAP_VIEW.center,
      zoom: EMPTY_MAP_VIEW.zoom,
      zoomControl: interactive,
      dragging: interactive,
      scrollWheelZoom: interactive,
      doubleClickZoom: interactive,
      touchZoom: interactive,
      attributionControl: true,
    });

    const tileLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap',
      crossOrigin: true,
    });
    tileLayer.on('tileerror', () => {
      setTileErrors((prev) => Math.min(prev + 1, 20));
    });
    tileLayer.on('tileload', () => {
      setTileErrors(0);
    });
    tileLayer.addTo(map);

    layerGroupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    if (allowTapToPlace) {
      map.on('click', (e: L.LeafletMouseEvent) => {
        if (onPinMoveRef.current) {
          onPinMoveRef.current(e.latlng.lat, e.latlng.lng);
        }
      });
    }

    // Ensure Leaflet sizes correctly after modal/tab transitions and container resizes
    const resizeTimer = window.setTimeout(() => {
      map.invalidateSize();
    }, 180);

    let rafId: number | null = null;
    const ro =
      typeof ResizeObserver !== 'undefined' && containerRef.current
        ? new ResizeObserver(() => {
            if (rafId !== null) window.cancelAnimationFrame(rafId);
            rafId = window.requestAnimationFrame(() => {
              map.invalidateSize({ animate: false });
            });
          })
        : null;
    if (ro && containerRef.current) {
      ro.observe(containerRef.current);
    }

    return () => {
      window.clearTimeout(resizeTimer);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
      draggableMarkerRef.current = null;
      routeLayerRef.current = null;
    };
  }, [interactive, allowTapToPlace]);

  // Update markers & fit bounds
  useEffect(() => {
    const map = mapRef.current;
    const group = layerGroupRef.current;
    if (!map || !group) return;

    group.clearLayers();
    const boundsPoints: [number, number][] = [];

    for (const m of markers) {
      if (!Number.isFinite(m.latitude) || !Number.isFinite(m.longitude)) continue;
      const lm = L.marker([m.latitude, m.longitude], { icon: createMarkerIcon(m) });
      const popupEl = document.createElement('div');
      popupEl.style.minWidth = '140px';
      popupEl.style.fontFamily = 'Plus Jakarta Sans, sans-serif';
      const titleEl = document.createElement('div');
      titleEl.style.fontWeight = '700';
      titleEl.style.fontSize = '0.8125rem';
      titleEl.style.color = '#0A1C3F';
      titleEl.textContent = m.title;
      popupEl.appendChild(titleEl);
      if (m.subtitle) {
        const subEl = document.createElement('div');
        subEl.style.fontSize = '0.6875rem';
        subEl.style.color = '#64748B';
        subEl.style.marginTop = '2px';
        subEl.textContent = m.subtitle;
        popupEl.appendChild(subEl);
      }
      lm.bindPopup(popupEl);
      if (onMarkerClickRef.current) {
        lm.on('click', () => onMarkerClickRef.current?.(m.id));
      }
      lm.addTo(group);
      boundsPoints.push([m.latitude, m.longitude]);
    }

    if (geofenceCircle && Number.isFinite(geofenceCircle.latitude) && Number.isFinite(geofenceCircle.longitude) && geofenceCircle.radiusMeters > 0) {
      const colors =
        geofenceCircle.variant === 'arrived'
          ? { stroke: '#0D9488', fill: '#14B8A6' }
          : geofenceCircle.variant === 'approaching'
            ? { stroke: '#FF6B00', fill: '#FF6B00' }
            : geofenceCircle.variant === 'weak'
              ? { stroke: '#D97706', fill: '#F59E0B' }
              : { stroke: '#0A1C3F', fill: '#0A1C3F' };
      L.circle([geofenceCircle.latitude, geofenceCircle.longitude], {
        radius: geofenceCircle.radiusMeters,
        color: colors.stroke,
        weight: 2,
        dashArray: geofenceCircle.variant === 'arrived' ? undefined : '6 5',
        fillColor: colors.fill,
        fillOpacity: 0.14,
      }).addTo(group);
      boundsPoints.push([geofenceCircle.latitude, geofenceCircle.longitude]);
    }

    if (devicePosition && Number.isFinite(devicePosition.latitude)) {
      if (typeof deviceAccuracyMeters === 'number' && Number.isFinite(deviceAccuracyMeters) && deviceAccuracyMeters > 0) {
        L.circle([devicePosition.latitude, devicePosition.longitude], {
          radius: Math.min(deviceAccuracyMeters, 500),
          color: '#2563EB',
          weight: 1,
          fillColor: '#3B82F6',
          fillOpacity: 0.12,
        }).addTo(group);
      }
      L.marker([devicePosition.latitude, devicePosition.longitude], {
        icon: createMarkerIcon({
          id: 'device_self',
          latitude: devicePosition.latitude,
          longitude: devicePosition.longitude,
          title: 'Your device',
          variant: 'device',
        }),
      }).addTo(group);
      boundsPoints.push([devicePosition.latitude, devicePosition.longitude]);
    }

    // Only auto-fit when not dragging a pin
    if (!draggablePin && (!routeGeometry || routeGeometry.length === 0)) {
      if (boundsPoints.length === 1) {
        map.setView(boundsPoints[0], 16, { animate: false });
      } else if (boundsPoints.length > 1) {
        map.fitBounds(L.latLngBounds(boundsPoints), { padding: [36, 36], maxZoom: 16 });
      }
    }
  }, [markers, devicePosition, deviceAccuracyMeters, geofenceCircle, draggablePin, routeGeometry]);

  // Update draggable pin
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!draggablePin) {
      if (draggableMarkerRef.current) {
        draggableMarkerRef.current.remove();
        draggableMarkerRef.current = null;
      }
      return;
    }

    const pos: [number, number] = [draggablePin.latitude, draggablePin.longitude];
    if (!draggableMarkerRef.current) {
      const marker = L.marker(pos, {
        draggable: Boolean(onPinMove),
        icon: createDraggableIcon(),
      }).addTo(map);
      marker.on('dragend', () => {
        const ll = marker.getLatLng();
        onPinMoveRef.current?.(ll.lat, ll.lng);
      });
      draggableMarkerRef.current = marker;
      map.setView(pos, Math.max(map.getZoom(), 16), { animate: false });
    } else {
      draggableMarkerRef.current.setLatLng(pos);
      if (!map.getBounds().pad(-0.15).contains(pos)) {
        map.panTo(pos, { animate: true });
      }
    }
  }, [draggablePin, onPinMove]);

  // Update route geometry
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (routeLayerRef.current) {
      routeLayerRef.current.remove();
      routeLayerRef.current = null;
    }

    if (routeGeometry && routeGeometry.length > 1) {
      const line = L.polyline(routeGeometry, {
        color: '#0A1C3F',
        weight: 4,
        opacity: 0.9,
      }).addTo(map);
      routeLayerRef.current = line;
      map.fitBounds(line.getBounds(), { padding: [36, 36], maxZoom: 16 });
    }
  }, [routeGeometry]);

  return (
    <div className={`relative isolate z-0 w-full ${heightClass} rounded-[20px] overflow-hidden border border-white/80 dark:border-white/15 shadow-[0_12px_32px_-12px_rgba(10,28,63,0.22)] bg-slate-100 ${className}`}>
      <div ref={containerRef} className="w-full h-full" />
      {tileErrors >= 4 && (
        <div className="absolute top-2.5 left-2.5 right-2.5 z-[400] dp-glass-frosted rounded-2xl px-3.5 py-2.5 text-xs font-medium text-[#0A1C3F]">
          Map tiles could not load. Saved coordinates and pins remain intact—download region tiles in Account → Settings → Download Maps when online.
        </div>
      )}
    </div>
  );
};
