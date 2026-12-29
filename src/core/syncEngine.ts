/**
 * Silent Background Upload Engine
 * - Persists every pending operation immediately in IndexedDB
 * - Dependency-ordered upload (customers -> products -> orders/sales -> deliveries -> history)
 * - Exponential backoff retry on network failure, capped retries for permanent permission errors
 * - Single forced ID token refresh on first auth/permission failure before marking permanent
 * - Immutable append-only collection handling (skips remote read pre-check & merge updates)
 * - Idempotent document writes using original record IDs
 * - Never shows routine upload success popups or requires manual upload
 */

import { deleteDoc, doc, getDoc, serverTimestamp, setDoc, type DocumentData } from 'firebase/firestore';
import {
  auth,
  db,
  handleFirestoreError,
  isOfflineOrNetworkError,
  isQuotaExceededError,
  OperationType,
} from './firebase';
import { localDb } from './localDb';
import {
  buildPendingOrderKeySet,
  isDeliveryBlockedByPendingOrder,
  makeOrderDependencyKey,
} from './orderRecovery';
import type { SyncEntityType, SyncQueueItem } from './types';
import { generateId } from './validation';

const DEPENDENCY_PRIORITY: Record<SyncEntityType, number> = {
  businessProfile: 1,
  depotLocation: 2,
  locationPhotos: 3,
  customers: 4,
  locationHistory: 5,
  products: 6,
  orders: 7,
  sales: 8,
  inventoryMovements: 9,
  expenses: 10,
  csvImports: 11,
  deliveries: 12,
  assignmentHistory: 13,
  communicationLogs: 14,
  deliveryCollections: 15,
};

/**
 * Append-only collections where firestore.rules forbids update & delete
 * (`allow update, delete: if false`). We must never call getDoc() before
 * create or pass `{ merge: true }` on retry, because both trigger spurious
 * permission-denied errors.
 */
export const IMMUTABLE_COLLECTIONS: ReadonlySet<SyncEntityType> = new Set<SyncEntityType>([
  'locationHistory',
  'inventoryMovements',
  'csvImports',
  'assignmentHistory',
  'deliveryCollections',
]);

/**
 * Collections mapped by path but not yet permitted in deployed firestore.rules.
 * Items stay safely stored on device without spamming repeated permission-denied writes.
 */
export const LOCAL_ONLY_UNTIL_RULES_DEPLOYED: ReadonlySet<SyncEntityType> = new Set<SyncEntityType>([
  'communicationLogs',
]);

const MAX_BACKOFF_MS = 5 * 60 * 1000;
const MAX_PERMISSION_RETRIES = 3;
const PERMISSION_BASE_BACKOFF_MS = 2 * 60 * 1000;
const PERMISSION_HOLD_MS = 24 * 60 * 60 * 1000;

export function shouldPrecheckRemoteVersion(item: Pick<SyncQueueItem, 'entityType' | 'operation'>, localVersion: number): boolean {
  if (item.operation !== 'upsert' || localVersion <= 0) return false;
  if (item.entityType === 'locationPhotos') return false;
  if (IMMUTABLE_COLLECTIONS.has(item.entityType)) return false;
  return true;
}

export function shouldUseMergeWrite(entityType: SyncEntityType): boolean {
  return !IMMUTABLE_COLLECTIONS.has(entityType) && entityType !== 'locationPhotos';
}

export function computeRetryDelayMs(attempts: number, kind: 'transient' | 'permission'): number {
  const safeAttempts = Math.max(1, attempts);
  if (kind === 'permission') {
    if (safeAttempts >= MAX_PERMISSION_RETRIES) return PERMISSION_HOLD_MS;
    return Math.min(MAX_BACKOFF_MS * 6, Math.pow(2, safeAttempts - 1) * PERMISSION_BASE_BACKOFF_MS);
  }
  return Math.min(MAX_BACKOFF_MS, Math.pow(2, safeAttempts) * 1500);
}

export function getFirestoreErrorCode(err: unknown): string {
  if (isOfflineOrNetworkError(err)) return 'unavailable';
  if (err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string') {
    return (err as { code: string }).code.toLowerCase();
  }
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (msg.includes('already-exists') || msg.includes('already exists')) return 'already-exists';
  if (msg.includes('permission-denied') || msg.includes('missing or insufficient permissions') || msg.includes('permission')) {
    return 'permission-denied';
  }
  if (msg.includes('unauthenticated') || msg.includes('auth/')) return 'unauthenticated';
  if (msg.includes('quota exceeded') || msg.includes('resource-exhausted')) return 'resource-exhausted';
  return 'unknown';
}

