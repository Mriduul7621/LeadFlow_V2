import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

/**
 * INSTANT-LOAD (Mahadi 2026-12-09, optimistic shell approved
 * 2026-12-09 09:15) — cache identity rules, gate decision, and
 * bundle-diet source guards.
 *
 * Hard rules under test:
 * - the persistent cache is identity-keyed: user B can never read
 *   user A's entries on the same device;
 * - sign-out sweeps every identity's entries;
 * - unscoped (no user id) reads/writes are no-ops;
 * - entries older than the max age never paint;
 * - the optimistic shell paints only with a persisted snapshot,
 *   and never overrides a settled auth decision;
 * - IntroFlow/AppPushCards stay lazy, framer-motion stays out of
 *   the shell/login initial path, and index.html carries the
 *   inline splash (no blank #root).
 */

function createStorageShim() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key: string, value: string) => void map.set(key, String(value)),
    removeItem: (key: string) => void map.delete(key),
    clear: () => map.clear(),
    key: (index: number) => [...map.keys()][index] ?? null,
    get length() {
      return map.size;
    },
    keys: () => [...map.keys()],
  };
}

const storage = createStorageShim();
(globalThis as any).localStorage = storage;

const {
  PERSISTENT_CACHE_PREFIX,
  PERSISTENT_CACHE_MAX_AGE_MS,
  persistentCacheKey,
  readPersistentCache,
  writePersistentCache,
  invalidatePersistentCache,
  clearAllPersistentCache,
} = await import('../../src/modules/shared/api/persistentCache');

const { resolveProtectedAccess, hasPersistedSessionSnapshot } = await import(
  '../../src/modules/auth/components/ProtectedRoute'
);

function readSource(rel: string): string {
  return fs.readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
}

describe('instant-load persistent cache — identity rules', () => {
  beforeEach(() => storage.clear());

  it('keys embed the user id under the versioned prefix', () => {
    assert.equal(
      persistentCacheKey('user-1', 'home-metrics'),
      `${PERSISTENT_CACHE_PREFIX}user-1:home-metrics`,
    );
    assert.equal(persistentCacheKey(null, 'home-metrics'), null);
    assert.equal(persistentCacheKey(undefined, 'home-metrics'), null);
    assert.equal(persistentCacheKey('', 'home-metrics'), null);
  });

  it('a different user on the same device can never read another user\'s entry', () => {
    assert.equal(writePersistentCache('user-a', 'queue:overdue:team', { total: 7 }), true);
    assert.deepEqual(readPersistentCache('user-a', 'queue:overdue:team')?.data, { total: 7 });
    assert.equal(readPersistentCache('user-b', 'queue:overdue:team'), null);
  });

  it('unscoped writes store nothing', () => {
    assert.equal(writePersistentCache(null, 'home-metrics', { x: 1 }), false);
    assert.equal(writePersistentCache('', 'home-metrics', { x: 1 }), false);
    assert.equal(storage.length, 0);
  });

  it('sign-out sweep removes every identity, keeps unrelated keys', () => {
    writePersistentCache('user-a', 'home-metrics', { x: 1 });
    writePersistentCache('user-b', 'home-metrics', { x: 2 });
    storage.setItem('leadflow-language', '{"state":{"language":"en"}}');
    clearAllPersistentCache();
    assert.deepEqual(storage.keys(), ['leadflow-language']);
    assert.equal(readPersistentCache('user-a', 'home-metrics'), null);
    assert.equal(readPersistentCache('user-b', 'home-metrics'), null);
  });

  it('entries older than the max age never paint and are dropped', () => {
    const now = 1_800_000_000_000;
    writePersistentCache('user-a', 'home-queue', { items: [] }, now);
    assert.ok(readPersistentCache('user-a', 'home-queue', now + PERSISTENT_CACHE_MAX_AGE_MS - 1));
    assert.equal(readPersistentCache('user-a', 'home-queue', now + PERSISTENT_CACHE_MAX_AGE_MS + 1), null);
    assert.equal(storage.length, 0, 'stale entry removed, not left to paint later');
  });

  it('malformed entries are dropped, not painted', () => {
    storage.setItem(`${PERSISTENT_CACHE_PREFIX}user-a:home-metrics`, 'not-json');
    assert.equal(readPersistentCache('user-a', 'home-metrics'), null);
    storage.setItem(
      `${PERSISTENT_CACHE_PREFIX}user-a:home-metrics`,
      JSON.stringify({ nope: true }),
    );
    assert.equal(readPersistentCache('user-a', 'home-metrics'), null);
  });

  it('oversized payloads are refused silently (quota guard)', () => {
    const huge = 'x'.repeat(1_600_000);
    assert.equal(writePersistentCache('user-a', 'home-metrics', huge), false);
    assert.equal(storage.length, 0);
  });

  it('invalidate drops only the named entry', () => {
    writePersistentCache('user-a', 'home-metrics', { x: 1 });
    writePersistentCache('user-a', 'home-queue', { x: 2 });
    invalidatePersistentCache('user-a', 'home-metrics');
    assert.equal(readPersistentCache('user-a', 'home-metrics'), null);
    assert.deepEqual(readPersistentCache('user-a', 'home-queue')?.data, { x: 2 });
  });
});

