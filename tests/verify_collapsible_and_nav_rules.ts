import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  HierarchicalNavigationManager,
  ROUTE_REGISTRY,
  getRouteParent,
  shouldShowBottomNav,
  type NavStorageAdapter,
  type RouteDefinition,
  type RouteId,
} from '../src/core/navigation/hierarchicalNavigation';

function createMemoryStorage(): NavStorageAdapter {
  const store = new Map<string, string>();
  return {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      store.set(k, v);
    },
    removeItem: (k) => {
      store.delete(k);
    },
  };
}

// 1. Every route in ROUTE_REGISTRY has a valid parent chain terminating at a root,
//    and showBottomNav is strictly true ONLY on main section roots.
{
  const routes = Object.values(ROUTE_REGISTRY);
  for (const def of routes) {
    assert.ok(def.title && def.title.trim().length > 0, `Route ${def.id} must have a title`);
    assert.equal(
      def.showBottomNav,
      def.isRoot,
      `Route ${def.id} showBottomNav must strictly equal isRoot`
    );
    assert.equal(shouldShowBottomNav(def.id), def.isRoot);

    const visited = new Set<RouteId>();
    let cursor: RouteId | null = def.id;
    let reachedRoot = false;
    while (cursor) {
      assert.ok(!visited.has(cursor), `Cycle detected in parent chain for ${def.id} at ${cursor}`);
      visited.add(cursor);
      const node: RouteDefinition = ROUTE_REGISTRY[cursor];
      assert.ok(node, `Missing route definition for parent ${cursor}`);
      if (node.isRoot) {
        assert.equal(node.parentRouteId, null, `Root ${node.id} must have null parent`);
        reachedRoot = true;
        break;
      }
      assert.ok(node.parentRouteId !== null, `Non-root ${node.id} must declare parentRouteId`);
      assert.equal(
        ROUTE_REGISTRY[node.parentRouteId].section,
        node.section,
        `Parent of ${node.id} must stay within section ${node.section}`
      );
      cursor = node.parentRouteId;
    }
    assert.ok(reachedRoot, `Route ${def.id} parent chain did not terminate at a section root`);
  }
}

// 2. Customer A -> Customer B -> Customer C -> Back returns to Customers list (never B or A)
{
  const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
  nav.switchSection('customers');
  assert.equal(shouldShowBottomNav(nav.getSnapshot()), true);

  nav.pushRoute('customers:detail', { entityId: 'cust_a' });
  assert.equal(shouldShowBottomNav(nav.getSnapshot()), false);
  nav.pushRoute('customers:detail', { entityId: 'cust_b' });
  nav.pushRoute('customers:detail', { entityId: 'cust_c' });

  assert.deepEqual(
    nav.getSectionStack('customers'),
    [
      { routeId: 'customers:root' },
      { routeId: 'customers:detail', entityId: 'cust_c' },
    ],
    'Moving between same-level customer details must replace the current entry'
  );

  // Edit Customer C -> Back -> Back
  nav.pushRoute('customers:edit', { entityId: 'cust_c' });
  assert.equal(shouldShowBottomNav(nav.getSnapshot()), false);
  assert.equal(getRouteParent('customers:edit'), 'customers:detail');

  nav.resolveBack();
  assert.equal(nav.getSnapshot().currentEntry.routeId, 'customers:detail');
  assert.equal(nav.getSnapshot().currentEntry.entityId, 'cust_c');
  assert.equal(shouldShowBottomNav(nav.getSnapshot()), false);

  nav.resolveBack();
  assert.equal(nav.getSnapshot().currentEntry.routeId, 'customers:root');
  assert.equal(shouldShowBottomNav(nav.getSnapshot()), true);
}

// 3. Delivery A -> Delivery B -> Back returns to Deliveries root
{
  const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
  nav.switchSection('deliveries');
  nav.pushRoute('deliveries:detail', { entityId: 'del_1' });
  nav.pushRoute('deliveries:detail', { entityId: 'del_2' });
  assert.equal(nav.getSectionStack('deliveries').length, 2);
  assert.equal(shouldShowBottomNav(nav.getSnapshot()), false);

  nav.resolveBack();
  assert.equal(nav.getSnapshot().currentEntry.routeId, 'deliveries:root');
  assert.equal(shouldShowBottomNav(nav.getSnapshot()), true);
}

