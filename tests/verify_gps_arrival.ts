/**
 * In-App Foreground GPS Arrival Detection & Android WebView Contract Verification Suite
 *
 * Covers all 16 GPS scenarios + Android manifest/bridge safety contracts:
 *  1. Valid coordinates & Haversine distance
 *  2. Invalid / NaN / out-of-range coordinates rejected
 *  3. Far away (>600m) stays en_route
 *  4. Approaching (200m–600m)
 *  5. Near destination (75m–200m)
 *  6. Inside radius fix 1/3 does NOT trigger arrival
 *  7. Inside radius fix 2/3 does NOT trigger arrival
 *  8. Inside radius fix 3/3 triggers arrival_detected ONCE (never auto-completes delivery)
 *  9. Moving away after arrival stays arrival_detected (idempotent)
 * 10. Weak accuracy (>100m) rejected and sets gps_weak
 * 11. Stale/cached fix rejected
 * 12. Implausible GPS teleport jump (>60 m/s) rejected
 * 13. Out-of-order timestamp rejected
 * 14. Mismatched delivery ID ignored
 * 15. Completed / cancelled delivery ignored
 * 16. watchRiderPosition cleanup calls clearWatch + AndroidManifest confirms NO ACCESS_BACKGROUND_LOCATION
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  calculateHaversineMeters,
  createArrivalTrackerState,
  DEFAULT_ARRIVAL_CONFIG,
  evaluateArrivalFix,
  isValidCoordinatePair,
  watchRiderPosition,
} from '../src/core/gps';
import { canOpenArrivalConfirmation } from '../src/core/deliveryWorkflow';

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    throw err;
  }
}

const DEST = { latitude: -1.2921, longitude: 36.8219 }; // Reference test pin
const BASE_TS = 1_735_000_000_000;

// Approximate offsets from DEST:
// 1 deg latitude ~ 111,195 m => 0.0001 deg ~ 11.1 m
const atDistanceNorth = (meters: number) => ({
  latitude: DEST.latitude + meters / 111_195,
  longitude: DEST.longitude,
});

console.log('=== GPS Arrival Detection & Android Safety Verification ===');

test('1. Coordinate validation & Haversine distance sanity', () => {
  assert.equal(isValidCoordinatePair(-1.2921, 36.8219), true);
  assert.equal(isValidCoordinatePair(91, 0), false);
  assert.equal(isValidCoordinatePair(0, -181), false);
  assert.equal(isValidCoordinatePair(NaN, 36), false);
  assert.equal(isValidCoordinatePair(null, 36), false);
  const d = calculateHaversineMeters(DEST.latitude, DEST.longitude, atDistanceNorth(100).latitude, DEST.longitude);
  assert.ok(d >= 95 && d <= 105, `Expected ~100m, got ${d}`);
});

test('2. Invalid fix coordinates are safely ignored', () => {
  const s0 = createArrivalTrackerState({ deliveryId: 'd1', destination: DEST });
  const r = evaluateArrivalFix({
    state: s0,
    deliveryId: 'd1',
    deliveryStatus: 'in_progress',
    fix: { latitude: 999, longitude: 36.8, accuracyMeters: 10, timestamp: BASE_TS, isCached: false },
    nowMs: BASE_TS,
  });
  assert.equal(r.didTriggerArrivalNow, false);
  assert.ok(r.nextState.ignoredReason);
});

test('3. Far (>600m) remains en_route', () => {
  const s0 = createArrivalTrackerState({ deliveryId: 'd1', destination: DEST });
  const p = atDistanceNorth(1200);
  const r = evaluateArrivalFix({
    state: s0,
    deliveryId: 'd1',
    deliveryStatus: 'in_progress',
    fix: { ...p, accuracyMeters: 12, timestamp: BASE_TS, isCached: false },
    nowMs: BASE_TS,
  });
  assert.equal(r.nextState.status, 'en_route');
  assert.equal(r.didTriggerArrivalNow, false);
});

test('4. Approaching (200m-600m)', () => {
  const s0 = createArrivalTrackerState({ deliveryId: 'd1', destination: DEST });
  const p = atDistanceNorth(400);
  const r = evaluateArrivalFix({
    state: s0,
    deliveryId: 'd1',
    deliveryStatus: 'in_progress',
    fix: { ...p, accuracyMeters: 15, timestamp: BASE_TS, isCached: false },
    nowMs: BASE_TS,
  });
  assert.equal(r.nextState.status, 'approaching');
});

test('5. Near destination (75m-200m)', () => {
  const s0 = createArrivalTrackerState({ deliveryId: 'd1', destination: DEST });
  const p = atDistanceNorth(140);
  const r = evaluateArrivalFix({
    state: s0,
    deliveryId: 'd1',
    deliveryStatus: 'in_progress',
    fix: { ...p, accuracyMeters: 15, timestamp: BASE_TS, isCached: false },
    nowMs: BASE_TS,
  });
  assert.equal(r.nextState.status, 'near_destination');
});

test('6-8. Three consecutive valid fixes inside radius trigger arrival ONCE', () => {
  let state = createArrivalTrackerState({ deliveryId: 'd1', destination: DEST });
  const p = atDistanceNorth(30);

  const r1 = evaluateArrivalFix({
    state,
    deliveryId: 'd1',
    deliveryStatus: 'in_progress',
    fix: { ...p, accuracyMeters: 12, timestamp: BASE_TS, isCached: false },
    nowMs: BASE_TS,
  });
  assert.equal(r1.didTriggerArrivalNow, false);
  assert.equal(r1.nextState.consecutiveInsideCount, 1);
  state = r1.nextState;

  const r2 = evaluateArrivalFix({
    state,
    deliveryId: 'd1',
    deliveryStatus: 'in_progress',
    fix: { ...p, accuracyMeters: 10, timestamp: BASE_TS + 2000, isCached: false },
    nowMs: BASE_TS + 2000,
  });
  assert.equal(r2.didTriggerArrivalNow, false);
  assert.equal(r2.nextState.consecutiveInsideCount, 2);
  state = r2.nextState;

  const r3 = evaluateArrivalFix({
    state,
    deliveryId: 'd1',
    deliveryStatus: 'in_progress',
    fix: { ...p, accuracyMeters: 8, timestamp: BASE_TS + 4000, isCached: false },
    nowMs: BASE_TS + 4000,
  });
  assert.equal(r3.didTriggerArrivalNow, true);
  assert.equal(r3.nextState.status, 'arrival_detected');
  assert.equal(r3.nextState.arrivalTriggered, true);
  assert.ok(r3.nextState.arrivalTriggeredAt);
  // Arrival detection must NEVER set status to 'completed'
  assert.notEqual(r3.nextState.status, 'completed');
});

test('9. Moving away after arrival stays idempotent', () => {
  let state = createArrivalTrackerState({ deliveryId: 'd1', destination: DEST, alreadyArrivedAt: BASE_TS });
  const r = evaluateArrivalFix({
    state,
    deliveryId: 'd1',
    deliveryStatus: 'in_progress',
    fix: { ...atDistanceNorth(500), accuracyMeters: 10, timestamp: BASE_TS + 10000, isCached: false },
    nowMs: BASE_TS + 10000,
  });
  assert.equal(r.didTriggerArrivalNow, false);
  assert.equal(r.nextState.status, 'arrival_detected');
  assert.equal(r.nextState.arrivalTriggered, true);
});

test('10. Weak accuracy (>100m) rejected and reported as gps_weak', () => {
  const s0 = createArrivalTrackerState({ deliveryId: 'd1', destination: DEST });
  const r = evaluateArrivalFix({
    state: s0,
    deliveryId: 'd1',
    deliveryStatus: 'in_progress',
    fix: { ...atDistanceNorth(10), accuracyMeters: DEFAULT_ARRIVAL_CONFIG.maxAcceptableAccuracyMeters + 50, timestamp: BASE_TS, isCached: false },
    nowMs: BASE_TS,
  });
  assert.equal(r.didTriggerArrivalNow, false);
  assert.equal(r.nextState.status, 'gps_weak');
  assert.equal(r.nextState.consecutiveInsideCount, 0);
});

test('11. Stale or cached fix rejected', () => {
  const s0 = createArrivalTrackerState({ deliveryId: 'd1', destination: DEST });
  const rCached = evaluateArrivalFix({
    state: s0,
    deliveryId: 'd1',
    deliveryStatus: 'in_progress',
    fix: { ...atDistanceNorth(10), accuracyMeters: 10, timestamp: BASE_TS, isCached: true },
    nowMs: BASE_TS,
  });
  assert.equal(rCached.didTriggerArrivalNow, false);
  assert.equal(rCached.nextState.consecutiveInsideCount, 0);

  const rStale = evaluateArrivalFix({
    state: s0,
    deliveryId: 'd1',
    deliveryStatus: 'in_progress',
    fix: { ...atDistanceNorth(10), accuracyMeters: 10, timestamp: BASE_TS - 30_000, isCached: false },
    nowMs: BASE_TS,
  });
  assert.equal(rStale.didTriggerArrivalNow, false);
  assert.equal(rStale.nextState.consecutiveInsideCount, 0);
});

test('12. Implausible GPS teleport jump (>60 m/s) rejected', () => {
  const s0 = createArrivalTrackerState({ deliveryId: 'd1', destination: DEST });
  const r1 = evaluateArrivalFix({
    state: s0,
    deliveryId: 'd1',
    deliveryStatus: 'in_progress',
    fix: { ...atDistanceNorth(2000), accuracyMeters: 10, timestamp: BASE_TS, isCached: false },
    nowMs: BASE_TS,
  });
  const r2 = evaluateArrivalFix({
    state: r1.nextState,
    deliveryId: 'd1',
    deliveryStatus: 'in_progress',
    // Teleport 1,990m in 1 second (1,990 m/s >> 60 m/s)
    fix: { ...atDistanceNorth(10), accuracyMeters: 10, timestamp: BASE_TS + 1000, isCached: false },
    nowMs: BASE_TS + 1000,
  });
  assert.equal(r2.didTriggerArrivalNow, false);
  assert.equal(r2.nextState.consecutiveInsideCount, 0);
  assert.ok(r2.nextState.ignoredReason?.toLowerCase().includes('jump'));
});

test('13. Out-of-order timestamp rejected', () => {
  const s0 = createArrivalTrackerState({ deliveryId: 'd1', destination: DEST });
  const r1 = evaluateArrivalFix({
    state: s0,
    deliveryId: 'd1',
    deliveryStatus: 'in_progress',
    fix: { ...atDistanceNorth(30), accuracyMeters: 10, timestamp: BASE_TS + 5000, isCached: false },
    nowMs: BASE_TS + 5000,
  });
  const r2 = evaluateArrivalFix({
    state: r1.nextState,
    deliveryId: 'd1',
    deliveryStatus: 'in_progress',
    fix: { ...atDistanceNorth(20), accuracyMeters: 10, timestamp: BASE_TS + 3000, isCached: false },
    nowMs: BASE_TS + 5000,
  });
  assert.equal(r2.didTriggerArrivalNow, false);
  assert.equal(r2.nextState.consecutiveInsideCount, 1);
});

test('14. Mismatched delivery ID ignored', () => {
  const s0 = createArrivalTrackerState({ deliveryId: 'd1', destination: DEST });
  const r = evaluateArrivalFix({
    state: s0,
    deliveryId: 'd_other',
    deliveryStatus: 'in_progress',
    fix: { ...atDistanceNorth(5), accuracyMeters: 5, timestamp: BASE_TS, isCached: false },
    nowMs: BASE_TS,
  });
  assert.equal(r.didTriggerArrivalNow, false);
  assert.equal(r.nextState.consecutiveInsideCount, 0);
});

test('15. Completed and cancelled deliveries ignore GPS fixes', () => {
  const sDone = createArrivalTrackerState({ deliveryId: 'd1', destination: DEST, deliveryStatus: 'completed' });
  const r1 = evaluateArrivalFix({
    state: sDone,
    deliveryId: 'd1',
    deliveryStatus: 'completed',
    fix: { ...atDistanceNorth(5), accuracyMeters: 5, timestamp: BASE_TS, isCached: false },
    nowMs: BASE_TS,
  });
  assert.equal(r1.didTriggerArrivalNow, false);
  assert.equal(r1.nextState.status, 'completed');

  const sCancel = createArrivalTrackerState({ deliveryId: 'd2', destination: DEST, deliveryStatus: 'cancelled' });
  const r2 = evaluateArrivalFix({
    state: sCancel,
    deliveryId: 'd2',
    deliveryStatus: 'cancelled',
    fix: { ...atDistanceNorth(5), accuracyMeters: 5, timestamp: BASE_TS, isCached: false },
    nowMs: BASE_TS,
  });
  assert.equal(r2.didTriggerArrivalNow, false);
});

test('16. watchRiderPosition cleanup calls clearWatch + AndroidManifest forbids background location', () => {
  let clearedId: number | null = null;
  const origNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      geolocation: {
        watchPosition: () => 42,
        clearWatch: (id: number) => {
          clearedId = id;
        },
      },
    },
  });
  try {
    const sub = watchRiderPosition({ onFix: () => {}, onError: () => {} });
    sub.stop();
    assert.equal(clearedId, 42);
  } finally {
    if (origNav) Object.defineProperty(globalThis, 'navigator', origNav);
    else delete (globalThis as { navigator?: unknown }).navigator;
  }

  // AndroidManifest safety check: NO ACCESS_BACKGROUND_LOCATION, YES Google Maps package query
  const manifestPath = path.resolve(process.cwd(), 'android/app/src/main/AndroidManifest.xml');
  const manifest = fs.readFileSync(manifestPath, 'utf8');
  assert.ok(!manifest.includes('ACCESS_BACKGROUND_LOCATION'), 'Must NOT request ACCESS_BACKGROUND_LOCATION');
  assert.ok(manifest.includes('com.google.android.apps.maps'), 'Should declare Google Maps package query');
  assert.ok(manifest.includes('android:scheme="geo"'), 'Should declare geo intent query');
});

test('17. canOpenArrivalConfirmation enforces geofence, accuracy, destination, and assignee', () => {
  const baseDelivery = {
    status: 'in_progress' as const,
    assignedToUid: 'rider_1',
    externalRiderUid: null,
    destinationSnapshot: {
      latitude: DEST.latitude,
      longitude: DEST.longitude,
      accuracyMeters: 10,
      address: 'Test Rd',
      neighbourhood: 'Test',
      landmark: '',
      locationDescription: '',
      pinLabel: 'Shop' as const,
      source: 'gps' as const,
      capturedAt: BASE_TS,
    },
    gpsArrivalAt: BASE_TS,
    gpsArrivalDistanceMeters: 30,
    gpsArrivalAccuracyMeters: 15,
    arrivalRadiusMeters: 75,
    deletedAt: null,
  };

  assert.equal(canOpenArrivalConfirmation(baseDelivery, 'rider_1').allowed, true);
  assert.equal(canOpenArrivalConfirmation(baseDelivery, 'rider_2').allowed, false);
  assert.equal(canOpenArrivalConfirmation({ ...baseDelivery, gpsArrivalAt: null }, 'rider_1').allowed, false);
  assert.equal(canOpenArrivalConfirmation({ ...baseDelivery, destinationSnapshot: null }, 'rider_1').allowed, false);
  assert.equal(canOpenArrivalConfirmation({ ...baseDelivery, gpsArrivalDistanceMeters: 150 }, 'rider_1').allowed, false);
  assert.equal(canOpenArrivalConfirmation({ ...baseDelivery, gpsArrivalAccuracyMeters: 200 }, 'rider_1').allowed, false);
  assert.equal(canOpenArrivalConfirmation({ ...baseDelivery, status: 'completed' }, 'rider_1').allowed, false);
  assert.equal(canOpenArrivalConfirmation({ ...baseDelivery, status: 'cancelled' }, 'rider_1').allowed, false);
  assert.equal(canOpenArrivalConfirmation({ ...baseDelivery, status: 'assigned' }, 'rider_1').allowed, false);
  assert.equal(canOpenArrivalConfirmation({ ...baseDelivery, status: 'arrived' }, 'rider_1').allowed, true);

  // Confirm no manual arrival bypass hint remains in GPS error messages or views
  const gpsSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/core/gps.ts'), 'utf8');
  assert.ok(!gpsSrc.includes('confirm arrival manually'));
  const deliveriesSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/modules/business/DeliveriesAndRouteView.tsx'), 'utf8');
  assert.ok(!deliveriesSrc.includes('manualArrivalDelivery'));
  const riderSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/modules/rider/RiderDeliveriesView.tsx'), 'utf8');
  assert.ok(!riderSrc.includes('manualArrivalDelivery'));
});

console.log(`\nALL ${passed}/${passed} GPS ARRIVAL TESTS PASSED.`);
