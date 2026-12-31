/**
 * Google Docs-style Offline Business Database Manager
 *
 * Automatically downloads all authorized business records in paginated,
 * checkpointed batches into IndexedDB when online, resumes cleanly after
 * interruptions, checks browser storage quota before large writes, and merges
 * incremental updates without ever overwriting pending local edits.
 */

import {
  collection,
  doc,
  documentId,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  startAfter,
  where,
  type QueryConstraint,
} from 'firebase/firestore';
import { db } from './firebase';
import { localDb } from './localDb';
import {
  getRiderAvailabilityId,
  normalizeStaffPermissions,
  type BusinessInvitation,
  type BusinessMembership,
  type BusinessProfile,
  type CsvImportRecord,
  type Customer,
  type CustomerLocationHistory,
  type Delivery,
  type DeliveryAssignmentHistory,
  type DepotLocation,
  type Expense,
  type InventoryMovement,
  type MemberRole,
  type OfflineDatabaseStatus,
  type OfflineDbEntityKey,
  type Order,
  type Product,
  type RiderAvailability,
  type Sale,
  type SyncCheckpoint,
} from './types';

const BATCH_SIZE = 200;
const LOW_QUOTA_THRESHOLD_BYTES = 5 * 1024 * 1024; // 5 MB safety buffer

export interface QuotaReport {
  usedBytes: number | null;
  totalBytes: number | null;
  warning: string | null;
}

export async function checkStorageQuota(): Promise<QuotaReport> {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) {
    return { usedBytes: null, totalBytes: null, warning: null };
  }
  try {
    const estimate = await navigator.storage.estimate();
    const usedBytes = typeof estimate.usage === 'number' ? estimate.usage : null;
    const totalBytes = typeof estimate.quota === 'number' ? estimate.quota : null;
    let warning: string | null = null;
    if (usedBytes !== null && totalBytes !== null && totalBytes > 0) {
      const remaining = totalBytes - usedBytes;
      if (remaining < LOW_QUOTA_THRESHOLD_BYTES) {
        const remMb = (remaining / (1024 * 1024)).toFixed(1);
        warning = `Device storage is low (${remMb} MB remaining). Clear downloaded map data to free space without deleting business records.`;
      }
    }
    return { usedBytes, totalBytes, warning };
  } catch {
    return { usedBytes: null, totalBytes: null, warning: null };
  }
}

export async function buildOfflineDatabaseStatus(
  businessId: string,
  overrideState?: OfflineDatabaseStatus['state'],
  currentEntity: string | null = null,
  lastError: string | null = null,
  precomputedCounts?: OfflineDatabaseStatus['counts']
): Promise<OfflineDatabaseStatus> {
  const [counts, checkpoints, quota] = await Promise.all([
    precomputedCounts ? Promise.resolve(precomputedCounts) : localDb.getStorageCounts(businessId),
    localDb.listSyncCheckpoints(businessId),
    checkStorageQuota(),
  ]);

  const totalDownloaded =
    counts.customers +
    counts.locationHistory +
    counts.products +
    counts.inventoryMovements +
    counts.sales +
    counts.orders +
    counts.expenses +
    counts.csvImports +
    counts.deliveries +
    counts.members +
    counts.invitations +
    counts.riderAvailability +
    counts.assignmentHistory;

  const coreKeys: OfflineDbEntityKey[] = [
    'customers',
    'products',
    'sales',
    'orders',
    'deliveries',
    'businessProfile',
    'depotLocation',
  ];
  const cpMap = new Map(checkpoints.map((cp) => [cp.entityKey, cp]));
  const allComplete =
    checkpoints.length > 0 && coreKeys.every((key) => cpMap.get(key)?.initialComplete);
  const lastFullSyncAt = checkpoints.reduce<number | null>((acc, cp) => {
    if (!cp.lastSyncedAt) return acc;
    return acc === null ? cp.lastSyncedAt : Math.max(acc, cp.lastSyncedAt);
  }, null);

  let state: OfflineDatabaseStatus['state'] = overrideState || 'idle';
  if (!overrideState) {
    if (allComplete) state = 'complete';
    else if (checkpoints.length > 0) state = 'incomplete';
    else state = 'idle';
  }

  return {
    state,
    totalDownloaded,
    currentEntity,
    lastFullSyncAt,
    lastError,
    storageWarning: quota.warning,
    counts,
    quotaUsedBytes: quota.usedBytes,
    quotaTotalBytes: quota.totalBytes,
  };
}

