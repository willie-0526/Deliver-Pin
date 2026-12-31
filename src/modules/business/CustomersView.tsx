import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Camera,
  CheckCircle2,
  Crosshair,
  Edit3,
  History,
  List,
  Loader2,
  Map as MapIcon,
  MapPin,
  MessageCircle,
  Navigation,
  Phone,
  Plus,
  Search,
  Share2,
  Trash2,
} from 'lucide-react';
import { GlassSelect } from '../../components/GlassSelect';
import { LocationPhotoField, type PendingLocationPhoto } from '../../components/LocationPhotoField';
import { MapView, type MapMarkerItem } from '../../components/MapView';
import { ModalSheet } from '../../components/ModalSheet';
import {
  CustomerLocationBanner,
  CustomerLocationThumbnail,
  PhotoViewerModal,
} from '../../components/PhotoViewerModal';
import { ShareLocationModal } from '../../components/ShareLocationModal';
import { useApp } from '../../core/AppContext';
import { appNavigationManager } from '../../core/navigation/hierarchicalNavigation';
import { captureFreshGpsFix } from '../../core/gps';
import { formatMoney } from '../../core/money';
import {
  buildNavigationHref,
  buildTelHref,
  buildWhatsAppHref,
  formatCoords,
  getInitials,
  haversineDistanceMeters,
  normalizeKenyanPhone,
  openWhatsAppUrl,
  parseCoordinatesOrMapsUrl,
} from '../../core/phone';
import { searchPlaces, type GeocodingResult } from '../../core/routing';
import type {
  Customer,
  CustomerCategory,
  CustomerLocationHistory,
  PinLabel,
} from '../../core/types';
import { clampString, generateId, LIMITS } from '../../core/validation';

const CUSTOMER_TAGS = ['Regular Customer', 'Wholesale', 'VIP', 'Credit'] as const;
const PIN_LABELS: PinLabel[] = ['Shop', 'Main entrance', 'Gate', 'Home', 'Warehouse', 'Other'];

const CATEGORIES: CustomerCategory[] = [
  'Regular Customer',
  'Wholesale',
  'VIP',
  'Credit',
  'Shop',
  'Home',
  'Office',
  'Other',
];

const FILTER_TABS = ['All', 'Pinned', 'Needs Pin', 'Regular Customer', 'Wholesale', 'VIP', 'Credit'] as const;

interface CustomersViewProps {
  onOpenPinHere: () => void;
  selectedCustomer: Customer | null;
  onSelectCustomer: (c: Customer | null) => void;
  onCreateOrderForCustomer: (c: Customer) => void;
  initialSearch?: string;
  onClearInitialSearch?: () => void;
}

