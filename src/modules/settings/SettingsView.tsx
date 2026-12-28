import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Check,
  CheckCircle2,
  ChevronRight,
  Cloud,
  Compass,
  Database,
  Loader2,
  Lock,
  LogOut,
  Map,
  MessageCircle,
  Monitor,
  Moon,
  RotateCcw,
  Shield,
  SlidersHorizontal,
  Store,
  Sun,
  Trash2,
  Type,
  UserCheck,
  UserCog,
  Volume2,
  Vibrate,
} from 'lucide-react';
import { GlassSelect } from '../../components/GlassSelect';
import { GlobalOfflineMapsPanel } from '../../components/GlobalOfflineMapsPanel';
import { PageLayoutShell } from '../../components/PageLayoutShell';
import { PosSecurityModal, type PosSecurityModalAction } from '../../components/PosSecurityModal';
import { SupportReportModal } from '../../components/SupportReportModal';
import { WhatsAppBusinessConnectionCard } from '../../components/WhatsAppBusinessConnectionCard';
import { useApp } from '../../core/AppContext';
import {
  appNavigationManager,
  isSettingsRoute,
  type RouteId,
} from '../../core/navigation/hierarchicalNavigation';
import { updateBusinessDispatchExpiry } from '../../core/cloudService';
import { clearOfflineTileCache } from '../../core/offlineMaps';
import { formatCoords, getAvailableWhatsAppApps } from '../../core/phone';
import {
  formatLockoutRemaining,
  getPosSecurityStatus,
  getRecoveryReasonMessage,
  markPosSessionLocked,
  savePosSecurityPolicy,
  type PosAutoLockSeconds,
  type PosSecurityPolicy,
  type PosSecurityStatus,
} from '../../core/posSecurity/posAccessService';
import { TEXT_SIZE_OPTIONS, normalizeTextSize } from '../../core/theme';
import {
  getNotificationPermissionState,
  getVisibleNotificationCategories,
  isNativeAndroidNotificationHost,
  NOTIFICATION_CATEGORY_META,
  normalizeNotificationPreferences,
  openNotificationSettings,
  requestNotificationPermission,
  syncNotificationPreferencesToHost,
  type NotificationPermissionState,
} from '../../core/notifications';
import { usePWAInstall } from '../../core/usePWAInstall';
import type {
  NotificationCategory,
  NotificationPreferences,
  PaymentMethod,
  PosPreferences,
  TextSizePreset,
  ThemeMode,
  WhatsAppAppPreference,
} from '../../core/types';
import { LIMITS } from '../../core/validation';

export type SettingsCategory =
  | 'general'
  | 'notifications'
  | 'location'
  | 'maps'
  | 'whatsapp'
  | 'privacy'
  | 'uploads'
  | 'pos'
  | 'account';

interface SettingsViewProps {
  onBack: () => void;
  onOpenDepotModal: () => void;
}

interface CategoryItem {
  id: SettingsCategory;
  title: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
}

const DEFAULT_POS_PREFS: PosPreferences = {
  defaultPaymentMethod: 'cash',
  defaultSplitMode: false,
  defaultAllowNegativeStock: false,
  defaultMobilePane: 'catalog',
  quickCashAmounts: [500, 1000, 2000, 5000],
  defaultReceiptNote: '',
};

const SETTINGS_CATEGORIES: CategoryItem[] = [
  {
    id: 'general',
    title: 'General',
    subtitle: 'Theme, text size, currency & install app',
    icon: SlidersHorizontal,
  },
  {
    id: 'notifications',
    title: 'Notifications',
    subtitle: 'Dispatch & delivery alert behavior',
    icon: Bell,
  },
  {
    id: 'location',
    title: 'Location and Navigation',
    subtitle: 'Navigation app, dispatch expiry & depot shortcut',
    icon: Compass,
  },
  {
    id: 'maps',
    title: 'Download Maps',
    subtitle: 'Search & cache map regions for offline viewing',
    icon: Map,
  },
  {
    id: 'whatsapp',
    title: 'WhatsApp Integration',
    subtitle: 'App choice & Official WhatsApp Business Platform',
    icon: MessageCircle,
  },
  {
    id: 'privacy',
    title: 'Privacy and Security',
    subtitle: 'Business isolation, GPS usage & Kenya DPA 2019 notice',
    icon: Shield,
  },
  {
    id: 'uploads',
    title: 'Backup and Uploads',
    subtitle: 'Device storage, cloud uploads & conflicts',
    icon: Cloud,
  },
  {
    id: 'pos',
    title: 'POS Mode Settings',
    subtitle: 'Checkout defaults, quick cash & device lock status',
    icon: Store,
  },
  {
    id: 'account',
    title: 'Account Preferences',
    subtitle: 'Signed-in identity, active workspace & sign out',
    icon: UserCog,
  },
];