/**
 * Merges incoming remote documents into IndexedDB while protecting records
 * that have unsynced local changes in syncQueue (recording a conflict if versions diverged).
 */
async function filterPendingConflicts<T extends { id?: string; uid?: string; version?: number; updatedAt?: number }>(
  businessId: string,
  entityType: 'customers' | 'products' | 'sales' | 'orders' | 'deliveries' | 'expenses',
  incomingRows: T[],
  pendingKeys: Set<string>
): Promise<T[]> {
  if (incomingRows.length === 0) return [];
  const safeRows: T[] = [];

  for (const remote of incomingRows) {
    const id = remote.id || remote.uid;
    if (!id) continue;
    const key = `${entityType}:${id}`;
    if (!pendingKeys.has(key)) {
      safeRows.push(remote);
      continue;
    }
    // Pending local edit exists — preserve local copy and check for version conflict
    let localExisting: { version?: number; updatedAt?: number } | undefined;
    if (entityType === 'customers') localExisting = await localDb.getCustomer(id);
    else if (entityType === 'products') {
      const list = await localDb.listProducts(businessId);
      localExisting = list.find((r) => r.id === id);
    } else if (entityType === 'sales') {
      const list = await localDb.listSales(businessId);
      localExisting = list.find((r) => r.id === id);
    } else if (entityType === 'orders') {
      const list = await localDb.listOrders(businessId);
      localExisting = list.find((r) => r.id === id);
    } else if (entityType === 'deliveries') {
      const list = await localDb.listDeliveries(businessId);
      localExisting = list.find((r) => r.id === id);
    } else if (entityType === 'expenses') {
      const list = await localDb.listExpenses(businessId);
      localExisting = list.find((r) => r.id === id);
    }

    const localVersion = localExisting?.version || 0;
    const remoteVersion = remote.version || 0;
    const localUpdatedAt = localExisting?.updatedAt || 0;
    const remoteUpdatedAt = remote.updatedAt || 0;

    if (remoteVersion > localVersion && remoteUpdatedAt > localUpdatedAt && localExisting) {
      await localDb.putConflict({
        id: `${businessId}_${entityType}_${id}`,
        businessId,
        entityType,
        entityId: id,
        localRecord: localExisting,
        remoteRecord: remote,
        localVersion,
        remoteVersion,
        localUpdatedAt,
        remoteUpdatedAt,
        detectedAt: Date.now(),
        resolvedAt: null,
        resolution: null,
      });
    }
    // Never overwrite the pending local edit
  }

  return safeRows;
}

async function saveCheckpoint(
  businessId: string,
  entityKey: OfflineDbEntityKey,
  partial: Partial<SyncCheckpoint>
): Promise<SyncCheckpoint> {
  const existing = await localDb.getSyncCheckpoint(businessId, entityKey);
  const next: SyncCheckpoint = {
    id: `${businessId}_${entityKey}`,
    businessId,
    entityKey,
    lastDocId: existing?.lastDocId ?? null,
    lastUpdatedAt: existing?.lastUpdatedAt ?? 0,
    downloadedCount: existing?.downloadedCount ?? 0,
    initialComplete: existing?.initialComplete ?? false,
    lastSyncedAt: existing?.lastSyncedAt ?? null,
    lastError: null,
    ...partial,
  };
  await localDb.putSyncCheckpoint(next);
  return next;
}

