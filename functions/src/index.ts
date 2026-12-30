import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';
import { onDocumentCreated } from 'firebase-functions/v2/firestore';
import {
  buildDeterministicDedupeKey,
  buildRedactedPushPayload,
  isInvalidFcmTokenError,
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

/**
 * Triggered whenever an authenticated member writes an append-only event document to
 * businesses/{businessId}/notificationEvents/{eventId}.
 *
 * Security & Reliability guarantees:
 * - Strict deduplication via transactional notificationDeliveries/{dedupeKey} claim.
 * - Strict business isolation & role/permission checks via active memberships.
 * - Respects per-user notification preferences (/users/{uid}/preferences/notifications).
 * - Multi-device delivery to all active Android FCM tokens for each authorized recipient.
 * - Automatic cleanup of expired/invalid FCM tokens.
 * - Sends data-only payloads with redacted text so lock-screen privacy is preserved.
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

    // 1. Idempotency claim: prevents duplicate pushes on Cloud Function retries or duplicate client emits
    const claimed = await db.runTransaction(async (tx) => {
      const existing = await tx.get(deliveryDocRef);
      if (existing.exists) return false;
      tx.set(deliveryDocRef, {
        businessId,
        eventId,
        type: event.type,
        dedupeKey,
        status: 'processing',
        createdAt: Date.now(),
      });
      return true;
    });
    if (!claimed) return;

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

    // 3. Load preferences for candidate members
    const preferencesByUid: Record<string, ServerNotificationPreferences | undefined> = {};
    await Promise.all(
      members.map(async (m) => {
        if (!m.uid || m.status !== 'active' || m.removedAt) return;
        try {
          const prefSnap = await db
            .collection('users')
            .doc(m.uid)
            .collection('preferences')
            .doc('notifications')
            .get();
          if (prefSnap.exists) {
            preferencesByUid[m.uid] = prefSnap.data() as ServerNotificationPreferences;
          }
        } catch {
          // Default to enabled when preference document does not exist
        }
      })
    );

    const recipients = resolveAuthorizedRecipients(event, members, preferencesByUid);
    if (recipients.length === 0) {
      await deliveryDocRef.update({
        status: 'no_recipients',
        completedAt: Date.now(),
      });
      return;
    }

    // 4. Collect active Android FCM device tokens for each authorized recipient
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
          const platform = data.platform;
          if (token.length > 10 && platform === 'android') {
            tokenTargets.push({ uid, deviceId: docSnap.id, token });
          }
        }
      })
    );

    if (tokenTargets.length === 0) {
      await deliveryDocRef.update({
        status: 'no_active_tokens',
        recipientCount: recipients.length,
        completedAt: Date.now(),
      });
      return;
    }

    // 5. Send redacted data-only push notifications in chunks of 500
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

    let sentCount = 0;
    let failedCount = 0;
    const invalidTokenDocs: { uid: string; deviceId: string }[] = [];

    for (let i = 0; i < tokenTargets.length; i += 500) {
      const chunk = tokenTargets.slice(i, i + 500);
      const res = await messaging.sendEachForMulticast({
        tokens: chunk.map((t) => t.token),
        data: dataMap,
        android: {
          priority:
            payload.channelId === 'dp_arrival_alerts' ||
            payload.channelId === 'dp_delivery_assignments' ||
            payload.channelId === 'dp_orders'
              ? 'high'
              : 'normal',
        },
      });
      res.responses.forEach((r, idx) => {
        if (r.success) {
          sentCount++;
        } else {
          failedCount++;
          const code = r.error?.code;
          if (isInvalidFcmTokenError(code)) {
            const bad = chunk[idx];
            invalidTokenDocs.push({ uid: bad.uid, deviceId: bad.deviceId });
          }
        }
      });
    }

    // 6. Clean up invalid/expired FCM tokens automatically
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

    await deliveryDocRef.update({
      status: 'completed',
      recipientCount: recipients.length,
      tokenCount: tokenTargets.length,
      sentCount,
      failedCount,
      prunedTokenCount: invalidTokenDocs.length,
      completedAt: Date.now(),
    });
  }
);
