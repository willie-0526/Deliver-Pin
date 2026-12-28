/**
 * Pure, testable server-side notification routing, authorization, deduplication,
 * and lock-screen redaction rules for DeliverPin Cloud Functions.
 */

export type ServerNotificationEventType =
  | 'new_order'
  | 'order_assigned'
  | 'order_reassigned'
  | 'order_cancelled'
  | 'order_refunded'
  | 'delivery_request'
  | 'delivery_offered'
  | 'delivery_assigned'
  | 'delivery_reassigned'
  | 'delivery_accepted'
  | 'delivery_declined'
  | 'delivery_started'
  | 'delivery_arrived'
  | 'handover_completed'
  | 'handover_failed'
  | 'dispatch_expired'
  | 'all_declined'
  | 'payment_recorded'
  | 'payment_submitted'
  | 'payment_verified'
  | 'payment_rejected'
  | 'reconciliation_required'
  | 'reconciliation_completed'
  | 'reconciliation_attention'
  | 'low_stock'
  | 'invitation'
  | 'status_change';

export type ServerNotificationCategory =
  | 'new_orders'
  | 'delivery_assignments'
  | 'delivery_progress'
  | 'arrival_alerts'
  | 'payment_updates'
  | 'reconciliation_updates'
  | 'business_activity'
  | 'low_stock_alerts';

export interface ServerMember {
  uid: string;
  businessId: string;
  role: 'owner' | 'staff' | 'rider';
  status: 'active' | 'deactivated';
  removedAt?: number | null;
  hasRiderAccess?: boolean;
  permissions?: {
    canManageCustomers?: boolean;
    canManageProducts?: boolean;
    canManageSales?: boolean;
    canManageOrders?: boolean;
    canManageDeliveries?: boolean;
    canDispatchRiders?: boolean;
    canViewReports?: boolean;
    canManageInventory?: boolean;
    canViewFinancialReports?: boolean;
  };
}

export interface ServerNotificationPreferences {
  new_orders?: boolean;
  delivery_assignments?: boolean;
  delivery_progress?: boolean;
  arrival_alerts?: boolean;
  payment_updates?: boolean;
  reconciliation_updates?: boolean;
  business_activity?: boolean;
  low_stock_alerts?: boolean;
  soundEnabled?: boolean;
  vibrationEnabled?: boolean;
}

export interface ServerNotificationEvent {
  id: string;
  businessId: string;
  type: ServerNotificationEventType;
  actorUid: string;
  dedupeKey?: string;
  targetUids?: string[];
  assignedToUid?: string | null;
  previousAssignedToUid?: string | null;
  deliveryId?: string;
  dispatchId?: string;
  orderId?: string;
  saleId?: string;
  productId?: string;
  entityRef?: string; // e.g., "ORD-1042" or "DLV-1042" (non-sensitive reference)
  title: string;
  body: string;
  targetScreen?: string;
  createdAt: number;
}

export interface RedactedPushPayload {
  channelId: string;
  category: ServerNotificationCategory;
  type: ServerNotificationEventType;
  businessId: string;
  dedupeKey: string;
  title: string;
  body: string;
  publicTitle: string;
  publicBody: string;
  targetScreen: string;
  deliveryId: string;
  orderId: string;
  saleId: string;
  productId: string;
  dispatchId: string;
}

export const CATEGORY_CHANNEL_MAP: Record<ServerNotificationCategory, string> = {
  new_orders: 'dp_orders',
  delivery_assignments: 'dp_delivery_assignments',
  delivery_progress: 'dp_delivery_progress',
  arrival_alerts: 'dp_arrival_alerts',
  payment_updates: 'dp_payments',
  reconciliation_updates: 'dp_reconciliation',
  business_activity: 'dp_business_activity',
  low_stock_alerts: 'dp_low_stock',
};

export function mapEventToCategory(type: ServerNotificationEventType): ServerNotificationCategory {
  switch (type) {
    case 'new_order':
    case 'order_assigned':
    case 'order_reassigned':
      return 'new_orders';
    case 'delivery_request':
    case 'delivery_offered':
    case 'delivery_assigned':
    case 'delivery_reassigned':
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
    default:
      return 'business_activity';
  }
}