export function classifySyncError(
  err: unknown,
  entityType: SyncEntityType
): 'quota' | 'already_exists_immutable' | 'permission' | 'unauthenticated' | 'transient' {
  const code = getFirestoreErrorCode(err);
  if (code === 'resource-exhausted' || isQuotaExceededError(err)) return 'quota';
  if (IMMUTABLE_COLLECTIONS.has(entityType) && code === 'already-exists') {
    return 'already_exists_immutable';
  }
  if (code === 'unauthenticated') return 'unauthenticated';
  if (code === 'permission-denied') return 'permission';
  return 'transient';
}

export function formatStructuredSyncError(
  code: string,
  entityType: SyncEntityType,
  entityId: string,
  operation: 'read' | 'write' | 'delete',
  message: string
): string {
  return `${code} | ${entityType} | ${entityId} | ${operation} | ${message.slice(0, 180)}`;
}

export interface SyncHealth {
  pendingCount: number;
  unresolvedError: string | null;
  lastAttemptAt: number | null;
}

type SyncListener = (health: SyncHealth) => void;

const listeners = new Set<SyncListener>();
let activeFlushPromise: Promise<void> | null = null;
let pendingRerunAll = false;
const pendingRerunBusinessIds = new Set<string>();
const MAX_COALESCED_PASSES = 10;
let retryTimer: number | null = null;
let lastUnresolvedError: string | null = null;
let lastAttemptAt: number | null = null;

function notify(pendingCount: number) {
  const payload: SyncHealth = {
    pendingCount,
    unresolvedError: lastUnresolvedError,
    lastAttemptAt,
  };
  for (const fn of listeners) fn(payload);
}

export function subscribeSyncHealth(listener: SyncListener): () => void {
  listeners.add(listener);
  localDb.countSyncQueue().then((count) => {
    listener({ pendingCount: count, unresolvedError: lastUnresolvedError, lastAttemptAt });
  });
  return () => {
    listeners.delete(listener);
  };
}

export function getFirestorePath(item: Pick<SyncQueueItem, 'businessId' | 'entityType' | 'entityId'>): string {
  switch (item.entityType) {
    case 'locationPhotos':
      return `businesses/${item.businessId}/locationPhotos/${item.entityId}`;
    case 'customers':
      return `businesses/${item.businessId}/customers/${item.entityId}`;
    case 'locationHistory':
      return `businesses/${item.businessId}/locationHistory/${item.entityId}`;
    case 'products':
      return `businesses/${item.businessId}/products/${item.entityId}`;
    case 'inventoryMovements':
      return `businesses/${item.businessId}/inventoryMovements/${item.entityId}`;
    case 'sales':
      return `businesses/${item.businessId}/sales/${item.entityId}`;
    case 'orders':
      return `businesses/${item.businessId}/orders/${item.entityId}`;
    case 'expenses':
      return `businesses/${item.businessId}/expenses/${item.entityId}`;
    case 'csvImports':
      return `businesses/${item.businessId}/csvImports/${item.entityId}`;
    case 'deliveries':
      return `businesses/${item.businessId}/deliveries/${item.entityId}`;
    case 'deliveryCollections':
      return `businesses/${item.businessId}/deliveryCollections/${item.entityId}`;
    case 'businessProfile':
      return `businesses/${item.businessId}/settings/profile`;
    case 'depotLocation':
      return `businesses/${item.businessId}/settings/depot`;
    case 'assignmentHistory':
      return `businesses/${item.businessId}/assignmentHistory/${item.entityId}`;
    case 'communicationLogs':
      return `businesses/${item.businessId}/communicationLogs/${item.entityId}`;
  }
}

function sanitizeForFirestore(raw: unknown): DocumentData {
  const obj = raw as Record<string, unknown>;
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      clean[key] = value;
    }
  }
  return clean;
}

export async function enqueueBusinessSync(
  businessId: string,
  entityType: SyncEntityType,
  entityId: string,
  payload: unknown,
  operation: 'upsert' | 'delete' = 'upsert'
): Promise<void> {
  if (!businessId || businessId === 'local') return;
  const item: SyncQueueItem = {
    operationId: generateId('op'),
    businessId,
    entityType,
    entityId,
    operation,
    payload,
    createdAt: Date.now(),
    attempts: 0,
    nextRetryAt: 0,
    lastError: null,
  };
  await localDb.enqueueSync(item);
  const count = await localDb.countSyncQueue(businessId);
  notify(count);
  void triggerSilentSync(businessId);
}

