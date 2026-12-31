/**
 * DeliverPin Notification Core
 * Handles permission state, role/permission-aware preferences, lock-screen redaction,
 * deduplication, local GPS arrival notifications, device token bridge helpers, and
 * secure membership/permission-checked notification deep-link routing.
 */

import type {
  BusinessMembership,
  MemberRole,
  NotificationCategory,
  NotificationDeepLinkPayload,
  NotificationPreferences,
  NotificationTargetScreen,
  OperationalNotification,
  StaffPermissions,
} from './types';

export type NotificationPermissionState = 'granted' | 'denied' | 'prompt' | 'unsupported';

export interface NotificationCategoryMeta {
  id: NotificationCategory;
  label: string;
  description: string;
  channelId: string;
  channelName: string;
  importance: 'high' | 'default';
}

export const NOTIFICATION_CATEGORY_META: Record<NotificationCategory, NotificationCategoryMeta> = {
  new_orders: {
    id: 'new_orders',
    label: 'New deliveries',
    description: 'Get notified when a new delivery is created or updated.',
    channelId: 'dp_orders',
    channelName: 'New Deliveries',
    importance: 'high',
  },
  delivery_assignments: {
    id: 'delivery_assignments',
    label: 'Delivery assignments',
    description: 'Alerts for new dispatch requests, assignments, and reassignments.',
    channelId: 'dp_delivery_assignments',
    channelName: 'Delivery Assignments',
    importance: 'high',
  },
  delivery_progress: {
    id: 'delivery_progress',
    label: 'Delivery progress',
    description: 'Updates when riders accept, start, complete, or report a delivery issue.',
    channelId: 'dp_delivery_progress',
    channelName: 'Delivery Progress',
    importance: 'default',
  },
  arrival_alerts: {
    id: 'arrival_alerts',
    label: 'Arrival alerts',
    description: 'Alerts when approaching a delivery destination while DeliverPin is active.',
    channelId: 'dp_arrival_alerts',
    channelName: 'Arrival Alerts',
    importance: 'high',
  },
  payment_updates: {
    id: 'payment_updates',
    label: 'Payment updates',
    description: 'Alerts when payments are recorded, refunded, or partially settled.',
    channelId: 'dp_payments',
    channelName: 'Payment Updates',
    importance: 'default',
  },
  reconciliation_updates: {
    id: 'reconciliation_updates',
    label: 'Reconciliation updates',
    description: 'Alerts when deliveries convert to sales or need attention.',
    channelId: 'dp_reconciliation',
    channelName: 'Reconciliation Updates',
    importance: 'high',
  },
  business_activity: {
    id: 'business_activity',
    label: 'Other important business activity',
    description: 'Team invitations, cancellations, expired dispatches, and key alerts.',
    channelId: 'dp_business_activity',
    channelName: 'Business Activity',
    importance: 'default',
  },
  low_stock_alerts: {
    id: 'low_stock_alerts',
    label: 'Low stock alerts',
    description: 'Alerts when tracked products drop to or below their reorder level.',
    channelId: 'dp_low_stock',
    channelName: 'Low Stock Alerts',
    importance: 'default',
  },
};

export const NOTIFICATION_CATEGORY_ORDER: NotificationCategory[] = [
  'new_orders',
  'delivery_assignments',
  'delivery_progress',
  'arrival_alerts',
  'payment_updates',
  'reconciliation_updates',
  'business_activity',
  'low_stock_alerts',
];

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  new_orders: true,
  delivery_assignments: true,
  delivery_progress: true,
  arrival_alerts: true,
  payment_updates: true,
  reconciliation_updates: true,
  business_activity: true,
  low_stock_alerts: true,
  soundEnabled: true,
  vibrationEnabled: true,
  updatedAt: 0,
};

