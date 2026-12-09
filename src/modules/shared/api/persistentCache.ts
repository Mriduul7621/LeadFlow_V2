/**
 * persistentCache.ts — identity-keyed stale-while-revalidate cache
 * (Instant-load, Mahadi 2026-12-09).
 * ------------------------------------------------------------------
 * The session cache (sessionCache.ts) dies on every reload, so a cold
 * open always waited for the network before painting business data —
 * even though the same data was on the device minutes earlier. This
 * cache persists the last server-confirmed payload per resource in
 * localStorage so pages can paint instantly from it and revalidate
 * in the background (stale-while-revalidate). It is a READ cache
 * only: entries are written exclusively after a successful API
 * response, mutations still go to the API first, and the server
 * remains authoritative for every figure and every authorization
 * decision.
 *
 * Identity rules (hard):
 * - Every key embeds the authenticated user's id:
 *   `lf-cache:v1:<userId>:<resource>`. A different user on the same
 *   phone reads a different key space and can never see this data.
 * - No user id → no read, no write (business data is never stored
 *   unscoped).
 * - Sign-out sweeps EVERY `lf-cache:v1:` key (authStore.logout),
 *   so nothing survives into the next session even if a key was
 *   written under an identity the logout path no longer resolves.
 *
 * Honesty rules:
 * - Entries carry `fetchedAt`; surfaces that paint from cache show
 *   "Updated HH:MM" (CacheFreshness) until fresh data lands.
 * - A failed revalidation keeps the cached entry — the UI never
 *   blanks because a refresh failed.
 * - Entries older than MAX_AGE_MS are treated as absent: week-old
 *   figures must not paint as if current. The background fetch then
 *   behaves like a first load.
 *
 * Quota safety: writes are size-guarded and every storage error is
 * swallowed — the cache is an optimization, never a failure source.
 */

export const PERSISTENT_CACHE_PREFIX = 'lf-cache:v1:';

/** Entries older than this never paint (7 days). */
export const PERSISTENT_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Serialized entries larger than this are not stored (quota guard). */
export const PERSISTENT_CACHE_MAX_BYTES = 1_500_000;

export interface PersistentCacheEntry<T> {
  data: T;
  /** Epoch ms when the server confirmed this payload. */
  fetchedAt: number;
}

function sanitizeId(value: string): string {
  return String(value).replace(/[^A-Za-z0-9_-]/g, '');
}

function sanitizeResource(resource: string): string {
  return String(resource).replace(/[^A-Za-z0-9_:.\/-]/g, '');
}

/** The storage key for one user's resource, or null without identity. */
export function persistentCacheKey(
  userId: string | null | undefined,
  resource: string,
): string | null {
  if (!userId) return null;
  const uid = sanitizeId(String(userId));
  const res = sanitizeResource(resource);
  if (!uid || !res) return null;
  return `${PERSISTENT_CACHE_PREFIX}${uid}:${res}`;
}

/**
 * Read one entry. Returns null when absent, unscoped, malformed, or
 * older than the max age (stale entries are dropped, not painted).
 */
export function readPersistentCache<T>(
  userId: string | null | undefined,
  resource: string,
  now: number = Date.now(),
): PersistentCacheEntry<T> | null {
  const key = persistentCacheKey(userId, resource);
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistentCacheEntry<T>;
    if (!parsed || typeof parsed.fetchedAt !== 'number' || !('data' in parsed)) {
      localStorage.removeItem(key);
      return null;
    }
    if (now - parsed.fetchedAt > PERSISTENT_CACHE_MAX_AGE_MS) {
      localStorage.removeItem(key);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Store a server-confirmed payload. Returns false (silently) when
 * unscoped, oversized, or storage refuses — callers never branch on
 * cache success for correctness.
 */
export function writePersistentCache<T>(
  userId: string | null | undefined,
  resource: string,
  data: T,
  now: number = Date.now(),
): boolean {
  const key = persistentCacheKey(userId, resource);
  if (!key) return false;
  try {
    const serialized = JSON.stringify({ data, fetchedAt: now });
    if (serialized.length > PERSISTENT_CACHE_MAX_BYTES) return false;
    localStorage.setItem(key, serialized);
    return true;
  } catch {
    return false;
  }
}

/** Drop one entry (mutation invalidation). */
export function invalidatePersistentCache(
  userId: string | null | undefined,
  resource: string,
): void {
  const key = persistentCacheKey(userId, resource);
  if (!key) return;
  try {
    localStorage.removeItem(key);
  } catch {
    // storage unavailable; nothing to drop
  }
}

/**
 * Sweep EVERY persistent-cache entry, all identities. Called on
 * sign-out: nothing user-scoped may survive into the next session.
 */
export function clearAllPersistentCache(): void {
  try {
    const doomed: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith(PERSISTENT_CACHE_PREFIX)) doomed.push(key);
    }
    for (const key of doomed) localStorage.removeItem(key);
  } catch {
    // storage unavailable; nothing to sweep
  }
}
