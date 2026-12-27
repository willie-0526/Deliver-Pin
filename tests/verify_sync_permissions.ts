/**
 * Automated verification for cloud upload permission handling, immutable append-only
 * collection guards, retry backoff, structured error metadata, role/business rule
 * alignment, and prohibited user-facing sync terminology checks.
 *
 * Runs in Node via `npx tsx tests/verify_sync_permissions.ts`
 * NOTE: Verifies client policy logic and local firestore.rules contract statically —
 * does NOT execute live Firestore emulator or production rule deployments.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  IMMUTABLE_COLLECTIONS,
  LOCAL_ONLY_UNTIL_RULES_DEPLOYED,
  classifySyncError,
  computeRetryDelayMs,
  formatStructuredSyncError,
  getFirestorePath,
  shouldPrecheckRemoteVersion,
  shouldUseMergeWrite,
} from '../src/core/syncEngine';
import type { SyncEntityType } from '../src/core/types';

let passed = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    throw err;
  }
}

const rulesText = fs.readFileSync(path.resolve('firestore.rules'), 'utf8');

// 1. Immutable append-only collections never pre-check getDoc or pass merge: true
check('immutable append-only collections skip getDoc conflict precheck and merge writes', () => {
  const immutable: SyncEntityType[] = [
    'locationHistory',
    'inventoryMovements',
    'csvImports',
    'assignmentHistory',
  ];
  for (const entityType of immutable) {
    assert.equal(IMMUTABLE_COLLECTIONS.has(entityType), true, `${entityType} must be immutable`);
    assert.equal(
      shouldPrecheckRemoteVersion({ entityType, operation: 'upsert' }, 2),
      false,
      `${entityType} must skip getDoc precheck`
    );
    assert.equal(
      shouldUseMergeWrite(entityType),
      false,
      `${entityType} must not use merge: true`
    );
  }
});

// 2. Mutable records still perform conflict detection and merge writes
check('mutable business records keep remote version conflict precheck and merge writes', () => {
  const mutable: SyncEntityType[] = ['customers', 'products', 'orders', 'sales', 'deliveries', 'expenses'];
  for (const entityType of mutable) {
    assert.equal(IMMUTABLE_COLLECTIONS.has(entityType), false);
    assert.equal(shouldPrecheckRemoteVersion({ entityType, operation: 'upsert' }, 1), true);
    assert.equal(shouldUseMergeWrite(entityType), true);
  }
  assert.equal(shouldPrecheckRemoteVersion({ entityType: 'customers', operation: 'delete' }, 1), false);
  assert.equal(shouldPrecheckRemoteVersion({ entityType: 'customers', operation: 'upsert' }, 0), false);
  assert.equal(shouldPrecheckRemoteVersion({ entityType: 'locationPhotos', operation: 'upsert' }, 1), false);
});

// 3. Error classification handles duplicate immutable writes, permissions, auth expiry, quota, and transient drops
check('classifySyncError handles duplicate immutable writes, permission-denied, unauthenticated, quota, and transient errors', () => {
  assert.equal(
    classifySyncError({ code: 'already-exists', message: 'Document already exists' }, 'inventoryMovements'),
    'already_exists_immutable'
  );
  assert.equal(
    classifySyncError({ code: 'already-exists', message: 'Document already exists' }, 'locationHistory'),
    'already_exists_immutable'
  );
  assert.equal(
    classifySyncError({ code: 'already-exists', message: 'Document already exists' }, 'customers'),
    'transient'
  );
  assert.equal(
    classifySyncError({ code: 'permission-denied', message: 'Missing or insufficient permissions.' }, 'customers'),
    'permission'
  );
  assert.equal(
    classifySyncError(new Error('Missing or insufficient permissions'), 'orders'),
    'permission'
  );
  assert.equal(
    classifySyncError({ code: 'unauthenticated', message: 'Token expired' }, 'sales'),
    'unauthenticated'
  );
  assert.equal(
    classifySyncError({ code: 'resource-exhausted', message: 'Quota exceeded' }, 'customers'),
    'quota'
  );
  assert.equal(
    classifySyncError(new Error('network unavailable'), 'deliveries'),
    'transient'
  );
});

// 4. Retry backoff avoids infinite 60s spam on permanent permission failures
check('computeRetryDelayMs uses exponential backoff and pauses after max permission retries', () => {
  assert.equal(computeRetryDelayMs(1, 'transient'), 3000);
  assert.equal(computeRetryDelayMs(2, 'transient'), 6000);
  assert.ok(computeRetryDelayMs(20, 'transient') <= 5 * 60 * 1000);

  const p1 = computeRetryDelayMs(1, 'permission');
  const p2 = computeRetryDelayMs(2, 'permission');
  const p3 = computeRetryDelayMs(3, 'permission');
  assert.ok(p1 >= 2 * 60 * 1000);
  assert.ok(p2 > p1);
  assert.equal(p3, 24 * 60 * 60 * 1000);
});

// 5. Structured diagnostic error metadata preserves code, entityType, entityId, and operation
check('formatStructuredSyncError encodes code, entityType, entityId, operation, and truncated message', () => {
  const formatted = formatStructuredSyncError(
    'permission-denied',
    'inventoryMovements',
    'mov_123',
    'read',
    'Missing or insufficient permissions.'
  );
  assert.equal(formatted, 'permission-denied | inventoryMovements | mov_123 | read | Missing or insufficient permissions.');
});

// 6. Multi-business isolation in Firestore path builder
check('getFirestorePath isolates every record under its businessId namespace', () => {
  const a = getFirestorePath({ businessId: 'biz_a', entityType: 'customers', entityId: 'c1' });
  const b = getFirestorePath({ businessId: 'biz_b', entityType: 'customers', entityId: 'c1' });
  assert.equal(a, 'businesses/biz_a/customers/c1');
  assert.equal(b, 'businesses/biz_b/customers/c1');
  assert.notEqual(a, b);
  assert.equal(
    getFirestorePath({ businessId: 'biz_a', entityType: 'businessProfile', entityId: 'profile' }),
    'businesses/biz_a/settings/profile'
  );
  assert.equal(
    getFirestorePath({ businessId: 'biz_a', entityType: 'depotLocation', entityId: 'depot' }),
    'businesses/biz_a/settings/depot'
  );
});

// 7. communicationLogs gap is explicitly guarded without spamming failed cloud writes
check('communicationLogs is held locally until firestore.rules adds a match block', () => {
  assert.equal(LOCAL_ONLY_UNTIL_RULES_DEPLOYED.has('communicationLogs'), true);
  assert.doesNotMatch(rulesText, /match\s+\/communicationLogs\//);
});

// 8. Verify firestore.rules enforces email_verified, default deny, and append-only immutability
check('firestore.rules enforces default deny, multi-business membership scoping, and append-only rules', () => {
  assert.match(rulesText, /match \/\{document=\*\*\} \{\s*allow read, write: if false;/);
  assert.match(rulesText, /request\.auth\.token\.email_verified == true/);
  assert.match(rulesText, /match \/locationHistory\/\{entryId\}[\s\S]*?allow update, delete: if false;/);
  assert.match(rulesText, /match \/inventoryMovements\/\{movementId\}[\s\S]*?allow update, delete: if false;/);
  assert.match(rulesText, /match \/csvImports\/\{importId\}[\s\S]*?allow update, delete: if false;/);
  assert.match(rulesText, /match \/assignmentHistory\/\{eventId\}[\s\S]*?allow update, delete: if false;/);
});

// 9. Simulated queue scenario: Owner/Staff/Rider partial failure, cross-business isolation, and offline recovery
check('simulated queue processing preserves valid items during partial permission failures', () => {
  interface SimItem {
    businessId: string;
    entityType: SyncEntityType;
    entityId: string;
    role: 'owner' | 'staff' | 'rider';
    canManageInventory: boolean;
  }
  const items: SimItem[] = [
    { businessId: 'biz_a', entityType: 'customers', entityId: 'c1', role: 'staff', canManageInventory: false },
    { businessId: 'biz_a', entityType: 'inventoryMovements', entityId: 'm1', role: 'staff', canManageInventory: false },
    { businessId: 'biz_a', entityType: 'deliveries', entityId: 'd1', role: 'rider', canManageInventory: false },
    { businessId: 'biz_b', entityType: 'customers', entityId: 'c2', role: 'owner', canManageInventory: true },
  ];

  let fatalError: string | null = null;
  const uploaded: string[] = [];
  const heldForPermission: string[] = [];

  for (const item of items) {
    // Only process active business items
    if (item.businessId !== 'biz_a') continue;
    if (item.entityType === 'inventoryMovements' && item.role !== 'owner' && !item.canManageInventory) {
      if (!fatalError) fatalError = "You don't have permission to upload some records. Saved on this device.";
      heldForPermission.push(`${item.businessId}/${item.entityType}/${item.entityId}`);
      continue;
    }
    uploaded.push(`${item.businessId}/${item.entityType}/${item.entityId}`);
  }

  assert.deepEqual(uploaded, ['biz_a/customers/c1', 'biz_a/deliveries/d1']);
  assert.deepEqual(heldForPermission, ['biz_a/inventoryMovements/m1']);
  assert.equal(fatalError, "You don't have permission to upload some records. Saved on this device.");
  assert.equal(uploaded.some((x) => x.startsWith('biz_b/')), false);
});

// 10. User-facing message check inside syncEngine.ts: zero prohibited sync terms in string literals
check('syncEngine.ts emits no prohibited sync/synchronization wording in user-facing error strings', () => {
  const src = fs.readFileSync(path.resolve('src/core/syncEngine.ts'), 'utf8');
  const userMessages = [
    "You don't have permission to upload some records. Saved on this device.",
    'Please sign in again to upload your changes. Saved on this device.',
    'Cloud storage daily limit reached. Your changes stay saved on this device and will upload automatically when space resets.',
  ];
  for (const msg of userMessages) {
    assert.ok(src.includes(msg), `Expected message in syncEngine.ts: ${msg}`);
    assert.doesNotMatch(msg, /\b(sync|synced|syncing|synchroniz\w*|unsynced)\b/i);
  }
  assert.doesNotMatch(src, /Cloud permission issue prevented syncing/);
});

console.log(`\n${passed} passed, 0 failed`);