export function normalizeNotificationPreferences(
  raw?: Partial<NotificationPreferences> | null,
  legacySoundAlertsEnabled?: boolean
): NotificationPreferences {
  const soundEnabled =
    typeof raw?.soundEnabled === 'boolean'
      ? raw.soundEnabled
      : typeof legacySoundAlertsEnabled === 'boolean'
        ? legacySoundAlertsEnabled
        : true;
  return {
    new_orders: raw?.new_orders !== false,
    delivery_assignments: raw?.delivery_assignments !== false,
    delivery_progress: raw?.delivery_progress !== false,
    arrival_alerts: raw?.arrival_alerts !== false,
    payment_updates: raw?.payment_updates !== false,
    reconciliation_updates: raw?.reconciliation_updates !== false,
    business_activity: raw?.business_activity !== false,
    low_stock_alerts: raw?.low_stock_alerts !== false,
    soundEnabled,
    vibrationEnabled: raw?.vibrationEnabled !== false,
    updatedAt: typeof raw?.updatedAt === 'number' ? raw.updatedAt : 0,
  };
}

/**
 * Returns ONLY notification categories relevant and authorized for the user's role & permissions.
 * Riders never see owner-only financial reconciliation or low-stock alerts.
 */
export function getVisibleNotificationCategories(
  role: MemberRole | null | undefined,
  permissions?: Partial<StaffPermissions> | null,
  hasRiderAccess?: boolean
): NotificationCategory[] {
  if (!role) {
    // Local pre-sign-in workspace: keep rider/order basics visible for preview
    return [
      'new_orders',
      'delivery_assignments',
      'delivery_progress',
      'arrival_alerts',
      'payment_updates',
      'low_stock_alerts',
    ];
  }
  if (role === 'owner') {
    return [...NOTIFICATION_CATEGORY_ORDER];
  }
  if (role === 'rider') {
    return ['delivery_assignments', 'delivery_progress', 'arrival_alerts', 'business_activity'];
  }
  // Staff: respect granular permissions
  const list: NotificationCategory[] = [];
  if (permissions?.canManageOrders) {
    list.push('new_orders');
  }
  if (
    permissions?.canManageDeliveries ||
    permissions?.canDispatchRiders ||
    hasRiderAccess
  ) {
    list.push('delivery_assignments', 'delivery_progress', 'arrival_alerts');
  }
  if (
    permissions?.canManageSales ||
    permissions?.canManageOrders ||
    permissions?.canViewFinancialReports
  ) {
    list.push('payment_updates');
  }
  if (
    permissions?.canManageSales ||
    permissions?.canManageOrders ||
    permissions?.canManageDeliveries ||
    permissions?.canViewFinancialReports
  ) {
    list.push('reconciliation_updates');
  }
  list.push('business_activity');
  if (permissions?.canManageInventory || permissions?.canManageProducts) {
    list.push('low_stock_alerts');
  }
  return Array.from(new Set(list));
}

export function getNotificationEventCategory(
  type: OperationalNotification['type']
): NotificationCategory {
  switch (type) {
    case 'new_order':
    case 'order_assigned':
      return 'new_orders';
    case 'delivery_request':
    case 'delivery_offered':
    case 'delivery_assigned':
    case 'delivery_reassigned':
    case 'delivery_cancelled':
      return 'delivery_assignments';
    case 'delivery_accepted':
    case 'delivery_declined':
    case 'delivery_started':
    case 'handover_completed':
    case 'handover_failed':
      return 'delivery_progress';
    case 'delivery_arrived':
      return 'arrival_alerts';
    case 'payment_recorded':
    case 'payment_submitted':
    case 'payment_verified':
    case 'payment_rejected':
    case 'order_refunded':
      return 'payment_updates';
    case 'reconciliation_required':
    case 'reconciliation_completed':
    case 'reconciliation_attention':
      return 'reconciliation_updates';
    case 'low_stock':
      return 'low_stock_alerts';
    case 'dispatch_expired':
    case 'all_declined':
    case 'order_cancelled':
    case 'invitation':
    case 'status_change':
    case 'test_notification':
    default:
      return 'business_activity';
  }
}

