/**
 * Regression Suite: Offline Auth Token & Firestore Unreachable Resilience
 *
 * Ensures transient `auth/network-request-failed` and `client is offline` errors:
 *  - Are classified as `unavailable` / `transient` (never `unauthenticated`!).
 *  - Never trigger noisy Firestore Error dumps or reject `upsertUserProfile`.
 *  - Never cause `fetchUserMemberships` to return `[]` and evict cached business sessions.
 *
 * Run via: npx tsx tests/verify_offline_auth_resilience.ts
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isOfflineOrNetworkError } from '../src/core/firebase';
import { classifySyncError, getFirestoreErrorCode } from '../src/core/syncEngine';

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL  ${name}`);
    console.error('     ', err instanceof Error ? err.message : err);
  }
}

function readSource(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

test('isOfflineOrNetworkError detects auth/network-request-failed and offline Firestore messages', () => {
  assert.equal(
    isOfflineOrNetworkError(
      new Error('FirebaseError: [code=unknown]: Fetching auth token failed: Firebase: Error (auth/network-request-failed).')
    ),
    true
  );
  assert.equal(
    isOfflineOrNetworkError(new Error('Failed to get document because the client is offline.')),
    true
  );
  assert.equal(
    isOfflineOrNetworkError(new Error('Could not reach Cloud Firestore backend. Connection failed 1 times.')),
    true
  );
  assert.equal(isOfflineOrNetworkError({ code: 'unavailable', message: 'Backend down' }), true);
  assert.equal(isOfflineOrNetworkError({ code: 'auth/network-request-failed', message: 'Network error' }), true);

  // Real auth/permission errors must NOT be misclassified as offline
  assert.equal(isOfflineOrNetworkError({ code: 'permission-denied', message: 'Missing permissions' }), false);
  assert.equal(isOfflineOrNetworkError({ code: 'auth/user-token-expired', message: 'Token expired' }), false);
  assert.equal(isOfflineOrNetworkError(new Error('Firebase: Error (auth/invalid-credential).')), false);
});

test('getFirestoreErrorCode and classifySyncError map auth/network-request-failed to unavailable/transient', () => {
  const tokenNetworkErr = new Error(
    'FirebaseError: [code=unknown]: Fetching auth token failed: Firebase: Error (auth/network-request-failed).'
  );
  assert.equal(getFirestoreErrorCode(tokenNetworkErr), 'unavailable');
  assert.equal(classifySyncError(tokenNetworkErr, 'orders'), 'transient');

  const offlineErr = new Error('Failed to get document because the client is offline.');
  assert.equal(getFirestoreErrorCode(offlineErr), 'unavailable');
  assert.equal(classifySyncError(offlineErr, 'customers'), 'transient');

  // True auth errors still map to unauthenticated
  const realAuthErr = new Error('Firebase: Error (auth/user-token-expired).');
  assert.equal(getFirestoreErrorCode(realAuthErr), 'unauthenticated');
  assert.equal(classifySyncError(realAuthErr, 'orders'), 'unauthenticated');
});

test('cloudService defers upsertUserProfile offline and rethrows unavailable from fetchUserMemberships', () => {
  const src = readSource('src/core/cloudService.ts');

  const upsertStart = src.indexOf('export async function upsertUserProfile');
  const upsertEnd = src.indexOf('export async function fetchUserMemberships');
  const upsertBody = src.slice(upsertStart, upsertEnd);
  assert.ok(upsertBody.includes('!navigator.onLine'));
  assert.ok(upsertBody.includes('isOfflineOrNetworkError(error)'));
  assert.ok(upsertBody.includes('return profile;'));

  const memStart = src.indexOf('export async function fetchUserMemberships');
  const memEnd = src.indexOf('export async function fetchPendingInvitationsForEmail');
  const memBody = src.slice(memStart, memEnd);
  assert.ok(memBody.includes('isOfflineOrNetworkError(error)'));
  assert.ok(memBody.includes("throw new Error('unavailable:"));
});

test('AppContext displays friendly offline message on initial boot outage', () => {
  const src = readSource('src/core/AppContext.tsx');
  assert.ok(src.includes("code === 'unavailable'"));
  assert.ok(src.includes('You appear to be offline. Connect to the internet to verify your account.'));
});

console.log(`\nOffline auth resilience verification: ${passed} passed, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
}