describe('instant-load optimistic shell — gate decision', () => {
  beforeEach(() => storage.clear());

  it('paints optimistically only while validating WITH a persisted snapshot', () => {
    assert.equal(
      resolveProtectedAccess({ isInitialized: false, isAuthenticated: true, hasPersistedSession: true }),
      'optimistic',
    );
    assert.equal(
      resolveProtectedAccess({ isInitialized: false, isAuthenticated: false, hasPersistedSession: true }),
      'optimistic',
    );
    assert.equal(
      resolveProtectedAccess({ isInitialized: false, isAuthenticated: true, hasPersistedSession: false }),
      'initializing',
    );
    assert.equal(
      resolveProtectedAccess({ isInitialized: false, isAuthenticated: false }),
      'initializing',
    );
  });

  it('a settled decision always wins over the snapshot', () => {
    assert.equal(
      resolveProtectedAccess({ isInitialized: true, isAuthenticated: true, hasPersistedSession: true }),
      'granted',
    );
    assert.equal(
      resolveProtectedAccess({ isInitialized: true, isAuthenticated: false, hasPersistedSession: true }),
      'unauthenticated',
    );
  });

  it('snapshot detection requires user id + token + authenticated flag', () => {
    assert.equal(hasPersistedSessionSnapshot(), false);
    storage.setItem(
      'leadflow-auth',
      JSON.stringify({ state: { user: { id: 'u1' }, token: 't', isAuthenticated: true } }),
    );
    assert.equal(hasPersistedSessionSnapshot(), true);
    storage.setItem(
      'leadflow-auth',
      JSON.stringify({ state: { user: { id: 'u1' }, token: null, isAuthenticated: true } }),
    );
    assert.equal(hasPersistedSessionSnapshot(), false);
    storage.setItem('leadflow-auth', 'broken');
    assert.equal(hasPersistedSessionSnapshot(), false);
  });
});

describe('instant-load bundle diet + wiring guards', () => {
  it('IntroFlow and AppPushCards are lazy (intro photos out of the entry chunk)', () => {
    const app = readSource('src/App.tsx');
    assert.match(app, /const IntroFlow = lazy\(\(\) => import\('\.\/design\/IntroFlow'\)\)/);
    assert.match(app, /const AppPushCards = lazy\(\(\) => import\('\.\/design\/AppPushCards'\)\)/);
    assert.doesNotMatch(app, /^import IntroFlow/m);
    assert.doesNotMatch(app, /^import AppPushCards/m);
  });

  it('index.html carries the inline branded splash (no blank #root)', () => {
    const html = readSource('index.html');
    assert.match(html, /LeadFlow/);
    assert.match(html, /CAPTURE/);
    assert.match(html, /id="root"/);
  });

  it('framer-motion stays out of the shell and login initial path', () => {
    assert.doesNotMatch(readSource('src/layouts/AppLayout.tsx'), /framer-motion/);
    assert.doesNotMatch(readSource('src/modules/auth/pages/Login.tsx'), /framer-motion/);
  });

  it('the translations dictionary stays out of the entry-graph error boundary', () => {
    const boundary = readSource('src/modules/shared/components/ChunkErrorBoundary.tsx');
    assert.doesNotMatch(boundary, /utils\/translations/);
    assert.match(boundary, /New version available/);
    assert.match(boundary, /নতুন ভার্সন এসেছে/);
  });

  it('logout sweeps the persistent cache (single sign-out funnel)', () => {
    const store = readSource('src/modules/auth/store/authStore.ts');
    assert.match(store, /clearAllPersistentCache\(\)/);
  });

  it('prefetch waits behind the startup gate and respects save-data', () => {
    const prefetch = readSource('src/modules/shared/api/prefetch.ts');
    assert.match(prefetch, /waitForCriticalStartup\(\)/);
    assert.match(prefetch, /saveData/);
    assert.match(prefetch, /requestIdleCallback/);
  });

  it('cache-first surfaces show the freshness honesty line', () => {
    for (const rel of [
      'src/modules/workspace/pages/AgentHome.tsx',
      'src/modules/workspace/pages/TeamOverviewHome.tsx',
      'src/modules/leads/pages/LeadList.tsx',
      'src/modules/leads/pages/FollowUpStrategy.tsx',
      'src/modules/leads/pages/Lead360.tsx',
      'src/modules/workbench/pages/DailyWorkbench.tsx',
    ]) {
      assert.match(readSource(rel), /CacheFreshness/, `${rel} must show Updated HH:MM`);
    }
  });
});