export function getChannelForCategory(category: NotificationCategory): string {
  return NOTIFICATION_CATEGORY_META[category]?.channelId || 'dp_business_activity';
}

export function shouldShowCategoryForUser(
  category: NotificationCategory,
  prefs: NotificationPreferences,
  role: MemberRole | null | undefined,
  permissions?: Partial<StaffPermissions> | null,
  hasRiderAccess?: boolean
): boolean {
  const allowed = getVisibleNotificationCategories(role, permissions, hasRiderAccess);
  if (!allowed.includes(category)) return false;
  return prefs[category] !== false;
}

/**
 * Redacts phone numbers, GPS coordinates, and currency amounts for lock-screen display.
 */
export function sanitizeLockScreenText(raw: string): string {
  if (!raw) return 'Open DeliverPin to view details.';
  let out = raw;
  // Redact Kenyan & international phone numbers
  out = out.replace(/(\+?254|0)\s*[17]\d{2}[\s-]?\d{3}[\s-]?\d{3}/g, '[phone hidden]');
  out = out.replace(/\+\d{8,15}/g, '[phone hidden]');
  // Redact KES / Ksh currency amounts
  out = out.replace(/\b(?:KES|KSH|Ksh)\.?\s*[\d,]+(?:\.\d{1,2})?/gi, 'an amount');
  // Redact raw coordinate pairs like -1.29210, 36.82190
  out = out.replace(/-?\d{1,2}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}/g, '[location hidden]');
  return out.trim().slice(0, 140);
}

// --- Bounded Deduplication Cache ---
const DEDUPE_STORAGE_KEY = 'deliverpin_seen_notif_keys_v1';
const MAX_DEDUPE_KEYS = 200;
const memoryDedupeSet = new Set<string>();

function loadDedupeKeys(): string[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(DEDUPE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((k) => typeof k === 'string') : [];
  } catch {
    return [];
  }
}

function persistDedupeKeys(keys: string[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(DEDUPE_STORAGE_KEY, JSON.stringify(keys.slice(-MAX_DEDUPE_KEYS)));
  } catch {
    // Ignore storage quota errors
  }
}

export function isDuplicateNotificationEvent(dedupeKey: string | undefined | null): boolean {
  if (!dedupeKey) return false;
  if (memoryDedupeSet.has(dedupeKey)) return true;
  const stored = loadDedupeKeys();
  if (stored.includes(dedupeKey)) {
    memoryDedupeSet.add(dedupeKey);
    return true;
  }
  return false;
}

export function markNotificationEventSeen(dedupeKey: string | undefined | null): void {
  if (!dedupeKey) return;
  memoryDedupeSet.add(dedupeKey);
  const stored = loadDedupeKeys();
  if (!stored.includes(dedupeKey)) {
    stored.push(dedupeKey);
    persistDedupeKeys(stored);
  }
}

export function clearNotificationDedupeCacheForTest(): void {
  memoryDedupeSet.clear();
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(DEDUPE_STORAGE_KEY);
    }
  } catch {
    // Ignore
  }
}

// --- Native Android Bridge Accessors ---
interface DeliverPinNotificationHost {
  getNotificationPermissionState?: () => string;
  requestNotificationPermission?: () => string;
  openNotificationSettings?: () => boolean;
  getFcmToken?: () => string;
  hasFcmToken?: () => boolean;
  refreshFcmToken?: () => boolean;
  getNotificationDiagnostics?: () => string;
  syncNotificationPreferences?: (json: string) => void;
  showLocalNotification?: (json: string) => boolean;
  clearPendingTokenOnLogout?: () => void;
}