/**
 * Enqueues a customer (optional), order, and its linked delivery into the durable
 * outbox BEFORE triggering a single sync pass so a delivery upload can never race
 * ahead of its linked order being queued.
 */
export async function enqueueOrderAndLinkedDeliverySync(
  businessId: string,
  order: { id: string } & Record<string, unknown>,
  delivery: { id: string } & Record<string, unknown>,
  customer?: ({ id: string } & Record<string, unknown>) | null
): Promise<void> {
  if (!businessId || businessId === 'local') return;
  const now = Date.now();
  if (customer) {
    await localDb.enqueueSync({
      operationId: generateId('op'),
      businessId,
      entityType: 'customers',
      entityId: customer.id,
      operation: 'upsert',
      payload: customer,
      createdAt: now,
      attempts: 0,
      nextRetryAt: 0,
      lastError: null,
    });
  }
  await localDb.enqueueSync({
    operationId: generateId('op'),
    businessId,
    entityType: 'orders',
    entityId: order.id,
    operation: 'upsert',
    payload: order,
    createdAt: now + 1,
    attempts: 0,
    nextRetryAt: 0,
    lastError: null,
  });
  await localDb.enqueueSync({
    operationId: generateId('op'),
    businessId,
    entityType: 'deliveries',
    entityId: delivery.id,
    operation: 'upsert',
    payload: delivery,
    createdAt: now + 2,
    attempts: 0,
    nextRetryAt: 0,
    lastError: null,
  });
  const count = await localDb.countSyncQueue(businessId);
  notify(count);
  void triggerSilentSync(businessId);
}

/**
 * Removes pending outbox entries for a specific entity ONLY after an authoritative
 * cloud transaction has already committed that record (or a newer version of it).
 */
export async function removePendingSyncForEntity(
  businessId: string,
  entityType: SyncEntityType,
  entityId: string,
  maxVersion?: number
): Promise<void> {
  if (!businessId || businessId === 'local') return;
  const queue = await localDb.listSyncQueue(businessId);
  let removed = false;
  for (const op of queue) {
    if (op.entityType !== entityType || op.entityId !== entityId) continue;
    if (typeof maxVersion === 'number') {
      const payloadVersion =
        op.payload && typeof op.payload === 'object' && typeof (op.payload as { version?: unknown }).version === 'number'
          ? (op.payload as { version: number }).version
          : 0;
      if (payloadVersion > maxVersion) continue;
    }
    await localDb.removeSyncItem(op.operationId);
    removed = true;
  }
  if (removed) {
    const count = await localDb.countSyncQueue(businessId);
    notify(count);
  }
}

function queueRerun(businessId?: string): void {
  if (!businessId) {
    pendingRerunAll = true;
    pendingRerunBusinessIds.clear();
    return;
  }
  if (!pendingRerunAll) {
    pendingRerunBusinessIds.add(businessId);
  }
}

export async function triggerSilentSync(businessId?: string): Promise<void> {
  if (!navigator.onLine) return;
  if (!auth.currentUser) return;

  if (activeFlushPromise) {
    queueRerun(businessId);
    return activeFlushPromise;
  }

  let nextScope: string | undefined = businessId;
  activeFlushPromise = (async () => {
    let passes = 0;
    try {
      while (passes < MAX_COALESCED_PASSES) {
        if (!navigator.onLine || !auth.currentUser) break;
        passes += 1;
        await runSingleSyncPass(nextScope);

        if (pendingRerunAll) {
          pendingRerunAll = false;
          pendingRerunBusinessIds.clear();
          nextScope = undefined;
          continue;
        }
        const iter = pendingRerunBusinessIds.values().next();
        if (!iter.done) {
          nextScope = iter.value;
          pendingRerunBusinessIds.delete(nextScope);
          continue;
        }
        break;
      }
    } finally {
      pendingRerunAll = false;
      pendingRerunBusinessIds.clear();
      activeFlushPromise = null;
    }
  })();

  return activeFlushPromise;
}

