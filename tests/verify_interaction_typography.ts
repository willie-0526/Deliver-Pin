/**
 * Automated verification for Global Native-App Interaction & Adaptive Typography.
 * Runs in Node via `npx tsx tests/verify_interaction_typography.ts`
 *
 * NOTE: Verifies logic, persistence, fallback handling, CSS token invariants,
 * Leaflet exclusions, and Android WebView configuration statically. Does NOT
 * simulate a physical Android device, iOS Safari, or live rendered viewport.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  TEXT_SIZE_OPTIONS,
  TEXT_SIZE_STORAGE_KEY,
  applyTextSize,
  getStoredTextSize,
  getTextSizeScale,
  normalizeTextSize,
} from '../src/core/theme';
import { installMobileZoomGuard, isZoomAllowedTarget } from '../src/core/zoomGuard';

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

// Lightweight mock globals for Node tests
const store = new Map<string, string>();
const cssProps = new Map<string, string>();
const attrs = new Map<string, string>();

const mockLocalStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => {
    store.set(k, String(v));
  },
  removeItem: (k: string) => {
    store.delete(k);
  },
  clear: () => store.clear(),
};

const mockDocumentElement = {
  style: {
    setProperty: (k: string, v: string) => {
      cssProps.set(k, v);
    },
    getPropertyValue: (k: string) => cssProps.get(k) ?? '',
  },
  setAttribute: (k: string, v: string) => {
    attrs.set(k, v);
  },
  getAttribute: (k: string) => attrs.get(k) ?? null,
  classList: {
    toggle: () => false,
  },
};

(globalThis as Record<string, unknown>).localStorage = mockLocalStorage;
(globalThis as Record<string, unknown>).document = {
  documentElement: mockDocumentElement,
};

// 1. Preset definitions
check('TEXT_SIZE_OPTIONS defines exact 4 presets (90%, 100%, 115%, 130%)', () => {
  assert.equal(TEXT_SIZE_OPTIONS.length, 4);
  assert.deepEqual(
    TEXT_SIZE_OPTIONS.map((o) => ({ id: o.id, pct: o.percentage, scale: o.scale })),
    [
      { id: 'small', pct: '90%', scale: 0.9 },
      { id: 'default', pct: '100%', scale: 1 },
      { id: 'large', pct: '115%', scale: 1.15 },
      { id: 'xlarge', pct: '130%', scale: 1.3 },
    ]
  );
});

// 2. Normalization & invalid fallback
check('normalizeTextSize falls back to default for invalid or missing values', () => {
  assert.equal(normalizeTextSize('small'), 'small');
  assert.equal(normalizeTextSize('default'), 'default');
  assert.equal(normalizeTextSize('large'), 'large');
  assert.equal(normalizeTextSize('xlarge'), 'xlarge');
  assert.equal(normalizeTextSize('huge'), 'default');
  assert.equal(normalizeTextSize(''), 'default');
  assert.equal(normalizeTextSize(null), 'default');
  assert.equal(normalizeTextSize(undefined), 'default');
  assert.equal(normalizeTextSize(123), 'default');
});

// 3. Scale lookup
check('getTextSizeScale returns exact multiplier for every preset', () => {
  assert.equal(getTextSizeScale('small'), 0.9);
  assert.equal(getTextSizeScale('default'), 1);
  assert.equal(getTextSizeScale('large'), 1.15);
  assert.equal(getTextSizeScale('xlarge'), 1.3);
});

// 4. Live apply + persistence + reload simulation
check('applyTextSize sets CSS variable, data-text-size attribute, and persists to localStorage', () => {
  store.clear();
  assert.equal(getStoredTextSize(), 'default');

  for (const opt of TEXT_SIZE_OPTIONS) {
    const applied = applyTextSize(opt.id);
    assert.equal(applied, opt.scale);
    assert.equal(cssProps.get('--dp-text-scale'), String(opt.scale));
    assert.equal(attrs.get('data-text-size'), opt.id);
    assert.equal(store.get(TEXT_SIZE_STORAGE_KEY), opt.id);
    assert.equal(getStoredTextSize(), opt.id);
  }

  // Corrupted storage falls back safely to default
  store.set(TEXT_SIZE_STORAGE_KEY, 'corrupted_value');
  assert.equal(getStoredTextSize(), 'default');
});

// 5. Zoom guard target detection & desktop inactivity
check('isZoomAllowedTarget allows Leaflet maps and [data-allow-zoom] only', () => {
  class MockElement {
    constructor(private allowed: boolean) {}
    closest(selector: string) {
      return selector.includes('.leaflet-container') && this.allowed ? this : null;
    }
  }
  (globalThis as Record<string, unknown>).Element = MockElement;

  assert.equal(isZoomAllowedTarget(new MockElement(true) as unknown as EventTarget), true);
  assert.equal(isZoomAllowedTarget(new MockElement(false) as unknown as EventTarget), false);
  assert.equal(isZoomAllowedTarget(null), false);
});

check('installMobileZoomGuard registers only dragstart on fine-pointer desktop devices', () => {
  const added: string[] = [];
  (globalThis as Record<string, unknown>).window = {
    matchMedia: () => ({ matches: false }),
  };
  (globalThis as Record<string, unknown>).document = {
    documentElement: mockDocumentElement,
    addEventListener: (name: string) => added.push(name),
    removeEventListener: () => {},
  };

  const dispose = installMobileZoomGuard();
  assert.deepEqual(added, ['dragstart']);
  dispose();
});

check('installMobileZoomGuard registers gesture, contextmenu, and dragstart events (never touchstart/touchmove) on coarse-pointer devices', () => {
  const handlers = new Map<string, (e: { target: unknown; cancelable: boolean; preventDefault: () => void }) => void>();
  const removed: string[] = [];
  (globalThis as Record<string, unknown>).window = {
    matchMedia: (q: string) => ({ matches: q === '(pointer: coarse)' }),
  };
  (globalThis as Record<string, unknown>).document = {
    documentElement: mockDocumentElement,
    addEventListener: (name: string, fn: (e: { target: unknown; cancelable: boolean; preventDefault: () => void }) => void) => {
      handlers.set(name, fn);
    },
    removeEventListener: (name: string) => removed.push(name),
  };

  const dispose = installMobileZoomGuard();
  // Must NEVER register touchstart or touchmove
  assert.equal(handlers.has('touchstart'), false);
  assert.equal(handlers.has('touchmove'), false);
  assert.deepEqual([...handlers.keys()].sort(), ['contextmenu', 'dragstart', 'gesturechange', 'gestureend', 'gesturestart']);

  class MockElement {
    constructor(private allowed: boolean) {}
    closest(selector: string) {
      return selector.includes('.leaflet-container') && this.allowed ? this : null;
    }
  }
  (globalThis as Record<string, unknown>).Element = MockElement;

  let nonMapPrevented = false;
  handlers.get('gesturestart')!({
    target: new MockElement(false),
    cancelable: true,
    preventDefault: () => {
      nonMapPrevented = true;
    },
  });
  assert.equal(nonMapPrevented, true);

  let mapPrevented = false;
  handlers.get('gesturestart')!({
    target: new MockElement(true),
    cancelable: true,
    preventDefault: () => {
      mapPrevented = true;
    },
  });
  assert.equal(mapPrevented, false);

  dispose();
  assert.deepEqual(removed.sort(), ['contextmenu', 'dragstart', 'gesturechange', 'gestureend', 'gesturestart']);
});

// 6. CSS, index.html, and Android WebView invariants
const indexCss = fs.readFileSync(path.resolve('src/index.css'), 'utf8');
const indexHtml = fs.readFileSync(path.resolve('index.html'), 'utf8');
const mainActivity = fs.readFileSync(
  path.resolve('android/app/src/main/java/com/deliverpin/app/MainActivity.kt'),
  'utf8'
);

check('src/index.css scales root font-size via calc(100% * var(--dp-text-scale, 1))', () => {
  assert.match(indexCss, /font-size:\s*calc\(100%\s*\*\s*var\(--dp-text-scale,\s*1\)\)/);
  assert.match(indexCss, /--dp-text-scale:\s*1;/);
});

check('src/index.css preserves scrolling, disables unintended mobile pinch/focus zoom, and isolates Leaflet', () => {
  assert.match(indexCss, /@media\s*\(pointer:\s*coarse\)/);
  assert.match(indexCss, /touch-action:\s*pan-x pan-y;/);
  assert.match(indexCss, /touch-action:\s*manipulation;/);
  assert.match(indexCss, /font-size:\s*max\(1rem,\s*16px\);/);
  assert.match(indexCss, /\.leaflet-container\s*\{[\s\S]*touch-action:\s*none\s*!important;/);
});

check('index.html does NOT globally block desktop zoom via user-scalable=no or maximum-scale=1', () => {
  assert.doesNotMatch(indexHtml, /user-scalable\s*=\s*no/i);
  assert.doesNotMatch(indexHtml, /maximum-scale\s*=\s*1(\.0)?\b/i);
});

check('MainActivity.kt disables WebView page-level zoom controls', () => {
  assert.match(mainActivity, /setSupportZoom\(false\)/);
  assert.match(mainActivity, /builtInZoomControls\s*=\s*false/);
  assert.match(mainActivity, /displayZoomControls\s*=\s*false/);
});

check('Zero hardcoded Tailwind pixel font-size classes remain in src/', () => {
  function walk(dir: string): string[] {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
    }
    return out;
  }
  const offenders: string[] = [];
  for (const f of walk(path.resolve('src'))) {
    const text = fs.readFileSync(f, 'utf8');
    if (/text-\[[0-9.]+px\]/.test(text)) {
      offenders.push(path.relative(process.cwd(), f));
    }
  }
  assert.deepEqual(offenders, []);
});

check('SettingsView renders Text Size radio group, live preview, and Reset to Default', () => {
  const settings = fs.readFileSync(path.resolve('src/modules/settings/SettingsView.tsx'), 'utf8');
  assert.match(settings, /TEXT_SIZE_OPTIONS/);
  assert.match(settings, /role="radiogroup"/);
  assert.match(settings, /aria-label="Text Size"/);
  assert.match(settings, /Reset to Default/);
  assert.match(settings, /Live Preview/);
});

console.log(`\n${passed} passed, 0 failed`);