export interface NativeNotificationDiagnostics {
  platform: 'android' | 'web';
  permissionState: NotificationPermissionState;
  firebaseConfigured: boolean;
  hasFcmToken: boolean;
  lastTokenSavedAt: number;
  lastTokenError: string;
  lastReceivedAt: number;
  lastDisplayedAt: number;
  lastDisplayFailure: string;
  lastOpenedAt: number;
  lastEventType: string;
}

function getAndroidHost(): DeliverPinNotificationHost | null {
  if (typeof window === 'undefined') return null;
  const host = (window as unknown as { DeliverPinHost?: DeliverPinNotificationHost }).DeliverPinHost;
  return host || null;
}

export function isNativeAndroidNotificationHost(): boolean {
  const host = getAndroidHost();
  return Boolean(host && typeof host.getNotificationPermissionState === 'function');
}

export function getNotificationPermissionState(): NotificationPermissionState {
  const host = getAndroidHost();
  if (host && typeof host.getNotificationPermissionState === 'function') {
    try {
      const val = host.getNotificationPermissionState();
      if (val === 'granted' || val === 'denied' || val === 'prompt' || val === 'unsupported') {
        return val;
      }
    } catch {
      return 'unsupported';
    }
  }
  if (typeof window !== 'undefined' && 'Notification' in window) {
    const perm = window.Notification.permission;
    if (perm === 'granted') return 'granted';
    if (perm === 'denied') return 'denied';
    return 'prompt';
  }
  return 'unsupported';
}

export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  const host = getAndroidHost();
  if (host && typeof host.requestNotificationPermission === 'function') {
    try {
      const immediate = host.requestNotificationPermission();
      if (immediate === 'granted' || immediate === 'denied') return immediate;
      // On Android 13+, native dialog resolves asynchronously; re-check briefly after user interaction
      return 'prompt';
    } catch {
      return 'unsupported';
    }
  }
  if (typeof window !== 'undefined' && 'Notification' in window) {
    try {
      const res = await window.Notification.requestPermission();
      if (res === 'granted') return 'granted';
      if (res === 'denied') return 'denied';
      return 'prompt';
    } catch {
      return 'denied';
    }
  }
  return 'unsupported';
}

export function openNotificationSettings(): boolean {
  const host = getAndroidHost();
  if (host && typeof host.openNotificationSettings === 'function') {
    try {
      return host.openNotificationSettings() === true;
    } catch {
      return false;
    }
  }
  return false;
}

export function getNativeFcmToken(): string | null {
  const host = getAndroidHost();
  if (!host || typeof host.getFcmToken !== 'function') return null;
  try {
    const tok = host.getFcmToken();
    return tok && tok.trim().length > 10 ? tok.trim() : null;
  } catch {
    return null;
  }
}

export function hasNativeFcmToken(): boolean {
  const host = getAndroidHost();
  if (!host) return false;
  if (typeof host.hasFcmToken === 'function') {
    try {
      return host.hasFcmToken() === true;
    } catch {
      return false;
    }
  }
  return Boolean(getNativeFcmToken());
}

export function refreshNativeFcmToken(): boolean {
  const host = getAndroidHost();
  if (!host || typeof host.refreshFcmToken !== 'function') return false;
  try {
    return host.refreshFcmToken() === true;
  } catch {
    return false;
  }
}

