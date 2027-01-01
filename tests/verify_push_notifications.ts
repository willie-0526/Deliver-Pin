/**
 * Comprehensive verification suite for DeliverPin Push Notification System:
 * - Permission states & Android bridge contracts
 * - Role & permission-aware categories & preferences
 * - Lock-screen privacy redaction (no phones, coords, or KES amounts)
 * - Client & server deduplication
 * - Server-side recipient routing & multi-business isolation (all 9+ event types)
 * - Invalid FCM token cleanup classification
 * - Deep-link route resolution & auth/membership/permission gating
 * - Android manifest/Gradle/Kotlin safety (no prohibited permissions, conditional google-services)
 * - Simplified Start Delivery UI (no separate Navigate button) & strict handover -> Record Sale gating
 *
 * Runs in Node via `npx tsx tests/verify_push_notifications.ts`
 * NOTE: Verifies TypeScript logic and static Android/Firestore contracts only.
 * Does NOT run Android Gradle builds, real FCM push delivery, or Firestore rules emulator.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  clearNotificationDedupeCacheForTest,
  DEFAULT_NOTIFICATION_PREFERENCES,
  getChannelForCategory,
  getNotificationEventCategory,
  getNotificationPermissionState,
  getVisibleNotificationCategories,
  isDuplicateNotificationEvent,
  markNotificationEventSeen,
  normalizeNotificationPreferences,
  parseNotificationPayload,
  resolveNotificationRoute,
  sanitizeLockScreenText,
  shouldShowCategoryForUser,
  showLocalArrivalNotification,
} from '../src/core/notifications';
import {
  buildDeterministicDedupeKey,
  buildRedactedPushPayload,
  canClaimDeliveryAttempt,
  isInvalidFcmTokenError,
  isTransientFcmError,
  MAX_DISPATCH_ATTEMPTS,
  redactPushText,
  resolveAuthorizedRecipients,
  STALE_PROCESSING_CLAIM_MS,
  type ServerMember,
  type ServerNotificationEvent,
} from '../functions/src/notificationRules';
import {
  DEFAULT_STAFF_PERMISSIONS,
  OWNER_PERMISSIONS,
  RIDER_PERMISSIONS,
  type BusinessMembership,
} from '../src/core/types';

let passed = 0;
let failed = 0;

function check(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL  ${name}`);
    console.error(err);
  }
}

function readRepo(rel: string): string {
  return fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
}

function makeMembership(overrides: Partial<BusinessMembership> & { businessId: string; uid: string; role: BusinessMembership['role'] }): BusinessMembership {
  const now = Date.now();
  return {
    id: `${overrides.businessId}_${overrides.uid}`,
    businessName: `Biz ${overrides.businessId}`,
    email: `${overrides.uid}@deliverpin.test`,
    displayName: overrides.uid,
    status: 'active',
    permissions:
      overrides.role === 'owner'
        ? { ...OWNER_PERMISSIONS }
        : overrides.role === 'rider'
          ? { ...RIDER_PERMISSIONS }
          : { ...DEFAULT_STAFF_PERMISSIONS },
    onboardingCompleted: true,
    joinedAt: now,
    updatedAt: now,
    removedAt: null,
    ...overrides,
  };
}

// 1. Permission states & normalization
check('Permission states fall back cleanly outside Android host and browser Notification API', () => {
  const prevWin = (globalThis as { window?: unknown }).window;
  delete (globalThis as { window?: unknown }).window;
  try {
    assert.equal(getNotificationPermissionState(), 'unsupported');
    (globalThis as { window?: unknown }).window = {
      DeliverPinHost: {
        getNotificationPermissionState: () => 'denied',
      },
    };
    assert.equal(getNotificationPermissionState(), 'denied');
    (globalThis as { window?: unknown }).window = {
      DeliverPinHost: {
        getNotificationPermissionState: () => 'granted',
      },
    };
    assert.equal(getNotificationPermissionState(), 'granted');
  } finally {
    if (prevWin === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWin;
  }
});

check('Preferences normalize legacy soundAlertsEnabled safely and respect defaults', () => {
  const norm = normalizeNotificationPreferences(undefined, false);
  assert.equal(norm.soundEnabled, false);
  assert.equal(norm.vibrationEnabled, true);
  assert.equal(norm.new_orders, true);
  assert.equal(norm.arrival_alerts, true);

  const custom = normalizeNotificationPreferences({ payment_updates: false, vibrationEnabled: false }, true);
  assert.equal(custom.payment_updates, false);
  assert.equal(custom.vibrationEnabled, false);
  assert.equal(custom.soundEnabled, true);
});

// 2. Role & permission-aware category visibility
check('Notification categories strictly respect Owner, Staff permissions, and Rider role', () => {
  const ownerCats = getVisibleNotificationCategories('owner', OWNER_PERMISSIONS);
  assert.equal(ownerCats.length, 8);

  const riderCats = getVisibleNotificationCategories('rider', RIDER_PERMISSIONS);
  assert.deepEqual(riderCats, [
    'delivery_assignments',
    'delivery_progress',
    'arrival_alerts',
    'business_activity',
  ]);
  assert.equal(riderCats.includes('payment_updates'), false);
  assert.equal(riderCats.includes('reconciliation_updates'), false);
  assert.equal(riderCats.includes('low_stock_alerts'), false);
  assert.equal(riderCats.includes('new_orders'), false);

  const clerkCats = getVisibleNotificationCategories('staff', {
    ...RIDER_PERMISSIONS,
    canManageOrders: true,
    canManageInventory: true,
  });
  assert.equal(clerkCats.includes('new_orders'), true);
  assert.equal(clerkCats.includes('low_stock_alerts'), true);
  assert.equal(clerkCats.includes('delivery_assignments'), false);

  assert.equal(
    shouldShowCategoryForUser(
      'payment_updates',
      { ...DEFAULT_NOTIFICATION_PREFERENCES, payment_updates: false },
      'owner',
      OWNER_PERMISSIONS
    ),
    false
  );
  assert.equal(getChannelForCategory(getNotificationEventCategory('delivery_arrived')), 'dp_arrival_alerts');
});

// 3. Lock-screen redaction
check('Lock-screen redaction strips Kenyan/intl phones, KES amounts, and raw coordinates', () => {
  const raw = 'Call 0712 345 678 at -1.29210, 36.82190 to collect KES 12,450.00 or +254700111222';
  const clientSafe = sanitizeLockScreenText(raw);
  const serverSafe = redactPushText(raw);

  for (const s of [clientSafe, serverSafe]) {
    assert.doesNotMatch(s, /0712/);
    assert.doesNotMatch(s, /\+254700111222/);
    assert.doesNotMatch(s, /12,450/);
    assert.doesNotMatch(s, /-1\.29210/);
    assert.doesNotMatch(s, /36\.82190/);
  }
});

// 4. Client deduplication & local arrival alert
check('Local arrival notification deduplicates and respects disabled arrival preference', () => {
  clearNotificationDedupeCacheForTest();
  const prevWin = (globalThis as { window?: unknown }).window;
  const shownCalls: string[] = [];
  (globalThis as { window?: unknown }).window = {
    DeliverPinHost: {
      showLocalNotification: (json: string) => {
        shownCalls.push(json);
        return true;
      },
    },
  };
  try {
    const disabled = showLocalArrivalNotification({
      businessId: 'biz_1',
      deliveryId: 'dlv_1',
      deliveryNumber: 'DLV-101',
      distanceMeters: 42,
      prefs: { ...DEFAULT_NOTIFICATION_PREFERENCES, arrival_alerts: false },
    });
    assert.equal(disabled.shown, false);
    assert.equal(disabled.reason, 'disabled_by_user');
    assert.equal(shownCalls.length, 0);

    const first = showLocalArrivalNotification({
      businessId: 'biz_1',
      deliveryId: 'dlv_1',
      deliveryNumber: 'DLV-101',
      distanceMeters: 42,
      prefs: DEFAULT_NOTIFICATION_PREFERENCES,
    });
    assert.equal(first.shown, true);
    assert.equal(shownCalls.length, 1);

    const parsed = JSON.parse(shownCalls[0]);
    assert.equal(parsed.channelId, 'dp_arrival_alerts');
    assert.equal(parsed.payload.targetScreen, 'delivery_arrival');
    assert.equal(parsed.payload.deliveryId, 'dlv_1');

    const second = showLocalArrivalNotification({
      businessId: 'biz_1',
      deliveryId: 'dlv_1',
      deliveryNumber: 'DLV-101',
      distanceMeters: 35,
      prefs: DEFAULT_NOTIFICATION_PREFERENCES,
    });
    assert.equal(second.shown, false);
    assert.equal(second.reason, 'duplicate');
    assert.equal(shownCalls.length, 1);

    assert.equal(isDuplicateNotificationEvent('custom_key_1'), false);
    markNotificationEventSeen('custom_key_1');
    assert.equal(isDuplicateNotificationEvent('custom_key_1'), true);
  } finally {
    clearNotificationDedupeCacheForTest();
    if (prevWin === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = prevWin;
  }
});

// 5. Server-side recipient routing & isolation across all key events
check('Server routing enforces business isolation, active status, RBAC, actor exclusion, and prefs', () => {
  const members: ServerMember[] = [
    { uid: 'owner_a', businessId: 'biz_a', role: 'owner', status: 'active' },
    {
      uid: 'staff_orders',
      businessId: 'biz_a',
      role: 'staff',
      status: 'active',
      permissions: { canManageOrders: true },
    },
    {
      uid: 'staff_dispatch',
      businessId: 'biz_a',
      role: 'staff',
      status: 'active',
      permissions: { canManageDeliveries: true, canDispatchRiders: true },
    },
    {
      uid: 'staff_stock',
      businessId: 'biz_a',
      role: 'staff',
      status: 'active',
      permissions: { canManageInventory: true },
    },
    { uid: 'rider_1', businessId: 'biz_a', role: 'rider', status: 'active' },
    { uid: 'rider_2', businessId: 'biz_a', role: 'rider', status: 'active' },
    { uid: 'deactivated_owner', businessId: 'biz_a', role: 'owner', status: 'deactivated' },
    { uid: 'owner_b', businessId: 'biz_b', role: 'owner', status: 'active' },
  ];

  const baseEvent: Omit<ServerNotificationEvent, 'type' | 'id'> = {
    businessId: 'biz_a',
    actorUid: 'owner_a',
    title: 'Test',
    body: 'Collect KES 5000 from 0712345678',
    createdAt: Date.now(),
  };

  // New order created by staff_orders -> owner_a gets it; riders, stock clerk, biz_b, deactivated NEVER get it
  const newOrderRecipients = resolveAuthorizedRecipients(
    { ...baseEvent, id: 'e1', type: 'new_order', actorUid: 'staff_orders', orderId: 'o1' },
    members,
    {}
  );
  assert.deepEqual(newOrderRecipients.sort(), ['owner_a']);

  // New order with owner muted -> empty
  assert.deepEqual(
    resolveAuthorizedRecipients(
      { ...baseEvent, id: 'e1b', type: 'new_order', actorUid: 'staff_orders', orderId: 'o1' },
      members,
      { owner_a: { new_orders: false } }
    ),
    []
  );

  // Delivery assigned to rider_1 -> rider_1 + staff_dispatch (NOT rider_2, NOT staff_orders, NOT owner_b)
  const assignRecipients = resolveAuthorizedRecipients(
    { ...baseEvent, id: 'e2', type: 'delivery_assigned', assignedToUid: 'rider_1', deliveryId: 'd1' },
    members,
    {}
  );
  assert.deepEqual(assignRecipients.sort(), ['rider_1', 'staff_dispatch']);

  // Delivery reassigned rider_1 -> rider_2 -> both riders + staff_dispatch
  const reassignRecipients = resolveAuthorizedRecipients(
    {
      ...baseEvent,
      id: 'e3',
      type: 'delivery_reassigned',
      assignedToUid: 'rider_2',
      previousAssignedToUid: 'rider_1',
      deliveryId: 'd1',
    },
    members,
    {}
  );
  assert.deepEqual(reassignRecipients.sort(), ['rider_1', 'rider_2', 'staff_dispatch']);

  // Arrival detected by rider_1 -> rider_1 (self alert allowed), owner_a, staff_dispatch
  const arrivalRecipients = resolveAuthorizedRecipients(
    {
      ...baseEvent,
      id: 'e4',
      type: 'delivery_arrived',
      actorUid: 'rider_1',
      assignedToUid: 'rider_1',
      deliveryId: 'd1',
    },
    members,
    {}
  );
  assert.deepEqual(arrivalRecipients.sort(), ['owner_a', 'rider_1', 'staff_dispatch']);

  // Payment recorded by staff_orders -> owner_a ONLY (riders NEVER see payment pushes)
  const payRecipients = resolveAuthorizedRecipients(
    { ...baseEvent, id: 'e5', type: 'payment_recorded', actorUid: 'staff_orders', orderId: 'o1' },
    members,
    {}
  );
  assert.deepEqual(payRecipients, ['owner_a']);

  // Reconciliation attention -> owner_a, staff_orders, staff_dispatch (NOT riders, NOT staff_stock)
  const reconRecipients = resolveAuthorizedRecipients(
    { ...baseEvent, id: 'e6', type: 'reconciliation_attention', actorUid: 'system', deliveryId: 'd1' },
    members,
    {}
  );
  assert.deepEqual(reconRecipients.sort(), ['owner_a', 'staff_dispatch', 'staff_orders']);

  // Low stock -> owner_a + staff_stock ONLY
  const stockRecipients = resolveAuthorizedRecipients(
    { ...baseEvent, id: 'e7', type: 'low_stock', actorUid: 'system', productId: 'p1' },
    members,
    {}
  );
  assert.deepEqual(stockRecipients.sort(), ['owner_a', 'staff_stock']);

  // Redacted push payload & deterministic dedupe key
  const pushPayload = buildRedactedPushPayload({
    ...baseEvent,
    id: 'e8',
    type: 'payment_recorded',
    orderId: 'o9',
    dedupeKey: 'payment_o9_p1',
  });
  assert.equal(pushPayload.channelId, 'dp_payments');
  assert.equal(pushPayload.dedupeKey, 'payment_o9_p1');
  assert.doesNotMatch(pushPayload.body, /5000|0712345678/);
  assert.equal(pushPayload.publicBody, 'Open DeliverPin to view details.');

  const key1 = buildDeterministicDedupeKey({ ...baseEvent, id: 'e9', type: 'new_order', orderId: 'o1' });
  const key2 = buildDeterministicDedupeKey({ ...baseEvent, id: 'e9', type: 'new_order', orderId: 'o1' });
  assert.equal(key1, key2);
});

check('Invalid FCM token error codes are classified accurately for cleanup', () => {
  assert.equal(isInvalidFcmTokenError('messaging/registration-token-not-registered'), true);
  assert.equal(isInvalidFcmTokenError('messaging/invalid-registration-token'), true);
  assert.equal(isInvalidFcmTokenError('messaging/server-unavailable'), false);
  assert.equal(isInvalidFcmTokenError(null), false);
});

// 6. Notification deep-link route resolution & security
check('Notification routing blocks unauthenticated, cross-business, and unauthorized taps', () => {
  const memberships: BusinessMembership[] = [
    makeMembership({ businessId: 'biz_a', uid: 'u1', role: 'rider' }),
    makeMembership({ businessId: 'biz_b', uid: 'u1', role: 'owner' }),
  ];

  // Unauthenticated
  const unauth = resolveNotificationRoute(
    { type: 'delivery_arrived', businessId: 'biz_a', deliveryId: 'd1' },
    { isAuthenticated: false, memberships, activeBusinessId: null }
  );
  assert.equal(unauth.allowed, false);
  assert.equal(unauth.reason, 'unauthenticated');

  // Cross-business user is not a member of
  const outsider = resolveNotificationRoute(
    { type: 'new_order', businessId: 'biz_c', orderId: 'o1' },
    { isAuthenticated: true, memberships, activeBusinessId: 'biz_a' }
  );
  assert.equal(outsider.allowed, false);
  assert.equal(outsider.reason, 'business_not_member');

  // Rider tapped payment alert for biz_a -> denied
  const riderDenied = resolveNotificationRoute(
    { type: 'payment_recorded', businessId: 'biz_a', orderId: 'o1' },
    { isAuthenticated: true, memberships, activeBusinessId: 'biz_a' }
  );
  assert.equal(riderDenied.allowed, false);
  assert.equal(riderDenied.reason, 'permission_denied');

  // Rider tapped arrival alert for biz_a -> allowed directly to arrival screen
  const riderArrival = resolveNotificationRoute(
    { type: 'delivery_arrived', businessId: 'biz_a', deliveryId: 'd42' },
    { isAuthenticated: true, memberships, activeBusinessId: 'biz_a' }
  );
  assert.equal(riderArrival.allowed, true);
  assert.equal(riderArrival.section, 'deliveries');
  assert.equal(riderArrival.subRoute, 'delivery_arrival');
  assert.equal(riderArrival.entityId, 'd42');

  // Owner of biz_b tapped order alert for biz_b while viewing biz_a -> switches business & routes to sales:orders
  const crossBizSwitch = resolveNotificationRoute(
    { type: 'new_order', businessId: 'biz_b', orderId: 'ord_77' },
    { isAuthenticated: true, memberships, activeBusinessId: 'biz_a' }
  );
  assert.equal(crossBizSwitch.allowed, true);
  assert.equal(crossBizSwitch.targetBusinessId, 'biz_b');
  assert.equal(crossBizSwitch.section, 'sales');
  assert.equal(crossBizSwitch.subRoute, 'sales:orders');
  assert.equal(crossBizSwitch.entityId, 'ord_77');

  assert.equal(parseNotificationPayload('not-json'), null);
  assert.equal(parseNotificationPayload({ type: 'new_order' }), null);
});

// 7. Android static contracts & forbidden permissions check
check('Android config uses conditional google-services, private channels, and NO prohibited permissions', () => {
  const rootGradle = readRepo('android/build.gradle.kts');
  const appGradle = readRepo('android/app/build.gradle.kts');
  const manifest = readRepo('android/app/src/main/AndroidManifest.xml');
  const helper = readRepo('android/app/src/main/java/com/deliverpin/app/DeliverPinNotificationHelper.kt');
  const service = readRepo('android/app/src/main/java/com/deliverpin/app/DeliverPinMessagingService.kt');
  const mainKt = readRepo('android/app/src/main/java/com/deliverpin/app/MainActivity.kt');

  assert.match(rootGradle, /com\.google\.gms\.google-services/);
  assert.match(appGradle, /if \(file\("google-services\.json"\)\.exists\(\)\)/);
  assert.match(appGradle, /firebase-messaging-ktx/);

  assert.doesNotMatch(manifest, /ACCESS_BACKGROUND_LOCATION/);
  assert.doesNotMatch(manifest, /SYSTEM_ALERT_WINDOW/);
  assert.doesNotMatch(manifest, /BIND_ACCESSIBILITY_SERVICE/);
  assert.match(manifest, /DeliverPinMessagingService/);
  assert.match(manifest, /android:exported="false"/);
  assert.match(manifest, /POST_NOTIFICATIONS/);

  assert.match(helper, /VISIBILITY_PRIVATE/);
  assert.match(helper, /FLAG_IMMUTABLE/);
  assert.match(helper, /ACTION_APP_NOTIFICATION_SETTINGS/);
  assert.match(helper, /dp_arrival_alerts/);
  assert.match(helper, /dp_reconciliation/);

  assert.match(service, /FirebaseMessagingService/);
  assert.match(service, /onNewToken/);
  assert.match(service, /onMessageReceived/);

  assert.match(mainKt, /__deliverPinOpenNotification/);
  assert.match(mainKt, /STATE_PENDING_NOTIF_PAYLOAD/);
  assert.match(mainKt, /openNotificationSettings/);
  assert.match(mainKt, /getFcmToken/);
  assert.match(mainKt, /showLocalNotification/);
});

// 8. Simplified delivery UI (no separate Navigate button) & strict handover -> Record Sale
check('Delivery screens remove separate Navigate button and gate Record Sale on completed handover', () => {
  const rider = readRepo('src/modules/rider/RiderDeliveriesView.tsx');
  const business = readRepo('src/modules/business/DeliveriesAndRouteView.tsx');

  assert.doesNotMatch(rider, />\s*Navigate\s*</);
  assert.match(rider, /showLocalArrivalNotification\(/);
  assert.match(rider, /Start Delivery/);

  assert.doesNotMatch(business, />\s*Navigate\s*</);
  assert.match(business, /Start Delivery/);
  assert.match(business, /Record Sale/);
  assert.match(business, /\(!d\.deliveryOutcome \|\| d\.deliveryOutcome === 'completed'\)/);
});

// 9. Local Firestore rules hardening contract (NOT deployed)
check('Firestore rules protect push tokens, preferences, notificationStatus, notificationEvents, and delivery ledger', () => {
  const rules = readRepo('firestore.rules');
  assert.match(rules, /match \/devices\/\{deviceId\}/);
  assert.match(rules, /match \/preferences\/\{prefId\}/);
  assert.match(rules, /match \/notificationStatus\/\{statusId\}/);
  assert.match(rules, /statusId == 'current'/);
  assert.match(rules, /match \/notificationEvents\/\{eventId\}/);
  assert.match(rules, /'delivery_cancelled'/);
  assert.match(rules, /match \/notificationDeliveries\/\{deliveryId\}/);
  assert.match(rules, /allow get, list: if false;[\s\S]*incoming\(\)\.actorUid == request\.auth\.uid/);
});

// 10. Audit fixes: external rider routing, stale claims, transient retries, exact arrival wording, test_notification
check('Audit fixes cover delivery_cancelled, verified external riders, stale claims, retries, and exact arrival wording', () => {
  const now = Date.now();
  const members: ServerMember[] = [
    { uid: 'owner_a', businessId: 'biz_a', role: 'owner', status: 'active' },
    { uid: 'rider_internal', businessId: 'biz_a', role: 'rider', status: 'active' },
  ];

  // Unverified external rider MUST be dropped
  const unverifiedOffer = resolveAuthorizedRecipients(
    {
      id: 'off_1',
      businessId: 'biz_a',
      actorUid: 'owner_a',
      type: 'delivery_offered',
      title: 'Offer',
      body: 'New delivery offer',
      targetUids: ['ext_rider_99'],
      createdAt: now,
    },
    members,
    {},
    new Set()
  );
  assert.deepEqual(unverifiedOffer, []);

  // Verified external rider (confirmed via deliveryOffers) MUST receive offer
  const verifiedOffer = resolveAuthorizedRecipients(
    {
      id: 'off_2',
      businessId: 'biz_a',
      actorUid: 'owner_a',
      type: 'delivery_offered',
      title: 'Offer',
      body: 'New delivery offer',
      targetUids: ['ext_rider_99'],
      createdAt: now,
    },
    members,
    {},
    new Set(['ext_rider_99'])
  );
  assert.deepEqual(verifiedOffer, ['ext_rider_99']);

  // delivery_cancelled notifies assigned internal & verified external rider
  const cancelledRecipients = resolveAuthorizedRecipients(
    {
      id: 'can_1',
      businessId: 'biz_a',
      actorUid: 'owner_a',
      type: 'delivery_cancelled',
      title: 'Cancelled',
      body: 'Delivery cancelled',
      assignedToUid: 'rider_internal',
      targetUids: ['ext_rider_99'],
      createdAt: now,
    },
    members,
    {},
    new Set(['ext_rider_99'])
  );
  assert.deepEqual(cancelledRecipients.sort(), ['ext_rider_99', 'rider_internal']);

  // Exact arrival wording
  const arrivalPayload = buildRedactedPushPayload({
    id: 'arr_1',
    businessId: 'biz_a',
    actorUid: 'rider_internal',
    type: 'delivery_arrived',
    title: 'Arrived',
    body: 'Call 0712345678',
    deliveryId: 'd1',
    createdAt: now,
  });
  assert.equal(arrivalPayload.body, 'You have arrived. Tap to confirm arrival.');
  assert.equal(arrivalPayload.channelId, 'dp_arrival_alerts');

  // Stale claim recovery & attempt caps
  assert.equal(canClaimDeliveryAttempt(null, now), true);
  assert.equal(canClaimDeliveryAttempt({ status: 'accepted_by_fcm', attemptCount: 1 }, now), false);
  assert.equal(canClaimDeliveryAttempt({ status: 'processing', lastAttemptAt: now - 10_000, attemptCount: 1 }, now), false);
  assert.equal(
    canClaimDeliveryAttempt({ status: 'processing', lastAttemptAt: now - STALE_PROCESSING_CLAIM_MS - 1_000, attemptCount: 1 }, now),
    true
  );
  assert.equal(
    canClaimDeliveryAttempt({ status: 'retryable_failure', attemptCount: MAX_DISPATCH_ATTEMPTS }, now),
    false
  );
  assert.equal(canClaimDeliveryAttempt({ status: 'retryable_failure', attemptCount: 2 }, now), true);

  // Transient error classification
  assert.equal(isTransientFcmError('messaging/server-unavailable'), true);
  assert.equal(isTransientFcmError('messaging/internal-error'), true);
  assert.equal(isTransientFcmError('messaging/quota-exceeded'), true);
  assert.equal(isTransientFcmError('messaging/invalid-registration-token'), false);

  // test_notification parses without businessId and routes to diagnostics screen
  const testParsed = parseNotificationPayload({ type: 'test_notification', dedupeKey: 'test_123' });
  assert.ok(testParsed);
  const testRoute = resolveNotificationRoute(testParsed!, {
    isAuthenticated: true,
    memberships: [makeMembership({ businessId: 'biz_a', uid: 'u1', role: 'rider' })],
    activeBusinessId: 'biz_a',
  });
  assert.equal(testRoute.allowed, true);
  assert.equal(testRoute.subRoute, 'account:settings:notifications');
});

// 11. Android icon, active token fetch, BroadcastReceiver, and no raw token leakage
check('Android assets and bridge fetch tokens safely without leaking raw FCM tokens', () => {
  const iconXml = readRepo('android/app/src/main/res/drawable/ic_stat_deliverpin.xml');
  const colorsXml = readRepo('android/app/src/main/res/values/colors.xml');
  const manifest = readRepo('android/app/src/main/AndroidManifest.xml');
  const helper = readRepo('android/app/src/main/java/com/deliverpin/app/DeliverPinNotificationHelper.kt');
  const service = readRepo('android/app/src/main/java/com/deliverpin/app/DeliverPinMessagingService.kt');
  const mainKt = readRepo('android/app/src/main/java/com/deliverpin/app/MainActivity.kt');

  assert.match(iconXml, /android:fillColor="#FF(?:FFFF){1,1}(?:FF)?"/);
  assert.match(colorsXml, /dp_notification_accent/);
  assert.match(manifest, /@drawable\/ic_stat_deliverpin/);
  assert.match(manifest, /@color\/dp_notification_accent/);

  assert.match(helper, /R\.drawable\.ic_stat_deliverpin/);
  assert.match(helper, /isFirebaseConfigured/);
  assert.match(helper, /clearFcmTokenOnLogout/);
  assert.match(helper, /getDiagnosticsJson/);
  assert.match(helper, /notif_permission_requested/);

  assert.doesNotMatch(service, /putExtra\(EXTRA_FCM_TOKEN/);
  assert.match(mainKt, /fetchCurrentFcmToken/);
  assert.match(mainKt, /FirebaseMessaging\.getInstance\(\)\.token/);
  assert.match(mainKt, /RECEIVER_NOT_EXPORTED/);
  assert.match(mainKt, /hasFcmToken/);
  assert.match(mainKt, /refreshFcmToken/);
  assert.match(mainKt, /getNotificationDiagnostics/);
  assert.match(mainKt, /lastHandledNotificationDedupeKey/);
  assert.doesNotMatch(mainKt, /deliverpin:fcm-token.*token:\s*'/);
});

// 12. Web/Functions wiring: missing emissions fixed, cold-start safe, diagnostic screen, real test push
check('CloudService, Functions, App, DeliveriesAndRouteView, and SettingsView satisfy audit fixes', () => {
  const cloud = readRepo('src/core/cloudService.ts');
  const fnIndex = readRepo('functions/src/index.ts');
  const appTsx = readRepo('src/App.tsx');
  const bizDeliv = readRepo('src/modules/business/DeliveriesAndRouteView.tsx');
  const settings = readRepo('src/modules/settings/SettingsView.tsx');
  const appCtx = readRepo('src/core/AppContext.tsx');

  // CloudService triggers & callable
  assert.match(cloud, /type:\s*'delivery_accepted'/);
  assert.match(cloud, /type:\s*'delivery_cancelled'/);
  assert.match(cloud, /requestServerTestPushNotification/);
  assert.match(cloud, /sendTestPushNotification/);
  assert.match(cloud, /reconcile_req_/);

  // Functions config & callable
  assert.match(fnIndex, /ai-studio-e88b2422-6418-4160-a2df-1551036dab25/);
  assert.match(fnIndex, /europe-west2/);
  assert.match(fnIndex, /export const sendTestPushNotification = onCall/);
  assert.match(fnIndex, /canClaimDeliveryAttempt/);
  assert.match(fnIndex, /notificationStatus/);

  // AppContext token sync & offline logout cleanup
  assert.match(appCtx, /deliverpin:fcm-token/);
  assert.match(appCtx, /markPendingLogoutDeviceCleanup/);
  assert.match(appCtx, /pushRegistrationState/);

  // App.tsx tap dedupe & replaceSameLevel
  assert.match(appTsx, /processedNotifTapKeysRef/);
  assert.match(appTsx, /replaceSameLevel:\s*true/);

  // DeliveriesAndRouteView cold-start guard
  assert.match(bizDeliv, /if \(deliveries\.length === 0\) return;/);
  assert.match(bizDeliv, /\[initialDeliveryId, openArrivalForDeliveryId, deliveries\.length, user\?\.uid\]/);

  // SettingsView Diagnostic screen & honest GPS foreground notice
  assert.match(settings, /Push notification diagnostics/);
  assert.match(settings, /Send Test Notification/);
  assert.match(settings, /requestServerTestPushNotification/);
  assert.match(settings, /foreground/);
  assert.match(settings, /Device tokens are never shown/);

  // App.tsx one-time non-intrusive notification permission prompt
  assert.match(appTsx, /getNotificationPermissionState\(\)\s*===\s*'prompt'/);
  assert.match(appTsx, /requestNotificationPermission\(\)/);
  assert.match(appTsx, /deliverpin_notif_prompt_dismissed_v1/);
  assert.match(appTsx, /Enable Notifications/);
});

console.log(`\nPush Notification Suite: ${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