export function mapEventToTargetScreen(event: ServerNotificationEvent): string {
  if (event.targetScreen) return event.targetScreen;
  switch (event.type) {
    case 'delivery_arrived':
      return 'delivery_arrival';
    case 'delivery_request':
    case 'delivery_offered':
    case 'delivery_assigned':
    case 'delivery_reassigned':
    case 'delivery_accepted':
    case 'delivery_declined':
    case 'delivery_started':
    case 'handover_completed':
    case 'handover_failed':
    case 'dispatch_expired':
    case 'all_declined':
      return 'delivery_detail';
    case 'new_order':
    case 'order_assigned':
    case 'order_reassigned':
    case 'order_cancelled':
      return 'sales_orders';
    case 'payment_recorded':
    case 'payment_submitted':
    case 'payment_verified':
    case 'payment_rejected':
      return event.deliveryId ? 'delivery_detail' : 'sales_orders';
    case 'order_refunded':
    case 'reconciliation_completed':
      return 'sales_sales';
    case 'reconciliation_required':
    case 'reconciliation_attention':
      return event.deliveryId ? 'delivery_detail' : 'sales_orders';
    case 'low_stock':
      return 'sales_inventory';
    case 'invitation':
      return 'account_team';
    default:
      return 'home';
  }
}

export function buildDeterministicDedupeKey(event: ServerNotificationEvent): string {
  if (event.dedupeKey && /^[A-Za-z0-9_:-]{6,120}$/.test(event.dedupeKey)) {
    return event.dedupeKey;
  }
  const entityId =
    event.deliveryId ||
    event.orderId ||
    event.saleId ||
    event.productId ||
    event.dispatchId ||
    event.id;
  return `${event.businessId}:${event.type}:${entityId}:${event.id}`.slice(0, 120);
}

/**
 * Strips phone numbers, currency figures, and raw GPS coordinates from push text.
 */
export function redactPushText(raw: string): string {
  if (!raw) return 'Open DeliverPin to view details.';
  let out = raw;
  out = out.replace(/(\+?254|0)\s*[17]\d{2}[\s-]?\d{3}[\s-]?\d{3}/g, '[phone hidden]');
  out = out.replace(/\+\d{8,15}/g, '[phone hidden]');
  out = out.replace(/\b(?:KES|KSH|Ksh)\.?\s*[\d,]+(?:\.\d{1,2})?/gi, 'an amount');
  out = out.replace(/-?\d{1,2}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}/g, '[location hidden]');
  return out.trim().slice(0, 140);
}

function isMemberAuthorizedForEvent(
  member: ServerMember,
  event: ServerNotificationEvent
): boolean {
  if (member.businessId !== event.businessId) return false;
  if (member.status !== 'active' || member.removedAt) return false;
  if (member.role === 'owner') return true;

  const p = member.permissions || {};
  const isAssignee = Boolean(event.assignedToUid && member.uid === event.assignedToUid);
  const isPreviousAssignee = Boolean(
    event.previousAssignedToUid && member.uid === event.previousAssignedToUid
  );
  const isExplicitTarget = Boolean(event.targetUids?.includes(member.uid));

  if (member.role === 'rider') {
    switch (event.type) {
      case 'delivery_request':
      case 'delivery_offered':
        return isExplicitTarget;
      case 'delivery_assigned':
      case 'delivery_arrived':
      case 'handover_completed':
      case 'handover_failed':
        return isAssignee || isExplicitTarget;
      case 'delivery_reassigned':
        return isAssignee || isPreviousAssignee || isExplicitTarget;
      case 'order_cancelled':
        return isAssignee || isExplicitTarget;
      case 'invitation':
        return isExplicitTarget;
      default:
        // Riders never receive business financial, reconciliation, order creation, or low-stock pushes
        return false;
    }
  }

  // Staff member: enforce granular permissions
  switch (event.type) {
    case 'new_order':
    case 'order_assigned':
    case 'order_reassigned':
    case 'order_cancelled':
      return Boolean(p.canManageOrders || isAssignee || isPreviousAssignee);
    case 'delivery_request':
    case 'delivery_offered':
      return Boolean(isExplicitTarget && (member.hasRiderAccess || p.canManageDeliveries));
    case 'delivery_assigned':
    case 'delivery_reassigned':
    case 'delivery_accepted':
    case 'delivery_declined':
    case 'delivery_started':
    case 'delivery_arrived':
    case 'handover_completed':
    case 'handover_failed':
    case 'dispatch_expired':
    case 'all_declined':
      return Boolean(
        p.canManageDeliveries ||
          p.canDispatchRiders ||
          isAssignee ||
          isPreviousAssignee ||
          (member.hasRiderAccess && isExplicitTarget)
      );
    case 'payment_recorded':
    case 'payment_submitted':
    case 'payment_verified':
    case 'payment_rejected':
    case 'order_refunded':
      return Boolean(p.canManageSales || p.canManageOrders || p.canViewFinancialReports);
    case 'reconciliation_required':
    case 'reconciliation_completed':
    case 'reconciliation_attention':
      return Boolean(
        p.canManageSales ||
          p.canManageOrders ||
          p.canManageDeliveries ||
          p.canViewFinancialReports
      );
    case 'low_stock':
      return Boolean(p.canManageInventory || p.canManageProducts);
    case 'invitation':
    case 'status_change':
      return isExplicitTarget;
    default:
      return false;
  }
}