export function getNativeNotificationDiagnostics(): NativeNotificationDiagnostics {
  const host = getAndroidHost();
  if (host && typeof host.getNotificationDiagnostics === 'function') {
    try {
      const parsed = JSON.parse(host.getNotificationDiagnostics()) as Partial<NativeNotificationDiagnostics>;
      return {
        platform: 'android',
        permissionState:
          parsed.permissionState === 'granted' ||
          parsed.permissionState === 'denied' ||
          parsed.permissionState === 'prompt' ||
          parsed.permissionState === 'unsupported'
            ? parsed.permissionState
            : getNotificationPermissionState(),
        firebaseConfigured: Boolean(parsed.firebaseConfigured),
        hasFcmToken: Boolean(parsed.hasFcmToken),
        lastTokenSavedAt: typeof parsed.lastTokenSavedAt === 'number' ? parsed.lastTokenSavedAt : 0,
        lastTokenError: typeof parsed.lastTokenError === 'string' ? parsed.lastTokenError : '',
        lastReceivedAt: typeof parsed.lastReceivedAt === 'number' ? parsed.lastReceivedAt : 0,
        lastDisplayedAt: typeof parsed.lastDisplayedAt === 'number' ? parsed.lastDisplayedAt : 0,
        lastDisplayFailure: typeof parsed.lastDisplayFailure === 'string' ? parsed.lastDisplayFailure : '',
        lastOpenedAt: typeof parsed.lastOpenedAt === 'number' ? parsed.lastOpenedAt : 0,
        lastEventType: typeof parsed.lastEventType === 'string' ? parsed.lastEventType : '',
      };
    } catch {
      // Fallback below
    }
  }
  return {
    platform: isNativeAndroidNotificationHost() ? 'android' : 'web',
    permissionState: getNotificationPermissionState(),
    firebaseConfigured: false,
    hasFcmToken: hasNativeFcmToken(),
    lastTokenSavedAt: 0,
    lastTokenError: isNativeAndroidNotificationHost() ? '' : 'web_browser_host',
    lastReceivedAt: 0,
    lastDisplayedAt: 0,
    lastDisplayFailure: '',
    lastOpenedAt: 0,
    lastEventType: '',
  };
}

export function syncNotificationPreferencesToHost(prefs: NotificationPreferences): void {
  const host = getAndroidHost();
  if (!host || typeof host.syncNotificationPreferences !== 'function') return;
  try {
    host.syncNotificationPreferences(JSON.stringify(prefs));
  } catch {
    // Non-fatal
  }
}

export function clearNativeTokenOnLogout(): void {
  const host = getAndroidHost();
  if (!host || typeof host.clearPendingTokenOnLogout !== 'function') return;
  try {
    host.clearPendingTokenOnLogout();
  } catch {
    // Non-fatal
  }
}

// Tracks offline logout deactivation so a previous user's device doc is deactivated on reconnect
const PENDING_LOGOUT_CLEANUP_KEY = 'deliverpin_pending_push_logout_v1';

export function markPendingLogoutDeviceCleanup(uid: string, deviceId: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage || !uid || !deviceId) return;
    window.localStorage.setItem(PENDING_LOGOUT_CLEANUP_KEY, JSON.stringify({ uid, deviceId, at: Date.now() }));
  } catch {
    // Ignore storage errors
  }
}

export function getPendingLogoutDeviceCleanup(): { uid: string; deviceId: string; at: number } | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(PENDING_LOGOUT_CLEANUP_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { uid?: string; deviceId?: string; at?: number };
    if (typeof parsed.uid === 'string' && typeof parsed.deviceId === 'string') {
      return { uid: parsed.uid, deviceId: parsed.deviceId, at: parsed.at || 0 };
    }
    return null;
  } catch {
    return null;
  }
}

export function clearPendingLogoutDeviceCleanup(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.removeItem(PENDING_LOGOUT_CLEANUP_KEY);
  } catch {
    // Ignore
  }
}

// --- Persistent Device ID (per browser/Android installation) ---
const DEVICE_ID_STORAGE_KEY = 'deliverpin_push_device_id_v1';

export function getOrCreatePushDeviceId(): string {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const existing = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY);
      if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) return existing;
      const bytes = new Uint8Array(12);
      if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
        crypto.getRandomValues(bytes);
      } else {
        for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
      }
      const id = `dev_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
      window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, id);
      return id;
    }
  } catch {
    // Fallback below
  }
  return `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