export const CustomersView: React.FC<CustomersViewProps> = ({
  onOpenPinHere,
  selectedCustomer,
  onSelectCustomer,
  onCreateOrderForCustomer,
  initialSearch,
  onClearInitialSearch,
}) => {
  const {
    customers,
    deliveries,
    sales,
    workspaceId,
    user,
    permissions,
    settings,
    saveCustomer,
    removeCustomer,
    getCustomerHistory,
    triggerOpenAuthInvite,
  } = useApp();

  const [viewMode, setViewMode] = useState<'list' | 'map'>('list');
  const [search, setSearch] = useState(initialSearch || '');
  const [activeFilter, setActiveFilter] = useState<(typeof FILTER_TABS)[number]>('All');
  const [visibleCount, setVisibleCount] = useState(40);

  useEffect(() => {
    setVisibleCount(40);
  }, [search, activeFilter]);

  useEffect(() => {
    if (initialSearch !== undefined && initialSearch.length > 0) {
      setSearch(initialSearch);
      setViewMode('list');
      onClearInitialSearch?.();
    }
  }, [initialSearch, onClearInitialSearch]);

  const [newOpen, setNewOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editFocusGps, setEditFocusGps] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [historyRows, setHistoryRows] = useState<CustomerLocationHistory[]>([]);
  const [shareTarget, setShareTarget] = useState<Customer | null>(null);
  const [photoViewerTarget, setPhotoViewerTarget] = useState<Customer | null>(null);
  const [devicePos, setDevicePos] = useState<{ latitude: number; longitude: number } | null>(null);
  const detailHeaderBarRef = useRef<HTMLDivElement | null>(null);
  const detailHeroRef = useRef<HTMLDivElement | null>(null);
  const detailCompactAvatarRef = useRef<HTMLDivElement | null>(null);
  const detailCompactTitleRef = useRef<HTMLSpanElement | null>(null);
  const detailDefaultTitleRef = useRef<HTMLHeadingElement | null>(null);

  useEffect(() => {
    if (!selectedCustomer) return;
    const scroller = detailHeaderBarRef.current?.closest('main') as HTMLElement | null;
    if (!scroller) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    let rafId: number | null = null;

    const applyProgress = () => {
      rafId = null;
      const scrollTop = Math.max(0, scroller.scrollTop);
      const progress = prefersReduced
        ? scrollTop > 60
          ? 1
          : 0
        : Math.max(0, Math.min(1, scrollTop / 120));

      if (detailHeroRef.current) {
        detailHeroRef.current.style.opacity = String(Math.max(0, 1 - progress * 1.25));
        detailHeroRef.current.style.transform = prefersReduced
          ? 'none'
          : `translate3d(0, ${(-progress * 18).toFixed(2)}px, 0) scale(${(1 - progress * 0.24).toFixed(3)})`;
      }
      if (detailCompactAvatarRef.current) {
        detailCompactAvatarRef.current.style.opacity = String(Math.max(0, (progress - 0.35) / 0.65));
        detailCompactAvatarRef.current.style.transform = prefersReduced
          ? 'none'
          : `scale(${(0.75 + progress * 0.25).toFixed(3)})`;
      }
      if (detailCompactTitleRef.current) {
        detailCompactTitleRef.current.style.opacity = String(Math.max(0, (progress - 0.3) / 0.7));
        detailCompactTitleRef.current.style.transform = prefersReduced
          ? 'none'
          : `translate3d(0, ${((1 - progress) * 8).toFixed(2)}px, 0)`;
      }
      if (detailDefaultTitleRef.current) {
        detailDefaultTitleRef.current.style.opacity = String(Math.max(0, 1 - progress * 1.6));
      }
    };

    const onScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(applyProgress);
    };

    applyProgress();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [selectedCustomer]);

  // New customer form state
  const [newName, setNewName] = useState('');
  const [newBusiness, setNewBusiness] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newArea, setNewArea] = useState('');
  const [newCategory, setNewCategory] = useState<CustomerCategory>('Regular Customer');
  const [newNotes, setNewNotes] = useState('');
  const [newSaving, setNewSaving] = useState(false);
  const [newError, setNewError] = useState<string | null>(null);

  const duplicateMatches = useMemo(() => {
    const normName = newName.trim().toLowerCase();
    const normPhone = normalizeKenyanPhone(newPhone.trim());
    if (!normName && !normPhone) return [];
    return customers.filter((c) => {
      const sameName = normName.length >= 2 && c.name.trim().toLowerCase() === normName;
      const samePhone = normPhone.length >= 9 && normalizeKenyanPhone(c.phone) === normPhone;
      return sameName || samePhone;
    });
  }, [customers, newName, newPhone]);

  const filteredCustomers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return customers.filter((c) => {
      if (activeFilter === 'Pinned' && !c.hasPin) return false;
      if (activeFilter === 'Needs Pin' && c.hasPin) return false;
      if (
        activeFilter !== 'All' &&
        activeFilter !== 'Pinned' &&
        activeFilter !== 'Needs Pin' &&
        c.category !== activeFilter
      ) {
        return false;
      }
      if (!q) return true;
      return [
        c.name,
        c.businessName,
        c.phone,
        c.alternativePhone,
        c.neighbourhood,
        c.physicalAddress,
        c.landmark,
        ...(c.tags || []),
      ]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [customers, search, activeFilter]);

  const mapMarkers: MapMarkerItem[] = useMemo(
    () =>
      filteredCustomers
        .filter((c) => c.hasPin && c.latitude !== null && c.longitude !== null)
        .map((c) => ({
          id: c.id,
          latitude: c.latitude!,
          longitude: c.longitude!,
          title: c.name,
          subtitle: c.neighbourhood || c.category,
          variant: 'verified',
        })),
    [filteredCustomers]
  );

  const handleEnableMapLocation = async () => {
    const res = await captureFreshGpsFix();
    if (res.fix) {
      setDevicePos({ latitude: res.fix.latitude, longitude: res.fix.longitude });
    }
  };

  const handleCreateCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setNewSaving(true);
    setNewError(null);
    try {
      const now = Date.now();
      const customer: Customer = {
        id: generateId('cust'),
        businessId: workspaceId,
        name: clampString(newName, LIMITS.NAME_MAX),
        businessName: clampString(newBusiness, LIMITS.NAME_MAX),
        phone: normalizeKenyanPhone(clampString(newPhone, LIMITS.PHONE_MAX)),
        alternativePhone: '',
        email: '',
        category: newCategory,
        notes: clampString(newNotes, LIMITS.NOTES_MAX),
        tags: [],
        hasPin: false,
        latitude: null,
        longitude: null,
        accuracyMeters: null,
        locationSource: null,
        pinLabel: 'Shop',
        physicalAddress: '',
        neighbourhood: clampString(newArea, LIMITS.NAME_MAX),
        landmark: '',
        locationDescription: '',
        outstandingBalanceMinor: 0,
        createdAt: now,
        updatedAt: now,
        createdBy: user?.uid || 'local',
        updatedBy: user?.uid || 'local',
        version: 1,
      };
      const result = await saveCustomer(customer);
      setNewOpen(false);
      setNewName('');
      setNewBusiness('');
      setNewPhone('');
      setNewArea('');
      setNewNotes('');
      onSelectCustomer(result.customer);
      triggerOpenAuthInvite(result.customer.name);
    } catch (err) {
      setNewError(err instanceof Error ? err.message : 'Unable to save customer. Please try again.');
    } finally {
      setNewSaving(false);
    }
  };

  const openShareModal = (c: Customer) => {
    if (!c.hasPin || c.latitude === null || c.longitude === null) return;
    setShareTarget(c);
  };

  const openHistory = async (customerId: string) => {
    const rows = await getCustomerHistory(customerId);
    setHistoryRows(rows);
    setHistoryOpen(true);
  };

  const openEditModal = (focusGps = false) => {
    setEditFocusGps(focusGps);
    setEditOpen(true);
  };

  // --- Customer Details View (matches DeliverPin visual reference) ---
  if (selectedCustomer) {
    const liveCustomer = customers.find((c) => c.id === selectedCustomer.id) || selectedCustomer;
    const customerDeliveries = deliveries.filter((d) => d.customerId === liveCustomer.id);
    const customerSales = sales.filter((s) => s.customerId === liveCustomer.id);

    return (
      <div className="flex flex-col min-h-full">
        <div
          ref={detailHeaderBarRef}
          className="sticky top-0 z-30 px-2.5 pt-2 pb-2 lg:px-3 lg:pt-3 dp-sticky-scrim"
        >
        <div className="rounded-[22px] dp-glass-navy text-white px-3.5 sm:px-5 pt-[max(0.75rem,env(safe-area-inset-top,0px))] pb-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => {
                appNavigationManager.resolveBack();
              }}
              className="min-w-[38px] min-h-[38px] flex items-center justify-center rounded-full bg-white/10 border border-white/18 hover:bg-white/20 transition-colors shrink-0"
              aria-label="Back to customers"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="relative flex items-center min-w-0 flex-1 h-9">
              <h2
                ref={detailDefaultTitleRef}
                className="text-base font-bold tracking-tight truncate will-change-[opacity]"
              >
                Customer Details
              </h2>
              <div className="absolute inset-0 flex items-center gap-2 min-w-0 pointer-events-none">
                <div
                  ref={detailCompactAvatarRef}
                  style={{ opacity: 0 }}
                  className="w-8 h-8 rounded-full bg-white/18 border border-white/30 flex items-center justify-center text-xs font-bold text-white shrink-0 will-change-transform"
                >
                  {getInitials(liveCustomer.name)}
                </div>
                <span
                  ref={detailCompactTitleRef}
                  style={{ opacity: 0 }}
                  className="text-sm font-bold tracking-tight truncate text-white will-change-[opacity,transform]"
                >
                  {liveCustomer.name}
                </span>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {permissions.canManageCustomers && (
              <button
                type="button"
                onClick={() => openEditModal(false)}
                className="inline-flex items-center gap-1.5 min-h-[36px] px-3.5 rounded-full dp-glass-orange-cta text-xs font-bold"
              >
                <Edit3 className="w-3.5 h-3.5" />
                Edit
              </button>
            )}
            {permissions.canManageOrders && (
              <button
                type="button"
                onClick={() => onCreateOrderForCustomer(liveCustomer)}
                className="min-w-[38px] min-h-[38px] flex items-center justify-center rounded-full bg-white/12 border border-white/20 hover:bg-white/22 transition-colors"
                aria-label="New delivery for customer"
              >
                <Plus className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
        </div>

        <div className="max-w-3xl w-full mx-auto px-4 sm:px-6 py-6 space-y-5">
          {/* Identity header — collapses smoothly into sticky bar on scroll */}
          <div
            ref={detailHeroRef}
            className="flex flex-col items-center text-center origin-top will-change-[opacity,transform]"
          >
            <div className="relative w-20 h-20 rounded-full dp-glass-prominent ring-2 ring-white/90 dark:ring-white/25 flex items-center justify-center text-xl font-bold text-[#0A1C3F]">
              {getInitials(liveCustomer.name)}
              {liveCustomer.hasPin && (
                <span className="absolute -bottom-0.5 -right-0.5 w-7 h-7 rounded-full bg-gradient-to-b from-[#14B8A6] to-[#0D9488] text-white flex items-center justify-center ring-2 ring-white dark:ring-[#0A1C3F] shadow-md">
                  <CheckCircle2 className="w-4 h-4" />
                </span>
              )}
            </div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#0A1C3F] mt-3.5">{liveCustomer.name}</h1>
            <p className="text-xs text-slate-600 mt-0.5">
              {[liveCustomer.businessName, liveCustomer.neighbourhood, liveCustomer.category].filter(Boolean).join(' · ')}
            </p>
            {liveCustomer.tags && liveCustomer.tags.length > 0 && (
              <div className="flex flex-wrap justify-center gap-1.5 mt-2.5">
                {liveCustomer.tags.map((tag) => (
                  <span
                    key={tag}
                    className="px-3 py-1 rounded-full dp-glass-clear text-slate-700 dark:text-slate-200 text-[0.6875rem] font-semibold"
                  >
                    {tag}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Contact & address lines */}
          <div className="dp-glass-prominent rounded-[24px] p-4 sm:p-5 space-y-3">
            {liveCustomer.phone && (
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  <Phone className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
                  <div>
                    <p className="text-sm font-semibold text-[#0A1C3F] tabular-nums">{liveCustomer.phone}</p>
                    {liveCustomer.alternativePhone && (
                      <p className="text-xs text-slate-500 tabular-nums">Alt: {liveCustomer.alternativePhone}</p>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const pref = settings?.preferredWhatsAppApp || 'ask';
                    openWhatsAppUrl(
                      buildWhatsAppHref(liveCustomer.phone),
                      pref === 'ask' ? 'auto' : pref
                    );
                  }}
                  className="w-10 h-10 rounded-full dp-glass-verified flex items-center justify-center hover:brightness-95 transition-all"
                  aria-label="WhatsApp"
                >
                  <MessageCircle className="w-4 h-4" />
                </button>
              </div>
            )}

            <div className="flex items-start gap-2.5">
              <MapPin className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
              <div className="text-xs text-slate-600 space-y-0.5">
                {liveCustomer.physicalAddress && (
                  <p className="text-sm font-medium text-[#0A1C3F]">{liveCustomer.physicalAddress}</p>
                )}
                {liveCustomer.landmark && <p>{liveCustomer.landmark}</p>}
                {liveCustomer.locationDescription && <p>{liveCustomer.locationDescription}</p>}
                {liveCustomer.neighbourhood && !liveCustomer.physicalAddress && (
                  <p className="text-sm font-medium text-[#0A1C3F]">{liveCustomer.neighbourhood}</p>
                )}
                {liveCustomer.hasPin && (
                  <p className="font-mono text-[0.6875rem] text-slate-500 tabular-nums">
                    {formatCoords(liveCustomer.latitude, liveCustomer.longitude)}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Location status banner & map preview */}
          {liveCustomer.hasPin && liveCustomer.latitude !== null && liveCustomer.longitude !== null ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-[20px] dp-glass-verified text-xs font-semibold">
                <span className="flex items-center gap-1.5 min-w-0 truncate">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span className="truncate">
                    Location Verified
                    {liveCustomer.accuracyMeters ? ` (±${liveCustomer.accuracyMeters} m)` : ''} · {liveCustomer.pinLabel}
                  </span>
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void openHistory(liveCustomer.id)}
                    className="inline-flex items-center gap-1 underline font-bold shrink-0"
                  >
                    <History className="w-3.5 h-3.5" />
                    History
                  </button>
                  {permissions.canManageCustomers && (
                    <button
                      type="button"
                      onClick={() => openEditModal(true)}
                      className="px-3.5 py-1.5 rounded-full dp-glass-navy-cta text-xs font-semibold whitespace-nowrap"
                    >
                      Adjust Pin
                    </button>
                  )}
                </div>
              </div>
              <MapView
                markers={[
                  {
                    id: liveCustomer.id,
                    latitude: liveCustomer.latitude,
                    longitude: liveCustomer.longitude,
                    title: liveCustomer.name,
                    subtitle: liveCustomer.pinLabel,
                    variant: 'verified',
                  },
                ]}
                heightClass="h-52"
                interactive
              />
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3 px-4 py-3 rounded-2xl dp-glass-amber text-xs">
              <span className="flex items-center gap-2 font-semibold">
                <MapPin className="w-4 h-4 text-[#FF6B00] shrink-0" />
                No saved GPS pin yet
              </span>
                {permissions.canManageCustomers && (
                  <button
                    type="button"
                    onClick={() => openEditModal(true)}
                    className="font-bold underline"
                  >
                    Set location
                  </button>
                )}
              </div>
            )}

          {/* Customer Location Photography (separate from initials avatar) */}
          <div className="dp-glass-regular rounded-[24px] p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Camera className="w-4 h-4 text-[#FF6B00] shrink-0" />
                <h3 className="text-xs font-bold text-[#0A1C3F]">Location Photo</h3>
              </div>
              {permissions.canManageCustomers && (
                <button
                  type="button"
                  onClick={() => openEditModal(false)}
                  className="text-xs font-semibold text-[#0A1C3F] underline hover:text-[#FF6B00]"
                >
                  {liveCustomer.locationPhoto ? 'Edit Photo' : 'Add Location Photo'}
                </button>
              )}
            </div>
            {liveCustomer.locationPhoto ? (
              <button
                type="button"
                onClick={() => setPhotoViewerTarget(liveCustomer)}
                className="block w-full text-left rounded-lg overflow-hidden border border-slate-300 bg-white hover:opacity-95 transition-opacity"
              >
                <CustomerLocationBanner
                  photo={liveCustomer.locationPhoto}
                  alt={`${liveCustomer.name} entrance`}
                />
                <div className="px-3 py-2 flex items-center justify-between text-[0.6875rem] text-slate-600">
                  <span>
                    {liveCustomer.locationPhoto.uploadStatus === 'pending_sync'
                      ? 'Saved on this device — uploads automatically when online'
                      : 'Tap to view full screen · uploaded & saved on this device'}
                  </span>
                  <span className="font-semibold text-[#0A1C3F]">View</span>
                </div>
              </button>
            ) : (
              <p className="text-[0.6875rem] text-slate-600">
                No entrance or landmark photo saved yet. Adding one helps riders spot this exact customer quickly.
              </p>
            )}
          </div>

          {/* 4-button glossy Liquid Glass action strip */}
          <div className="grid grid-cols-4 gap-2.5">
            {liveCustomer.hasPin && liveCustomer.latitude !== null && liveCustomer.longitude !== null ? (
              <a
                href={buildNavigationHref(liveCustomer.latitude, liveCustomer.longitude, settings?.navigationApp || 'google_maps')}
                target="_blank"
                rel="noreferrer"
                className="min-h-[62px] rounded-full dp-glass-navy-cta flex flex-col items-center justify-center gap-1 text-[0.6875rem] font-semibold"
              >
                <Navigation className="w-4 h-4" />
                Navigate
              </a>
            ) : (
              <button
                type="button"
                onClick={() => openEditModal(true)}
                className="min-h-[62px] rounded-full dp-glass-orange-cta flex flex-col items-center justify-center gap-1 text-[0.6875rem] font-bold"
              >
                <MapPin className="w-4 h-4" />
                Pin
              </button>
            )}

            <button
              type="button"
              disabled={!liveCustomer.hasPin}
              onClick={() => openShareModal(liveCustomer)}
              className="min-h-[62px] rounded-full dp-glass-control flex flex-col items-center justify-center gap-1 text-[0.6875rem] font-semibold disabled:opacity-45"
            >
              <Share2 className="w-4 h-4" />
              Share
            </button>

            <a
              href={liveCustomer.phone ? buildTelHref(liveCustomer.phone) : undefined}
              onClick={(e) => {
                if (!liveCustomer.phone) e.preventDefault();
              }}
              className={`min-h-[62px] rounded-full flex flex-col items-center justify-center gap-1 text-[0.6875rem] font-semibold ${
                liveCustomer.phone
                  ? 'dp-glass-navy-cta'
                  : 'dp-glass-clear opacity-45 cursor-not-allowed'
              }`}
            >
              <Phone className="w-4 h-4" />
              Call
            </a>

            <a
              href={liveCustomer.phone ? buildWhatsAppHref(liveCustomer.phone) : undefined}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => {
                if (!liveCustomer.phone) e.preventDefault();
              }}
              className={`min-h-[62px] rounded-full flex flex-col items-center justify-center gap-1 text-[0.6875rem] font-semibold ${
                liveCustomer.phone
                  ? 'dp-glass-navy-cta'
                  : 'dp-glass-clear opacity-45 cursor-not-allowed'
              }`}
            >
              <MessageCircle className="w-4 h-4" />
              WhatsApp
            </a>
          </div>

          {/* Outstanding balance & New Delivery */}
          <div className="flex items-center justify-between gap-4 dp-glass-prominent rounded-[24px] p-4 sm:p-5">
            <div>
              <p className="text-xs text-slate-600 font-medium">Outstanding balance</p>
              <p className="text-xl font-bold text-[#0A1C3F] tabular-nums mt-0.5">
                {formatMoney(liveCustomer.outstandingBalanceMinor)}
              </p>
            </div>
            {permissions.canManageOrders && (
              <button
                type="button"
                onClick={() => onCreateOrderForCustomer(liveCustomer)}
                className="min-h-[44px] px-5 rounded-full dp-glass-orange-cta text-sm font-bold whitespace-nowrap shrink-0"
              >
                New Delivery
              </button>
            )}
          </div>

          {/* Saved Locations summary */}
          {liveCustomer.hasPin && liveCustomer.latitude !== null && liveCustomer.longitude !== null && (
            <div className="space-y-2">
              <div className="flex items-center justify-between px-0.5">
                <h3 className="text-sm font-bold text-[#0A1C3F]">Saved Locations (1)</h3>
                <button
                  type="button"
                  onClick={() => void openHistory(liveCustomer.id)}
                  className="text-xs font-semibold text-[#0D9488] hover:underline"
                >
                  View history
                </button>
              </div>
              <div className="dp-glass-regular rounded-[22px] p-4 text-xs space-y-1">
                <p className="font-bold text-[#0A1C3F]">{liveCustomer.pinLabel} · Active</p>
                {(liveCustomer.landmark || liveCustomer.physicalAddress || liveCustomer.neighbourhood) && (
                  <p className="text-slate-600">
                    {liveCustomer.landmark || liveCustomer.physicalAddress || liveCustomer.neighbourhood}
                  </p>
                )}
                <p className="text-[0.6875rem] text-slate-500 tabular-nums">
                  {liveCustomer.accuracyMeters ? `±${liveCustomer.accuracyMeters} m · ` : ''}
                  {liveCustomer.locationSource || 'manual'} · Updated {new Date(liveCustomer.updatedAt).toLocaleDateString()}
                </p>
              </div>
            </div>
          )}

          {/* Recent deliveries */}
          <div className="space-y-2">
            <h3 className="text-sm font-bold text-[#0A1C3F]">Recent Deliveries ({customerDeliveries.length})</h3>
            {customerDeliveries.length === 0 ? (
              <p className="text-xs text-slate-500 py-3 border-t border-slate-100">
                No deliveries recorded yet.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 border-t border-slate-100">
                {customerDeliveries.slice(0, 6).map((d) => (
                  <div key={d.id} className="py-3 flex items-center justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <p className="font-semibold text-[#0A1C3F] capitalize">
                        {d.status === 'completed' ? 'Delivered' : d.status.replace('_', ' ')} ·{' '}
                        <span className="font-normal text-slate-500">
                          {new Date(d.completedAt || d.updatedAt).toLocaleDateString()}
                        </span>
                      </p>
                      <p className="text-slate-500 truncate mt-0.5">
                        {d.deliveryNumber} · {d.assignedToName || 'Unassigned'}
                      </p>
                    </div>
                    {d.amountToCollectMinor > 0 && (
                      <span className="font-bold text-[#0A1C3F] tabular-nums shrink-0">
                        {formatMoney(d.amountToCollectMinor)}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Sales history */}
          {permissions.canManageSales && customerSales.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-sm font-bold text-[#0A1C3F]">Recent Sales ({customerSales.length})</h3>
              <div className="divide-y divide-slate-100 border-t border-slate-100">
                {customerSales.slice(0, 6).map((s) => (
                  <div key={s.id} className="py-3 flex items-center justify-between gap-3 text-xs">
                    <div>
                      <p className="font-semibold text-[#0A1C3F]">{s.saleNumber}</p>
                      <p className="text-slate-500">
                        {new Date(s.createdAt).toLocaleDateString()} · {s.paymentMethod.toUpperCase()}
                      </p>
                    </div>
                    <span className="font-bold text-[#0A1C3F] tabular-nums">{formatMoney(s.totalMinor)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {permissions.canManageCustomers && (
            <div className="pt-4 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setDeleteConfirmOpen(true)}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-600 hover:text-red-700"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete Customer
              </button>
            </div>
          )}
        </div>

        {/* Delete Confirmation Modal */}
        <ModalSheet
          open={deleteConfirmOpen}
          onClose={() => setDeleteConfirmOpen(false)}
          title="Delete Customer?"
          subtitle={`Removes ${liveCustomer.name} from your active directory. Existing delivery records stay intact.`}
          size="sm"
          footer={
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteConfirmOpen(false)}
                className="min-h-[42px] px-4 rounded-full dp-glass-control text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={async () => {
                  setDeleting(true);
                  try {
                    await removeCustomer(liveCustomer.id);
                    setDeleteConfirmOpen(false);
                    onSelectCustomer(null);
                  } finally {
                    setDeleting(false);
                  }
                }}
                className="min-h-[42px] px-5 rounded-full bg-gradient-to-b from-red-500 to-red-600 text-white text-xs font-bold shadow-sm hover:brightness-105 disabled:opacity-50"
              >
                {deleting ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          }
        >
          <p className="text-xs text-slate-600">
            This soft-deletes the customer record so historical sales and locked delivery destinations are preserved.
          </p>
        </ModalSheet>

        {/* Edit Customer Modal with 3-method GPS location editor */}
        <EditCustomerModal
          open={editOpen}
          customer={liveCustomer}
          focusGpsOnOpen={editFocusGps}
          onClose={() => {
            setEditOpen(false);
            setEditFocusGps(false);
          }}
          onSaved={(updated) => {
            onSelectCustomer(updated);
            setEditOpen(false);
            setEditFocusGps(false);
          }}
        />

        {/* Interactive Share Location Sheet */}
        <ShareLocationModal
          open={Boolean(shareTarget)}
          customer={shareTarget}
          onClose={() => setShareTarget(null)}
        />

        {/* Full-screen Location Photo Viewer */}
        {(() => {
          const viewerCustomer = photoViewerTarget
            ? customers.find((c) => c.id === photoViewerTarget.id) || photoViewerTarget
            : null;
          return (
            <PhotoViewerModal
              open={Boolean(viewerCustomer?.locationPhoto)}
              onClose={() => setPhotoViewerTarget(null)}
              title={viewerCustomer?.name || 'Location Photo'}
              subtitle={
                viewerCustomer
                  ? [viewerCustomer.pinLabel, viewerCustomer.landmark || viewerCustomer.neighbourhood]
                      .filter(Boolean)
                      .join(' · ')
                  : undefined
              }
              photo={viewerCustomer?.locationPhoto}
              offlineHint
              onEdit={permissions.canManageCustomers ? () => openEditModal(false) : undefined}
            />
          );
        })()}

        {/* Location History Modal */}
        <ModalSheet
          open={historyOpen}
          onClose={() => setHistoryOpen(false)}
          title="Location History"
          subtitle={`Preserved GPS audit trail for ${liveCustomer.name}`}
          size="md"
        >
          {historyRows.length === 0 ? (
            <p className="text-sm text-slate-500 py-4">No location updates recorded yet.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {historyRows.map((h) => (
                <div key={h.id} className="py-3 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#0A1C3F]">{h.reason}</span>
                    <span className="text-slate-500">{new Date(h.timestamp).toLocaleString()}</span>
                  </div>
                  <p className="font-mono text-[0.6875rem] text-slate-600 tabular-nums">
                    New: {formatCoords(h.newLat, h.newLng)}
                    {h.previousLat !== null && h.previousLng !== null
                      ? ` ← Prev: ${formatCoords(h.previousLat, h.previousLng)}`
                      : ''}
                  </p>
                  <p className="text-[0.6875rem] text-slate-500">
                    Source: {h.source} · By: {h.changedByName}
                  </p>
                </div>
              ))}
            </div>
          )}
        </ModalSheet>
      </div>
    );
  }

  // --- Directory / Map View ---
  return (
    <div className="flex flex-col min-h-full">
      <div className="sticky top-0 z-20 px-3 pt-2.5 pb-2 sm:px-6 lg:px-7 dp-sticky-scrim">
        <div className="dp-glass-header rounded-[22px] px-4 py-3 sm:px-5 space-y-3 max-w-6xl w-full mx-auto">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#0A1C3F]">Customers</h1>
            <p className="text-xs text-slate-600 tabular-nums">
              {customers.length} customers · offline search active
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 p-1 rounded-full dp-glass-clear">
              <button
                type="button"
                aria-pressed={viewMode === 'list'}
                onClick={() => setViewMode('list')}
                className={`inline-flex items-center gap-1.5 min-h-[34px] px-3.5 rounded-full text-xs font-semibold transition-all ${
                  viewMode === 'list' ? 'dp-glass-pill-active' : 'dp-glass-pill-idle'
                }`}
              >
                <List className="w-3.5 h-3.5" />
                List
              </button>
              <button
                type="button"
                aria-pressed={viewMode === 'map'}
                onClick={() => setViewMode('map')}
                className={`inline-flex items-center gap-1.5 min-h-[34px] px-3.5 rounded-full text-xs font-semibold transition-all ${
                  viewMode === 'map' ? 'dp-glass-pill-active' : 'dp-glass-pill-idle'
                }`}
              >
                <MapIcon className="w-3.5 h-3.5" />
                Map
              </button>
            </div>
            {permissions.canManageCustomers && (
              <>
                <button
                  type="button"
                  onClick={onOpenPinHere}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-full dp-glass-orange-cta text-xs font-bold whitespace-nowrap"
                >
                  <MapPin className="w-3.5 h-3.5" />
                  Pin Here
                </button>
                <button
                  type="button"
                  onClick={() => setNewOpen(true)}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-full dp-glass-navy-cta text-xs font-semibold whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add
                </button>
              </>
            )}
          </div>
        </div>

        <div className="relative">
          <Search className="w-4 h-4 text-slate-500 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, phone (07XX or +254), area, landmark or tag..."
            className="w-full h-11 pl-11 pr-4 rounded-full dp-glass-input text-sm"
          />
        </div>

        <div className="flex items-center gap-2 overflow-x-auto pb-1 dp-no-scrollbar">
          {FILTER_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setActiveFilter(tab)}
              className={`min-h-[34px] px-4 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap shrink-0 transition-all ${
                activeFilter === tab
                  ? 'dp-glass-pill-active'
                  : 'dp-glass-pill-idle'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
        </div>
      </div>

      <div className="flex-1 px-4 py-3 sm:px-7 max-w-6xl w-full mx-auto">
        {viewMode === 'map' ? (
          <div className="space-y-3">
            {!devicePos && (
              <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-[22px] dp-glass-amber text-xs">
                <span className="font-medium">Enable location access to see where you are relative to saved customers.</span>
                <button
                  type="button"
                  onClick={() => void handleEnableMapLocation()}
                  className="inline-flex items-center gap-1.5 min-h-[38px] px-4 rounded-full dp-glass-navy-cta font-semibold"
                >
                  <Crosshair className="w-3.5 h-3.5" />
                  Enable Location
                </button>
              </div>
            )}
            <MapView
              markers={mapMarkers}
              devicePosition={devicePos}
              heightClass="h-[520px]"
              onMarkerClick={(id) => {
                const found = customers.find((c) => c.id === id);
                if (found) onSelectCustomer(found);
              }}
            />
            <p className="text-[0.6875rem] text-slate-600 px-1">
              Viewing this map never updates a customer&apos;s saved coordinates. Use Pin Here or Edit Customer to update a location explicitly.
            </p>
          </div>
        ) : filteredCustomers.length === 0 ? (
          <div className="dp-glass-prominent rounded-[26px] p-10 text-center">
            <p className="text-sm font-bold text-[#0A1C3F]">No matching customers</p>
            <p className="text-xs text-slate-600 mt-1">
              Use Pin Here to capture a GPS entrance or Add to create a customer record first.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredCustomers.slice(0, visibleCount).map((c) => (
              <div
                key={c.id}
                className="dp-glass-prominent rounded-[24px] p-4 space-y-3 transition-transform hover:scale-[1.004]"
              >
                <button
                  type="button"
                  onClick={() => onSelectCustomer(c)}
                  className="w-full flex items-center justify-between gap-4 text-left"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-11 h-11 rounded-full bg-white/80 dark:bg-white/10 ring-1 ring-white/90 dark:ring-white/20 shadow-sm text-[#0A1C3F] dark:text-white font-bold text-xs flex items-center justify-center shrink-0">
                      {getInitials(c.name)}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-bold text-[#0A1C3F] truncate">{c.name}</p>
                        <span
                          className={`text-[0.6875rem] font-semibold px-2.5 py-0.5 rounded-full shrink-0 ${
                            c.hasPin ? 'dp-glass-verified' : 'dp-glass-amber'
                          }`}
                        >
                          {c.hasPin ? 'Pinned' : 'Needs Pin'}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 truncate mt-0.5">
                        {[c.phone, c.neighbourhood || c.physicalAddress, c.businessName].filter(Boolean).join(' · ')}
                      </p>
                    </div>
                  </div>
                  {c.locationPhoto && (
                    <CustomerLocationThumbnail
                      photo={c.locationPhoto}
                      alt={`${c.name} location`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setPhotoViewerTarget(c);
                      }}
                      className="w-10 h-10 rounded-xl object-cover ring-1 ring-white/80 dark:ring-white/20 shadow-sm shrink-0 hover:opacity-90"
                    />
                  )}
                  {c.outstandingBalanceMinor > 0 && (
                    <p className="text-xs font-mono font-bold text-red-600 dark:text-red-400 tabular-nums shrink-0 px-2.5 py-1 rounded-full bg-red-50 border border-red-200/80 dark:bg-red-950/40 dark:border-red-800/60">
                      {formatMoney(c.outstandingBalanceMinor)}
                    </p>
                  )}
                </button>

                {/* Inline Go / Share / Call quick actions */}
                <div className="flex items-center gap-2 pt-2.5 border-t border-slate-200/50">
                  {c.hasPin && c.latitude !== null && c.longitude !== null ? (
                    <a
                      href={buildNavigationHref(c.latitude, c.longitude, settings?.navigationApp || 'google_maps')}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-4 rounded-full dp-glass-navy-cta text-xs font-semibold"
                    >
                      <Navigation className="w-3.5 h-3.5" />
                      Go
                    </a>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onSelectCustomer(c)}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[38px] px-4 rounded-full dp-glass-amber text-xs font-semibold"
                    >
                      <MapPin className="w-3.5 h-3.5" />
                      Pin
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={!c.hasPin}
                    onClick={() => openShareModal(c)}
                    className="inline-flex items-center justify-center min-w-[38px] min-h-[38px] rounded-full dp-glass-control disabled:opacity-40"
                    aria-label={`Share ${c.name}'s location`}
                  >
                    <Share2 className="w-4 h-4" />
                  </button>

                  {c.phone && (
                    <a
                      href={buildTelHref(c.phone)}
                      className="inline-flex items-center justify-center min-w-[38px] min-h-[38px] rounded-full dp-glass-control"
                      aria-label={`Call ${c.name}`}
                    >
                      <Phone className="w-4 h-4" />
                    </a>
                  )}
                </div>
              </div>
            ))}
            {filteredCustomers.length > visibleCount && (
              <div className="pt-2 text-center">
                <button
                  type="button"
                  onClick={() => setVisibleCount((prev) => prev + 40)}
                  className="px-5 py-2.5 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F]"
                >
                  Load more ({filteredCustomers.length - visibleCount} remaining)
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Share Location Sheet accessible directly from directory cards */}
      <ShareLocationModal
        open={Boolean(shareTarget)}
        customer={shareTarget}
        onClose={() => setShareTarget(null)}
      />

      {/* Full-screen Location Photo Viewer from list thumbnails */}
      <PhotoViewerModal
        open={Boolean(photoViewerTarget?.locationPhoto)}
        onClose={() => setPhotoViewerTarget(null)}
        title={photoViewerTarget?.name || 'Location Photo'}
        subtitle={photoViewerTarget?.pinLabel}
        photo={photoViewerTarget?.locationPhoto}
        offlineHint
      />

      {/* New Customer Modal */}
      <ModalSheet
        open={newOpen}
        onClose={() => setNewOpen(false)}
        title="New Customer"
        subtitle="Works offline · add a GPS pin anytime"
        footer={
          <button
            type="submit"
            form="new-customer-form"
            disabled={newSaving}
            className="w-full min-h-[46px] rounded-full dp-glass-orange-cta text-sm font-bold"
          >
            {newSaving ? 'Saving...' : 'Save Customer (Works Offline)'}
          </button>
        }
      >
        <form id="new-customer-form" onSubmit={handleCreateCustomer} className="space-y-3.5">
          {newError && (
            <div className="p-3 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-700">
              {newError}
            </div>
          )}
          {duplicateMatches.length > 0 && (
            <div className="p-3.5 rounded-2xl dp-glass-amber text-xs flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-[#FF6B00] shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold">Possible duplicate customer</p>
                <p>
                  Matches existing: {duplicateMatches.slice(0, 3).map((d) => `${d.name}${d.phone ? ` (${d.phone})` : ''}`).join(', ')}. You can still save if this is a different customer.
                </p>
              </div>
            </div>
          )}
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Customer name *</label>
            <input
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. Neema Mini Supermarket"
              className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Business name (optional)</label>
            <input
              type="text"
              value={newBusiness}
              onChange={(e) => setNewBusiness(e.target.value)}
              className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Phone</label>
              <input
                type="tel"
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
                placeholder="07XX XXX XXX"
                className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Area</label>
              <input
                type="text"
                value={newArea}
                onChange={(e) => setNewArea(e.target.value)}
                placeholder="e.g. Westlands"
                className="w-full h-11 px-4 rounded-full dp-glass-input text-sm"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Category</label>
            <GlassSelect
              value={newCategory}
              onChange={(val) => setNewCategory(val as CustomerCategory)}
              ariaLabel="Customer category"
              options={CATEGORIES.map((cat) => ({ value: cat, label: cat }))}
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Notes</label>
            <textarea
              rows={2}
              value={newNotes}
              onChange={(e) => setNewNotes(e.target.value)}
              placeholder="Gate instructions or preferred time"
              className="w-full p-3.5 rounded-2xl dp-glass-input text-sm"
            />
          </div>
        </form>
      </ModalSheet>
    </div>
  );
};

interface EditCustomerModalProps {
  open: boolean;
  customer: Customer;
  focusGpsOnOpen?: boolean;
  onClose: () => void;
  onSaved: (updated: Customer) => void;
}

const EditCustomerModal: React.FC<EditCustomerModalProps> = ({
  open,
  customer,
  focusGpsOnOpen = false,
  onClose,
  onSaved,
}) => {
  const { saveCustomer, user } = useApp();
  const gpsSectionRef = useRef<HTMLDivElement | null>(null);

  const [name, setName] = useState(customer.name);
  const [businessName, setBusinessName] = useState(customer.businessName);
  const [phone, setPhone] = useState(customer.phone);
  const [altPhone, setAltPhone] = useState(customer.alternativePhone);
  const [email, setEmail] = useState(customer.email);
  const [neighbourhood, setNeighbourhood] = useState(customer.neighbourhood);
  const [physicalAddress, setPhysicalAddress] = useState(customer.physicalAddress);
  const [landmark, setLandmark] = useState(customer.landmark);
  const [locationDescription, setLocationDescription] = useState(customer.locationDescription);
  const [notes, setNotes] = useState(customer.notes);
  const [category, setCategory] = useState<CustomerCategory>(customer.category);
  const [tags, setTags] = useState<string[]>(customer.tags || []);
  const [pinLabel, setPinLabel] = useState<PinLabel>(customer.pinLabel);
  const [pendingPhoto, setPendingPhoto] = useState<PendingLocationPhoto | null>(
    customer.locationPhoto || null
  );

  // Staged GPS coordinates — Cancel NEVER overwrites the saved location
  const [pendingCoords, setPendingCoords] = useState<{
    latitude: number;
    longitude: number;
    accuracyMeters: number | null;
    source: 'gps' | 'manual' | 'search';
  } | null>(
    customer.hasPin && customer.latitude !== null && customer.longitude !== null
      ? {
          latitude: customer.latitude,
          longitude: customer.longitude,
          accuracyMeters: customer.accuracyMeters,
          source: customer.locationSource === 'cached_gps' ? 'manual' : customer.locationSource || 'manual',
        }
      : null
  );
  const [directCoordsInput, setDirectCoordsInput] = useState('');
  const [locationReason, setLocationReason] = useState('');
  const [gpsLoading, setGpsLoading] = useState(false);
  const [locMessage, setLocMessage] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<GeocodingResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [photoUploadError, setPhotoUploadError] = useState<string | null>(null);

  // CRITICAL: Only reset modal draft when transitioning open -> true or switching to a different customer.id.
  // Parent refreshes from window focus / visibilitychange (returning from device gallery!) or Firestore onSnapshot
  // pass a new `customer` object reference and MUST NEVER wipe unsaved form fields or a newly picked photo.
  const initializedForCustomerIdRef = useRef<string | null>(null);
  const originalPhotoRef = useRef<Customer['locationPhoto']>(customer.locationPhoto || null);

  useEffect(() => {
    if (!open) {
      initializedForCustomerIdRef.current = null;
      return;
    }
    if (initializedForCustomerIdRef.current === customer.id) return;
    initializedForCustomerIdRef.current = customer.id;
    originalPhotoRef.current = customer.locationPhoto || null;
    setName(customer.name);
    setBusinessName(customer.businessName);
    setPhone(customer.phone);
    setAltPhone(customer.alternativePhone);
    setEmail(customer.email);
    setNeighbourhood(customer.neighbourhood);
    setPhysicalAddress(customer.physicalAddress);
    setLandmark(customer.landmark);
    setLocationDescription(customer.locationDescription);
    setNotes(customer.notes);
    setCategory(customer.category);
    setTags(customer.tags || []);
    setPinLabel(customer.pinLabel);
    setPendingPhoto(customer.locationPhoto || null);
    setPendingCoords(
      customer.hasPin && customer.latitude !== null && customer.longitude !== null
        ? {
            latitude: customer.latitude,
            longitude: customer.longitude,
            accuracyMeters: customer.accuracyMeters,
            source: customer.locationSource === 'cached_gps' ? 'manual' : customer.locationSource || 'manual',
          }
        : null
    );
    setDirectCoordsInput(
      customer.hasPin && customer.latitude !== null && customer.longitude !== null
        ? `${customer.latitude.toFixed(6)}, ${customer.longitude.toFixed(6)}`
        : ''
    );
    setLocationReason('');
    setLocMessage(null);
    setSaveError(null);
    setPhotoUploadError(null);
    setSearchResults([]);
  }, [open, customer]);

  useEffect(() => {
    if (open && focusGpsOnOpen) {
      const timer = window.setTimeout(() => {
        gpsSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 180);
      return () => window.clearTimeout(timer);
    }
  }, [open, focusGpsOnOpen]);

  const coordsChanged = Boolean(
    pendingCoords &&
      (customer.latitude === null ||
        customer.longitude === null ||
        Math.abs(pendingCoords.latitude - customer.latitude) > 1e-7 ||
        Math.abs(pendingCoords.longitude - customer.longitude) > 1e-7)
  );

  const movedMeters = useMemo(() => {
    if (!pendingCoords || customer.latitude === null || customer.longitude === null) return null;
    if (!coordsChanged) return 0;
    return Math.round(
      haversineDistanceMeters(
        customer.latitude,
        customer.longitude,
        pendingCoords.latitude,
        pendingCoords.longitude
      )
    );
  }, [pendingCoords, customer.latitude, customer.longitude, coordsChanged]);

  const formatMovedDistance = (meters: number) =>
    meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${meters} m`;

  const toggleTag = (tag: string) => {
    setTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  };

  // Method 1: Fresh Current GPS
  const handleUseCurrentGps = async () => {
    setGpsLoading(true);
    setLocMessage(null);
    const res = await captureFreshGpsFix();
    setGpsLoading(false);
    if (res.fix) {
      setPendingCoords({
        latitude: res.fix.latitude,
        longitude: res.fix.longitude,
        accuracyMeters: res.fix.accuracyMeters,
        source: 'gps',
      });
      setDirectCoordsInput(`${res.fix.latitude.toFixed(6)}, ${res.fix.longitude.toFixed(6)}`);
      setLocMessage(
        `Fresh GPS captured${res.fix.accuracyMeters ? ` (±${res.fix.accuracyMeters} m)` : ''}. Save Changes to confirm.`
      );
    } else if (res.error) {
      setLocMessage(res.error.message);
    }
  };

  // Direct latitude, longitude entry
  const handleApplyDirectCoords = () => {
    setLocMessage(null);
    const parsed = parseCoordinatesOrMapsUrl(directCoordsInput);
    if (!parsed) {
      setLocMessage('Enter valid coordinates (e.g. -1.292100, 36.821900) or paste a Google Maps URL.');
      return;
    }
    setPendingCoords({
      latitude: parsed.latitude,
      longitude: parsed.longitude,
      accuracyMeters: null,
      source: 'manual',
    });
    setDirectCoordsInput(`${parsed.latitude.toFixed(6)}, ${parsed.longitude.toFixed(6)}`);
    setLocMessage('Proposed coordinates updated. Save Changes to confirm.');
  };

  // Method 3: Search for a location or paste coords / URL
  const handleSearch = async () => {
    setLocMessage(null);
    const parsed = parseCoordinatesOrMapsUrl(searchQuery);
    if (parsed) {
      setPendingCoords({
        latitude: parsed.latitude,
        longitude: parsed.longitude,
        accuracyMeters: null,
        source: 'manual',
      });
      setDirectCoordsInput(`${parsed.latitude.toFixed(6)}, ${parsed.longitude.toFixed(6)}`);
      setLocMessage('Coordinates applied. Drag the pin to fine-tune, then Save Changes.');
      setSearchResults([]);
      return;
    }
    setSearching(true);
    const res = await searchPlaces(searchQuery);
    setSearching(false);
    setSearchResults(res.results);
    if (res.error) setLocMessage(res.error);
  };

  const performSave = async (allowOfflineQueueOnFailure: boolean) => {
    if (!name.trim()) {
      setSaveError('Customer name is required.');
      return;
    }
    setSaving(true);
    setSaveError(null);
    setPhotoUploadError(null);
    const previousPhoto = originalPhotoRef.current || null;
    const isPhotoChanged = Boolean(
      (previousPhoto?.id || null) !== (pendingPhoto?.id || null) ||
        Boolean(pendingPhoto?.dataUrl && !previousPhoto?.dataUrl && pendingPhoto?.uploadStatus !== 'legacy_inline')
    );

    try {
      const updated: Customer = {
        ...customer, // Preserves exact existing customer.id — never creates duplicate!
        name: clampString(name, LIMITS.NAME_MAX),
        businessName: clampString(businessName, LIMITS.NAME_MAX),
        phone: normalizeKenyanPhone(clampString(phone, LIMITS.PHONE_MAX)),
        alternativePhone: normalizeKenyanPhone(clampString(altPhone, LIMITS.PHONE_MAX)),
        email: clampString(email, LIMITS.EMAIL_MAX),
        neighbourhood: clampString(neighbourhood, LIMITS.NAME_MAX),
        physicalAddress: clampString(physicalAddress, LIMITS.ADDRESS_MAX),
        landmark: clampString(landmark, LIMITS.ADDRESS_MAX),
        locationDescription: clampString(locationDescription, LIMITS.DESCRIPTION_MAX),
        notes: clampString(notes, LIMITS.NOTES_MAX),
        category,
        tags,
        pinLabel,
        hasPin: pendingCoords !== null,
        latitude: pendingCoords ? pendingCoords.latitude : null,
        longitude: pendingCoords ? pendingCoords.longitude : null,
        accuracyMeters: pendingCoords ? pendingCoords.accuracyMeters : null,
        locationSource: pendingCoords ? pendingCoords.source : null,
        locationPhoto: pendingPhoto
          ? {
              ...pendingPhoto,
              customerId: customer.id,
              businessId: customer.businessId,
              uploadedBy: user?.uid || 'local',
            }
          : null,
      };

      const historyEntry: CustomerLocationHistory | undefined = coordsChanged && pendingCoords
        ? {
            id: generateId('lh'),
            businessId: customer.businessId,
            customerId: customer.id,
            previousLat: customer.latitude,
            previousLng: customer.longitude,
            newLat: pendingCoords.latitude,
            newLng: pendingCoords.longitude,
            accuracyMeters: pendingCoords.accuracyMeters,
            source: pendingCoords.source,
            changedBy: user?.uid || 'local',
            changedByName: user?.displayName || user?.email || 'Local device user',
            reason: clampString(locationReason, 160) || 'Location updated in Edit Customer',
            timestamp: Date.now(),
          }
        : undefined;

      const result = await saveCustomer(updated, historyEntry, {
        previousPhoto,
        waitForCloudUpload: isPhotoChanged,
        allowOfflineQueueOnFailure,
      });
      onSaved(result.customer);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to save customer changes.';
      if (isPhotoChanged && pendingPhoto) {
        setPhotoUploadError(msg);
      } else {
        setSaveError(msg);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await performSave(false);
  };

  const handleCloseSafe = () => {
    if (saving) return;
    onClose();
  };

  const photoChangedAndPending = Boolean(
    pendingPhoto && (originalPhotoRef.current?.id || null) !== pendingPhoto.id
  );

  return (
    <ModalSheet
      open={open}
      onClose={handleCloseSafe}
      title="Edit Customer"
      subtitle={`Updates ${customer.name} in place · History preserved · Existing delivery destinations stay locked`}
      size="lg"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <button
            type="button"
            disabled={saving}
            onClick={handleCloseSafe}
            className="min-h-[46px] px-5 rounded-full dp-glass-control text-sm font-semibold disabled:opacity-50"
          >
            Cancel
          </button>
          <div className="flex items-center gap-2">
            {photoUploadError && pendingPhoto && (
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
              form="edit-customer-form"
              disabled={saving}
              className="min-h-[46px] px-6 rounded-full dp-glass-orange-cta text-sm font-bold disabled:opacity-60"
            >
              {saving
                ? photoChangedAndPending
                  ? 'Uploading & Saving...'
                  : 'Saving...'
                : photoUploadError && pendingPhoto
                  ? 'Retry Save & Upload'
                  : 'Save Changes'}
            </button>
          </div>
        </div>
      }
    >
      <form id="edit-customer-form" onSubmit={handleSubmit} className="space-y-5">
        {saveError && (
          <div className="p-3 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-700">
            {saveError}
          </div>
        )}
        <div className="dp-glass-regular rounded-[24px] p-4 space-y-3.5">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 px-1">Customer Contact Details</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Customer name *</label>
              <input type="text" required value={name} onChange={(e) => setName(e.target.value)} className="w-full h-11 px-4 rounded-full dp-glass-input text-sm" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Business name</label>
              <input type="text" value={businessName} onChange={(e) => setBusinessName(e.target.value)} className="w-full h-11 px-4 rounded-full dp-glass-input text-sm" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Phone number</label>
              <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} className="w-full h-11 px-4 rounded-full dp-glass-input text-sm" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Alternative phone</label>
              <input type="tel" value={altPhone} onChange={(e) => setAltPhone(e.target.value)} className="w-full h-11 px-4 rounded-full dp-glass-input text-sm" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Email</label>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="w-full h-11 px-4 rounded-full dp-glass-input text-sm" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Area / neighbourhood</label>
              <input type="text" value={neighbourhood} onChange={(e) => setNeighbourhood(e.target.value)} className="w-full h-11 px-4 rounded-full dp-glass-input text-sm" />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Physical address</label>
              <input type="text" value={physicalAddress} onChange={(e) => setPhysicalAddress(e.target.value)} className="w-full h-11 px-4 rounded-full dp-glass-input text-sm" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Landmark</label>
              <input type="text" value={landmark} onChange={(e) => setLandmark(e.target.value)} className="w-full h-11 px-4 rounded-full dp-glass-input text-sm" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Location description</label>
              <input type="text" value={locationDescription} onChange={(e) => setLocationDescription(e.target.value)} className="w-full h-11 px-4 rounded-full dp-glass-input text-sm" />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Notes</label>
              <input type="text" value={notes} onChange={(e) => setNotes(e.target.value)} className="w-full h-11 px-4 rounded-full dp-glass-input text-sm" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Category</label>
              <GlassSelect
                value={category}
                onChange={(val) => setCategory(val as CustomerCategory)}
                ariaLabel="Customer category"
                options={CATEGORIES.map((c) => ({ value: c, label: c }))}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#0A1C3F] mb-1.5 px-1">Tags</label>
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {CUSTOMER_TAGS.map((tag) => {
                  const active = tags.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => toggleTag(tag)}
                      className={`px-3 py-1.5 rounded-full text-[0.6875rem] font-semibold transition-all ${
                        active
                          ? 'dp-glass-pill-active'
                          : 'dp-glass-pill-idle'
                      }`}
                    >
                      {tag}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* 3-Method Customer GPS Location Updater */}
        <div ref={gpsSectionRef} className="border-t border-slate-200 pt-4 space-y-3 scroll-mt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[#0A1C3F]">Customer GPS Location</h3>
            {coordsChanged && movedMeters !== null && movedMeters > 0 ? (
              <span className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-amber-50 border border-amber-300 text-[0.6875rem] font-bold text-amber-900 tabular-nums">
                <AlertTriangle className="w-3 h-3 text-[#FF6B00]" />
                Unsaved change — moved {formatMovedDistance(movedMeters)}
              </span>
            ) : (
              <span className="text-[0.6875rem] font-mono text-slate-600 tabular-nums">
                {pendingCoords ? formatCoords(pendingCoords.latitude, pendingCoords.longitude) : 'No pin set'}
              </span>
            )}
          </div>

          <button
            type="button"
            disabled={gpsLoading}
            onClick={() => void handleUseCurrentGps()}
            className="w-full inline-flex items-center justify-center gap-2 min-h-[46px] px-4 rounded-full bg-gradient-to-b from-[#14B8A6] to-[#0D9488] text-white border border-white/40 shadow-[inset_0_1px_0_rgba(255,255,255,0.45),0_10px_22px_-8px_rgba(13,148,136,0.45)] text-sm font-bold hover:brightness-105 disabled:opacity-60"
          >
            {gpsLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Crosshair className="w-4 h-4" />}
            {gpsLoading ? 'Acquiring GPS fix...' : 'Use Current GPS Location'}
          </button>

          <div className="flex gap-2">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleSearch();
                }
              }}
              placeholder="Search place, area, coords or paste Maps link..."
              className="flex-1 h-10 px-4 rounded-full dp-glass-input text-xs"
            />
            <button
              type="button"
              disabled={searching}
              onClick={() => void handleSearch()}
              className="px-4 h-10 rounded-full dp-glass-control text-xs font-semibold shrink-0"
            >
              {searching ? 'Searching...' : 'Search'}
            </button>
          </div>

          {locMessage && <p className="text-xs text-[#0A1C3F] dp-glass-regular rounded-2xl px-3.5 py-2.5">{locMessage}</p>}

          {searchResults.length > 0 && (
            <div className="dp-glass-regular rounded-2xl divide-y divide-slate-200/50 max-h-36 overflow-y-auto">
              {searchResults.map((r) => (
                <button
                  key={r.placeId}
                  type="button"
                  onClick={() => {
                    setPendingCoords({
                      latitude: r.latitude,
                      longitude: r.longitude,
                      accuracyMeters: null,
                      source: 'search',
                    });
                    setDirectCoordsInput(`${r.latitude.toFixed(6)}, ${r.longitude.toFixed(6)}`);
                    setSearchResults([]);
                    setLocMessage(`Selected "${r.shortName}". Drag the pin to adjust, then Save Changes.`);
                  }}
                  className="w-full text-left px-3.5 py-2.5 text-xs hover:bg-white/50 dark:hover:bg-white/5"
                >
                  <div className="font-semibold text-[#0A1C3F]">{r.shortName}</div>
                  <div className="text-[0.6875rem] text-slate-500 truncate">{r.displayName}</div>
                </button>
              ))}
            </div>
          )}

          {/* Method 2: Manual map drag / tap adjustment */}
          <MapView
            draggablePin={pendingCoords ? { latitude: pendingCoords.latitude, longitude: pendingCoords.longitude } : null}
            allowTapToPlace
            onPinMove={(lat, lng) => {
              setPendingCoords({
                latitude: lat,
                longitude: lng,
                accuracyMeters: null,
                source: 'manual',
              });
              setDirectCoordsInput(`${lat.toFixed(6)}, ${lng.toFixed(6)}`);
            }}
            heightClass="h-52"
          />

          {coordsChanged && pendingCoords && (
            <div className="p-3.5 rounded-2xl dp-glass-amber space-y-1 text-xs">
              <p className="font-bold">Proposed Coordinates (Unsaved)</p>
              <p className="font-mono tabular-nums">
                New: {formatCoords(pendingCoords.latitude, pendingCoords.longitude)}
                {pendingCoords.accuracyMeters ? ` (±${pendingCoords.accuracyMeters} m)` : ' (manual)'}
              </p>
              {customer.latitude !== null && customer.longitude !== null && (
                <p className="font-mono opacity-80 tabular-nums">
                  Previous: {formatCoords(customer.latitude, customer.longitude)}
                </p>
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-[#0A1C3F] px-1">Edit latitude, longitude directly</label>
            <div className="flex gap-2">
              <input
                type="text"
                value={directCoordsInput}
                onChange={(e) => setDirectCoordsInput(e.target.value)}
                placeholder="-1.292100, 36.821900 or Maps URL"
                className="flex-1 h-10 px-4 rounded-full dp-glass-input text-xs font-mono tabular-nums"
              />
              <button
                type="button"
                onClick={handleApplyDirectCoords}
                className="px-4 h-10 rounded-full dp-glass-navy-cta text-xs font-semibold shrink-0"
              >
                Apply
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-[#0A1C3F] px-1">Pin label</label>
            <div className="flex flex-wrap gap-1.5">
              {PIN_LABELS.map((lbl) => (
                <button
                  key={lbl}
                  type="button"
                  onClick={() => setPinLabel(lbl)}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all ${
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

          <p className="text-[0.6875rem] text-slate-500 px-1">
            Drag the pin or tap anywhere on the map to adjust manually. Changing this pin preserves history and does not redirect existing deliveries.
          </p>

          <input
            type="text"
            value={locationReason}
            onChange={(e) => setLocationReason(e.target.value)}
            placeholder="Optional reason for location update (recorded in history)"
            className="w-full h-10 px-4 rounded-full dp-glass-input text-xs"
          />

          <LocationPhotoField
            value={pendingPhoto}
            onChange={(next) => {
              setPendingPhoto(next);
              setPhotoUploadError(null);
            }}
            existingVersion={originalPhotoRef.current?.version || 0}
            savedPhotoId={originalPhotoRef.current?.id || null}
            uploading={saving && photoChangedAndPending}
            uploadError={photoUploadError}
            onRetryUpload={() => void performSave(false)}
            disabled={saving}
            label="Customer Location Photo (Optional)"
          />
        </div>
      </form>
    </ModalSheet>
  );
};
