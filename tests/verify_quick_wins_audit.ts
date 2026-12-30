import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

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

interface MockResponse {
  ok: boolean;
  status: number;
  headers: { get: (k: string) => string | null };
  body: string;
  clone: () => MockResponse;
}

function makeResponse(body: string, status = 200, contentType = 'text/plain'): MockResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (k: string) => (k.toLowerCase() === 'content-type' ? contentType : null),
    },
    body,
    clone() {
      return makeResponse(body, status, contentType);
    },
  };
}

function createSwHarness(options: {
  source: string;
  hasActiveController?: boolean;
  fetchImpl: (input: string | { url: string; cache?: string }) => Promise<MockResponse>;
}) {
  const store = new Map<string, Map<string, MockResponse>>();
  const listeners = new Map<string, (event: any) => void>();
  const matchOptionsSeen: Array<{ key: string; opts: any }> = [];
  let skipWaitingCalls = 0;
  let claimsCalls = 0;

  const normalizeKey = (req: string | { url: string }) => {
    const raw = typeof req === 'string' ? req : req.url;
    return raw.startsWith('http') ? new URL(raw).pathname : raw;
  };

  const makeCacheApi = (name: string) => {
    let bucket = store.get(name);
    if (!bucket) {
      bucket = new Map();
      store.set(name, bucket);
    }
    return {
      async add(req: string | { url: string; cache?: string }) {
        const res = await options.fetchImpl(req);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        bucket!.set(normalizeKey(req), res);
      },
      async addAll(reqs: Array<string | { url: string }>) {
        for (const r of reqs) {
          const res = await options.fetchImpl(r);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          bucket!.set(normalizeKey(r), res);
        }
      },
      async put(req: string | { url: string }, res: MockResponse) {
        bucket!.set(normalizeKey(req), res);
      },
      async match(req: string | { url: string }, opts?: any) {
        const key = normalizeKey(req);
        matchOptionsSeen.push({ key, opts });
        return bucket!.get(key);
      },
    };
  };

  const caches = {
    async open(name: string) {
      return makeCacheApi(name);
    },
    async keys() {
      return Array.from(store.keys());
    },
    async delete(name: string) {
      return store.delete(name);
    },
    async match(req: string | { url: string }, opts?: any) {
      const key = normalizeKey(req);
      matchOptionsSeen.push({ key, opts });
      for (const bucket of store.values()) {
        if (bucket.has(key)) return bucket.get(key);
      }
      return undefined;
    },
  };

  const selfObj: any = {
    location: { origin: 'https://deliverpin.test' },
    registration: { active: options.hasActiveController ? {} : null },
    addEventListener(type: string, cb: (event: any) => void) {
      listeners.set(type, cb);
    },
    skipWaiting() {
      skipWaitingCalls++;
    },
    clients: {
      async claim() {
        claimsCalls++;
      },
    },
  };

  const context = vm.createContext({
    self: selfObj,
    caches,
    fetch: options.fetchImpl,
    URL,
    Request: class MockRequest {
      url: string;
      cache?: string;
      constructor(url: string, init?: { cache?: string }) {
        this.url = url;
        this.cache = init?.cache;
      }
    },
    Response: Object.assign(
      class MockResponseCtor {
        body: string;
        status: number;
        ok: boolean;
        headers: { get: (k: string) => string | null };
        constructor(body: string, init?: { status?: number }) {
          this.body = body;
          this.status = init?.status ?? 200;
          this.ok = this.status >= 200 && this.status < 300;
          this.headers = { get: () => null };
        }
      },
      { error: () => makeResponse('', 0, 'text/plain') }
    ),
  });

  vm.runInContext(options.source, context);

  return {
    store,
    matchOptionsSeen,
    getSkipWaitingCalls: () => skipWaitingCalls,
    getClaimsCalls: () => claimsCalls,
    async dispatchInstall() {
      const waited: Promise<unknown>[] = [];
      listeners.get('install')?.({ waitUntil: (p: Promise<unknown>) => waited.push(p) });
      await Promise.all(waited);
    },
    async dispatchActivate() {
      const waited: Promise<unknown>[] = [];
      listeners.get('activate')?.({ waitUntil: (p: Promise<unknown>) => waited.push(p) });
      await Promise.all(waited);
    },
    dispatchMessage(data: unknown) {
      listeners.get('message')?.({ data });
    },
    async dispatchFetch(request: { url: string; method?: string; mode?: string }): Promise<MockResponse | undefined> {
      let responded: Promise<MockResponse> | undefined;
      const respondWith = (p: Promise<MockResponse>) => {
        responded = p;
      };
      listeners.get('fetch')?.({
        request: { method: 'GET', mode: 'cors', ...request },
        respondWith,
      });
      const result: MockResponse | undefined = responded ? await (responded as Promise<MockResponse>) : undefined;
      return result;
    },
  };
}