// --- Local GPS Arrival Alert (never auto-confirms arrival or handover) ---
export interface LocalArrivalAlertInput {
  businessId: string;
  deliveryId: string;
  deliveryNumber: string;
  distanceMeters: number;
  prefs?: NotificationPreferences | null;
}

export function showLocalArrivalNotification(input: LocalArrivalAlertInput): {
  shown: boolean;
  reason?: string;
} {
  const prefs = normalizeNotificationPreferences(input.prefs);
  if (!prefs.arrival_alerts) {
    return { shown: false, reason: 'disabled_by_user' };
  }
  const dedupeKey = `arrival_local_${input.deliveryId}`;
  if (isDuplicateNotificationEvent(dedupeKey)) {
    return { shown: false, reason: 'duplicate' };
  }

  const title = `Arriving at ${input.deliveryNumber}`;
  const body = sanitizeLockScreenText('You have arrived. Tap to confirm arrival.');
  const publicTitle = 'DeliverPin Arrival Alert';
  const publicBody = 'You have arrived. Tap to confirm arrival.';

  const payload: NotificationDeepLinkPayload = {
    dedupeKey,
    type: 'delivery_arrived',
    category: 'arrival_alerts',
    businessId: input.businessId,
    deliveryId: input.deliveryId,
    targetScreen: 'delivery_arrival',
    title,
    body,
  };

  const host = getAndroidHost();
  if (host && typeof host.showLocalNotification === 'function') {
    try {
      const ok = host.showLocalNotification(
        JSON.stringify({
          id: dedupeKey,
          channelId: getChannelForCategory('arrival_alerts'),
          title,
          body,
          publicTitle,
          publicBody,
          soundEnabled: prefs.soundEnabled,
          vibrationEnabled: prefs.vibrationEnabled,
          payload,
        })
      );
      if (ok) {
        markNotificationEventSeen(dedupeKey);
        return { shown: true };
      }
    } catch {
      return { shown: false, reason: 'host_error' };
    }
  }

  if (typeof window !== 'undefined' && 'Notification' in window && window.Notification.permission === 'granted') {
    try {
      const notif = new window.Notification(publicTitle, {
        body,
        tag: dedupeKey,
        silent: !prefs.soundEnabled,
      });
      notif.onclick = () => {
        try {
          window.focus();
        } catch {
          // Ignore
        }
        const handler = (window as unknown as {
          __deliverPinOpenNotification?: (raw: string) => boolean;
        }).__deliverPinOpenNotification;
        if (typeof handler === 'function') {
          handler(JSON.stringify(payload));
        }
        notif.close();
      };
      markNotificationEventSeen(dedupeKey);
      return { shown: true };
    } catch {
      return { shown: false, reason: 'web_notification_error' };
    }
  }

  return { shown: false, reason: 'permission_unavailable' };
}

// --- Pending Notification Queue (when signed out or during mandatory recovery) ---
const PENDING_NOTIF_KEY = 'deliverpin_pending_notif_v1';

export function savePendingNotificationPayload(payload: NotificationDeepLinkPayload): void {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(PENDING_NOTIF_KEY, JSON.stringify(payload));
    }
  } catch {
    // Ignore
  }
}

export function consumePendingNotificationPayload(): NotificationDeepLinkPayload | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    const raw = window.sessionStorage.getItem(PENDING_NOTIF_KEY);
    if (!raw) return null;
    window.sessionStorage.removeItem(PENDING_NOTIF_KEY);
    return parseNotificationPayload(raw);
  } catch {
    return null;
  }
}