async function downloadPaginatedCollection<T extends { id?: string; updatedAt?: number; timestamp?: number }>(
  businessId: string,
  entityKey: OfflineDbEntityKey,
  collectionPath: string,
  extraConstraints: QueryConstraint[],
  saveBatch: (rows: T[]) => Promise<void>,
  incrementalOnly: boolean
): Promise<number> {
  const existingCp = await localDb.getSyncCheckpoint(businessId, entityKey);
  const useIncremental =
    incrementalOnly && existingCp?.initialComplete && (existingCp.lastUpdatedAt || 0) > 0;

  let cursorDocId: string | null =
    !useIncremental && existingCp && !existingCp.initialComplete ? existingCp.lastDocId : null;
  let maxUpdatedAt = existingCp?.lastUpdatedAt || 0;
  let totalSaved = useIncremental ? existingCp?.downloadedCount || 0 : cursorDocId ? existingCp?.downloadedCount || 0 : 0;

  try {
    if (useIncremental) {
      const q = query(
        collection(db, collectionPath),
        ...extraConstraints,
        where('updatedAt', '>', existingCp.lastUpdatedAt),
        orderBy('updatedAt', 'asc'),
        limit(BATCH_SIZE)
      );
      const snap = await getDocs(q);
      const rows = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, unknown>) }) as T);
      if (rows.length > 0) {
        await saveBatch(rows);
        for (const r of rows) {
          const ts = r.updatedAt || r.timestamp || 0;
          if (ts > maxUpdatedAt) maxUpdatedAt = ts;
        }
        totalSaved += rows.length;
      }
      await saveCheckpoint(businessId, entityKey, {
        lastUpdatedAt: maxUpdatedAt,
        downloadedCount: totalSaved,
        initialComplete: true,
        lastSyncedAt: Date.now(),
        lastError: null,
      });
      return rows.length;
    }

    // Full paginated download ordered by documentId (requires zero composite indexes!)
    let keepGoing = true;
    let newlyFetched = 0;
    while (keepGoing) {
      const constraints: QueryConstraint[] = [
        ...extraConstraints,
        orderBy(documentId()),
        limit(BATCH_SIZE),
      ];
      if (cursorDocId) {
        constraints.push(startAfter(cursorDocId));
      }
      const snap = await getDocs(query(collection(db, collectionPath), ...constraints));
      if (snap.empty) {
        keepGoing = false;
        break;
      }
      const rows = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, unknown>) }) as T);
      await saveBatch(rows);

      cursorDocId = snap.docs[snap.docs.length - 1].id;
      for (const r of rows) {
        const ts = r.updatedAt || r.timestamp || 0;
        if (ts > maxUpdatedAt) maxUpdatedAt = ts;
      }
      newlyFetched += rows.length;
      totalSaved += rows.length;

      // Checkpoint after every batch so interrupted downloads resume cleanly
      await saveCheckpoint(businessId, entityKey, {
        lastDocId: cursorDocId,
        lastUpdatedAt: maxUpdatedAt,
        downloadedCount: totalSaved,
        initialComplete: snap.size < BATCH_SIZE,
        lastSyncedAt: Date.now(),
        lastError: null,
      });

      if (snap.size < BATCH_SIZE) {
        keepGoing = false;
      }
    }

    await saveCheckpoint(businessId, entityKey, {
      lastDocId: null,
      lastUpdatedAt: maxUpdatedAt || Date.now(),
      downloadedCount: totalSaved,
      initialComplete: true,
      lastSyncedAt: Date.now(),
      lastError: null,
    });
    return newlyFetched;
  } catch (err) {
    // Fallback if composite index missing for incremental updatedAt query: skip silently or record error
    const msg = err instanceof Error ? err.message : String(err);
    if (useIncremental) {
      // Safe fallback: leave existing complete checkpoint intact
      return 0;
    }
    await saveCheckpoint(businessId, entityKey, {
      lastError: msg,
    });
    throw err;
  }
}

const activeDownloads = new Map<string, Promise<OfflineDatabaseStatus>>();

/**
 * Downloads (or incrementally updates) the entire authorized business database into IndexedDB.
 * Safe to call repeatedly — deduplicates concurrent runs per businessId.
 */