/**
 * Computes the exact set of active, authorized recipient UIDs for a business event,
 * respecting business isolation, actor exclusion, role/permissions, and user preferences.
 */
export function resolveAuthorizedRecipients(
  event: ServerNotificationEvent,
  members: ServerMember[],
  preferencesByUid: Record<string, ServerNotificationPreferences | undefined>
): string[] {
  const category = mapEventToCategory(event.type);
  const recipients = new Set<string>();

  for (const member of members) {
    if (!member.uid) continue;
    // Do not push back to the user who initiated the action unless explicitly targeted (e.g. arrival self-alert)
    if (member.uid === event.actorUid && event.type !== 'delivery_arrived') {
      continue;
    }
    if (!isMemberAuthorizedForEvent(member, event)) {
      continue;
    }
    const prefs = preferencesByUid[member.uid];
    if (prefs && prefs[category] === false) {
      continue;
    }
    recipients.add(member.uid);
  }

  return Array.from(recipients);
}

/**
 * Builds a privacy-hardened FCM data payload safe for Android lock-screen display.
 */
export function buildRedactedPushPayload(event: ServerNotificationEvent): RedactedPushPayload {
  const category = mapEventToCategory(event.type);
  const channelId = CATEGORY_CHANNEL_MAP[category];
  const dedupeKey = buildDeterministicDedupeKey(event);
  const refSuffix = event.entityRef ? ` (${event.entityRef})` : '';

  const publicTitleMap: Record<ServerNotificationCategory, string> = {
    new_orders: 'DeliverPin Order Update',
    delivery_assignments: 'DeliverPin Delivery Alert',
    delivery_progress: 'DeliverPin Delivery Update',
    arrival_alerts: 'DeliverPin Arrival Alert',
    payment_updates: 'DeliverPin Payment Update',
    reconciliation_updates: 'DeliverPin Review Needed',
    business_activity: 'DeliverPin Activity',
    low_stock_alerts: 'DeliverPin Inventory Alert',
  };

  return {
    channelId,
    category,
    type: event.type,
    businessId: event.businessId,
    dedupeKey,
    title: redactPushText(event.title).slice(0, 70),
    body: redactPushText(event.body || `Open DeliverPin for details${refSuffix}.`),
    publicTitle: publicTitleMap[category],
    publicBody: 'Open DeliverPin to view details.',
    targetScreen: mapEventToTargetScreen(event),
    deliveryId: event.deliveryId || '',
    orderId: event.orderId || '',
    saleId: event.saleId || '',
    productId: event.productId || '',
    dispatchId: event.dispatchId || '',
  };
}

export function isInvalidFcmTokenError(code?: string | null): boolean {
  return (
    code === 'messaging/registration-token-not-registered' ||
    code === 'messaging/invalid-registration-token' ||
    code === 'registration-token-not-registered'
  );
}