export function parseNotificationPayload(raw: unknown): NotificationDeepLinkPayload | null {
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!obj || typeof obj !== 'object') return null;
    const rec = obj as Record<string, unknown>;
    const businessId = typeof rec.businessId === 'string' ? rec.businessId.trim() : '';
    const type = typeof rec.type === 'string' ? rec.type.trim() : '';
    if (!type || (!businessId && type !== 'test_notification')) return null;
    return {
      id: typeof rec.id === 'string' ? rec.id : undefined,
      dedupeKey: typeof rec.dedupeKey === 'string' ? rec.dedupeKey : undefined,
      type: type as OperationalNotification['type'],
      category: typeof rec.category === 'string' ? (rec.category as NotificationCategory) : undefined,
      businessId,
      deliveryId: typeof rec.deliveryId === 'string' && rec.deliveryId ? rec.deliveryId : undefined,
      orderId: typeof rec.orderId === 'string' && rec.orderId ? rec.orderId : undefined,
      saleId: typeof rec.saleId === 'string' && rec.saleId ? rec.saleId : undefined,
      productId: typeof rec.productId === 'string' && rec.productId ? rec.productId : undefined,
      dispatchId: typeof rec.dispatchId === 'string' && rec.dispatchId ? rec.dispatchId : undefined,
      targetScreen: typeof rec.targetScreen === 'string'
        ? (rec.targetScreen as NotificationTargetScreen)
        : undefined,
    };
  } catch {
    return null;
  }
}

// --- Secure Membership & Permission-Checked Route Resolution ---
export interface ResolvedNotificationRoute {
  allowed: boolean;
  reason?:
    | 'unauthenticated'
    | 'business_not_member'
    | 'permission_denied';
  targetBusinessId?: string;
  section?: 'home' | 'customers' | 'deliveries' | 'sales' | 'account';
  subRoute?:
    | 'delivery_arrival'
    | 'delivery_detail'
    | 'deliveries'
    | 'sales:orders'
    | 'sales:sales'
    | 'sales:inventory'
    | 'sales:reports'
    | 'account:settings:notifications'
    | 'account:team';
  entityId?: string;
}