async function runSingleSyncPass(businessId?: string): Promise<void> {
  if (!navigator.onLine) return;
  if (!auth.currentUser) return;

  lastAttemptAt = Date.now();
  let refreshedTokenThisPass = false;

  const queue = await localDb.listSyncQueue(businessId);
  if (queue.length === 0) {
    lastUnresolvedError = null;
    notify(0);
    return;
  }

  // Order by dependency priority, then creation time
  const ordered = [...queue].sort((a, b) => {
    const pa = DEPENDENCY_PRIORITY[a.entityType];
    const pb = DEPENDENCY_PRIORITY[b.entityType];
    if (pa !== pb) return pa - pb;
    return a.createdAt - b.createdAt;
  });

    const now = Date.now();
    let earliestRetry: number | null = null;
    let fatalError: string | null = null;
    // Track every order that is still pending/deferred/failed/conflicted in this pass.
    // A delivery linked to any order in this set MUST wait so Firestore never receives
    // an orphan delivery ahead of its order.
    const pendingOrderKeys = buildPendingOrderKeySet(ordered);

    const recordFatalError = (msg: string) => {
      if (!fatalError) fatalError = msg;
    };

    for (const item of ordered) {
      if (item.nextRetryAt > now) {
        earliestRetry = earliestRetry ? Math.min(earliestRetry, item.nextRetryAt) : item.nextRetryAt;
        continue;
      }
      if (!navigator.onLine || !auth.currentUser) break;

      const orderDep = isDeliveryBlockedByPendingOrder(item, pendingOrderKeys);
      if (orderDep.blocked && orderDep.orderId) {
        const currentEarliest: number | null = earliestRetry;
        const retryAt: number = currentEarliest !== null ? Math.max(now + 2000, Math.min(currentEarliest, now + 15000)) : now + 5000;
        earliestRetry = currentEarliest !== null ? Math.min(currentEarliest, retryAt) : retryAt;
        await localDb.enqueueSync({
          ...item,
          lastError: formatStructuredSyncError(
            'waiting-for-order',
            item.entityType,
            item.entityId,
            'write',
            `Waiting for linked order ${orderDep.orderId} to upload first.`
          ),
        });
        continue;
      }

      if (LOCAL_ONLY_UNTIL_RULES_DEPLOYED.has(item.entityType)) {
        // Keep safely stored locally without triggering repeated permission-denied errors.
        const nextRetryAt = Date.now() + PERMISSION_HOLD_MS;
        await localDb.enqueueSync({
          ...item,
          nextRetryAt,
          lastError: formatStructuredSyncError(
            'rules-not-deployed',
            item.entityType,
            item.entityId,
            'write',
            'Saved on this device until cloud access rules include this record type.'
          ),
        });
        continue;
      }

      const path = getFirestorePath(item);
      const opState: { active: 'read' | 'write' | 'delete' } = { active: 'write' };

      try {
        const executeItem = async () => {
          const docRef = doc(db, path);
          // Hard delete support exclusively for superseded/removed locationPhotos docs
          if (item.entityType === 'locationPhotos' && item.operation === 'delete') {
            opState.active = 'delete';
            await deleteDoc(docRef);
            await localDb.removeSyncItem(item.operationId);
            return;
          }

          const cleanData = sanitizeForFirestore(item.payload);
          const localVersion = typeof cleanData.version === 'number' ? cleanData.version : 0;
          const localUpdatedAt = typeof cleanData.updatedAt === 'number' ? cleanData.updatedAt : 0;

          if (shouldPrecheckRemoteVersion(item, localVersion)) {
            opState.active = 'read';
            try {
              const remoteSnap = await getDoc(docRef);
              if (remoteSnap.exists()) {
                const remoteData = remoteSnap.data() as Record<string, unknown>;
                const remoteVersion = typeof remoteData.version === 'number' ? remoteData.version : 0;
                const remoteUpdatedAt = typeof remoteData.updatedAt === 'number' ? remoteData.updatedAt : 0;
                if (remoteVersion > localVersion && remoteUpdatedAt > localUpdatedAt) {
                  const conflictId = `${item.businessId}_${item.entityType}_${item.entityId}`;
                  await localDb.putConflict({
                    id: conflictId,
                    businessId: item.businessId,
                    entityType: item.entityType,
                    entityId: item.entityId,
                    localRecord: cleanData,
                    remoteRecord: remoteData,
                    localVersion,
                    remoteVersion,
                    localUpdatedAt,
                    remoteUpdatedAt,
                    detectedAt: Date.now(),
                    resolvedAt: null,
                    resolution: null,
                  });
                  recordFatalError(
                    `Conflict found on ${item.entityType}. Both versions are saved — review under Settings → Backup and Uploads.`
                  );
                  await localDb.enqueueSync({
                    ...item,
                    attempts: item.attempts + 1,
                    nextRetryAt: Date.now() + 10 * 60_000,
                    lastError: formatStructuredSyncError(
                      'conflict',
                      item.entityType,
                      item.entityId,
                      'read',
                      `remote v${remoteVersion} > local v${localVersion}`
                    ),
                  });
                  return;
                }
              }
            } catch (readErr) {
              // If read failed due to permission on a writable record, let write run only for immutable
              // collections (already skipped above); otherwise propagate read error with GET context.
              throw readErr;
            }
          }

          opState.active = 'write';
          if (item.entityType === 'locationPhotos' && item.operation === 'upsert') {
            await setDoc(docRef, {
              ...cleanData,
              serverSyncedAt: serverTimestamp(),
            });
            await localDb.removeSyncItem(item.operationId);
            return;
          }

          let payloadToWrite = cleanData;
          if (
            item.entityType === 'customers' &&
            cleanData.locationPhoto &&
            typeof cleanData.locationPhoto === 'object'
          ) {
            const lp = cleanData.locationPhoto as Record<string, unknown>;
            if (lp.uploadStatus === 'pending_sync' && typeof lp.id === 'string' && lp.storagePath) {
              const pendingKeys = await localDb.getPendingEntityKeys(item.businessId);
              if (!pendingKeys.has(`locationPhotos:${lp.id}`)) {
                payloadToWrite = {
                  ...cleanData,
                  locationPhoto: { ...lp, uploadStatus: 'uploaded' },
                };
              }
            }
          }

          const writeData = {
            ...payloadToWrite,
            serverSyncedAt: serverTimestamp(),
          };

          if (shouldUseMergeWrite(item.entityType)) {
            await setDoc(docRef, writeData, { merge: true });
          } else {
            await setDoc(docRef, writeData);
          }

          if (item.entityType === 'customers' && payloadToWrite !== cleanData) {
            await localDb.putCustomer(payloadToWrite as never);
          }
          await localDb.removeSyncItem(item.operationId);
          if (item.entityType === 'orders') {
            pendingOrderKeys.delete(makeOrderDependencyKey(item.businessId, item.entityId));
          }
        };

        try {
          await executeItem();
        } catch (firstErr) {
          const firstKind = classifySyncError(firstErr, item.entityType);
          if (
            (firstKind === 'permission' || firstKind === 'unauthenticated') &&
            !refreshedTokenThisPass &&
            auth.currentUser
          ) {
            refreshedTokenThisPass = true;
            try {
              await auth.currentUser.getIdToken(true);
              await executeItem();
              continue;
            } catch (retryErr) {
              throw retryErr;
            }
          }
          throw firstErr;
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const code = getFirestoreErrorCode(err);
        const kind = classifySyncError(err, item.entityType);

        if (kind === 'already_exists_immutable') {
          // Append-only record already committed on the server during an earlier interrupted attempt.
          await localDb.removeSyncItem(item.operationId);
          continue;
        }

        if (kind === 'quota') {
          recordFatalError(
            'Cloud storage daily limit reached. Your changes stay saved on this device and will upload automatically when space resets.'
          );
          break;
        }

        if (kind === 'unauthenticated') {
          recordFatalError('Please sign in again to upload your changes. Saved on this device.');
          const attempts = item.attempts + 1;
          await localDb.enqueueSync({
            ...item,
            attempts,
            nextRetryAt: Date.now() + computeRetryDelayMs(attempts, 'permission'),
            lastError: formatStructuredSyncError(code, item.entityType, item.entityId, opState.active, message),
          });
          break;
        }

        if (kind === 'permission') {
          const opType =
            opState.active === 'read'
              ? OperationType.GET
              : opState.active === 'delete'
              ? OperationType.DELETE
              : OperationType.WRITE;
          handleFirestoreError(err, opType, path, false);
          recordFatalError("You don't have permission to upload some records. Saved on this device.");
          const attempts = item.attempts + 1;
          const nextRetryAt = Date.now() + computeRetryDelayMs(attempts, 'permission');
          if (attempts < MAX_PERMISSION_RETRIES) {
            earliestRetry = earliestRetry ? Math.min(earliestRetry, nextRetryAt) : nextRetryAt;
          }
          await localDb.enqueueSync({
            ...item,
            attempts,
            nextRetryAt,
            lastError: formatStructuredSyncError(code, item.entityType, item.entityId, opState.active, message),
          });
          continue;
        }

        const attempts = item.attempts + 1;
        const nextRetryAt = Date.now() + computeRetryDelayMs(attempts, 'transient');
        earliestRetry = earliestRetry ? Math.min(earliestRetry, nextRetryAt) : nextRetryAt;
        await localDb.enqueueSync({
          ...item,
          attempts,
          nextRetryAt,
          lastError: formatStructuredSyncError(code, item.entityType, item.entityId, opState.active, message),
        });
      }
    }

    lastUnresolvedError = fatalError;
    const remaining = await localDb.countSyncQueue(businessId);
    notify(remaining);

    if (earliestRetry && remaining > 0) {
      if (retryTimer) window.clearTimeout(retryTimer);
      retryTimer = window.setTimeout(() => {
        void triggerSilentSync(businessId);
      }, Math.max(2000, earliestRetry - Date.now()));
    }
}

export async function queueMigratedRecords(
  businessId: string,
  migrated: {
    customers: unknown[];
    locationHistory: unknown[];
    products: unknown[];
    sales: unknown[];
    orders: unknown[];
    deliveries: unknown[];
  }
): Promise<void> {
  const pushAll = async (entityType: SyncEntityType, rows: unknown[]) => {
    for (const row of rows) {
      const r = row as { id: string };
      await enqueueBusinessSync(businessId, entityType, r.id, r, 'upsert');
    }
  };
  await pushAll('customers', migrated.customers);
  await pushAll('locationHistory', migrated.locationHistory);
  await pushAll('products', migrated.products);
  await pushAll('orders', migrated.orders);
  await pushAll('sales', migrated.sales);
  await pushAll('deliveries', migrated.deliveries);
  await triggerSilentSync(businessId);
}

/**
 * Resolves a stored ConflictRecord explicitly chosen by the user.
 * - 'local': bumps version above remoteVersion, persists locally, re-queues upload so cloud updates.
 * - 'remote': writes remoteRecord into localDb and drops any stale pending upload items for that record.
 */
export async function resolveConflictAndApply(
  conflictId: string,
  businessId: string,
  choice: 'local' | 'remote'
): Promise<boolean> {
  const conflicts = await localDb.listConflicts(businessId, true);
  const conflict = conflicts.find((c) => c.id === conflictId);
  if (!conflict) return false;

  const queue = await localDb.listSyncQueue(businessId);
  const matchingOps = queue.filter(
    (q) => q.entityType === conflict.entityType && q.entityId === conflict.entityId
  );

  const chosenRaw = (choice === 'local' ? conflict.localRecord : conflict.remoteRecord) as Record<
    string,
    unknown
  >;
  const now = Date.now();
  const nextRecord: Record<string, unknown> =
    choice === 'local'
      ? {
          ...chosenRaw,
          version: Math.max(conflict.localVersion, conflict.remoteVersion) + 1,
          updatedAt: now,
        }
      : { ...chosenRaw };

  switch (conflict.entityType) {
    case 'locationPhotos':
      await localDb.putLocationPhoto(nextRecord as never);
      break;
    case 'customers':
      await localDb.putCustomer(nextRecord as never);
      break;
    case 'products':
      await localDb.putProduct(nextRecord as never);
      break;
    case 'inventoryMovements':
      await localDb.putInventoryMovement(nextRecord as never);
      break;
    case 'sales':
      await localDb.putSale(nextRecord as never);
      break;
    case 'orders':
      await localDb.putOrder(nextRecord as never);
      break;
    case 'expenses':
      await localDb.putExpense(nextRecord as never);
      break;
    case 'csvImports':
      await localDb.putCsvImport(nextRecord as never);
      break;
    case 'deliveries':
      await localDb.putDelivery(nextRecord as never);
      break;
    case 'businessProfile':
      await localDb.putBusinessProfile(nextRecord as never);
      break;
    case 'depotLocation':
      await localDb.putDepotLocation(nextRecord as never);
      break;
    default:
      break;
  }

  for (const op of matchingOps) {
    await localDb.removeSyncItem(op.operationId);
  }
  await localDb.resolveConflictRecord(conflictId, choice);

  if (choice === 'local') {
    await enqueueBusinessSync(businessId, conflict.entityType, conflict.entityId, nextRecord, 'upsert');
  } else {
    const remaining = await localDb.countSyncQueue(businessId);
    if (remaining === 0) lastUnresolvedError = null;
    notify(remaining);
  }
  return true;
}
