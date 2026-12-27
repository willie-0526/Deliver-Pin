import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  HierarchicalNavigationManager,
  type NavStorageAdapter,
} from '../src/core/navigation/hierarchicalNavigation';
import {
  markStartup,
  measureStartup,
  recordCoreStartupMeasures,
  resetStartupMarksForTest,
} from '../src/core/startupMetrics';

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

async function main() {
  await test('NAV 1-2: Pin Here -> Sales -> Account -> Settings -> Security Settings walks back cleanly', () => {
    const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
    nav.switchSection('sales');
    nav.switchSection('account');
    nav.pushRoute('account:settings');
    nav.pushRoute('account:settings:pos');

    assert.equal(nav.getSnapshot().currentEntry.routeId, 'account:settings:pos');
    assert.equal(nav.resolveBack().outcome, 'popped_internal');
    assert.equal(nav.getSnapshot().currentEntry.routeId, 'account:settings');
    assert.equal(nav.resolveBack().outcome, 'popped_internal');
    assert.equal(nav.getSnapshot().currentEntry.routeId, 'account:root');
    assert.equal(nav.resolveBack().outcome, 'returned_to_root');
    assert.equal(nav.getActiveSection(), 'home');
    assert.equal(nav.resolveBack().outcome, 'exit_app');
  });

  await test('NAV 3-4: Pin Here -> Sales -> Orders -> Order Details modal -> Payment Details modal walks back step-by-step', () => {
    const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
    const closed: string[] = [];

    nav.switchSection('sales');
    nav.pushRoute('sales:orders');
    const unregOrder = nav.registerOverlay('modal', () => {
      closed.push('order_details');
      return true;
    });
    const unregPayment = nav.registerOverlay('modal', () => {
      closed.push('payment_details');
      return true;
    });

    assert.equal(nav.resolveBack().outcome, 'closed_modal');
    assert.equal(nav.resolveBack().outcome, 'closed_modal');
    assert.equal(nav.resolveBack().outcome, 'popped_internal');
    assert.equal(nav.getSnapshot().currentEntry.routeId, 'sales:root');
    assert.equal(nav.resolveBack().outcome, 'returned_to_root');
    assert.equal(nav.getActiveSection(), 'home');
    assert.deepEqual(closed, ['payment_details', 'order_details']);
    unregOrder();
    unregPayment();
  });

  await test('NAV 7: GlassSelect menu opened inside ModalSheet closes BEFORE the ModalSheet (LIFO)', () => {
    const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
    const closed: string[] = [];

    nav.switchSection('sales');
    nav.registerOverlay('modal', () => {
      closed.push('modal_sheet');
      return true;
    });
    // GlassSelect opens inside ModalSheet after modal registered
    nav.registerOverlay('menu', () => {
      closed.push('glass_select');
      return true;
    });

    const first = nav.resolveBack();
    assert.equal(first.outcome, 'closed_menu');
    assert.deepEqual(closed, ['glass_select']);
    assert.equal(nav.getActiveOverlayCount(), 1);

    const second = nav.resolveBack();
    assert.equal(second.outcome, 'closed_modal');
    assert.deepEqual(closed, ['glass_select', 'modal_sheet']);
    assert.equal(nav.getActiveOverlayCount(), 0);
  });

  await test('NAV 8: Throwing or declining overlays never crash or skip parent page', () => {
    const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
    const closed: string[] = [];

    nav.switchSection('account');
    nav.pushRoute('account:settings');

    nav.registerOverlay('modal', () => {
      closed.push('real_modal');
      return true;
    });
    nav.registerOverlay('menu', () => {
      closed.push('declining_menu');
      return false;
    });
    nav.registerOverlay('menu', () => {
      closed.push('throwing_menu');
      throw new Error('boom');
    });

    const r1 = nav.resolveBack();
    assert.equal(r1.outcome, 'closed_menu');
    assert.deepEqual(closed, ['throwing_menu']);
    assert.equal(nav.getSnapshot().currentEntry.routeId, 'account:settings');

    const r2 = nav.resolveBack();
    assert.equal(r2.outcome, 'closed_modal');
    assert.deepEqual(closed, ['throwing_menu', 'declining_menu', 'real_modal']);
    assert.equal(nav.getSnapshot().currentEntry.routeId, 'account:settings');
  });

  await test('NAV 12: Desktop browser Back AND Forward work with historyIndex coordination', () => {
    const env = installFakeWindow('https://deliverpin.test/?view=1');
    try {
      const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
      const detach = nav.attachBrowserHistory({ historyModePolicy: 'browser' });

      nav.switchSection('account');
      assert.equal(env.win.getEntries().length, 1, 'Section switch must use replaceState');

      nav.pushRoute('account:settings');
      nav.pushRoute('account:settings:pos');
      assert.equal(env.win.getEntries().length, 3);
      assert.equal(nav.getSnapshot().currentEntry.routeId, 'account:settings:pos');

      // Browser Back twice
      assert.equal(env.win.back(), true);
      assert.equal(nav.getSnapshot().currentEntry.routeId, 'account:settings');
      assert.equal(env.win.back(), true);
      assert.equal(nav.getSnapshot().currentEntry.routeId, 'account:root');

      // Browser Forward twice
      assert.equal(env.win.forward(), true);
      assert.equal(nav.getSnapshot().currentEntry.routeId, 'account:settings');
      assert.equal(env.win.forward(), true);
      assert.equal(nav.getSnapshot().currentEntry.routeId, 'account:settings:pos');

      detach();
    } finally {
      env.restore();
    }
  });

  await test('NAV 13: clearInviteUrl removes only invite_token/path and preserves query params + hash', () => {
    const env = installFakeWindow('https://deliverpin.test/invite/abc123?invite_token=xyz&ref=map#/account/settings');
    try {
      const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
      nav.attachBrowserHistory({ historyModePolicy: 'browser' });
      nav.clearInviteUrl();

      assert.equal(env.win.location.pathname, '/');
      assert.equal(env.win.location.search, '?ref=map');
      assert.equal(env.win.location.hash, '#/account/settings');
    } finally {
      env.restore();
    }
  });

  await test('NAV 14: Native Android WebView host uses replaceState only (zero redundant pushState)', () => {
    const env = installFakeWindow('https://appassets.androidplatform.net/assets/public/index.html', {
      nativeHost: true,
    });
    try {
      const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
      const detach = nav.attachBrowserHistory();

      nav.switchSection('sales');
      nav.pushRoute('sales:orders');
      nav.pushRoute('sales:pos');
      assert.equal(env.win.getEntries().length, 1, 'Native WebView must not push redundant history entries');
      assert.equal(env.win.location.hash, '#/sales/pos');

      detach();
    } finally {
      env.restore();
    }
  });

  await test('STATIC: MainActivity.kt hardening (moveTaskToBack, in-flight guard, timeout, bounded fallback, invite bridge, real connectivity, native splash)', () => {
    const kt = readRepoFile('android/app/src/main/java/com/deliverpin/app/MainActivity.kt');
    assert.match(kt, /moveTaskToBack\(true\)/);
    assert.doesNotMatch(kt, /finish\(\)/);
    assert.match(kt, /backDispatchInFlight/);
    assert.match(kt, /BACK_EVAL_TIMEOUT_MS/);
    assert.match(kt, /BACK_FALLBACK_PRESS_THRESHOLD/);
    assert.match(kt, /'missing'/);
    assert.match(kt, /deliverInviteTokenToWebApp/);
    assert.match(kt, /__deliverPinAcceptInvite\([^)]+\)\s*===\s*true\s*\?\s*'delivered'\s*:\s*'deferred'/);
    assert.doesNotMatch(kt, /CustomEvent\('deliverpin:invite'/);
    assert.match(kt, /notifyAppReady/);
    assert.match(kt, /installSplashScreen\(\)/);
    assert.match(kt, /registerNetworkCallback/);
    assert.doesNotMatch(
      kt,
      /window\.dispatchEvent\(new CustomEvent\('deliverpin:lifecycle'[^;]+;\s*window\.dispatchEvent\(new Event\('online'\)\);/
    );
    // onNewIntent must NOT reload the WebView via loadUrl
    const onNewIntentBlock = kt.slice(kt.indexOf('override fun onNewIntent'), kt.indexOf('private fun extractInviteToken'));
    assert.doesNotMatch(onNewIntentBlock, /webView\.loadUrl/);
  });

  await test('STATIC: Android theme & Gradle config use #0A1C3F and core-splashscreen without light flash', () => {
    const manifest = readRepoFile('android/app/src/main/AndroidManifest.xml');
    const styles = readRepoFile('android/app/src/main/res/values/styles.xml');
    const gradle = readRepoFile('android/app/build.gradle.kts');
    const indexHtml = readRepoFile('index.html');

    assert.match(manifest, /android:theme="@style\/Theme\.DeliverPin"/);
    assert.match(manifest, /android:theme="@style\/Theme\.DeliverPin\.Starting"/);
    assert.match(manifest, /android:enableOnBackInvokedCallback="false"/);
    assert.doesNotMatch(manifest, /Theme\.AppCompat\.Light\.NoActionBar/);
    assert.match(styles, /Theme\.SplashScreen/);
    assert.match(styles, /windowSplashScreenBackground/);
    assert.match(styles, /@color\/ic_launcher_background/);
    assert.match(gradle, /androidx\.core:core-splashscreen:1\.0\.1/);
    assert.match(indexHtml, /bg-\[#0A1C3F\]/);
  });

  await test('STATIC: Residual *BackRef plumbing removed and PosView effect has stable deps', () => {
    const app = readRepoFile('src/App.tsx');
    const pos = readRepoFile('src/modules/business/PosView.tsx');
    const account = readRepoFile('src/modules/business/AccountControlCentre.tsx');
    const deliveries = readRepoFile('src/modules/business/DeliveriesAndRouteView.tsx');
    const settings = readRepoFile('src/modules/settings/SettingsView.tsx');

    assert.doesNotMatch(app, /accountBackRef|deliveriesBackRef|salesBackRef/);
    assert.doesNotMatch(account, /onRegisterBackHandler|settingsBackRef/);
    assert.doesNotMatch(deliveries, /onRegisterBackHandler/);
    assert.doesNotMatch(settings, /onRegisterBackHandler/);
    assert.match(pos, /backHandlerImplRef\.current/);
    assert.match(pos, /\}, \[onRegisterBackHandler\]\);/);
    assert.match(app, /__deliverPinAcceptInvite/);
    assert.match(app, /clearInviteUrl\(\)/);
    assert.match(app, /deliverpin:invite/);
  });

  await test('STATIC: AppContext removes 650ms artificial splash delay, defers testConnection, reconciles revoked memberships securely', () => {
    const ctx = readRepoFile('src/core/AppContext.tsx');
    const localDb = readRepoFile('src/core/localDb.ts');

    assert.doesNotMatch(ctx, /minSplash/);
    assert.doesNotMatch(ctx, /setTimeout\(res,\s*650\)/);
    assert.match(ctx, /window\.setTimeout\([\s\S]{0,160}testConnection\(\)/);
    assert.match(ctx, /reconcileCachedMembershipsForUid/);
    assert.match(localDb, /async reconcileCachedMembershipsForUid\(/);
    assert.match(ctx, /rawCachedBiz\.id === preferred\.businessId/);
    assert.match(ctx, /m\.uid === targetUid/);
    assert.match(ctx, /bgSyncInFlightRef/);
    assert.match(ctx, /markStartup\('authentication_verified'/);
    assert.match(ctx, /markStartup\('local_session_ready'\)/);
    assert.match(ctx, /markStartup\('membership_verification_done'\)/);
    assert.match(ctx, /markStartup\('background_sync_done'\)/);
    // Missing Firebase user must NEVER restore cached business sessions even offline
    assert.doesNotMatch(ctx, /if \(!firebaseUser\) \{[\s\S]{0,360}tryRestoreCachedSession\(/);
    assert.match(ctx, /const tryRestoreCachedSession = async \(\s*expectedUid: string\s*\)/);
  });

  await test('METRICS: startupMetrics records all 6 marks safely and computes measures without throwing', () => {
    resetStartupMarksForTest();
    markStartup('app_start');
    markStartup('local_session_ready');
    markStartup('first_usable_screen');
    markStartup('authentication_verified');
    markStartup('membership_verification_done');
    markStartup('background_sync_done');
    recordCoreStartupMeasures();
    const duration = measureStartup('check', 'app_start', 'first_usable_screen');
    assert.ok(duration === null || duration >= 0);
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

void main();