export function resolveNotificationRoute(
  payload: NotificationDeepLinkPayload,
  context: {
    isAuthenticated: boolean;
    memberships: BusinessMembership[];
    activeBusinessId: string | null;
  }
): ResolvedNotificationRoute {
  if (!context.isAuthenticated) {
    return { allowed: false, reason: 'unauthenticated' };
  }

  // Test notification always opens the caller's own Notification Diagnostic screen
  if (payload.type === 'test_notification' || payload.targetScreen === 'account_notifications') {
    const preferredBiz =
      context.activeBusinessId ||
      context.memberships.find((m) => m.status === 'active' && !m.removedAt)?.businessId ||
      payload.businessId ||
      'local';
    return {
      allowed: true,
      targetBusinessId: preferredBiz,
      section: 'account',
      subRoute: 'account:settings:notifications',
    };
  }

  const membership = context.memberships.find(
    (m) => m.businessId === payload.businessId && m.status === 'active' && !m.removedAt
  );
  if (!membership) {
    return { allowed: false, reason: 'business_not_member' };
  }

  const role = membership.role;
  const perms = membership.permissions;
  const isOwner = role === 'owner';
  const isRider = role === 'rider';

  // Riders are strictly scoped to Deliveries and Account
  if (isRider) {
    if (
      payload.targetScreen === 'delivery_arrival' ||
      payload.type === 'delivery_arrived'
    ) {
      return {
        allowed: true,
        targetBusinessId: membership.businessId,
        section: 'deliveries',
        subRoute: 'delivery_arrival',
        entityId: payload.deliveryId,
      };
    }
    if (
      payload.targetScreen === 'deliveries' ||
      payload.targetScreen === 'delivery_detail' ||
      payload.deliveryId ||
      payload.dispatchId
    ) {
      return {
        allowed: true,
        targetBusinessId: membership.businessId,
        section: 'deliveries',
        subRoute: payload.deliveryId ? 'delivery_detail' : 'deliveries',
        entityId: payload.deliveryId,
      };
    }
    if (payload.type === 'invitation') {
      return {
        allowed: true,
        targetBusinessId: membership.businessId,
        section: 'account',
        subRoute: 'account:team',
      };
    }
    return { allowed: false, reason: 'permission_denied' };
  }

  // Owners & permitted Staff
  const target: NotificationTargetScreen =
    payload.targetScreen ||
    (() => {
      switch (payload.type) {
        case 'delivery_arrived':
          return 'delivery_arrival';
        case 'delivery_request':
        case 'delivery_offered':
        case 'delivery_accepted':
        case 'delivery_declined':
        case 'delivery_assigned':
        case 'delivery_reassigned':
        case 'delivery_cancelled':
        case 'delivery_started':
        case 'handover_completed':
        case 'handover_failed':
        case 'dispatch_expired':
        case 'all_declined':
          return 'delivery_detail';
        case 'new_order':
        case 'order_assigned':
        case 'order_cancelled':
          return 'sales_orders';
        case 'payment_recorded':
        case 'payment_submitted':
        case 'payment_verified':
        case 'payment_rejected':
          return payload.deliveryId ? 'delivery_detail' : 'sales_orders';
        case 'order_refunded':
        case 'reconciliation_completed':
          return 'sales_sales';
        case 'reconciliation_required':
        case 'reconciliation_attention':
          return payload.deliveryId ? 'delivery_detail' : 'sales_orders';
        case 'low_stock':
          return 'sales_inventory';
        case 'invitation':
          return 'account_team';
        default:
          return 'home';
      }
    })();

  switch (target) {
    case 'delivery_arrival':
      if (!isOwner && !perms.canManageDeliveries && !membership.hasRiderAccess) {
        return { allowed: false, reason: 'permission_denied' };
      }
      return {
        allowed: true,
        targetBusinessId: membership.businessId,
        section: 'deliveries',
        subRoute: 'delivery_arrival',
        entityId: payload.deliveryId,
      };
    case 'delivery_detail':
    case 'deliveries':
      if (!isOwner && !perms.canManageDeliveries && !perms.canDispatchRiders && !membership.hasRiderAccess) {
        return { allowed: false, reason: 'permission_denied' };
      }
      return {
        allowed: true,
        targetBusinessId: membership.businessId,
        section: 'deliveries',
        subRoute: payload.deliveryId ? 'delivery_detail' : 'deliveries',
        entityId: payload.deliveryId,
      };
    case 'sales_orders':
      if (!isOwner && !perms.canManageOrders) {
        return { allowed: false, reason: 'permission_denied' };
      }
      return {
        allowed: true,
        targetBusinessId: membership.businessId,
        section: 'sales',
        subRoute: 'sales:orders',
        entityId: payload.orderId,
      };
    case 'sales_sales':
      if (!isOwner && !perms.canManageSales && !perms.canManageOrders) {
        return { allowed: false, reason: 'permission_denied' };
      }
      return {
        allowed: true,
        targetBusinessId: membership.businessId,
        section: 'sales',
        subRoute: 'sales:sales',
        entityId: payload.saleId || payload.orderId,
      };
    case 'sales_inventory':
      if (!isOwner && !perms.canManageInventory && !perms.canManageProducts) {
        return { allowed: false, reason: 'permission_denied' };
      }
      return {
        allowed: true,
        targetBusinessId: membership.businessId,
        section: 'sales',
        subRoute: 'sales:inventory',
        entityId: payload.productId,
      };
    case 'sales_reports':
      if (!isOwner && !perms.canViewFinancialReports && !perms.canViewReports) {
        return { allowed: false, reason: 'permission_denied' };
      }
      return {
        allowed: true,
        targetBusinessId: membership.businessId,
        section: 'sales',
        subRoute: 'sales:reports',
      };
    case 'account_team':
      return {
        allowed: true,
        targetBusinessId: membership.businessId,
        section: 'account',
        subRoute: 'account:team',
      };
    default:
      return {
        allowed: true,
        targetBusinessId: membership.businessId,
        section: 'home',
      };
  }
}