export function ensureOfflineBusinessDatabase(
  businessId: string,
  role: MemberRole,
  uid: string,
  options: {
    incrementalOnly?: boolean;
    onProgress?: (status: OfflineDatabaseStatus) => void;
  } = {}
): Promise<OfflineDatabaseStatus> {
  if (!businessId || businessId === 'local' || typeof navigator === 'undefined' || !navigator.onLine) {
    return buildOfflineDatabaseStatus(businessId);
  }
  const existingRun = activeDownloads.get(businessId);
  if (existingRun) return existingRun;

  const runner = (async (): Promise<OfflineDatabaseStatus> => {
    const { incrementalOnly = false, onProgress } = options;
    let cachedCounts: OfflineDatabaseStatus['counts'] | undefined;
    const emit = async (
      state: OfflineDatabaseStatus['state'],
      currentEntity: string | null = null,
      lastError: string | null = null
    ) => {
      // Reuse counts across intermediate downloading progress steps to avoid scanning
      // all 14 IndexedDB stores repeatedly; always recompute fresh counts on terminal states.
      const reuse = state === 'downloading' && cachedCounts !== undefined;
      const st = await buildOfflineDatabaseStatus(
        businessId,
        state,
        currentEntity,
        lastError,
        reuse ? cachedCounts : undefined
      );
      cachedCounts = st.counts;
      onProgress?.(st);
      return st;
    };

    try {
      const quota = await checkStorageQuota();
      if (quota.warning) {
        await emit('downloading', 'Checking storage…');
      }

      const pendingKeys = await localDb.getPendingEntityKeys(businessId);
      const isRider = role === 'rider';

      // 1. Settings (profile + depot)
      await emit('downloading', 'Business profile & depot');
      const [profileSnap, depotSnap] = await Promise.all([
        getDoc(doc(db, `businesses/${businessId}/settings/profile`)),
        getDoc(doc(db, `businesses/${businessId}/settings/depot`)),
      ]);
      if (profileSnap.exists() && !pendingKeys.has('businessProfile:profile')) {
        await localDb.putBusinessProfile(profileSnap.data() as BusinessProfile);
      }
      await saveCheckpoint(businessId, 'businessProfile', {
        initialComplete: true,
        downloadedCount: profileSnap.exists() ? 1 : 0,
        lastSyncedAt: Date.now(),
        lastError: null,
      });

      if (depotSnap.exists() && !pendingKeys.has('depotLocation:depot')) {
        await localDb.putDepotLocation(depotSnap.data() as DepotLocation);
      }
      await saveCheckpoint(businessId, 'depotLocation', {
        initialComplete: true,
        downloadedCount: depotSnap.exists() ? 1 : 0,
        lastSyncedAt: Date.now(),
        lastError: null,
      });

      // 2. Deliveries (riders only fetch assigned deliveries)
      await emit('downloading', 'Deliveries');
      await downloadPaginatedCollection<Delivery>(
        businessId,
        'deliveries',
        `businesses/${businessId}/deliveries`,
        isRider ? [where('assignedToUid', '==', uid)] : [],
        async (rows) => {
          const safe = await filterPendingConflicts(businessId, 'deliveries', rows, pendingKeys);
          await localDb.putDeliveriesBatch(safe);
        },
        incrementalOnly
      );

      // 3. Rider Availability & Assignment History (authorized for all active members)
      await emit('downloading', 'Team availability');
      const riderSnap = await getDocs(query(collection(db, `businesses/${businessId}/riderAvailability`), limit(200)));
      const availRows = riderSnap.docs.map((d) => {
        const raw = d.data() as RiderAvailability;
        const uid = raw.uid || d.id;
        return {
          ...raw,
          uid,
          businessId,
          id: getRiderAvailabilityId(businessId, uid),
        };
      });
      await localDb.putRiderAvailabilitiesBatch(availRows);
      await saveCheckpoint(businessId, 'riderAvailability', {
        initialComplete: true,
        downloadedCount: availRows.length,
        lastSyncedAt: Date.now(),
        lastError: null,
      });

      await emit('downloading', 'Assignment history');
      await downloadPaginatedCollection<DeliveryAssignmentHistory>(
        businessId,
        'assignmentHistory',
        `businesses/${businessId}/assignmentHistory`,
        [],
        async (rows) => {
          await localDb.putAssignmentHistoryBatch(rows);
        },
        incrementalOnly
      );

      // 4. Full Business Records (Owner & Staff)
      if (!isRider) {
        await emit('downloading', 'Customers');
        await downloadPaginatedCollection<Customer>(
          businessId,
          'customers',
          `businesses/${businessId}/customers`,
          [],
          async (rows) => {
            const safe = await filterPendingConflicts(businessId, 'customers', rows, pendingKeys);
            await localDb.putCustomersBatch(safe);
          },
          incrementalOnly
        );

        // Best-effort offline cache of full-resolution customer location photos (non-fatal)
        try {
          const allLocalCustomers = await localDb.listCustomers(businessId);
          for (const cust of allLocalCustomers) {
            const lp = cust.locationPhoto;
            if (!lp || !lp.id || lp.dataUrl || !lp.storagePath) continue;
            const cached = await localDb.getLocationPhoto(lp.id);
            if (cached?.dataUrl) continue;
            try {
              const photoSnap = await getDoc(doc(db, lp.storagePath));
              if (photoSnap.exists()) {
                const photoData = photoSnap.data() as import('./types').StoredLocationPhoto;
                if (photoData?.dataUrl) {
                  await localDb.putLocationPhoto({ ...photoData, id: lp.id, businessId });
                }
              }
            } catch {
              // Non-fatal single photo cache miss — retried lazily on view
            }
          }
        } catch {
          // Non-fatal photo prefetch failure
        }

        await emit('downloading', 'Location history');
        await downloadPaginatedCollection<CustomerLocationHistory>(
          businessId,
          'locationHistory',
          `businesses/${businessId}/locationHistory`,
          [],
          async (rows) => {
            await localDb.putLocationHistoryBatch(rows);
          },
          incrementalOnly
        );

        await emit('downloading', 'Products');
        await downloadPaginatedCollection<Product>(
          businessId,
          'products',
          `businesses/${businessId}/products`,
          [],
          async (rows) => {
            const safe = await filterPendingConflicts(businessId, 'products', rows, pendingKeys);
            await localDb.putProductsBatch(safe);
          },
          incrementalOnly
        );

        await emit('downloading', 'Sales');
        await downloadPaginatedCollection<Sale>(
          businessId,
          'sales',
          `businesses/${businessId}/sales`,
          [],
          async (rows) => {
            const safe = await filterPendingConflicts(businessId, 'sales', rows, pendingKeys);
            await localDb.putSalesBatch(safe);
          },
          incrementalOnly
        );

        await emit('downloading', 'Orders');
        await downloadPaginatedCollection<Order>(
          businessId,
          'orders',
          `businesses/${businessId}/orders`,
          [],
          async (rows) => {
            const safe = await filterPendingConflicts(businessId, 'orders', rows, pendingKeys);
            await localDb.putOrdersBatch(safe);
          },
          incrementalOnly
        );

        // Non-fatal optional sync for newly introduced collections (in case rules aren't deployed yet)
        try {
          await emit('downloading', 'Inventory movements');
          await downloadPaginatedCollection<InventoryMovement>(
            businessId,
            'inventoryMovements',
            `businesses/${businessId}/inventoryMovements`,
            [],
            async (rows) => {
              await localDb.putInventoryMovementsBatch(rows);
            },
            incrementalOnly
          );
        } catch {
          // Safe fallback until updated Firestore rules are deployed
        }

        try {
          await emit('downloading', 'Expenses');
          await downloadPaginatedCollection<Expense>(
            businessId,
            'expenses',
            `businesses/${businessId}/expenses`,
            [],
            async (rows) => {
              const safe = await filterPendingConflicts(businessId, 'expenses', rows, pendingKeys);
              await localDb.putExpensesBatch(safe);
            },
            incrementalOnly
          );
        } catch {
          // Safe fallback until updated Firestore rules are deployed
        }

        try {
          await emit('downloading', 'Import history');
          await downloadPaginatedCollection<CsvImportRecord>(
            businessId,
            'csvImports',
            `businesses/${businessId}/csvImports`,
            [],
            async (rows) => {
              await localDb.putCsvImportsBatch(rows);
            },
            incrementalOnly
          );
        } catch {
          // Safe fallback until updated Firestore rules are deployed
        }

        await emit('downloading', 'Team members');
        const memSnap = await getDocs(query(collection(db, `businesses/${businessId}/members`), limit(200)));
        const memRows = memSnap.docs.map((d) => {
          const raw = d.data() as BusinessMembership;
          return {
            ...raw,
            permissions: normalizeStaffPermissions(raw.permissions, raw.role),
          };
        });
        await localDb.replaceTeamMembers(businessId, memRows);
        await saveCheckpoint(businessId, 'members', {
          initialComplete: true,
          downloadedCount: memRows.length,
          lastSyncedAt: Date.now(),
          lastError: null,
        });

        if (role === 'owner') {
          await emit('downloading', 'Team invitations');
          const invSnap = await getDocs(query(collection(db, `businesses/${businessId}/invitations`), limit(200)));
          const invRows = invSnap.docs.map((d) => d.data() as BusinessInvitation);
          await localDb.replaceTeamInvitations(businessId, invRows);
          await saveCheckpoint(businessId, 'invitations', {
            initialComplete: true,
            downloadedCount: invRows.length,
            lastSyncedAt: Date.now(),
            lastError: null,
          });
        }
      }

      return await emit('complete', null, null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to complete offline download.';
      return await emit('error', null, msg);
    } finally {
      activeDownloads.delete(businessId);
    }
  })();

  activeDownloads.set(businessId, runner);
  return runner;
}
