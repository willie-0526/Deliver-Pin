import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import {
  buildDeterministicDedupeKey,
  buildRedactedPushPayload,
  canClaimDeliveryAttempt,
  HIGH_PRIORITY_CHANNELS,
  isInvalidFcmTokenError,
  isTransientFcmError,
  MAX_DISPATCH_ATTEMPTS,
  resolveAuthorizedRecipients,
  type ServerMember,
  type ServerNotificationEvent,
  type ServerNotificationPreferences,
} from './notificationRules';

initializeApp();

const FIRESTORE_DATABASE_ID =
  process.env.FIRESTORE_DATABASE_ID || 'ai-studio-e88b2422-6418-4160-a2df-1551036dab25';

const db = getFirestore(FIRESTORE_DATABASE_ID);
const messaging = getMessaging();

async function recordUserNotificationStatus(
  uid: string,
  patch: {
    lastEventType?: string;
    lastEventAt?: number;
    lastDispatchAttemptAt?: number;
    lastDispatchStatus?: string;
    lastFcmAcceptedCount?: number;
    lastFailureCode?: string | null;
    lastFailureMessage?: string | null;
  }
): Promise<void> {
  if (!uid) return;
  try {
    await db
      .collection('users')
      .doc(uid)
      .collection('notificationStatus')
      .doc('current')
      .set(
        {
          ...patch,
          updatedAt: Date.now(),
        },
        { merge: true }
      );
  } catch {
    // Non-fatal diagnostic write
  }
}

async function resolveVerifiedExternalOfferRecipients(
  businessId: string,
  event: ServerNotificationEvent
): Promise<Set<string>> {
  const verified = new Set<string>();
  if (
    (event.type !== 'delivery_offered' && event.type !== 'delivery_cancelled') ||
    !event.deliveryId ||
    !event.targetUids?.length
  ) {
    return verified;
  }
  try {
    const offersSnap = await db
      .collection('deliveryOffers')
      .where('businessId', '==', businessId)
      .where('deliveryId', '==', event.deliveryId)
      .get();
    for (const docSnap of offersSnap.docs) {
      const offer = docSnap.data();
      const riderUid = typeof offer.externalRiderUid === 'string' ? offer.externalRiderUid : '';
      if (riderUid && event.targetUids.includes(riderUid)) {
        verified.add(riderUid);
      }
    }
  } catch {
    // Fail closed if external offer verification fails
  }
  return verified;
}

/**
 * Triggered whenever an authenticated member writes an append-only event document to
 * businesses/{businessId}/notificationEvents/{eventId}.
 *
 * Security & Reliability guarantees:
 * - Named Firestore database binding matches client SDK (`ai-studio-e88b2422-6418-4160-a2df-1551036dab25`).
 * - Idempotency claim via transactional notificationDeliveries/{dedupeKey}, with stale-claim recovery.
 * - Strict business isolation & role/permission checks via active memberships (plus verified external offers).
 * - Respects per-user notification preferences (/users/{uid}/preferences/notifications).
 * - Bounded retries for transient FCM failures (never infinite retry loops).
 * - Automatic cleanup of expired/invalid FCM tokens.
 * - Distinguishes event created -> dispatch attempted -> FCM accepted (never claims Android display).
 * - Writes server-only diagnostic summaries to /users/{uid}/notificationStatus/current (no raw tokens).
 */
