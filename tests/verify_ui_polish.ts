/**
 * Automated verification for Global UI Visibility, Dark Mode, Segmented Controls,
 * Connectivity Indicator, Sticky Header Scrim, Branding Alignment, Sales & Orders
 * Search, Static Text-Selection Guard, and Android WebView Native Settings.
 *
 * Runs in Node via `npx tsx tests/verify_ui_polish.ts`
 * NOTE: Static and logic verification only — does NOT test physical devices,
 * Android emulator, or live rendered browsers.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { resolveConnectivityBadgeMeta } from '../src/components/ConnectionStatusBadge';
import { installMobileZoomGuard, isEditableOrSelectableTarget } from '../src/core/zoomGuard';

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

// 1. Connectivity indicator reflects real live state
check('resolveConnectivityBadgeMeta distinguishes online, pending, syncing, failed, and offline', () => {
  const synced = resolveConnectivityBadgeMeta({
    isOnline: true,
    isSyncing: false,
    pendingCount: 0,
    unresolvedError: null,
  });
  assert.equal(synced.state, 'online_synced');
  assert.equal(synced.label, 'Online');
  assert.equal(synced.className, 'dp-badge-success');

  const pending = resolveConnectivityBadgeMeta({
    isOnline: true,
    isSyncing: false,
    pendingCount: 3,
    unresolvedError: null,
  });
  assert.equal(pending.state, 'sync_pending');
  assert.equal(pending.label, 'Waiting to upload (3)');
  assert.equal(pending.className, 'dp-badge-info');

  const syncing = resolveConnectivityBadgeMeta({
    isOnline: true,
    isSyncing: true,
    pendingCount: 2,
    unresolvedError: null,
  });
  assert.equal(syncing.state, 'sync_pending');
  assert.equal(syncing.label, 'Uploading…');

  const failed = resolveConnectivityBadgeMeta({
    isOnline: true,
    isSyncing: false,
    pendingCount: 1,
    unresolvedError: 'Permission denied',
  });
  assert.equal(failed.state, 'sync_failed');
  assert.equal(failed.label, 'Upload failed');
  assert.equal(failed.className, 'dp-badge-error');

  const offline = resolveConnectivityBadgeMeta({
    isOnline: false,
    isSyncing: false,
    pendingCount: 4,
    unresolvedError: null,
  });
  assert.equal(offline.state, 'offline');
  assert.equal(offline.label, 'Offline (4)');
  assert.equal(offline.className, 'dp-badge-warning');
});

// 2. Non-editable contextmenu & dragstart guard
check('isEditableOrSelectableTarget allows inputs, textareas, selects, contenteditable, and data-allow-select', () => {
  class MockElement {
    constructor(private matchesSelector: string | null) {}
    closest(selector: string) {
      if (!this.matchesSelector) return null;
      return selector.includes(this.matchesSelector) ? this : null;
    }
  }
  (globalThis as Record<string, unknown>).Element = MockElement;

  assert.equal(isEditableOrSelectableTarget(new MockElement('input') as unknown as EventTarget), true);
  assert.equal(isEditableOrSelectableTarget(new MockElement('textarea') as unknown as EventTarget), true);
  assert.equal(isEditableOrSelectableTarget(new MockElement('select') as unknown as EventTarget), true);
  assert.equal(isEditableOrSelectableTarget(new MockElement('[data-allow-select]') as unknown as EventTarget), true);
  assert.equal(isEditableOrSelectableTarget(new MockElement(null) as unknown as EventTarget), false);
});

check('installMobileZoomGuard blocks contextmenu on static chrome only and keeps dragstart guarded', () => {
  const handlers = new Map<string, (e: { target: unknown; cancelable: boolean; preventDefault: () => void }) => void>();
  (globalThis as Record<string, unknown>).window = {
    matchMedia: (q: string) => ({ matches: q === '(pointer: coarse)' }),
  };
  (globalThis as Record<string, unknown>).document = {
    addEventListener: (name: string, fn: (e: { target: unknown; cancelable: boolean; preventDefault: () => void }) => void) => {
      handlers.set(name, fn);
    },
    removeEventListener: () => {},
  };

  class MockElement {
    constructor(private selectorMatch: string | null) {}
    closest(selector: string) {
      if (!this.selectorMatch) return null;
      return selector.includes(this.selectorMatch) ? this : null;
    }
  }
  (globalThis as Record<string, unknown>).Element = MockElement;

  const dispose = installMobileZoomGuard();
  assert.equal(handlers.has('touchstart'), false);
  assert.equal(handlers.has('touchmove'), false);
  assert.equal(handlers.has('contextmenu'), true);
  assert.equal(handlers.has('dragstart'), true);

  let staticBlocked = false;
  handlers.get('contextmenu')!({
    target: new MockElement(null),
    cancelable: true,
    preventDefault: () => {
      staticBlocked = true;
    },
  });
  assert.equal(staticBlocked, true);

  let inputBlocked = false;
  handlers.get('contextmenu')!({
    target: new MockElement('input'),
    cancelable: true,
    preventDefault: () => {
      inputBlocked = true;
    },
  });
  assert.equal(inputBlocked, false);

  let mapBlocked = false;
  handlers.get('contextmenu')!({
    target: new MockElement('.leaflet-container'),
    cancelable: true,
    preventDefault: () => {
      mapBlocked = true;
    },
  });
  assert.equal(mapBlocked, false);

  dispose();
});

// 3. CSS semantic tokens, dark-mode opacity overrides, segmented controls, scrim & text-selection rules
const css = fs.readFileSync(path.resolve('src/index.css'), 'utf8');
check('src/index.css defines semantic tokens for light/dark contrast, pills, badges, sticky scrim, and selection', () => {
  assert.match(css, /--dp-surface-primary:/);
  assert.match(css, /--dp-pill-selected-bg:\s*linear-gradient\(180deg,\s*#2A63C2/);
  assert.match(css, /\.dark\s+\.bg-white\\\/75/);
  assert.match(css, /\.dark\s+\.bg-white\\\/80/);
  assert.match(css, /\.dark\s+\.bg-white\\\/65/);
  assert.match(css, /\.dark\s+\.bg-teal-50\\\/90/);
  assert.match(css, /\.dp-sticky-scrim\s*\{[\s\S]*backdrop-filter:\s*blur\(/);
  assert.match(css, /user-select:\s*none;/);
  assert.match(css, /user-select:\s*text;/);
  assert.match(css, /--dp-pill-selected-fg:\s*#FFFFFF;/);
  assert.match(css, /\.dp-pill-disabled/);
});

// 4. Branding vertical symmetry (no py-* + pt-safe collision)
check('App.tsx and CustomersView.tsx avoid py-* + pt-safe top padding collision', () => {
  const app = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  const customers = fs.readFileSync(path.resolve('src/modules/business/CustomersView.tsx'), 'utf8');
  const brand = fs.readFileSync(path.resolve('src/components/BrandMark.tsx'), 'utf8');
  assert.doesNotMatch(app, /py-2\.5\s+pt-safe/);
  assert.doesNotMatch(customers, /py-3\s+pt-safe/);
  assert.match(brand, /inline-flex items-center[\s\S]*select-none/);
  assert.match(app, /pt-\[max\(0\.625rem,env\(safe-area-inset-top,0px\)\)\]/);
});

// 5. Sticky header scrim applied in PageLayoutShell
check('PageLayoutShell applies dp-sticky-scrim on its sticky header wrapper', () => {
  const shell = fs.readFileSync(path.resolve('src/components/PageLayoutShell.tsx'), 'utf8');
  assert.match(shell, /sticky top-0[\s\S]*dp-sticky-scrim/);
});

// 6. Sales & Orders context-aware offline search bar
check('SalesOrdersView includes context-aware offline search bar with clear button and empty states', () => {
  const salesView = fs.readFileSync(path.resolve('src/modules/business/SalesOrdersView.tsx'), 'utf8');
  assert.match(salesView, /filteredProducts\s*=\s*useMemo/);
  assert.match(salesView, /filteredOrders\s*=\s*useMemo/);
  assert.match(salesView, /filteredSales\s*=\s*useMemo/);
  assert.match(salesView, /p\.barcode/);
  assert.match(salesView, /aria-label="Clear search"/);
  assert.match(salesView, /No matching products found/);
  assert.match(salesView, /No matching deliveries found/);
  assert.match(salesView, /No matching sales found/);
});

// 7. FinancialReportsView & PosView upgraded away from light-only cards
check('FinancialReportsView and PosView use semantic dark-safe cards and ConnectionStatusBadge', () => {
  const reports = fs.readFileSync(path.resolve('src/modules/business/FinancialReportsView.tsx'), 'utf8');
  const pos = fs.readFileSync(path.resolve('src/modules/business/PosView.tsx'), 'utf8');
  assert.match(reports, /dp-metric-card-emphasis/);
  assert.match(reports, /dp-metric-card/);
  assert.doesNotMatch(reports, /bg-white\/90/);
  assert.doesNotMatch(reports, /bg-white\/65/);
  assert.match(pos, /<ConnectionStatusBadge\s*\/>/);
  assert.match(pos, /dp-surface-row/);
  assert.match(pos, /dp-glass-modal-footer/);
});

// 8. Android WebView overscroll & guarded long-click
check('MainActivity.kt disables overscroll glow and suppresses static long-press menus while allowing EDIT_TEXT_TYPE', () => {
  const kt = fs.readFileSync(
    path.resolve('android/app/src/main/java/com/deliverpin/app/MainActivity.kt'),
    'utf8'
  );
  assert.match(kt, /OVER_SCROLL_NEVER/);
  assert.match(kt, /setOnLongClickListener/);
  assert.match(kt, /EDIT_TEXT_TYPE/);
  assert.match(kt, /DeliverPinHostBridge/);
  assert.match(kt, /com\.whatsapp\.w4b/);
  assert.match(kt, /__deliverPinHandleBack/);
});

// 9. Second batch: Account dedicated pages, WhatsApp/POS settings, Customers scrim + collapsing header, Deliveries search, collapsed sidebar brand
check('AccountControlCentre uses dedicated PageLayoutShell pages instead of AccordionRow dropdowns', () => {
  const account = fs.readFileSync(path.resolve('src/modules/business/AccountControlCentre.tsx'), 'utf8');
  assert.doesNotMatch(account, /<AccordionRow/);
  assert.match(account, /title="Business Profile"[\s\S]*onBack=\{\(\) => (?:setActiveSection|openAccountSection)\(null\)\}/);
  assert.match(account, /title="Team and Business"[\s\S]*onBack=\{\(\) => (?:setActiveSection|openAccountSection)\(null\)\}/);
  assert.match(account, /title="About DeliverPin"[\s\S]*onBack=\{\(\) => (?:setActiveSection|openAccountSection)\(null\)\}/);
});

check('SettingsView includes WhatsApp Integration, POS Mode checkout defaults, and Backup and Uploads', () => {
  const settings = fs.readFileSync(path.resolve('src/modules/settings/SettingsView.tsx'), 'utf8');
  assert.match(settings, /title:\s*'WhatsApp Integration'/);
  assert.match(settings, /WhatsAppBusinessConnectionCard/);
  assert.match(settings, /preferredWhatsAppApp/);
  assert.match(settings, /Backup and Uploads/);
  assert.doesNotMatch(settings, /Backup and Synchronization/);
  assert.match(settings, /posPreferencesByBusiness/);
  assert.doesNotMatch(settings, /\(IndexedDB\)/);
});

check('CustomersView applies dp-sticky-scrim on directory header and scroll-linked collapsing profile header', () => {
  const customers = fs.readFileSync(path.resolve('src/modules/business/CustomersView.tsx'), 'utf8');
  assert.match(customers, /sticky top-0 z-20 px-3 pt-2\.5 pb-2 sm:px-6 lg:px-7 dp-sticky-scrim/);
  assert.match(customers, /requestAnimationFrame\(applyProgress\)/);
  assert.match(customers, /prefers-reduced-motion:\s*reduce/);
});

check('DeliveriesAndRouteView includes offline search bar with clear button and empty state', () => {
  const deliveries = fs.readFileSync(path.resolve('src/modules/business/DeliveriesAndRouteView.tsx'), 'utf8');
  assert.match(deliveries, /aria-label="Search deliveries"/);
  assert.match(deliveries, /aria-label="Clear delivery search"/);
  assert.match(deliveries, /d\.deliveryNumber/);
  assert.match(deliveries, /snap\?\.neighbourhood/);
});

check('App.tsx keeps DeliverPin branding visible when sidebar is collapsed and registers Android back handler', () => {
  const app = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  assert.match(app, /sidebarCollapsed &&[\s\S]*<DeliverPinIcon size=\{24\}[\s\S]*<DeliverPinWordmark/);
  assert.match(app, /__deliverPinHandleBack/);
  assert.match(app, /appNavigationManager\.resolveBack\(/);
});

check('HomePinHereView uses sticky hero card with dp-sticky-scrim', () => {
  const home = fs.readFileSync(path.resolve('src/modules/business/HomePinHereView.tsx'), 'utf8');
  assert.match(home, /sticky top-0 z-20[\s\S]*dp-sticky-scrim/);
});

console.log(`\n${passed} passed, 0 failed`);
