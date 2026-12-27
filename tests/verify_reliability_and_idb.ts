import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { localDb } from '../src/core/localDb';
import {
  HierarchicalNavigationManager,
  type NavStorageAdapter,
} from '../src/core/navigation/hierarchicalNavigation';
import {
  OWNER_PERMISSIONS,
  type BusinessMembership,
  type Customer,
  type InventoryMovement,
  type Product,
  type Sale,
  type SyncQueueItem,
} from '../src/core/types';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL  ${name}`);
    console.error(err);
  }
}

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
}

function createMemoryStorage(): NavStorageAdapter {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

interface HistoryEntry {
  state: unknown;
  url: string;
}

function installFakeWindow(initialUrl: string, options?: { nativeHost?: boolean }) {
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  const entries: HistoryEntry[] = [{ state: null, url: initialUrl }];
  let cursor = 0;

  const parseUrl = (raw: string) => new URL(raw, 'https://deliverpin.test');

  const fakeWindow = {
    location: {
      get href() {
        return parseUrl(entries[cursor].url).href;
      },
      get pathname() {
        return parseUrl(entries[cursor].url).pathname;
      },
      get search() {
        return parseUrl(entries[cursor].url).search;
      },
      get hash() {
        return parseUrl(entries[cursor].url).hash;
      },
    },
    history: {
      get state() {
        return entries[cursor].state;
      },
      pushState(state: unknown, _title: string, url: string) {
        entries.splice(cursor + 1);
        entries.push({ state, url });
        cursor = entries.length - 1;
      },
      replaceState(state: unknown, _title: string, url: string) {
        entries[cursor] = { state, url };
      },
    },
    addEventListener(type: string, cb: (e: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(cb);
    },
    removeEventListener(type: string, cb: (e: unknown) => void) {
      listeners.get(type)?.delete(cb);
    },
    back() {
      if (cursor === 0) return false;
      cursor--;
      const ev = { state: entries[cursor].state };
      for (const cb of listeners.get('popstate') || []) cb(ev);
      return true;
    },
    forward() {
      if (cursor >= entries.length - 1) return false;
      cursor++;
      const ev = { state: entries[cursor].state };
      for (const cb of listeners.get('popstate') || []) cb(ev);
      return true;
    },
    getEntries: () => [...entries],
    getCursor: () => cursor,
    ...(options?.nativeHost ? { DeliverPinHost: { notifyAppReady: () => {} } } : {}),
  };

  const prev = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = fakeWindow;

  return {
    win: fakeWindow,
    restore: () => {
      if (prev === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prev;
      }
    },
  };
}

function makeCustomer(id: string, businessId: string, overrides?: Partial<Customer>): Customer {
  const now = Date.now();
  return {
    id,
    businessId,
    name: `Customer ${id}`,
    businessName: `Shop ${id}`,
    phone: '+254700000001',
    alternativePhone: '',
    email: '',
    category: 'Regular Customer',
    notes: '',
    tags: [],
    hasPin: true,
    latitude: -1.2921,
    longitude: 36.8219,
    accuracyMeters: 10,
    locationSource: 'gps',
    pinLabel: 'Shop',
    physicalAddress: 'Nairobi',
    neighbourhood: 'Kilimani',
    landmark: 'Arcade',
    locationDescription: 'Main gate',
    outstandingBalanceMinor: 0,
    createdAt: now,
    updatedAt: now,
    createdBy: 'uid_owner',
    updatedBy: 'uid_owner',
    version: 1,
    deletedAt: null,
    ...overrides,
  };
}

function makeMembership(id: string, businessId: string, uid: string, overrides?: Partial<BusinessMembership>): BusinessMembership {
  const now = Date.now();
  return {
    id,
    businessId,
    businessName: `Biz ${businessId}`,
    uid,
    email: `${uid}@deliverpin.test`,
    displayName: `User ${uid}`,
    role: 'staff',
    status: 'active',
    permissions: { ...OWNER_PERMISSIONS },
    onboardingCompleted: true,
    joinedAt: now,
    updatedAt: now,
    removedAt: null,
    ...overrides,
  };
}

async function main() {
  // --- REAL INDEXEDDB ENGINE TESTS (fake-indexeddb) ---
  await test('IDB 1: Multi-business isolation + soft-deleted/removed exclusion in getStorageCounts()', async () => {
    await localDb.putCustomer(makeCustomer('c_a1', 'biz_a'));
    await localDb.putCustomer(makeCustomer('c_a2', 'biz_a'));
    await localDb.putCustomer(makeCustomer('c_b1', 'biz_b'));
    await localDb.deleteCustomerSoft('c_a2', 'biz_a');

    await localDb.putTeamMembersBatch([
      makeMembership('biz_a_u1', 'biz_a', 'u1', { removedAt: null }),
      makeMembership('biz_a_u2', 'biz_a', 'u2', { removedAt: Date.now() }),
      makeMembership('biz_b_u3', 'biz_b', 'u3', { removedAt: null }),
    ]);

    const bizACustomers = await localDb.listCustomers('biz_a');
    const bizBCustomers = await localDb.listCustomers('biz_b');
    assert.deepEqual(bizACustomers.map((c) => c.id), ['c_a1']);
    assert.deepEqual(bizBCustomers.map((c) => c.id), ['c_b1']);

    const countsA = await localDb.getStorageCounts('biz_a');
    const countsB = await localDb.getStorageCounts('biz_b');
    assert.equal(countsA.customers, 1, 'Soft-deleted customer must be excluded from active count');
    assert.equal(countsA.members, 1, 'Removed team member must be excluded from active count');
    assert.equal(countsB.customers, 1);
    assert.equal(countsB.members, 1);
  });

  await test('IDB 2: putPosSaleAtomic persists sale, inventoryMovement, product stock & customer balance together', async () => {
    const now = Date.now();
    await localDb.putCustomer(makeCustomer('cust_pos', 'biz_pos', { outstandingBalanceMinor: 5000 }));
    const product: Product = {
      id: 'prod_1',
      businessId: 'biz_pos',
      name: 'Maize Flour 2kg',
      description: '',
      sku: 'MF-2',
      category: 'Groceries',
      sellingPriceMinor: 25000,
      costPriceMinor: 18000,
      trackInventory: true,
      stockQuantity: 10,
      unit: 'pkt',
      active: true,
      createdAt: now,
      updatedAt: now,
      version: 1,
      deletedAt: null,
    };
    await localDb.putProduct(product);

    const updatedProduct: Product = { ...product, stockQuantity: 8, version: 2, updatedAt: now + 1 };
    const sale: Sale = {
      id: 'sale_pos_1',
      businessId: 'biz_pos',
      saleNumber: 'SL-001',
      customerId: 'cust_pos',
      customerName: 'Customer cust_pos',
      items: [
        {
          id: 'li_1',
          productId: 'prod_1',
          name: 'Maize Flour 2kg',
          unit: 'pkt',
          quantity: 2,
          unitPriceMinor: 25000,
          unitCostMinorSnapshot: 18000,
          lineTotalMinor: 50000,
        },
      ],
      subtotalMinor: 50000,
      discountMinor: 0,
      totalMinor: 50000,
      amountPaidMinor: 30000,
      paymentStatus: 'partial',
      paymentMethod: 'cash',
      source: 'pos',
      notes: '',
      createdBy: 'uid_owner',
      createdAt: now,
      updatedAt: now,
      version: 1,
      deletedAt: null,
    };
    const movement: InventoryMovement = {
      id: 'mv_pos_1',
      businessId: 'biz_pos',
      productId: 'prod_1',
      productName: 'Maize Flour 2kg',
      type: 'sale',
      quantityDelta: -2,
      previousStock: 10,
      newStock: 8,
      unitCostMinorSnapshot: 18000,
      referenceType: 'sale',
      referenceId: 'sale_pos_1',
      reason: 'POS checkout',
      actorUid: 'uid_owner',
      actorName: 'Owner',
      timestamp: now,
      updatedAt: now,
      version: 1,
    };

    const updatedCust = await localDb.putPosSaleAtomic(sale, 20000, [movement], [updatedProduct]);
    assert.equal(updatedCust?.outstandingBalanceMinor, 25000);
    assert.equal((await localDb.getCustomer('cust_pos'))?.outstandingBalanceMinor, 25000);
    assert.equal((await localDb.listProducts('biz_pos'))[0].stockQuantity, 8);
    assert.equal((await localDb.listSales('biz_pos')).length, 1);
    assert.equal((await localDb.listInventoryMovements('biz_pos')).length, 1);
  });

  await test('IDB 3: reconcileCachedMembershipsForUid evicts revoked memberships strictly for target UID without touching business records', async () => {
    await localDb.putCustomer(makeCustomer('keep_me', 'biz_revoked'));
    await localDb.putCachedMembershipsBatch([
      makeMembership('biz_revoked_u1', 'biz_revoked', 'uid_target'),
      makeMembership('biz_keep_u1', 'biz_keep', 'uid_target'),
      makeMembership('biz_revoked_u2', 'biz_revoked', 'uid_other'),
    ]);

    await localDb.reconcileCachedMembershipsForUid('uid_target', [
      makeMembership('biz_keep_u1', 'biz_keep', 'uid_target'),
    ]);

    const targetAfter = await localDb.listCachedMembershipsByUid('uid_target');
    const otherAfter = await localDb.listCachedMembershipsByUid('uid_other');
    assert.deepEqual(targetAfter.map((m) => m.businessId), ['biz_keep']);
    assert.deepEqual(otherAfter.map((m) => m.businessId), ['biz_revoked']);
    // User records in biz_revoked must remain untouched
    assert.equal((await localDb.listCustomers('biz_revoked')).length, 1);

    // Full revocation empties target UID cached memberships cleanly
    await localDb.reconcileCachedMembershipsForUid('uid_target', []);
    assert.equal((await localDb.listCachedMembershipsByUid('uid_target')).length, 0);
    assert.equal((await localDb.listCustomers('biz_revoked')).length, 1);
  });

  await test('IDB 4: syncQueue outbox persists items per business and getPendingEntityKeys isolates scopes', async () => {
    const base: Omit<SyncQueueItem, 'operationId' | 'businessId' | 'entityId'> = {
      entityType: 'customers',
      operation: 'upsert',
      payload: { id: 'x', version: 1 },
      createdAt: Date.now(),
      attempts: 0,
      nextRetryAt: 0,
      lastError: null,
    };
    await localDb.enqueueSync({ ...base, operationId: 'op_1', businessId: 'biz_q1', entityId: 'c1' });
    await localDb.enqueueSync({ ...base, operationId: 'op_2', businessId: 'biz_q2', entityId: 'c2' });

    const keys1 = await localDb.getPendingEntityKeys('biz_q1');
    const keys2 = await localDb.getPendingEntityKeys('biz_q2');
    assert.equal(keys1.has('customers:c1'), true);
    assert.equal(keys1.has('customers:c2'), false);
    assert.equal(keys2.has('customers:c2'), true);

    await localDb.removeSyncItem('op_1');
    assert.equal(await localDb.countSyncQueue('biz_q1'), 0);
    assert.equal(await localDb.countSyncQueue('biz_q2'), 1);
    await localDb.removeSyncItem('op_2');
  });

  // --- BROWSER NAVIGATION HISTORY REGRESSION TESTS ---
  await test('HIST 1: Overlay open during desktop Browser Back preserves idx-1 without overwriting it', () => {
    const env = installFakeWindow('https://deliverpin.test/');
    try {
      const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
      const detach = nav.attachBrowserHistory({ historyModePolicy: 'browser' });

      nav.switchSection('account');
      nav.pushRoute('account:settings');
      nav.pushRoute('account:settings:pos');
      assert.equal(env.win.getEntries().length, 3);

      let modalOpen = true;
      const unreg = nav.registerOverlay('modal', () => {
        modalOpen = false;
        return true;
      });

      // Back #1 closes modal and MUST NOT overwrite entries[1] (account:settings)
      assert.equal(env.win.back(), true);
      assert.equal(modalOpen, false);
      assert.equal(nav.getSnapshot().currentEntry.routeId, 'account:settings:pos');
      const entriesAfterOverlayBack = env.win.getEntries();
      assert.equal((entriesAfterOverlayBack[1].state as { routeId: string }).routeId, 'account:settings');
      assert.equal((entriesAfterOverlayBack[2].state as { routeId: string }).routeId, 'account:settings:pos');

      // Back #2 pops cleanly to account:settings
      assert.equal(env.win.back(), true);
      assert.equal(nav.getSnapshot().currentEntry.routeId, 'account:settings');
      // Back #3 pops cleanly to account:root
      assert.equal(env.win.back(), true);
      assert.equal(nav.getSnapshot().currentEntry.routeId, 'account:root');
      // Forward restores account:settings then account:settings:pos
      assert.equal(env.win.forward(), true);
      assert.equal(nav.getSnapshot().currentEntry.routeId, 'account:settings');
      assert.equal(env.win.forward(), true);
      assert.equal(nav.getSnapshot().currentEntry.routeId, 'account:settings:pos');

      unreg();
      detach();
    } finally {
      env.restore();
    }
  });

  await test('HIST 2: Desktop Browser Forward restores full multi-branch stack instead of flattening', () => {
    const env = installFakeWindow('https://deliverpin.test/');
    try {
      const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
      const detach = nav.attachBrowserHistory({ historyModePolicy: 'browser' });

      nav.switchSection('sales');
      nav.pushRoute('sales:products');
      nav.pushRoute('sales:inventory');
      nav.pushRoute('sales:reports');

      assert.equal(env.win.back(), true);
      assert.equal(nav.getSnapshot().currentEntry.routeId, 'sales:inventory');
      assert.equal(env.win.forward(), true);
      assert.deepEqual(
        nav.getSectionStack('sales').map((e) => e.routeId),
        ['sales:root', 'sales:products', 'sales:inventory', 'sales:reports']
      );

      detach();
    } finally {
      env.restore();
    }
  });

  await test('HIST 3: Page refresh with hash matching hydrated sessionStorage stack preserves deeper stack', () => {
    const storage = createMemoryStorage();
    const first = new HierarchicalNavigationManager({ storage });
    first.switchSection('sales');
    first.pushRoute('sales:products');
    first.pushRoute('sales:inventory');
    first.pushRoute('sales:reports');

    const env = installFakeWindow('https://deliverpin.test/#/sales/reports');
    try {
      const reloaded = new HierarchicalNavigationManager({ storage });
      const detach = reloaded.attachBrowserHistory({ historyModePolicy: 'browser' });

      assert.equal(reloaded.getActiveSection(), 'sales');
      assert.deepEqual(
        reloaded.getSectionStack('sales').map((e) => e.routeId),
        ['sales:root', 'sales:products', 'sales:inventory', 'sales:reports']
      );

      detach();
    } finally {
      env.restore();
    }
  });

  await test('HIST 4: switchSection after nested push does not pollute target stack and clearAllForTest resets history policy/index', () => {
    const env = installFakeWindow('https://deliverpin.test/', { nativeHost: true });
    try {
      const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
      const detach = nav.attachBrowserHistory();

      nav.switchSection('sales');
      nav.pushRoute('sales:orders');
      nav.switchSection('account');
      assert.equal(env.win.getEntries().length, 1, 'Native WebView stays replaceState-only');
      assert.deepEqual(nav.getSectionStack('account').map((e) => e.routeId), ['account:root']);
      assert.deepEqual(nav.getSectionStack('sales').map((e) => e.routeId), ['sales:root', 'sales:orders']);

      nav.clearAllForTest();
      assert.equal(nav.getActiveSection(), 'home');
      assert.equal(nav.getLastSyncHistoryMode(), 'none');
      // After clearAllForTest, switching policy resets cleanly to browser mode
      nav.pushRoute('customers:detail', { entityId: 'cust_1', switchToOwnerSection: true });
      assert.equal(env.win.getEntries().length, 2, 'clearAllForTest must reset historyModePolicy back to browser');

      detach();
    } finally {
      env.restore();
    }
  });

  // --- CONCURRENCY, OFFLINE REVOCATION & ANDROID LIFECYCLE CONTRACTS ---
  await test('CONTRACT 1: syncEngine coalesces concurrent triggerSilentSync calls and drains queued business scopes', () => {
    const src = readRepoFile('src/core/syncEngine.ts');
    assert.doesNotMatch(src, /let isFlushing = false/);
    assert.match(src, /let activeFlushPromise: Promise<void> \| null = null;/);
    assert.match(src, /pendingRerunBusinessIds/);
    assert.match(src, /MAX_COALESCED_PASSES/);
    assert.match(src, /if \(activeFlushPromise\) \{\s*queueRerun\(businessId\);\s*return activeFlushPromise;/);
    assert.match(src, /if \(!navigator\.onLine \|\| !auth\.currentUser\) break;/);
    assert.match(src, /finally \{\s*pendingRerunAll = false;\s*pendingRerunBusinessIds\.clear\(\);\s*activeFlushPromise = null;/);
  });

  await test('CONTRACT 2: AppContext enforces sequential upload-before-download and revokes cached access on auth/permission failure', () => {
    const src = readRepoFile('src/core/AppContext.tsx');
    assert.match(src, /const runCoordinatedSync = useCallback\(/);
    assert.match(src, /await triggerSilentSync\(bizId\);[\s\S]{0,600}await ensureOfflineBusinessDatabase\(bizId/);
    assert.doesNotMatch(src, /void triggerSilentSync\(/);
    assert.doesNotMatch(src, /if \(!firebaseUser\) \{[\s\S]{0,360}tryRestoreCachedSession\(/);
    assert.match(src, /code === 'permission-denied' \|\| code === 'unauthenticated'/);
    assert.match(src, /reconcileCachedMembershipsForUid\(firebaseUser\.uid, \[\]\)/);
    assert.match(src, /activeBusinessIdRef\.current !== bizId/);
  });

  await test('CONTRACT 3: MainActivity.kt hardens Back lifecycle, renderer teardown, paused network replay, and explicit invite ack', () => {
    const kt = readRepoFile('android/app/src/main/java/com/deliverpin/app/MainActivity.kt');
    assert.match(kt, /private const val BACK_EVAL_TIMEOUT_MS = 2000L/);
    assert.match(kt, /override fun onRenderProcessGone\(/);
    assert.match(kt, /webViewDestroyed = true/);
    assert.match(kt, /override fun onPageStarted\(/);
    assert.match(kt, /override fun onPause\(\) \{\s*activityResumed = false\s*(?:\/\/[^\n]*\n\s*)?cancelInFlightBackDispatch\(resetFallbackCount = true\)/);
    assert.match(kt, /backDispatchSeq\+\+/);
    assert.match(kt, /if \(seq != backDispatchSeq \|\| !activityResumed\) return@post/);
    assert.match(kt, /STATE_PENDING_INVITE_TOKEN/);
    assert.match(kt, /__deliverPinAcceptInvite\([^)]+\)\s*===\s*true\s*\?\s*'delivered'\s*:\s*'deferred'/);
    assert.doesNotMatch(kt, /CustomEvent\('deliverpin:invite'/);
    assert.match(kt, /pendingNetworkEventWhilePaused/);
    assert.match(kt, /if \(pending == expected\)/);
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

void main();