export const onBusinessNotificationEventCreated = onDocumentCreated(
  {
    database: FIRESTORE_DATABASE_ID,
    document: 'businesses/{businessId}/notificationEvents/{eventId}',
    region: 'europe-west2',
    retry: true,
  },
  async (snapEvent) => {
    const snapshot = snapEvent.data;
    if (!snapshot) return;

    const businessId = snapEvent.params.businessId;
    const eventId = snapEvent.params.eventId;
    const raw = snapshot.data() as Partial<ServerNotificationEvent>;

    if (!raw || !raw.type || !raw.actorUid || raw.businessId !== businessId) {
      return;
    }

    const event: ServerNotificationEvent = {
      id: eventId,
      businessId,
      type: raw.type,
      actorUid: raw.actorUid,
      dedupeKey: raw.dedupeKey,
      targetUids: Array.isArray(raw.targetUids) ? raw.targetUids : undefined,
      assignedToUid: raw.assignedToUid ?? null,
      previousAssignedToUid: raw.previousAssignedToUid ?? null,
      deliveryId: raw.deliveryId,
      dispatchId: raw.dispatchId,
      orderId: raw.orderId,
      saleId: raw.saleId,
      productId: raw.productId,
      entityRef: raw.entityRef,
      title: raw.title || 'DeliverPin Update',
      body: raw.body || 'Open DeliverPin to view details.',
      targetScreen: raw.targetScreen,
      createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
    };

    const dedupeKey = buildDeterministicDedupeKey(event);
    const deliveryDocRef = db.collection('notificationDeliveries').doc(
      dedupeKey.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120)
    );
    const now = Date.now();

    // 1. Transactional idempotency claim with stale processing & retryable failure recovery
    const claimResult = await db.runTransaction(async (tx) => {
      const existingSnap = await tx.get(deliveryDocRef);
      const existing = existingSnap.exists
        ? (existingSnap.data() as {
            status?: string;
            createdAt?: number;
            lastAttemptAt?: number;
            attemptCount?: number;
          })
        : null;

      if (!canClaimDeliveryAttempt(existing, now)) {
        return { claimed: false, attemptCount: existing?.attemptCount || 1 };
      }

      const nextAttempt = existing ? (existing.attemptCount || 1) + 1 : 1;
      tx.set(
        deliveryDocRef,
        {
          businessId,
          eventId,
          type: event.type,
          dedupeKey,
          status: 'processing',
          attemptCount: nextAttempt,
          createdAt: existing?.createdAt || now,
          lastAttemptAt: now,
        },
        { merge: true }
      );
      return { claimed: true, attemptCount: nextAttempt };
    });
    if (!claimResult.claimed) return;

    // 2. Load active business memberships strictly scoped to businessId
    const membersSnap = await db
      .collection('businesses')
      .doc(businessId)
      .collection('members')
      .get();

    const members: ServerMember[] = membersSnap.docs.map((d) => {
      const m = d.data();
      return {
        uid: String(m.uid || d.id),
        businessId: String(m.businessId || businessId),
        role: m.role === 'owner' ? 'owner' : m.role === 'rider' ? 'rider' : 'staff',
        status: m.status === 'active' ? 'active' : 'deactivated',
        removedAt: m.removedAt ?? null,
        hasRiderAccess: m.hasRiderAccess === true,
        permissions: m.permissions || {},
      };
    });

    // Verify actor is actually an active member of this business (prevents spoofed actorUid)
    const actorMember = members.find(
      (m) => m.uid === event.actorUid && m.status === 'active' && !m.removedAt
    );
    if (!actorMember) {
      await deliveryDocRef.update({
        status: 'rejected_unauthorized_actor',
        completedAt: Date.now(),
      });
      return;
    }

    // 3. Verify any external rider recipients against deliveryOffers (if applicable)
    const verifiedExternalUids = await resolveVerifiedExternalOfferRecipients(businessId, event);

    // 4. Load notification preferences for candidate members and verified external riders
    const candidateUids = new Set<string>(
      members.filter((m) => m.uid && m.status === 'active' && !m.removedAt).map((m) => m.uid)
    );
    for (const extUid of verifiedExternalUids) {
      candidateUids.add(extUid);
    }

    const preferencesByUid: Record<string, ServerNotificationPreferences | undefined> = {};
    await Promise.all(
      Array.from(candidateUids).map(async (uid) => {
        try {
          const prefSnap = await db
            .collection('users')
            .doc(uid)
            .collection('preferences')
            .doc('notifications')
            .get();
          if (prefSnap.exists) {
            preferencesByUid[uid] = prefSnap.data() as ServerNotificationPreferences;
          }
        } catch {
          // Default to enabled when preference document does not exist
        }
      })
    );

    const recipients = resolveAuthorizedRecipients(
      event,
      members,
      preferencesByUid,
      verifiedExternalUids
    );
    if (recipients.length === 0) {
      await deliveryDocRef.update({
        status: 'no_recipients',
        completedAt: Date.now(),
      });
      return;
    }

    // 5. Collect active Android FCM device tokens for each authorized recipient
    const tokenTargets: { uid: string; deviceId: string; token: string }[] = [];
    await Promise.all(
      recipients.map(async (uid) => {
        const devicesSnap = await db
          .collection('users')
          .doc(uid)
          .collection('devices')
          .where('active', '==', true)
          .get();
        for (const docSnap of devicesSnap.docs) {
          const data = docSnap.data();
          const token = typeof data.token === 'string' ? data.token.trim() : '';
          if (token.length > 10 && data.platform === 'android') {
            tokenTargets.push({ uid, deviceId: docSnap.id, token });
          }
        }
      })
    );

    if (tokenTargets.length === 0) {
      const doneAt = Date.now();
      await deliveryDocRef.update({
        status: 'no_active_tokens',
        recipientCount: recipients.length,
        completedAt: doneAt,
      });
      await Promise.all(
        recipients.map((uid) =>
          recordUserNotificationStatus(uid, {
            lastEventType: event.type,
            lastEventAt: event.createdAt,
            lastDispatchAttemptAt: doneAt,
            lastDispatchStatus: 'no_active_tokens',
            lastFcmAcceptedCount: 0,
            lastFailureCode: 'no_active_android_token',
            lastFailureMessage: 'No active Android device token was registered for this account.',
          })
        )
      );
      return;
    }

    // 6. Send redacted data-only push notifications in chunks of 500
    const payload = buildRedactedPushPayload(event);
    const dataMap: Record<string, string> = {
      channelId: payload.channelId,
      category: payload.category,
      type: payload.type,
      businessId: payload.businessId,
      dedupeKey: payload.dedupeKey,
      title: payload.title,
      body: payload.body,
      publicTitle: payload.publicTitle,
      publicBody: payload.publicBody,
      targetScreen: payload.targetScreen,
      deliveryId: payload.deliveryId,
      orderId: payload.orderId,
      saleId: payload.saleId,
      productId: payload.productId,
      dispatchId: payload.dispatchId,
    };

    let fcmAcceptedCount = 0;
    let failedCount = 0;
    let transientFailureCount = 0;
    let lastErrorCode: string | null = null;
    let lastErrorMessage: string | null = null;
    const invalidTokenDocs: { uid: string; deviceId: string }[] = [];

    for (let i = 0; i < tokenTargets.length; i += 500) {
      const chunk = tokenTargets.slice(i, i + 500);
      const res = await messaging.sendEachForMulticast({
        tokens: chunk.map((t) => t.token),
        data: dataMap,
        android: {
          priority: HIGH_PRIORITY_CHANNELS.has(payload.channelId) ? 'high' : 'normal',
        },
      });
      res.responses.forEach((r, idx) => {
        if (r.success) {
          fcmAcceptedCount++;
        } else {
          failedCount++;
          const code = r.error?.code || 'unknown';
          lastErrorCode = code;
          lastErrorMessage = (r.error?.message || 'FCM rejected message.').slice(0, 180);
          if (isInvalidFcmTokenError(code)) {
            const bad = chunk[idx];
            invalidTokenDocs.push({ uid: bad.uid, deviceId: bad.deviceId });
          } else if (isTransientFcmError(code)) {
            transientFailureCount++;
          }
        }
      });
    }

    // 7. Clean up invalid/expired FCM tokens automatically
    await Promise.all(
      invalidTokenDocs.map(async ({ uid, deviceId }) => {
        try {
          await db
            .collection('users')
            .doc(uid)
            .collection('devices')
            .doc(deviceId)
            .delete();
        } catch {
          // Non-fatal cleanup error
        }
      })
    );

    const completedAt = Date.now();
    const shouldRetry =
      fcmAcceptedCount === 0 &&
      transientFailureCount > 0 &&
      claimResult.attemptCount < MAX_DISPATCH_ATTEMPTS;

    const finalStatus = shouldRetry
      ? 'retryable_failure'
      : fcmAcceptedCount > 0 && failedCount === 0
        ? 'accepted_by_fcm'
        : fcmAcceptedCount > 0
          ? 'partial_failure'
          : 'failed';

    await deliveryDocRef.update({
      status: finalStatus,
      recipientCount: recipients.length,
      tokenCount: tokenTargets.length,
      fcmAcceptedCount,
      failedCount,
      transientFailureCount,
      prunedTokenCount: invalidTokenDocs.length,
      lastErrorCode,
      lastErrorMessage,
      completedAt,
    });

    await Promise.all(
      recipients.map((uid) =>
        recordUserNotificationStatus(uid, {
          lastEventType: event.type,
          lastEventAt: event.createdAt,
          lastDispatchAttemptAt: completedAt,
          lastDispatchStatus: finalStatus,
          lastFcmAcceptedCount: fcmAcceptedCount,
          lastFailureCode: failedCount > 0 ? lastErrorCode : null,
          lastFailureMessage: failedCount > 0 ? lastErrorMessage : null,
        })
      )
    );

    // Throw on bounded transient failures so Cloud Functions retries automatically
    if (shouldRetry) {
      throw new Error(
        `Transient FCM failure on attempt ${claimResult.attemptCount}: ${lastErrorCode || 'unknown'}`
      );
    }
  }
);