function parseQuickCashInput(raw: string): number[] {
  const nums = raw
    .split(/[,\s]+/)
    .map((part) => Number(part.trim()))
    .filter((n) => Number.isFinite(n) && n > 0 && n <= 1_000_000)
    .map((n) => Math.round(n));
  const unique = Array.from(new Set(nums)).sort((a, b) => a - b).slice(0, 6);
  return unique.length > 0 ? unique : [...DEFAULT_POS_PREFS.quickCashAmounts];
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  onBack,
  onOpenDepotModal,
}) => {
  const {
    workspaceId,
    navSnapshot,
    user,
    activeBusiness,
    activeMembership,
    businessProfile,
    isOwner,
    depotLocation,
    settings,
    syncHealth,
    offlineDbStatus,
    conflicts,
    isOfflineSessionRestored,
    cachedUserDisplay,
    isOnline,
    signOutUser,
    updateSettings,
    setBusinessDispatchExpiryLocal,
    resolveConflict,
    hasLinkedGoogleAccount,
    linkGoogleAccountForPosSecurity,
    clearPosReverifyRequired,
  } = useApp();

  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();

  const accountStack = navSnapshot.sectionStacks.account;
  const topAccountRoute = accountStack[accountStack.length - 1]?.routeId;
  const category: SettingsCategory | null = topAccountRoute
    ? (isSettingsRoute(topAccountRoute) as SettingsCategory | null)
    : null;
  const setCategory = (next: SettingsCategory | null) => {
    if (next === null) {
      if (category !== null) {
        appNavigationManager.resolveBack();
      }
      return;
    }
    appNavigationManager.pushRoute(`account:settings:${next}` as RouteId);
  };
  const [expiryInput, setExpiryInput] = useState(
    String(activeBusiness?.dispatchExpirySeconds || 60)
  );
  const [expiryMessage, setExpiryMessage] = useState<string | null>(null);
  const [expirySaving, setExpirySaving] = useState(false);
  const [uploadMessage, setUploadMessage] = useState<string | null>(null);
  const [resolvingConflictId, setResolvingConflictId] = useState<string | null>(null);

  const posBusinessKey = workspaceId || activeBusiness?.id || 'local';
  const savedPosPrefs: PosPreferences = {
    ...DEFAULT_POS_PREFS,
    ...(settings?.posPreferencesByBusiness?.[posBusinessKey] || {}),
  };
  const [quickCashInput, setQuickCashInput] = useState(savedPosPrefs.quickCashAmounts.join(', '));
  const [receiptNoteDraft, setReceiptNoteDraft] = useState(savedPosPrefs.defaultReceiptNote || '');
  const [posSaveMsg, setPosSaveMsg] = useState<string | null>(null);
  const [posSecurityStatus, setPosSecurityStatus] = useState<PosSecurityStatus>(() =>
    getPosSecurityStatus(posBusinessKey)
  );
  const [posSecurityModal, setPosSecurityModal] = useState<PosSecurityModalAction | null>(null);
  const [posSecurityMsg, setPosSecurityMsg] = useState<string | null>(null);

  const effectiveUser = user || cachedUserDisplay;
  const waApps = getAvailableWhatsAppApps();
  const canManagePosSecurity = isOwner || (!user && !activeBusiness);

  const [notifPermission, setNotifPermission] = useState<NotificationPermissionState>(() =>
    getNotificationPermissionState()
  );
  const [notifBusy, setNotifBusy] = useState(false);
  const [notifMessage, setNotifMessage] = useState<string | null>(null);
  const isAndroidHost = isNativeAndroidNotificationHost();
  const notifPrefs = normalizeNotificationPreferences(
    settings?.notificationPreferences,
    settings?.soundAlertsEnabled
  );
  const visibleNotifCategories = getVisibleNotificationCategories(
    activeMembership?.role ?? null,
    activeMembership?.permissions ?? null,
    activeMembership?.hasRiderAccess
  );

  useEffect(() => {
    if (category !== 'notifications') return;
    const refresh = () => setNotifPermission(getNotificationPermissionState());
    refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [category]);

  const handleRequestNotifications = async () => {
    setNotifBusy(true);
    setNotifMessage(null);
    try {
      const next = await requestNotificationPermission();
      setNotifPermission(next);
      if (next === 'granted') {
        setNotifMessage('Notifications are enabled on this device.');
      } else if (next === 'denied') {
        setNotifMessage(
          isAndroidHost
            ? 'Notifications are blocked. Open Android Settings to turn them on anytime.'
            : 'Notifications are blocked in your browser settings. You can allow them anytime.'
        );
      } else if (next === 'unsupported') {
        setNotifMessage('System notifications are not supported in this browser environment.');
      } else {
        window.setTimeout(() => setNotifPermission(getNotificationPermissionState()), 1200);
      }
    } finally {
      setNotifBusy(false);
    }
  };

  const handleOpenNotifSettings = () => {
    const opened = openNotificationSettings();
    if (!opened) {
      setNotifMessage('Open your device or browser settings and allow notifications for DeliverPin.');
    }
  };

  const handleUpdateNotifPrefs = async (patch: Partial<NotificationPreferences>) => {
    const next: NotificationPreferences = {
      ...notifPrefs,
      ...patch,
      updatedAt: Date.now(),
    };
    syncNotificationPreferencesToHost(next);
    await updateSettings({
      notificationPreferences: next,
      soundAlertsEnabled: next.soundEnabled,
    });
  };

  useEffect(() => {
    if (activeBusiness) {
      setExpiryInput(String(activeBusiness.dispatchExpirySeconds || 60));
    }
  }, [activeBusiness?.dispatchExpirySeconds]);

  useEffect(() => {
    const current: PosPreferences = {
      ...DEFAULT_POS_PREFS,
      ...(settings?.posPreferencesByBusiness?.[posBusinessKey] || {}),
    };
    setQuickCashInput(current.quickCashAmounts.join(', '));
    setReceiptNoteDraft(current.defaultReceiptNote || '');
    setPosSecurityStatus(getPosSecurityStatus(posBusinessKey));
  }, [posBusinessKey, settings?.posPreferencesByBusiness]);

  const updatePosPolicy = (patch: Partial<PosSecurityPolicy>) => {
    savePosSecurityPolicy(posBusinessKey, patch);
    setPosSecurityStatus(getPosSecurityStatus(posBusinessKey));
    setPosSecurityMsg('POS security rule saved on this device.');
  };

  const savePosPrefs = async (partial: Partial<PosPreferences>) => {
    const existingMap = settings?.posPreferencesByBusiness || {};
    const current: PosPreferences = {
      ...DEFAULT_POS_PREFS,
      ...(existingMap[posBusinessKey] || {}),
    };
    const next: PosPreferences = { ...current, ...partial };
    await updateSettings({
      posPreferencesByBusiness: {
        ...existingMap,
        [posBusinessKey]: next,
      },
    });
    setPosSaveMsg('POS preferences saved on this device for the active business.');
  };

  const handleSaveExpiry = async () => {
    if (!activeBusiness || !isOwner) return;
    setExpiryMessage(null);
    setExpirySaving(true);
    try {
      const val = Math.max(
        LIMITS.DISPATCH_EXPIRY_MIN,
        Math.min(LIMITS.DISPATCH_EXPIRY_MAX, Number(expiryInput) || 60)
      );
      await updateBusinessDispatchExpiry(activeBusiness.id, val);
      setBusinessDispatchExpiryLocal(val);
      setExpiryInput(String(val));
      setExpiryMessage(`Automatic dispatch expiry saved as ${val} seconds.`);
    } catch (err) {
      setExpiryMessage(
        err instanceof Error ? err.message : 'Unable to save dispatch expiry setting.'
      );
    } finally {
      setExpirySaving(false);
    }
  };

  if (category === null) {
    return (
      <PageLayoutShell
        title="Settings"
        subtitle="Preferences, maps, WhatsApp & workspace controls"
        onBack={onBack}
        backLabel="Back to Account"
        maxWidthClass="max-w-3xl"
      >
        <div className="space-y-4">
          <div className="rounded-[26px] dp-glass-accordion divide-y divide-slate-200/50 dark:divide-white/10 overflow-hidden">
            {SETTINGS_CATEGORIES.map(({ id, title, subtitle, icon: Icon }) => {
              const dynamicSubtitle =
                id === 'uploads' && conflicts.length > 0
                  ? `${conflicts.length} conflict(s) need review`
                  : subtitle;

              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setUploadMessage(null);
                    setExpiryMessage(null);
                    setPosSaveMsg(null);
                    setCategory(id);
                  }}
                  className="w-full px-4 py-4 flex items-center justify-between gap-3 text-left hover:bg-white/40 dark:hover:bg-white/5 transition-colors"
                >
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 bg-white/75 dark:bg-white/10 border border-white/90 dark:border-white/15 text-[#0A1C3F] dark:text-slate-100 shadow-sm">
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100 truncate">
                        {title}
                      </p>
                      <p className="text-xs text-slate-600 dark:text-slate-300 truncate">
                        {dynamicSubtitle}
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                </button>
              );
            })}
          </div>
        </div>
      </PageLayoutShell>
    );
  }

  const activeMeta = SETTINGS_CATEGORIES.find((c) => c.id === category)!;

  return (
    <PageLayoutShell
      title={activeMeta.title}
      subtitle={activeMeta.subtitle}
      onBack={() => setCategory(null)}
      backLabel="Back to Settings"
      maxWidthClass="max-w-3xl"
    >
      {category === 'general' && (
        <div className="space-y-4 text-xs">
          <section className="rounded-[24px] dp-glass-regular p-5 space-y-5">
            <div className="space-y-3">
              <div>
                <h2 className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">Appearance</h2>
                <p className="text-[0.6875rem] text-slate-600 dark:text-slate-300 mt-0.5">
                  Saved on this device.
                </p>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'light', label: 'Light', icon: Sun },
                    { id: 'dark', label: 'Dark', icon: Moon },
                    { id: 'system', label: 'System', icon: Monitor },
                  ] as {
                    id: ThemeMode;
                    label: string;
                    icon: React.ComponentType<{ className?: string }>;
                  }[]
                ).map(({ id, label, icon: Icon }) => {
                  const active = (settings?.theme || 'light') === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => void updateSettings({ theme: id })}
                      aria-pressed={active}
                      className={`inline-flex items-center justify-center gap-1.5 min-h-[42px] px-3 py-2 rounded-full text-xs font-semibold transition-all ${
                        active ? 'dp-glass-pill-active' : 'dp-glass-pill-idle'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span className="break-words">{label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pt-4 border-t border-slate-200/70 dark:border-white/12 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <h3 className="text-xs font-bold text-[#0A1C3F] dark:text-slate-100 inline-flex items-center gap-1.5">
                    <Type className="w-3.5 h-3.5 shrink-0 text-[#FF6B00]" />
                    <span>Text Size</span>
                  </h3>
                  <p className="text-[0.6875rem] text-slate-600 dark:text-slate-300 mt-0.5 leading-snug">
                    Applies across the app and follows your device font scale.
                  </p>
                </div>
                {normalizeTextSize(settings?.textSize) !== 'default' && (
                  <button
                    type="button"
                    onClick={() => void updateSettings({ textSize: 'default' })}
                    className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-full dp-glass-control text-[0.6875rem] font-semibold shrink-0"
                  >
                    <RotateCcw className="w-3 h-3 shrink-0" />
                    Reset to Default
                  </button>
                )}
              </div>

              <div
                className="grid grid-cols-2 sm:grid-cols-4 gap-2"
                role="radiogroup"
                aria-label="Text Size"
              >
                {TEXT_SIZE_OPTIONS.map((option) => {
                  const active = normalizeTextSize(settings?.textSize) === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => void updateSettings({ textSize: option.id as TextSizePreset })}
                      className={`min-h-[56px] px-3 py-2.5 rounded-2xl text-left transition-all flex flex-col justify-between gap-1 ${
                        active ? 'dp-glass-pill-active' : 'dp-glass-pill-idle'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5 w-full">
                        <span className="text-xs font-bold leading-snug">{option.label}</span>
                        {active && <Check className="w-3.5 h-3.5 shrink-0 text-[#FF6B00]" aria-hidden="true" />}
                      </div>
                      <span
                        className={`text-[0.6875rem] font-mono tabular-nums ${
                          active ? 'text-slate-200' : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {option.percentage}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div
                aria-live="polite"
                className="rounded-2xl border border-slate-200/80 dark:border-white/14 bg-white/70 dark:bg-slate-900/40 p-4 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[0.625rem] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Live Preview · {TEXT_SIZE_OPTIONS.find((o) => o.id === normalizeTextSize(settings?.textSize))?.label} ({TEXT_SIZE_OPTIONS.find((o) => o.id === normalizeTextSize(settings?.textSize))?.percentage})
                  </span>
                  <span className="text-xs font-bold font-mono tabular-nums text-[#0D9488] dark:text-teal-300">
                    KES 2,450
                  </span>
                </div>
                <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100 leading-snug">
                  Westlands Corner Shop · Order #DP-1042
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  2 × Cooking Oil (5L), 1 × Sugar (2kg) — Ready for rider dispatch.
                </p>
                <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400 leading-snug">
                  Caption preview: Saved on this device · Last uploaded just now
                </p>
              </div>
            </div>
          </section>

          <section className="rounded-[24px] dp-glass-regular p-5 space-y-1.5">
            <h2 className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">Currency</h2>
            <p className="text-xs font-semibold text-[#0A1C3F] dark:text-slate-200">
              Kenyan Shilling (KES)
            </p>
          </section>

          {!isInstalled && (isInstallable || isIOS) && (
            <section className="rounded-[24px] dp-glass-regular p-5 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">
                  Install DeliverPin
                </h2>
                <p className="text-[0.6875rem] text-slate-600 dark:text-slate-300 mt-0.5">
                  {isIOS
                    ? 'Tap Share → Add to Home Screen in Safari.'
                    : 'Install as a standalone app on your device.'}
                </p>
              </div>
              {isInstallable && (
                <button
                  type="button"
                  onClick={() => void install()}
                  className="px-5 py-2.5 rounded-full dp-glass-orange-cta text-xs font-bold whitespace-nowrap"
                >
                  Install App
                </button>
              )}
            </section>
          )}
        </div>
      )}

      {category === 'notifications' && (
        <div className="space-y-4 text-xs">
          {/* Permission benefits & explicit request card */}
          <section className="rounded-[24px] dp-glass-regular p-5 space-y-3 leading-relaxed text-slate-600 dark:text-slate-300">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[#0A1C3F] dark:text-slate-100">
                <Bell className="w-4 h-4 text-[#FF6B00] shrink-0" />
                <h2 className="text-sm font-bold">Stay updated on orders &amp; deliveries</h2>
              </div>
              <span
                className={`px-2.5 py-1 rounded-full text-[0.6875rem] font-bold border ${
                  notifPermission === 'granted'
                    ? 'dp-badge-success'
                    : notifPermission === 'denied'
                      ? 'dp-badge-warning'
                      : 'dp-badge-info'
                }`}
              >
                {notifPermission === 'granted'
                  ? 'Enabled'
                  : notifPermission === 'denied'
                    ? 'Blocked'
                    : notifPermission === 'unsupported'
                      ? 'In-app only'
                      : 'Not enabled'}
              </span>
            </div>

            <p>
              Notifications let you react quickly when a new order comes in, a rider gets assigned or arrives at a customer location, a payment is logged, or a delivery needs review. Lock-screen alerts hide customer phone numbers, coordinates, and exact amounts for privacy.
            </p>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              {notifPermission !== 'granted' && notifPermission !== 'unsupported' && (
                <button
                  type="button"
                  disabled={notifBusy}
                  onClick={() => void handleRequestNotifications()}
                  className="px-5 min-h-[42px] rounded-full dp-glass-orange-cta text-xs font-bold inline-flex items-center gap-2 disabled:opacity-50"
                >
                  {notifBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Bell className="w-3.5 h-3.5" />}
                  Enable Notifications
                </button>
              )}

              {(notifPermission === 'denied' || (isAndroidHost && notifPermission === 'granted')) && (
                <button
                  type="button"
                  onClick={handleOpenNotifSettings}
                  className="px-4 min-h-[42px] rounded-full dp-glass-navy-cta text-xs font-semibold"
                >
                  {isAndroidHost ? 'Open Android Settings' : 'Notification Settings'}
                </button>
              )}
            </div>

            {notifPermission === 'denied' && (
              <p className="text-[0.6875rem] text-amber-800 dark:text-amber-300 font-medium">
                {isAndroidHost
                  ? 'Notifications were turned off. You can still use DeliverPin normally and re-enable them anytime in Android Settings.'
                  : 'Notifications are blocked in your browser. You will still see alerts inside the DeliverPin bell icon.'}
              </p>
            )}

            {notifMessage && (
              <p className="text-[0.6875rem] font-semibold text-[#0F766E] dark:text-teal-300">
                {notifMessage}
              </p>
            )}
          </section>

          {/* Role & permission-aware category preferences */}
          <section className="rounded-[24px] dp-glass-regular p-5 space-y-3">
            <div>
              <h2 className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">
                Alert categories
              </h2>
              <p className="text-[0.6875rem] text-slate-600 dark:text-slate-300 mt-0.5">
                Only categories allowed for your current role and permissions are shown.
              </p>
            </div>
            <div className="divide-y divide-slate-200/70 dark:divide-slate-700/60">
              {visibleNotifCategories.map((catId: NotificationCategory) => {
                const meta = NOTIFICATION_CATEGORY_META[catId];
                const enabled = notifPrefs[catId];
                return (
                  <div
                    key={catId}
                    className="py-3 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#0A1C3F] dark:text-slate-100">
                        {meta.label}
                      </p>
                      <p className="text-[0.6875rem] text-slate-600 dark:text-slate-300 mt-0.5">
                        {meta.description}
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={enabled}
                      aria-label={`Toggle ${meta.label}`}
                      onClick={() =>
                        void handleUpdateNotifPrefs({ [catId]: !enabled } as Partial<NotificationPreferences>)
                      }
                      className={`relative w-11 h-6 rounded-full shrink-0 transition-colors border ${
                        enabled
                          ? 'bg-[#0D9488] border-[#0F766E]'
                          : 'bg-slate-300/80 dark:bg-slate-700 border-slate-400/50'
                      }`}
                    >
                      <span
                        className={`block w-4.5 h-4.5 rounded-full bg-white shadow transition-transform mt-[2px] ${
                          enabled ? 'translate-x-[22px]' : 'translate-x-[2px]'
                        }`}
                      />
                    </button>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Sound & vibration controls */}
          <section className="rounded-[24px] dp-glass-regular p-5 space-y-3">
            <h2 className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">
              Sound &amp; vibration
            </h2>
            <div className="divide-y divide-slate-200/70 dark:divide-slate-700/60">
              <div className="py-2.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Volume2 className="w-4 h-4 text-[#0A1C3F] dark:text-slate-200 shrink-0" />
                  <div>
                    <p className="text-xs font-bold text-[#0A1C3F] dark:text-slate-100">
                      Notification sound
                    </p>
                    <p className="text-[0.6875rem] text-slate-600 dark:text-slate-300">
                      Play a tone for new DeliverPin alerts.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={notifPrefs.soundEnabled}
                  aria-label="Toggle notification sound"
                  onClick={() => void handleUpdateNotifPrefs({ soundEnabled: !notifPrefs.soundEnabled })}
                  className={`relative w-11 h-6 rounded-full shrink-0 transition-colors border ${
                    notifPrefs.soundEnabled
                      ? 'bg-[#0D9488] border-[#0F766E]'
                      : 'bg-slate-300/80 dark:bg-slate-700 border-slate-400/50'
                  }`}
                >
                  <span
                    className={`block w-4.5 h-4.5 rounded-full bg-white shadow transition-transform mt-[2px] ${
                      notifPrefs.soundEnabled ? 'translate-x-[22px]' : 'translate-x-[2px]'
                    }`}
                  />
                </button>
              </div>

              <div className="py-2.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <Vibrate className="w-4 h-4 text-[#0A1C3F] dark:text-slate-200 shrink-0" />
                  <div>
                    <p className="text-xs font-bold text-[#0A1C3F] dark:text-slate-100">
                      Vibration
                    </p>
                    <p className="text-[0.6875rem] text-slate-600 dark:text-slate-300">
                      Vibrate on supported Android devices when alerts arrive.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={notifPrefs.vibrationEnabled}
                  aria-label="Toggle notification vibration"
                  onClick={() =>
                    void handleUpdateNotifPrefs({ vibrationEnabled: !notifPrefs.vibrationEnabled })
                  }
                  className={`relative w-11 h-6 rounded-full shrink-0 transition-colors border ${
                    notifPrefs.vibrationEnabled
                      ? 'bg-[#0D9488] border-[#0F766E]'
                      : 'bg-slate-300/80 dark:bg-slate-700 border-slate-400/50'
                  }`}
                >
                  <span
                    className={`block w-4.5 h-4.5 rounded-full bg-white shadow transition-transform mt-[2px] ${
                      notifPrefs.vibrationEnabled ? 'translate-x-[22px]' : 'translate-x-[2px]'
                    }`}
                  />
                </button>
              </div>
            </div>
          </section>

          <section className="rounded-[24px] dp-glass-regular p-4 text-[0.6875rem] text-slate-600 dark:text-slate-300 leading-relaxed">
            In-app bell notifications and local arrival alerts work right away. Background Android push alerts when the app is closed activate once Firebase Cloud Messaging (<code className="font-mono">google-services.json</code>) and the server notification worker are deployed for your Firebase project.
          </section>
        </div>
      )}

      {category === 'location' && (
        <div className="space-y-4 text-xs">
          <section className="rounded-[24px] dp-glass-regular p-5 space-y-2">
            <label className="block text-sm font-bold text-[#0A1C3F] dark:text-slate-100">
              Default navigation app
            </label>
            <GlassSelect
              value={settings?.navigationApp || 'google_maps'}
              onChange={(val) =>
                void updateSettings({ navigationApp: val as 'google_maps' | 'osm' })
              }
              ariaLabel="Default navigation app"
              size="sm"
              options={[
                { value: 'google_maps', label: 'Google Maps' },
                { value: 'osm', label: 'OpenStreetMap Directions' },
              ]}
            />
          </section>

          <section className="rounded-[24px] dp-glass-regular p-5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100 flex items-center gap-1.5">
                <Compass className="w-4 h-4 text-[#FF6B00]" />
                Business Depot Location
              </span>
              {(isOwner || !user) && (
                <button
                  type="button"
                  onClick={onOpenDepotModal}
                  className="px-4 py-1.5 rounded-full dp-glass-navy-cta text-[0.6875rem] font-semibold"
                >
                  {depotLocation ? 'Update Depot' : 'Set Depot Location'}
                </button>
              )}
            </div>
            <p className="font-mono text-[0.6875rem] text-slate-600 dark:text-slate-300 tabular-nums">
              {depotLocation
                ? `${depotLocation.label} · ${formatCoords(depotLocation.latitude, depotLocation.longitude)}`
                : 'Not set yet. Required for route planning.'}
            </p>
          </section>

          {isOwner && activeBusiness && (
            <section className="rounded-[24px] dp-glass-regular p-5 space-y-2.5">
              <label
                htmlFor="dp-dispatch-expiry"
                className="block text-sm font-bold text-[#0A1C3F] dark:text-slate-100"
              >
                Automatic dispatch expiry (30–300 seconds)
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  id="dp-dispatch-expiry"
                  type="number"
                  min={LIMITS.DISPATCH_EXPIRY_MIN}
                  max={LIMITS.DISPATCH_EXPIRY_MAX}
                  value={expiryInput}
                  onChange={(e) => setExpiryInput(e.target.value)}
                  className="w-28 h-10 px-4 rounded-full dp-glass-input font-mono tabular-nums"
                />
                <button
                  type="button"
                  disabled={expirySaving}
                  onClick={() => void handleSaveExpiry()}
                  className="px-5 h-10 rounded-full dp-glass-navy-cta font-semibold disabled:opacity-50"
                >
                  {expirySaving ? 'Saving...' : 'Save'}
                </button>
              </div>
              {expiryMessage && (
                <p className="text-[0.6875rem] font-medium text-[#0F766E] dark:text-teal-300">
                  {expiryMessage}
                </p>
              )}
            </section>
          )}
        </div>
      )}

      {category === 'maps' && (
        <div className="rounded-[24px] dp-glass-regular p-4 sm:p-5">
          <GlobalOfflineMapsPanel />
        </div>
      )}

      {category === 'whatsapp' && (
        <div className="space-y-4 text-xs">
          <section className="rounded-[24px] dp-glass-regular p-5 space-y-3">
            <div className="flex items-center gap-2 text-[#0A1C3F] dark:text-slate-100">
              <MessageCircle className="w-4 h-4 text-[#0D9488] shrink-0" />
              <h2 className="text-sm font-bold">Default WhatsApp App</h2>
            </div>
            <p className="text-[0.6875rem] text-slate-600 dark:text-slate-300">
              Choose which app opens when sharing locations or delivery details directly from this device.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2" role="radiogroup" aria-label="Preferred WhatsApp app">
              {(
                [
                  { id: 'ask', label: 'Ask every time', note: 'Pick before opening' },
                  {
                    id: 'whatsapp',
                    label: 'Standard WhatsApp',
                    note: waApps.isAndroidHost
                      ? waApps.whatsapp
                        ? 'Installed on this device'
                        : 'Not detected'
                      : 'Opens WhatsApp link',
                  },
                  {
                    id: 'whatsapp_business',
                    label: 'WhatsApp Business',
                    note: waApps.isAndroidHost
                      ? waApps.whatsappBusiness
                        ? 'Installed on this device'
                        : 'Not detected'
                      : 'Opens WhatsApp link',
                  },
                ] as { id: WhatsAppAppPreference; label: string; note: string }[]
              ).map((opt) => {
                const active = (settings?.preferredWhatsAppApp || 'ask') === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => void updateSettings({ preferredWhatsAppApp: opt.id })}
                    className={`min-h-[58px] px-3.5 py-2.5 rounded-2xl text-left transition-all flex flex-col justify-between gap-1 ${
                      active ? 'dp-glass-pill-active' : 'dp-glass-pill-idle'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="font-bold">{opt.label}</span>
                      {active && <Check className="w-3.5 h-3.5 text-[#FF6B00] shrink-0" aria-hidden="true" />}
                    </div>
                    <span
                      className={`text-[0.6875rem] ${
                        active ? 'text-slate-200' : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {opt.note}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="text-[0.6875rem] text-slate-600 dark:text-slate-300 leading-relaxed">
              Opening Standard WhatsApp or WhatsApp Business hands off the message draft to your device&apos;s app — you choose the sender account inside WhatsApp and tap Send yourself.
            </p>
          </section>

          <section className="rounded-[24px] dp-glass-regular p-5 space-y-3">
            <div>
              <h2 className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">
                Official WhatsApp Business Platform
              </h2>
              <p className="text-[0.6875rem] text-slate-600 dark:text-slate-300 mt-0.5 leading-relaxed">
                Separate from the WhatsApp apps on your phone. Connect your business&apos;s verified WhatsApp Business Account to send messages from your business number when platform credentials are configured.
              </p>
            </div>
            <WhatsAppBusinessConnectionCard
              businessId={activeBusiness?.id || null}
              businessName={activeBusiness?.name || 'this business'}
              isOwner={isOwner}
              isOnline={isOnline}
            />
          </section>
        </div>
      )}

      {category === 'privacy' && (
        <div className="space-y-4 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          <section className="rounded-[24px] dp-glass-regular p-5 space-y-2.5">
            <h2 className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">
              Data Isolation &amp; Access Control
            </h2>
            <p>
              Each business&apos;s customers, sales, orders, and deliveries are isolated by server-enforced access rules. Riders only see deliveries assigned or broadcast to them.
            </p>
          </section>
          <section className="rounded-[24px] dp-glass-regular p-5 space-y-2.5">
            <h2 className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">
              On-Demand GPS Capture
            </h2>
            <p>
              GPS coordinates are only captured when you tap Pin Here, Use Current GPS, or Enable Location. Background tracking is off by default.
            </p>
          </section>
          <section className="rounded-[24px] dp-glass-regular p-5 space-y-2.5">
            <h2 className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">
              Kenya DPA 2019 Notice
            </h2>
            <p>
              Data practices align with the Kenya Data Protection Act, 2019 principles of purpose limitation, data minimization, and access control.
            </p>
          </section>
        </div>
      )}

      {category === 'uploads' && (
        <div className="space-y-4 text-xs text-slate-600 dark:text-slate-300">
          <section className="rounded-[24px] dp-glass-regular p-5 space-y-3">
            <p>
              {effectiveUser && activeBusiness
                ? 'Changes are saved on this device first and uploaded to the cloud automatically when you are online.'
                : 'Your records are saved on this device. Sign in with Google to back up and upload changes across devices.'}
            </p>

            {uploadMessage && (
              <p className="text-[0.6875rem] font-medium text-[#0F766E] dp-glass-verified rounded-2xl px-3 py-2">
                {uploadMessage}
              </p>
            )}

            {effectiveUser && activeBusiness && offlineDbStatus && (
              <div className="p-3.5 rounded-[18px] border border-slate-200/70 dark:border-white/10 bg-white/40 dark:bg-white/5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-bold text-[#0A1C3F] dark:text-slate-100">
                    <Database className="w-3.5 h-3.5" />
                    Saved on This Device
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[0.625rem] font-bold uppercase tracking-wide ${
                      offlineDbStatus.state === 'complete'
                        ? 'bg-teal-50 text-[#0F766E] border border-teal-200'
                        : offlineDbStatus.state === 'downloading'
                          ? 'bg-orange-50 text-[#FF6B00] border border-orange-200'
                          : 'bg-amber-50 text-amber-800 border border-amber-200'
                    }`}
                  >
                    {offlineDbStatus.state === 'complete' && <CheckCircle2 className="w-3 h-3" />}
                    {offlineDbStatus.state === 'downloading' && (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    )}
                    {offlineDbStatus.state === 'complete'
                      ? 'Available Offline'
                      : offlineDbStatus.state === 'downloading'
                        ? 'Downloading'
                        : offlineDbStatus.state === 'error'
                          ? 'Incomplete'
                          : 'Checking'}
                  </span>
                </div>

                {offlineDbStatus.state === 'downloading' && offlineDbStatus.currentEntity && (
                  <p className="text-[0.6875rem] text-[#0A1C3F] dark:text-slate-200">
                    Downloading: <span className="font-semibold">{offlineDbStatus.currentEntity}</span>
                  </p>
                )}

                {offlineDbStatus.lastError && (
                  <p className="text-[0.6875rem] text-amber-800 bg-amber-50 border border-amber-200 rounded p-2">
                    {offlineDbStatus.lastError} Existing records remain saved on this device.
                  </p>
                )}

                {offlineDbStatus.storageWarning && (
                  <div className="flex items-start gap-1.5 p-2 rounded bg-amber-50 border border-amber-200 text-[0.6875rem] text-amber-900">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{offlineDbStatus.storageWarning}</span>
                  </div>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-1 text-[0.6875rem] tabular-nums pt-1 border-t border-slate-200/70 dark:border-white/10">
                  <span>Customers: <strong className="text-[#0A1C3F] dark:text-slate-100">{offlineDbStatus.counts.customers}</strong></span>
                  <span>Locations: <strong className="text-[#0A1C3F] dark:text-slate-100">{offlineDbStatus.counts.locationHistory}</strong></span>
                  <span>Products: <strong className="text-[#0A1C3F] dark:text-slate-100">{offlineDbStatus.counts.products}</strong></span>
                  <span>Sales: <strong className="text-[#0A1C3F] dark:text-slate-100">{offlineDbStatus.counts.sales}</strong></span>
                  <span>Orders: <strong className="text-[#0A1C3F] dark:text-slate-100">{offlineDbStatus.counts.orders}</strong></span>
                  <span>Deliveries: <strong className="text-[#0A1C3F] dark:text-slate-100">{offlineDbStatus.counts.deliveries}</strong></span>
                  <span>Team: <strong className="text-[#0A1C3F] dark:text-slate-100">{offlineDbStatus.counts.members}</strong></span>
                  <span>Assignments: <strong className="text-[#0A1C3F] dark:text-slate-100">{offlineDbStatus.counts.assignmentHistory}</strong></span>
                  <span>Comms Log: <strong className="text-[#0A1C3F] dark:text-slate-100">{offlineDbStatus.counts.communicationLogs}</strong></span>
                </div>

                {offlineDbStatus.quotaUsedBytes !== null &&
                  offlineDbStatus.quotaTotalBytes !== null &&
                  offlineDbStatus.quotaTotalBytes > 0 && (
                    <div className="space-y-1 pt-1 border-t border-slate-200/70 dark:border-white/10">
                      <div className="flex justify-between text-[0.6875rem] text-slate-500 dark:text-slate-400 tabular-nums">
                        <span>Device storage used</span>
                        <span>
                          {(offlineDbStatus.quotaUsedBytes / (1024 * 1024)).toFixed(1)} MB /{' '}
                          {(offlineDbStatus.quotaTotalBytes / (1024 * 1024)).toFixed(0)} MB
                        </span>
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-slate-200 dark:bg-white/15 overflow-hidden">
                        <div
                          className="h-full bg-[#0A1C3F] dark:bg-[#FF6B00]"
                          style={{
                            width: `${Math.min(
                              100,
                              Math.max(
                                2,
                                (offlineDbStatus.quotaUsedBytes /
                                  offlineDbStatus.quotaTotalBytes) *
                                  100
                              )
                            )}%`,
                          }}
                        />
                      </div>
                    </div>
                  )}

                {offlineDbStatus.lastFullSyncAt && (
                  <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400">
                    Last uploaded:{' '}
                    {new Date(offlineDbStatus.lastFullSyncAt).toLocaleString()}
                  </p>
                )}

                <div className="pt-1 flex justify-end">
                  <button
                    type="button"
                    onClick={async () => {
                      await clearOfflineTileCache();
                      setUploadMessage(
                        'Cached map tiles cleared. Business records were preserved.'
                      );
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full dp-glass-control text-[0.6875rem] font-semibold"
                  >
                    <Trash2 className="w-3 h-3" />
                    Clear Map Tile Cache Only
                  </button>
                </div>
              </div>
            )}

            {syncHealth.unresolvedError && (
              <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900">
                {syncHealth.unresolvedError}
              </div>
            )}

            {effectiveUser &&
              activeBusiness &&
              syncHealth.pendingCount > 0 &&
              !syncHealth.unresolvedError && (
                <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400 tabular-nums">
                  {syncHealth.pendingCount} change(s) waiting to upload when online.
                </p>
              )}

            {conflicts.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-200/70 dark:border-white/10">
                <p className="font-bold text-amber-900 dark:text-amber-300 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                  Unresolved Conflicts ({conflicts.length})
                </p>
                {conflicts.map((cf) => {
                  const localObj = (cf.localRecord || {}) as Record<string, unknown>;
                  const remoteObj = (cf.remoteRecord || {}) as Record<string, unknown>;
                  const label = String(
                    localObj.name ||
                      remoteObj.name ||
                      localObj.deliveryNumber ||
                      remoteObj.deliveryNumber ||
                      localObj.saleNumber ||
                      cf.entityId
                  );
                  const isResolving = resolvingConflictId === cf.id;
                  return (
                    <div
                      key={cf.id}
                      className="p-3 rounded-xl border border-amber-200 bg-amber-50/60 dark:bg-amber-950/30 dark:border-amber-700/40 space-y-2"
                    >
                      <p className="font-semibold text-[#0A1C3F] dark:text-slate-100">
                        {cf.entityType}: {label}
                      </p>
                      <div className="grid grid-cols-2 gap-2 text-[0.6875rem]">
                        <div className="p-2 rounded-lg bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-white/10">
                          <p className="font-bold text-[#0A1C3F] dark:text-slate-100">
                            This Device (v{cf.localVersion})
                          </p>
                          <p className="text-slate-500 dark:text-slate-400">
                            {new Date(cf.localUpdatedAt).toLocaleString()}
                          </p>
                        </div>
                        <div className="p-2 rounded-lg bg-white dark:bg-slate-900/70 border border-slate-200 dark:border-white/10">
                          <p className="font-bold text-[#0A1C3F] dark:text-slate-100">
                            Cloud Copy (v{cf.remoteVersion})
                          </p>
                          <p className="text-slate-500 dark:text-slate-400">
                            {new Date(cf.remoteUpdatedAt).toLocaleString()}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={isResolving}
                          onClick={async () => {
                            setResolvingConflictId(cf.id);
                            try {
                              await resolveConflict(cf.id, 'local');
                            } finally {
                              setResolvingConflictId(null);
                            }
                          }}
                          className="flex-1 h-9 rounded-full dp-glass-navy-cta text-[0.6875rem] font-semibold disabled:opacity-50"
                        >
                          Keep Device Copy
                        </button>
                        <button
                          type="button"
                          disabled={isResolving}
                          onClick={async () => {
                            setResolvingConflictId(cf.id);
                            try {
                              await resolveConflict(cf.id, 'remote');
                            } finally {
                              setResolvingConflictId(null);
                            }
                          }}
                          className="flex-1 h-9 rounded-full dp-glass-control text-[0.6875rem] font-semibold disabled:opacity-50"
                        >
                          Use Cloud Copy
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {category === 'pos' && (
        <div className="space-y-4 text-xs">
          <section className="rounded-[24px] dp-glass-regular p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[#0A1C3F] dark:text-slate-100">
                <Store className="w-4 h-4 text-[#FF6B00] shrink-0" />
                <h2 className="text-sm font-bold">Checkout Defaults</h2>
              </div>
              <span className="text-[0.6875rem] text-slate-500 dark:text-slate-400">
                {activeBusiness?.name || 'This device'}
              </span>
            </div>

            {posSaveMsg && (
              <p className="text-[0.6875rem] font-medium text-[#0F766E] dp-glass-verified rounded-2xl px-3 py-2">
                {posSaveMsg}
              </p>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label className="block font-semibold text-[#0A1C3F] dark:text-slate-100">
                  Default payment method
                </label>
                <GlassSelect
                  value={savedPosPrefs.defaultPaymentMethod}
                  onChange={(val) => void savePosPrefs({ defaultPaymentMethod: val as PaymentMethod })}
                  ariaLabel="Default payment method"
                  size="sm"
                  options={[
                    { value: 'cash', label: 'Cash' },
                    { value: 'mpesa', label: 'M-Pesa' },
                    { value: 'bank_transfer', label: 'Bank transfer' },
                    { value: 'credit', label: 'Credit (Pay later)' },
                    { value: 'other', label: 'Other' },
                  ]}
                />
              </div>

              <div className="space-y-1.5">
                <label className="block font-semibold text-[#0A1C3F] dark:text-slate-100">
                  Opening POS view on mobile
                </label>
                <GlassSelect
                  value={savedPosPrefs.defaultMobilePane}
                  onChange={(val) => void savePosPrefs({ defaultMobilePane: val as 'catalog' | 'cart' })}
                  ariaLabel="Opening POS view on mobile"
                  size="sm"
                  options={[
                    { value: 'catalog', label: 'Products catalog' },
                    { value: 'cart', label: 'Cart & checkout' },
                  ]}
                />
              </div>
            </div>

            <div className="space-y-2 pt-1">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={savedPosPrefs.defaultSplitMode}
                  onChange={(e) => void savePosPrefs({ defaultSplitMode: e.target.checked })}
                  className="mt-0.5 rounded border-slate-300 text-[#0A1C3F]"
                />
                <span>
                  <span className="font-semibold text-[#0A1C3F] dark:text-slate-100 block">
                    Start new sales in split-payment mode
                  </span>
                  <span className="text-[0.6875rem] text-slate-600 dark:text-slate-300">
                    Can still be toggled per sale during checkout.
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={savedPosPrefs.defaultAllowNegativeStock}
                  onChange={(e) => void savePosPrefs({ defaultAllowNegativeStock: e.target.checked })}
                  className="mt-0.5 rounded border-slate-300 text-[#0A1C3F]"
                />
                <span>
                  <span className="font-semibold text-[#0A1C3F] dark:text-slate-100 block">
                    Pre-check negative stock override
                  </span>
                  <span className="text-[0.6875rem] text-slate-600 dark:text-slate-300">
                    Allows completing tracked sales when stock drops below zero.
                  </span>
                </span>
              </label>
            </div>

            <div className="space-y-1.5 pt-2 border-t border-slate-200/70 dark:border-white/10">
              <label htmlFor="dp-quick-cash" className="block font-semibold text-[#0A1C3F] dark:text-slate-100">
                Quick cash buttons (KES, comma-separated)
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  id="dp-quick-cash"
                  type="text"
                  value={quickCashInput}
                  onChange={(e) => setQuickCashInput(e.target.value)}
                  placeholder="500, 1000, 2000, 5000"
                  className="flex-1 min-w-[180px] h-10 px-4 rounded-full dp-glass-input font-mono tabular-nums"
                />
                <button
                  type="button"
                  onClick={() => {
                    const parsed = parseQuickCashInput(quickCashInput);
                    setQuickCashInput(parsed.join(', '));
                    void savePosPrefs({ quickCashAmounts: parsed });
                  }}
                  className="px-4 h-10 rounded-full dp-glass-navy-cta font-semibold"
                >
                  Save Amounts
                </button>
              </div>
            </div>

            <div className="space-y-1.5 pt-2 border-t border-slate-200/70 dark:border-white/10">
              <label htmlFor="dp-receipt-note" className="block font-semibold text-[#0A1C3F] dark:text-slate-100">
                Default receipt note (optional)
              </label>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  id="dp-receipt-note"
                  type="text"
                  maxLength={140}
                  value={receiptNoteDraft}
                  onChange={(e) => setReceiptNoteDraft(e.target.value)}
                  placeholder="e.g. Thank you for shopping with us"
                  className="flex-1 h-10 px-4 rounded-full dp-glass-input"
                />
                <button
                  type="button"
                  onClick={() => void savePosPrefs({ defaultReceiptNote: receiptNoteDraft.trim() })}
                  className="px-4 h-10 rounded-full dp-glass-navy-cta font-semibold shrink-0"
                >
                  Save Note
                </button>
              </div>
            </div>
          </section>

          <section className="rounded-[24px] dp-glass-regular p-5 space-y-4 leading-relaxed text-slate-600 dark:text-slate-300">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[#0A1C3F] dark:text-slate-100">
                <Lock className="w-4 h-4 text-[#FF6B00] shrink-0" />
                <h2 className="text-sm font-bold">POS Lock &amp; Credential Security</h2>
              </div>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[0.6875rem] font-bold ${
                  posSecurityStatus.state === 'RECOVERY_REQUIRED'
                    ? 'bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-200'
                    : posSecurityStatus.state === 'TEMPORARILY_LOCKED'
                      ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-200'
                      : posSecurityStatus.configured
                        ? 'bg-teal-100 text-[#0F766E] dark:bg-teal-950/60 dark:text-teal-200'
                        : 'bg-slate-200/80 text-slate-700 dark:bg-white/10 dark:text-slate-200'
                }`}
              >
                {posSecurityStatus.state === 'NOT_CONFIGURED'
                  ? 'Not configured'
                  : posSecurityStatus.state === 'RECOVERY_REQUIRED'
                    ? 'Recovery required'
                    : posSecurityStatus.state === 'TEMPORARILY_LOCKED'
                      ? `Locked (${formatLockoutRemaining(posSecurityStatus.remainingLockoutMs)})`
                      : posSecurityStatus.state === 'UNLOCKED'
                        ? 'Active · Unlocked'
                        : 'Active · Locked'}
              </span>
            </div>

            {user && !hasLinkedGoogleAccount && (
              <div className="p-3.5 rounded-[18px] border border-amber-200/80 dark:border-amber-500/40 bg-amber-50/90 dark:bg-amber-950/40 text-[0.6875rem] text-amber-950 dark:text-amber-100 space-y-2.5">
                <p className="leading-relaxed">
                  Link a Google account to enable secure recovery if POS passcode attempts are exceeded.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    void linkGoogleAccountForPosSecurity().then((res) => {
                      setPosSecurityMsg(res.message);
                    });
                  }}
                  className="px-4 h-9 rounded-full dp-glass-orange-cta font-bold"
                >
                  Link Google Account
                </button>
              </div>
            )}

            {posSecurityMsg && (
              <p className="text-[0.6875rem] font-medium text-[#0F766E] dp-glass-verified rounded-2xl px-3 py-2">
                {posSecurityMsg}
              </p>
            )}

            {posSecurityStatus.state === 'RECOVERY_REQUIRED' && (
              <div className="p-3.5 rounded-[18px] border border-red-200/80 dark:border-red-500/40 bg-red-50/90 dark:bg-red-950/40 text-[0.6875rem] text-red-900 dark:text-red-100">
                {getRecoveryReasonMessage(posSecurityStatus.recoveryReason)}
              </div>
            )}

            {posSecurityStatus.configured && (
              <div className="space-y-3 pt-1 border-t border-slate-200/70 dark:border-white/10">
                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={posSecurityStatus.policy.requireOnEnter}
                    disabled={!canManagePosSecurity}
                    onChange={(e) => updatePosPolicy({ requireOnEnter: e.target.checked })}
                    className="mt-0.5 rounded border-slate-300"
                  />
                  <span>
                    <span className="font-semibold text-[#0A1C3F] dark:text-slate-100 block">
                      Require credential when entering POS
                    </span>
                    <span className="text-[0.6875rem]">
                      Prompts for your POS PIN or passphrase when opening POS mode.
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={posSecurityStatus.policy.requireOnExit}
                    disabled={!canManagePosSecurity}
                    onChange={(e) => updatePosPolicy({ requireOnExit: e.target.checked })}
                    className="mt-0.5 rounded border-slate-300"
                  />
                  <span>
                    <span className="font-semibold text-[#0A1C3F] dark:text-slate-100 block">
                      Require credential when exiting POS
                    </span>
                    <span className="text-[0.6875rem]">
                      Helps keep cashiers inside POS mode on shared shop counters.
                    </span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={posSecurityStatus.policy.lockOnBackground}
                    disabled={!canManagePosSecurity}
                    onChange={(e) => updatePosPolicy({ lockOnBackground: e.target.checked })}
                    className="mt-0.5 rounded border-slate-300"
                  />
                  <span>
                    <span className="font-semibold text-[#0A1C3F] dark:text-slate-100 block">
                      Lock automatically after backgrounding
                    </span>
                    <span className="text-[0.6875rem]">
                      Re-locks POS when returning from another app or locking the screen.
                    </span>
                  </span>
                </label>

                {posSecurityStatus.policy.lockOnBackground && (
                  <div className="space-y-1.5">
                    <label className="block font-semibold text-[#0A1C3F] dark:text-slate-100">
                      Auto-lock delay
                    </label>
                    <GlassSelect
                      value={String(posSecurityStatus.policy.autoLockSeconds)}
                      onChange={(val) =>
                        updatePosPolicy({ autoLockSeconds: Number(val) as PosAutoLockSeconds })
                      }
                      ariaLabel="POS auto-lock delay"
                      size="sm"
                      disabled={!canManagePosSecurity}
                      options={[
                        { value: '0', label: 'Immediately' },
                        { value: '30', label: 'After 30 seconds' },
                        { value: '60', label: 'After 1 minute' },
                        { value: '300', label: 'After 5 minutes' },
                        { value: '900', label: 'After 15 minutes' },
                        { value: '-1', label: 'Never (manual lock only)' },
                      ]}
                    />
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-wrap gap-2 pt-1">
              {!posSecurityStatus.configured ? (
                <button
                  type="button"
                  disabled={!canManagePosSecurity}
                  onClick={() => setPosSecurityModal('setup')}
                  className="px-4 h-10 rounded-full dp-glass-orange-cta font-bold disabled:opacity-50"
                >
                  Set Up POS Lock
                </button>
              ) : (
                <>
                  {posSecurityStatus.state === 'UNLOCKED' && (
                    <button
                      type="button"
                      onClick={() => {
                        markPosSessionLocked(posBusinessKey);
                        setPosSecurityStatus(getPosSecurityStatus(posBusinessKey));
                        setPosSecurityMsg('POS locked for this session.');
                      }}
                      className="px-4 h-10 rounded-full dp-glass-navy-cta font-semibold"
                    >
                      Lock Now
                    </button>
                  )}
                  {canManagePosSecurity && (
                    <>
                      <button
                        type="button"
                        disabled={
                          posSecurityStatus.state === 'RECOVERY_REQUIRED' ||
                          posSecurityStatus.state === 'TEMPORARILY_LOCKED'
                        }
                        onClick={() => setPosSecurityModal('change')}
                        className="px-4 h-10 rounded-full dp-glass-control font-semibold disabled:opacity-50"
                      >
                        Change Credential
                      </button>
                      <button
                        type="button"
                        onClick={() => setPosSecurityModal('recover')}
                        className="px-4 h-10 rounded-full dp-glass-control font-semibold text-amber-800 dark:text-amber-300"
                      >
                        Owner Reset
                      </button>
                      <button
                        type="button"
                        disabled={
                          posSecurityStatus.state === 'RECOVERY_REQUIRED' ||
                          posSecurityStatus.state === 'TEMPORARILY_LOCKED'
                        }
                        onClick={() => setPosSecurityModal('disable')}
                        className="px-4 h-10 rounded-full dp-glass-control font-semibold text-red-700 dark:text-red-300 disabled:opacity-50"
                      >
                        Disable Lock
                      </button>
                    </>
                  )}
                </>
              )}
            </div>

            {!canManagePosSecurity && (
              <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400">
                Only the business Owner can set up, change, reset, or disable POS lock credentials.
              </p>
            )}
          </section>

          {posSecurityModal && (
            <PosSecurityModal
              open={true}
              action={posSecurityModal}
              businessId={posBusinessKey}
              businessName={activeBusiness?.name || 'Local Workspace'}
              businessPhones={[
                businessProfile?.primaryPhone || '',
                businessProfile?.alternativePhone || '',
                businessProfile?.whatsapp || '',
              ].filter(Boolean)}
              isOwner={isOwner}
              isStandaloneLocalWorkspace={!user && !activeBusiness}
              currentStatus={posSecurityStatus}
              onClose={() => setPosSecurityModal(null)}
              onCompleted={(nextStatus, msg) => {
                setPosSecurityStatus(nextStatus);
                setPosSecurityMsg(msg);
                setPosSecurityModal(null);
                if (posSecurityModal === 'setup' || posSecurityModal === 'recover') {
                  clearPosReverifyRequired(posBusinessKey);
                }
              }}
            />
          )}
        </div>
      )}

      {category === 'account' && (
        <div className="space-y-4 text-xs">
          <section className="rounded-[24px] dp-glass-regular p-5 space-y-4">
            {effectiveUser ? (
              <>
                <div className="flex items-center gap-3.5 min-w-0">
                  {effectiveUser.photoURL ? (
                    <img
                      src={effectiveUser.photoURL}
                      alt={effectiveUser.displayName || 'Account'}
                      referrerPolicy="no-referrer"
                      className="w-12 h-12 rounded-full object-cover border border-white/60 shadow-sm shrink-0"
                    />
                  ) : (
                    <div className="w-12 h-12 rounded-full bg-[#0A1C3F] text-white flex items-center justify-center shrink-0">
                      <UserCheck className="w-5 h-5 text-[#FF8A33]" />
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100 truncate">
                      {effectiveUser.displayName || 'DeliverPin Account'}
                    </p>
                    <p className="text-xs text-slate-600 dark:text-slate-300 truncate">
                      {effectiveUser.email}
                    </p>
                  </div>
                </div>

                {activeBusiness && activeMembership && (
                  <div className="p-3.5 rounded-[18px] border border-slate-200/70 dark:border-white/10 bg-white/40 dark:bg-white/5 space-y-1">
                    <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400">
                      Active workspace
                    </p>
                    <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">
                      {activeBusiness.name}
                    </p>
                    <p className="text-[0.6875rem] font-semibold text-[#FF6B00] capitalize">
                      {activeMembership.role}
                      {activeMembership.role === 'staff' && activeMembership.hasRiderAccess
                        ? ' & Rider'
                        : ''}
                      {isOfflineSessionRestored ? ' · Offline workspace' : ''}
                    </p>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => void signOutUser()}
                  className="w-full min-h-[46px] rounded-full dp-glass-control text-sm font-semibold inline-flex items-center justify-center gap-2"
                >
                  <LogOut className="w-4 h-4" />
                  Sign Out
                </button>
              </>
            ) : (
              <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                You are not signed in. Return to the Account page to sign in with Google and back up your business records across devices.
              </p>
            )}
          </section>

          <SettingsSupportCard />
        </div>
      )}
    </PageLayoutShell>
  );
};

const SettingsSupportCard: React.FC = () => {
  const { activeBusiness, activeMembership, user, isOnline, syncHealth } = useApp();
  const [open, setOpen] = useState(false);
  return (
    <>
      <section className="rounded-[24px] dp-glass-regular p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-bold text-[#0A1C3F] dark:text-slate-100">Need help or found a bug?</p>
          <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
            Save a problem report with sanitized diagnostics and optional screenshots.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="px-4 py-2 rounded-full dp-glass-control text-xs font-semibold text-[#0A1C3F]"
        >
          Report a Problem
        </button>
      </section>
      <SupportReportModal
        open={open}
        onClose={() => setOpen(false)}
        initialScreen="settings_account"
        businessId={activeBusiness?.id || 'local'}
        userUid={user?.uid || null}
        userName={user?.displayName || undefined}
        role={activeMembership?.role || null}
        isOnline={isOnline}
        pendingSyncCount={syncHealth.pendingCount}
      />
    </>
  );
};
