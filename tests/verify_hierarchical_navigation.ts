import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  HierarchicalNavigationManager,
  buildParentChainStack,
  formatRouteToHash,
  parseHashToDeepLink,
  type NavStorageAdapter,
} from '../src/core/navigation/hierarchicalNavigation';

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

function createMemoryStorage(): NavStorageAdapter & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      store.set(k, v);
    },
    removeItem: (k) => {
      store.delete(k);
    },
  };
}

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
}

async function main() {
  // TEST 1: Switching sections does NOT push previous section onto destination stack
  await test('TEST 1: Pin Here -> Sales -> Account -> Settings -> Privacy walks back strictly inside Account to Pin Here', () => {
    const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
    nav.switchSection('sales');
    nav.switchSection('account');
    assert.equal(nav.pushRoute('account:settings'), true);
    assert.equal(nav.pushRoute('account:settings:privacy'), true);

    assert.deepEqual(
      nav.getSectionStack('account').map((e) => e.routeId),
      ['account:root', 'account:settings', 'account:settings:privacy']
    );

    const b1 = nav.resolveBack();
    assert.equal(b1.outcome, 'popped_internal');
    assert.equal(nav.getSnapshot().currentEntry.routeId, 'account:settings');

    const b2 = nav.resolveBack();
    assert.equal(b2.outcome, 'popped_internal');
    assert.equal(nav.getSnapshot().currentEntry.routeId, 'account:root');

    const b3 = nav.resolveBack();
    assert.equal(b3.outcome, 'returned_to_root');
    assert.equal(nav.getActiveSection(), 'home');
    assert.equal(nav.getSnapshot().currentEntry.routeId, 'home:root');

    const b4 = nav.resolveBack();
    assert.equal(b4.outcome, 'exit_app');
  });

  // TEST 2: Deep internal stack in Sales & Orders pops step-by-step then returns to Pin Here
  await test('TEST 2: Sales & Orders nested navigation pops internally then returns to Pin Here', () => {
    const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
    nav.switchSection('sales');
    nav.pushRoute('sales:products');
    nav.pushRoute('sales:inventory');
    nav.pushRoute('sales:reports');
    nav.pushRoute('sales:pos');

    assert.equal(nav.getSnapshot().currentEntry.routeId, 'sales:pos');

    assert.equal(nav.resolveBack().outcome, 'popped_internal');
    assert.equal(nav.getSnapshot().currentEntry.routeId, 'sales:reports');

    assert.equal(nav.resolveBack().outcome, 'popped_internal');
    assert.equal(nav.getSnapshot().currentEntry.routeId, 'sales:inventory');

    assert.equal(nav.resolveBack().outcome, 'popped_internal');
    assert.equal(nav.getSnapshot().currentEntry.routeId, 'sales:products');

    assert.equal(nav.resolveBack().outcome, 'popped_internal');
    assert.equal(nav.getSnapshot().currentEntry.routeId, 'sales:root');

    const toHome = nav.resolveBack();
    assert.equal(toHome.outcome, 'returned_to_root');
    assert.equal(nav.getActiveSection(), 'home');
  });

  // TEST 3: Opening a section from Pin Here and pressing Back returns directly to Pin Here
  await test('TEST 3: Section root returns directly to Pin Here', () => {
    const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
    for (const sec of ['customers', 'deliveries', 'sales', 'account'] as const) {
      nav.switchSection(sec);
      assert.equal(nav.getActiveSection(), sec);
      const res = nav.resolveBack();
      assert.equal(res.outcome, 'returned_to_root');
      assert.equal(nav.getActiveSection(), 'home');
    }
  });

  // TEST 4: Rapid switching across multiple major sections creates zero cross-section Back trail
  await test('TEST 4: Multi-section bouncing never builds cross-section Back history', () => {
    const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
    nav.switchSection('customers');
    nav.switchSection('deliveries');
    nav.switchSection('sales');
    nav.switchSection('account');
    nav.switchSection('deliveries');

    const res = nav.resolveBack();
    assert.equal(res.outcome, 'returned_to_root');
    assert.equal(nav.getActiveSection(), 'home');

    const exit = nav.resolveBack();
    assert.equal(exit.outcome, 'exit_app');
  });

  // TEST 5: Switching away from a nested section preserves its internal stack
  await test('TEST 5: Switching away from nested Sales -> Account and back restores Sales stack', () => {
    const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
    nav.switchSection('sales');
    nav.pushRoute('sales:products');
    nav.pushRoute('sales:expenses');

    nav.switchSection('account');
    assert.equal(nav.getSnapshot().currentEntry.routeId, 'account:root');

    nav.switchSection('sales');
    assert.deepEqual(
      nav.getSectionStack('sales').map((e) => e.routeId),
      ['sales:root', 'sales:products', 'sales:expenses']
    );
    assert.equal(nav.getSnapshot().currentEntry.routeId, 'sales:expenses');
  });

  // TEST 6: Customer detail stack is isolated and restored on return
  await test('TEST 6: Customer detail stack persists across tab switch and pops cleanly', () => {
    const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
    nav.switchSection('customers');
    nav.pushRoute('customers:detail', { entityId: 'cust_alice' });

    nav.switchSection('sales');
    nav.switchSection('account');
    nav.switchSection('customers');

    assert.equal(nav.getSnapshot().currentEntry.routeId, 'customers:detail');
    assert.equal(nav.getSnapshot().currentEntry.entityId, 'cust_alice');

    const b1 = nav.resolveBack();
    assert.equal(b1.outcome, 'popped_internal');
    assert.equal(nav.getSnapshot().currentEntry.routeId, 'customers:root');

    const b2 = nav.resolveBack();
    assert.equal(b2.outcome, 'returned_to_root');
    assert.equal(nav.getActiveSection(), 'home');
  });

  // TEST 7: Exact Back priority order (guard > modal > drawer > menu > nested > stack > root > exit)
  await test('TEST 7: Exact overlay & nested Back priority order', () => {
    const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
    const closed: string[] = [];

    nav.switchSection('sales');
    nav.pushRoute('sales:pos');

    nav.setBlockedGuard(() => true);
    assert.deepEqual(nav.resolveBack(), { outcome: 'blocked', reason: 'security_recovery' });
    nav.setBlockedGuard(null);

    nav.registerOverlay('menu', () => {
      closed.push('menu');
      return true;
    });
    nav.registerOverlay('drawer', () => {
      closed.push('drawer');
      return true;
    });
    nav.registerOverlay('modal', () => {
      closed.push('modal_1');
      return true;
    });
    nav.registerOverlay('modal', () => {
      closed.push('modal_2');
      return true;
    });

    let nestedCalls = 0;
    nav.setNestedBackHandler('sales', () => {
      nestedCalls++;
      if (nestedCalls === 1) {
        closed.push('nested_guard');
        return true;
      }
      return false;
    });

    assert.equal(nav.resolveBack().outcome, 'closed_modal');
    assert.equal(nav.resolveBack().outcome, 'closed_modal');
    assert.equal(nav.resolveBack().outcome, 'closed_drawer');
    assert.equal(nav.resolveBack().outcome, 'closed_menu');
    assert.equal(nav.resolveBack().outcome, 'handled_nested');
    assert.equal(nav.resolveBack().outcome, 'popped_internal');
    assert.equal(nav.resolveBack().outcome, 'returned_to_root');
    assert.equal(nav.resolveBack().outcome, 'exit_app');

    assert.deepEqual(closed, ['modal_2', 'modal_1', 'drawer', 'menu', 'nested_guard']);
  });

  // TEST 8: Pressing Back at Pin Here root signals clean app exit (never loops/logs out)
  await test('TEST 8: Pin Here root returns exit_app without leaving home', () => {
    const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
    assert.equal(nav.getActiveSection(), 'home');
    const res = nav.resolveBack();
    assert.deepEqual(res, { outcome: 'exit_app', section: 'home' });
    assert.equal(nav.getActiveSection(), 'home');
  });

  // TEST 9: Deep link builds explicit parent chain back to section root and Pin Here
  await test('TEST 9: Deep links construct explicit parent chain', () => {
    const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
    assert.equal(nav.applyDeepLink('#/account/settings/privacy'), true);
    assert.deepEqual(
      nav.getSectionStack('account').map((e) => e.routeId),
      ['account:root', 'account:settings', 'account:settings:privacy']
    );

    const parsedCust = parseHashToDeepLink('#/customers/detail/cust_42');
    assert.deepEqual(parsedCust, { routeId: 'customers:detail', entityId: 'cust_42' });
    assert.equal(formatRouteToHash(parsedCust!), '#/customers/detail/cust_42');
    assert.deepEqual(
      buildParentChainStack('customers:edit', 'cust_42').map((e) => e.routeId),
      ['customers:root', 'customers:detail', 'customers:edit']
    );

    // Reject malicious/invalid hashes
    assert.equal(parseHashToDeepLink('#/../../etc/passwd'), null);
    assert.equal(parseHashToDeepLink('#/javascript:alert(1)'), null);
    assert.equal(nav.applyDeepLink('#/unknown/route'), false);
  });

  // TEST 10: Prototype pollution, corrupted storage & cross-section injection hardening
  await test('TEST 10: Corrupted storage & prototype pollution payloads are safely discarded', () => {
    const storage = createMemoryStorage();
    storage.setItem(
      'dp_nav_state_v1',
      '{"version":1,"workspaces":{"__proto__":{"polluted":true},"biz_a":{"activeSection":"account","sectionStacks":{"account":[{"routeId":"sales:pos"},{"routeId":"account:settings:privacy"}]}}}}'
    );
    const nav = new HierarchicalNavigationManager({ storage });
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    nav.setWorkspace('biz_a');
    // Cross-section route 'sales:pos' injected into 'account' stack must be dropped!
    assert.deepEqual(
      nav.getSectionStack('account').map((e) => e.routeId),
      ['account:root', 'account:settings:privacy']
    );

    assert.equal(nav.hydrateFromString('{not json'), false);
    assert.equal(nav.hydrateFromString('{"version":999,"workspaces":{}}'), false);
  });

  // TEST 11: Rider role & permission bounds use 'deliveries' as root and block disallowed sections
  await test('TEST 11: Rider role uses deliveries root and cannot switch to unauthorized sections', () => {
    const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
    nav.setWorkspace('biz_rider', {
      allowedSections: ['deliveries', 'account'],
      rootSection: 'deliveries',
    });
    assert.equal(nav.getActiveSection(), 'deliveries');

    // Disallowed sections are ignored
    nav.switchSection('sales');
    assert.equal(nav.getActiveSection(), 'deliveries');
    nav.switchSection('home');
    assert.equal(nav.getActiveSection(), 'deliveries');

    // Allowed section switches cleanly and Back returns to rider root ('deliveries'), then exits
    nav.switchSection('account');
    assert.equal(nav.getActiveSection(), 'account');
    assert.equal(nav.resolveBack().outcome, 'returned_to_root');
    assert.equal(nav.getActiveSection(), 'deliveries');
    assert.equal(nav.resolveBack().outcome, 'exit_app');
  });

  // TEST 12: Multi-business workspace isolation prevents cross-business history leakage
  await test('TEST 12: Workspace switching completely isolates nested section stacks and customer IDs', () => {
    const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
    nav.setWorkspace('biz_alpha');
    nav.switchSection('customers');
    nav.pushRoute('customers:detail', { entityId: 'alpha_cust_1' });
    nav.switchSection('account');
    nav.pushRoute('account:settings');
    nav.pushRoute('account:settings:whatsapp');

    // Switch to Business Beta — zero Alpha history or customer ID visible!
    nav.setWorkspace('biz_beta');
    assert.equal(nav.getActiveSection(), 'home');
    assert.deepEqual(nav.getSectionStack('customers'), [{ routeId: 'customers:root' }]);
    assert.deepEqual(nav.getSectionStack('account'), [{ routeId: 'account:root' }]);

    // Switching back to Alpha restores Alpha's independent state cleanly
    nav.setWorkspace('biz_alpha');
    assert.equal(nav.getActiveSection(), 'account');
    assert.equal(nav.getSnapshot().currentEntry.routeId, 'account:settings:whatsapp');
    assert.deepEqual(nav.getSectionStack('customers'), [
      { routeId: 'customers:root' },
      { routeId: 'customers:detail', entityId: 'alpha_cust_1' },
    ]);
  });

  // STATIC CHECKS: App.tsx, Overlays, MainActivity.kt, Modules
  await test('STATIC: App.tsx wires centralized manager, preserves ref-backed mandatory Google recovery guard, removes exit popup', () => {
    const appSrc = readRepoFile('src/App.tsx');
    assert.match(appSrc, /appNavigationManager\.attachBrowserHistory\(/);
    assert.match(appSrc, /appNavigationManager\.resolveBack\(/);
    assert.match(appSrc, /if \(posRecoveryActiveRef\.current\) \{\s*return 'handled';/);
    assert.match(appSrc, /if \(posLockActiveRef\.current\) \{\s*return 'handled';/);
    assert.doesNotMatch(appSrc, /Exit DeliverPin\?/);
    assert.doesNotMatch(appSrc, /exitConfirmOpen/);
  });

  await test('STATIC: ModalSheet, GlassSelect, and WorkspaceSwitcher register overlays with centralized manager', () => {
    assert.match(readRepoFile('src/components/ModalSheet.tsx'), /registerOverlay\('modal'/);
    assert.match(readRepoFile('src/components/GlassSelect.tsx'), /registerOverlay\('menu'/);
    assert.match(readRepoFile('src/components/WorkspaceSwitcher.tsx'), /registerOverlay\('menu'/);
  });

  await test('STATIC: MainActivity.kt preserves Activity via moveTaskToBack(true) with in-flight guard and no webView.goBack()', () => {
    const kt = readRepoFile('android/app/src/main/java/com/deliverpin/app/MainActivity.kt');
    assert.match(kt, /__deliverPinHandleBack/);
    assert.match(kt, /backDispatchInFlight/);
    assert.match(kt, /moveTaskToBack\(true\)/);
    assert.doesNotMatch(kt, /webView\.goBack\(\)/);
    assert.doesNotMatch(kt, /finish\(\)/);
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

void main();