async function main() {
  const swPath = path.resolve('dist/sw.js');
  const distSwSource = fs.readFileSync(swPath, 'utf8');

  await test('BUILD: dist/assets/aistudio is stripped while public/assets/aistudio stays intact', () => {
    assert.equal(fs.existsSync(path.resolve('dist/assets/aistudio')), false);
    assert.equal(fs.existsSync(path.resolve('public/assets/aistudio')), true);
  });

  await test('BUILD: dist/sw.js has real SHA-256 BUILD_VERSION and precaches split JS/CSS chunks', () => {
    assert.doesNotMatch(distSwSource, /\/\*__BUILD_ASSETS__\*\//);
    assert.doesNotMatch(distSwSource, /\/\*__BUILD_VERSION__\*\//);
    const versionMatch = distSwSource.match(/const BUILD_VERSION = "([0-9a-f]{12})";/);
    assert.ok(versionMatch, 'Expected 12-char hex SHA-256 BUILD_VERSION');
    const assetsMatch = distSwSource.match(/const BUILD_ASSETS = (\[[^\]]*\]);/);
    assert.ok(assetsMatch, 'Expected injected BUILD_ASSETS JSON array');
    const assets: string[] = JSON.parse(assetsMatch[1]);
    assert.ok(assets.some((a) => a.startsWith('/assets/index-') && a.endsWith('.js')));
    assert.ok(assets.some((a) => a.startsWith('/assets/index-') && a.endsWith('.css')));
    assert.ok(assets.some((a) => a.startsWith('/assets/AccountControlCentre-') && a.endsWith('.js')));
    assert.ok(assets.length >= 3, `Expected precached chunks in BUILD_ASSETS, got ${assets.length}`);
  });

  await test('SW: fresh install precaches resiliently and calls skipWaiting()', async () => {
    const harness = createSwHarness({
      source: distSwSource,
      hasActiveController: false,
      fetchImpl: async (req) => {
        const u = typeof req === 'string' ? req : req.url;
        // Simulate one missing optional icon
        if (u.includes('apple-touch-icon.png')) return makeResponse('missing', 404, 'text/plain');
        return makeResponse(`body:${u}`, 200, u.endsWith('.js') ? 'application/javascript' : 'text/html');
      },
    });
    await harness.dispatchInstall();
    assert.equal(harness.getSkipWaitingCalls(), 1);
    const shellKey = Array.from(harness.store.keys()).find((k) => k.startsWith('deliverpin-shell-'));
    assert.ok(shellKey, 'Expected versioned shell cache');
    const shell = harness.store.get(shellKey!)!;
    assert.ok(shell.has('/index.html'), 'index.html must be cached even if one icon failed');
    assert.ok(
      Array.from(shell.keys()).some((k) => k.startsWith('/assets/index-') && k.endsWith('.js')),
      'Main JS bundle must be precached even if one icon failed'
    );
  });

  await test('SW: upgrade install waits (no skipWaiting) to protect open tabs lazy chunks, honors SKIP_WAITING', async () => {
    const harness = createSwHarness({
      source: distSwSource,
      hasActiveController: true,
      fetchImpl: async () => makeResponse('ok', 200, 'application/javascript'),
    });
    await harness.dispatchInstall();
    assert.equal(harness.getSkipWaitingCalls(), 0, 'Must not force skipWaiting over an active controller');
    harness.dispatchMessage({ type: 'SKIP_WAITING' });
    assert.equal(harness.getSkipWaitingCalls(), 1, 'Explicit SKIP_WAITING must activate update');
  });

  await test('SW: activate deletes old shell caches and preserves TILE_CACHE', async () => {
    const harness = createSwHarness({
      source: distSwSource,
      hasActiveController: false,
      fetchImpl: async () => makeResponse('ok', 200, 'text/html'),
    });
    harness.store.set('deliverpin-shell-oldhash', new Map());
    harness.store.set('deliverpin-map-tiles-v1', new Map([['/tile/1', makeResponse('tile', 200, 'image/png')]]));
    await harness.dispatchInstall();
    await harness.dispatchActivate();
    assert.equal(harness.store.has('deliverpin-shell-oldhash'), false);
    assert.equal(harness.store.has('deliverpin-map-tiles-v1'), true);
    assert.equal(harness.getClaimsCalls(), 1);
  });

  await test('SW: navigation caches healthy HTML only and ignores 503 error responses', async () => {
    let returnOk = true;
    const harness = createSwHarness({
      source: distSwSource,
      hasActiveController: false,
      fetchImpl: async () =>
        returnOk
          ? makeResponse('<html>good</html>', 200, 'text/html; charset=utf-8')
          : makeResponse('<html>503 gateway</html>', 503, 'text/html'),
    });
    const r1 = await harness.dispatchFetch({ url: 'https://deliverpin.test/', mode: 'navigate' });
    assert.equal(r1?.body, '<html>good</html>');

    returnOk = false;
    const r2 = await harness.dispatchFetch({ url: 'https://deliverpin.test/', mode: 'navigate' });
    assert.equal(r2?.status, 503);

    const shellKey = Array.from(harness.store.keys()).find((k) => k.startsWith('deliverpin-shell-'))!;
    assert.equal(harness.store.get(shellKey)?.get('/index.html')?.body, '<html>good</html>');
  });

  await test('SW: immutable hashed JS chunk is pure cache-first (no background refetch when cached)', async () => {
    let fetchCount = 0;
    const harness = createSwHarness({
      source: distSwSource,
      hasActiveController: false,
      fetchImpl: async () => {
        fetchCount++;
        return makeResponse('console.log(1)', 200, 'application/javascript');
      },
    });
    const url = 'https://deliverpin.test/assets/SalesOrdersView-abc123.js';
    await harness.dispatchFetch({ url });
    assert.equal(fetchCount, 1);
    const hit = await harness.dispatchFetch({ url });
    assert.equal(hit?.body, 'console.log(1)');
    assert.equal(fetchCount, 1, 'Cached hashed asset must NOT trigger redundant background fetch');
    assert.ok(
      harness.matchOptionsSeen.some((m) => m.key === '/assets/SalesOrdersView-abc123.js' && m.opts?.ignoreVary === true)
    );
  });

  await test('SW: Firebase/Firestore/OSRM/non-http requests bypass SW caching', async () => {
    const harness = createSwHarness({
      source: distSwSource,
      hasActiveController: false,
      fetchImpl: async () => makeResponse('ok', 200, 'application/json'),
    });
    assert.equal(await harness.dispatchFetch({ url: 'https://firestore.googleapis.com/v1/projects/x' }), undefined);
    assert.equal(await harness.dispatchFetch({ url: 'https://router.project-osrm.org/route/v1/driving/0,0;1,1' }), undefined);
    assert.equal(await harness.dispatchFetch({ url: 'chrome-extension://abc/script.js' }), undefined);
  });

  await test('LOCALDB: getStorageCounts uses single readonly tx, count() for unfiltered stores, and cursor filtering for soft-deletes', () => {
    const src = fs.readFileSync(path.resolve('src/core/localDb.ts'), 'utf8');
    const block = src.slice(src.indexOf('async getStorageCounts('));
    assert.match(block, /db\.transaction\(/);
    assert.match(block, /'readonly'/);
    assert.match(block, /\.count\(businessId\)/);
    assert.match(block, /\.openCursor\(businessId\)/);
    assert.match(block, /Boolean\(r\.deletedAt\)/);
    assert.match(block, /Boolean\(m\.removedAt\)/);
    assert.doesNotMatch(block, /this\.listCustomers\(/);
    assert.doesNotMatch(block, /this\.listSales\(/);
  });

  await test('OFFLINE SYNC & APP: progress emits reuse counts, App uses lazyWithRetry + SectionChunkErrorBoundary + post-recovery invite effect', () => {
    const syncSrc = fs.readFileSync(path.resolve('src/core/offlineSyncManager.ts'), 'utf8');
    assert.match(syncSrc, /precomputedCounts/);
    assert.match(syncSrc, /reuse = state === 'downloading' && cachedCounts !== undefined/);

    const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
    assert.match(appSrc, /function lazyWithRetry/);
    assert.match(appSrc, /class SectionChunkErrorBoundary/);
    assert.match(appSrc, /import \{ HomePinHereView \}/, 'HomePinHereView should stay eager for fast boot');
    assert.match(appSrc, /import \{ RiderDeliveriesView \}/, 'RiderDeliveriesView should stay eager for riders');
    assert.match(appSrc, /prevRecoveryActiveRef\.current && !isNowActive/);
  });

  console.log(`\nQuick-Wins Audit Suite: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

void main();