/**
 * Authenticated callable endpoint for the Account -> Notifications Diagnostic Screen.
 * Exercises the real server-side Firebase Admin -> FCM -> Android pipeline.
 * Never simulates delivery with a local notification, never returns raw FCM tokens,
 * and clearly distinguishes FCM acceptance from confirmed Android display.
 */
export const sendTestPushNotification = onCall(
  {
    region: 'europe-west2',
    enforceAppCheck: false,
  },
  async (request) => {
    const uid = request.auth?.uid;
    if (!uid) {
      throw new HttpsError('unauthenticated', 'Sign in to send a test notification.');
    }

    const data = (request.data || {}) as { deviceId?: string; businessId?: string };
    const requestedDeviceId =
      typeof data.deviceId === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(data.deviceId)
        ? data.deviceId
        : null;
    const requestedBusinessId =
      typeof data.businessId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(data.businessId)
        ? data.businessId
        : '';

    const devicesSnap = await db
      .collection('users')
      .doc(uid)
      .collection('devices')
      .where('active', '==', true)
      .get();

    const targets: { deviceId: string; token: string }[] = [];
    for (const docSnap of devicesSnap.docs) {
      if (requestedDeviceId && docSnap.id !== requestedDeviceId) continue;
      const docData = docSnap.data();
      const token = typeof docData.token === 'string' ? docData.token.trim() : '';
      if (token.length > 10 && docData.platform === 'android') {
        targets.push({ deviceId: docSnap.id, token });
      }
    }

    const attemptedAt = Date.now();
    if (targets.length === 0) {
      await recordUserNotificationStatus(uid, {
        lastEventType: 'test_notification',
        lastEventAt: attemptedAt,
        lastDispatchAttemptAt: attemptedAt,
        lastDispatchStatus: 'no_active_tokens',
        lastFcmAcceptedCount: 0,
        lastFailureCode: 'no_active_android_token',
        lastFailureMessage:
          'No active Android FCM device registration found for this account.',
      });
      return {
        ok: false,
        status: 'no_active_tokens',
        acceptedCount: 0,
        rejectedCount: 0,
        errorCode: 'no_active_android_token',
        message:
          'No active Android FCM registration found for your account on this device. Install the Android app with google-services.json configured and allow notifications.',
        attemptedAt,
      };
    }

    const dedupeKey = `test_${uid}_${attemptedAt}`.slice(0, 120);
    const payload = buildRedactedPushPayload({
      id: dedupeKey,
      businessId: requestedBusinessId,
      type: 'test_notification',
      actorUid: uid,
      dedupeKey,
      targetUids: [uid],
      targetScreen: 'account_notifications',
      title: 'DeliverPin Test Notification',
      body: 'If you see this on your Android device, push delivery is working.',
      createdAt: attemptedAt,
    });

    const res = await messaging.sendEachForMulticast({
      tokens: targets.map((t) => t.token),
      data: {
        channelId: payload.channelId,
        category: payload.category,
        type: payload.type,
        businessId: payload.businessId,
        dedupeKey: payload.dedupeKey,
        title: payload.title,
        body: payload.body,
        publicTitle: payload.publicTitle,
        publicBody: payload.publicBody,
        targetScreen: payload.targetScreen,
        deliveryId: '',
        orderId: '',
        saleId: '',
        productId: '',
        dispatchId: '',
      },
      android: {
        priority: 'high',
      },
    });

    let acceptedCount = 0;
    let rejectedCount = 0;
    let errorCode: string | null = null;
    let errorMessage: string | null = null;
    const invalidIds: string[] = [];

    res.responses.forEach((r, idx) => {
      if (r.success) {
        acceptedCount++;
      } else {
        rejectedCount++;
        errorCode = r.error?.code || 'unknown';
        errorMessage = (r.error?.message || 'FCM rejected test message.').slice(0, 180);
        if (isInvalidFcmTokenError(errorCode)) {
          invalidIds.push(targets[idx].deviceId);
        }
      }
    });

    await Promise.all(
      invalidIds.map((deviceId) =>
        db
          .collection('users')
          .doc(uid)
          .collection('devices')
          .doc(deviceId)
          .delete()
          .catch(() => undefined)
      )
    );

    const status = acceptedCount > 0 ? 'accepted_by_fcm' : 'rejected';
    await recordUserNotificationStatus(uid, {
      lastEventType: 'test_notification',
      lastEventAt: attemptedAt,
      lastDispatchAttemptAt: attemptedAt,
      lastDispatchStatus: status,
      lastFcmAcceptedCount: acceptedCount,
      lastFailureCode: rejectedCount > 0 ? errorCode : null,
      lastFailureMessage: rejectedCount > 0 ? errorMessage : null,
    });

    return {
      ok: acceptedCount > 0,
      status,
      acceptedCount,
      rejectedCount,
      errorCode,
      message:
        acceptedCount > 0
          ? `FCM accepted the test notification for ${acceptedCount} device(s). Acceptance by FCM does not guarantee Android displayed it—check your notification shade on the device.`
          : `FCM rejected the test notification (${errorCode || 'unknown'}). ${errorMessage || ''}`.trim(),
      attemptedAt,
    };
  }
);