// 4. Sibling replacement in Sales & Settings ensures Back goes straight to parent
{
  const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
  nav.switchSection('sales');
  nav.pushRoute('sales:products', { replaceSameLevel: true });
  nav.pushRoute('sales:inventory', { replaceSameLevel: true });
  nav.pushRoute('sales:reports', { replaceSameLevel: true });
  assert.deepEqual(
    nav.getSectionStack('sales').map((e) => e.routeId),
    ['sales:root', 'sales:reports']
  );
  assert.equal(shouldShowBottomNav(nav.getSnapshot()), false);
  nav.resolveBack();
  assert.equal(nav.getSnapshot().currentEntry.routeId, 'sales:root');
  assert.equal(shouldShowBottomNav(nav.getSnapshot()), true);

  // Settings sibling categories
  nav.switchSection('account');
  nav.pushRoute('account:settings');
  assert.equal(shouldShowBottomNav(nav.getSnapshot()), false);
  nav.pushRoute('account:settings:general', { replaceSameLevel: true });
  nav.pushRoute('account:settings:maps', { replaceSameLevel: true });
  nav.pushRoute('account:settings:uploads', { replaceSameLevel: true });
  assert.deepEqual(
    nav.getSectionStack('account').map((e) => e.routeId),
    ['account:root', 'account:settings', 'account:settings:uploads']
  );
  nav.resolveBack();
  assert.equal(nav.getSnapshot().currentEntry.routeId, 'account:settings');
  nav.resolveBack();
  assert.equal(nav.getSnapshot().currentEntry.routeId, 'account:root');
  assert.equal(shouldShowBottomNav(nav.getSnapshot()), true);
  nav.resolveBack();
  assert.equal(nav.getActiveSection(), 'home');
  assert.equal(shouldShowBottomNav(nav.getSnapshot()), true);
  assert.equal(nav.resolveBack().outcome, 'exit_app');
}

// 5. Same-level sale details replace in place
{
  const nav = new HierarchicalNavigationManager({ storage: createMemoryStorage() });
  nav.switchSection('sales');
  nav.pushRoute('sales:sales', { replaceSameLevel: true });
  nav.pushRoute('sales:sale_detail', { entityId: 'sale_1' });
  nav.pushRoute('sales:sale_detail', { entityId: 'sale_2' });
  assert.deepEqual(
    nav.getSectionStack('sales'),
    [
      { routeId: 'sales:root' },
      { routeId: 'sales:sales' },
      { routeId: 'sales:sale_detail', entityId: 'sale_2' },
    ]
  );
  nav.resolveBack();
  assert.equal(nav.getSnapshot().currentEntry.routeId, 'sales:sales');
}

// 6. App.tsx derives bottom navigation strictly from shouldShowBottomNav(navSnapshot)
{
  const app = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  assert.match(app, /shouldShowBottomNav\(navSnapshot\)/);
  assert.match(app, /const showBottomNav = isAtSectionRoot && !mobileKeyboardOpen;/);
  assert.match(app, /showBottomNav &&\s*createPortal\(/);
  assert.match(app, /showBottomNav \? 'pb-\[calc\(84px\+env\(safe-area-inset-bottom,0px\)\)\]' : 'pb-4'/);
  const deliveries = fs.readFileSync(path.resolve('src/modules/business/DeliveriesAndRouteView.tsx'), 'utf8');
  assert.match(deliveries, /backLabel="Back to Deliveries"/);
  const sales = fs.readFileSync(path.resolve('src/modules/business/SalesOrdersView.tsx'), 'utf8');
  assert.match(sales, /replaceSameLevel: true/);
  assert.match(sales, /backLabel="Back to Sales"/);
  const settings = fs.readFileSync(path.resolve('src/modules/settings/SettingsView.tsx'), 'utf8');
  assert.match(settings, /replaceSameLevel: true/);
  const account = fs.readFileSync(path.resolve('src/modules/business/AccountControlCentre.tsx'), 'utf8');
  assert.match(account, /replaceSameLevel: true/);
}

console.log('✓ All hierarchical navigation, same-level replacement, and bottom nav visibility checks passed.');
