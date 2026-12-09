import { useCallback, useEffect, useRef, useState } from 'react';
import {
  readPersistentCache,
  writePersistentCache,
  type PersistentCacheEntry,
} from '../api/persistentCache';

/**
 * useCachedData — stale-while-revalidate for one identity-keyed
 * resource (Instant-load, Mahadi 2026-12-09).
 *
 * - First render paints synchronously from the persistent cache
 *   when an entry exists (`loading` is false; `refreshing` is true
 *   while the background revalidation runs).
 * - With no entry it behaves like the old network-first load
 *   (`loading` true until the first response).
 * - A failed revalidation NEVER blanks cached data: `data` stays,
 *   `error` is set only when there is nothing cached to show.
 * - Every successful fetch writes through to the cache with a
 *   fresh `updatedAt`, so the next open paints the newest figures.
 *
 * The fetcher identity may change per render; the latest one is
 * always used. `enabled=false` (or no userId) parks the hook: no
 * fetch, no cache read — business data is never read unscoped.
 */

export interface CachedDataState<T> {
  data: T | null;
  /** True only while there is nothing to show yet (no cache, first fetch). */
  loading: boolean;
  /** True while a background revalidation is in flight over cached data. */
  refreshing: boolean;
  /** Epoch ms the shown data was server-confirmed, or null. */
  updatedAt: number | null;
  /** Set only when a fetch failed AND no cached data exists to show. */
  error: boolean;
  refresh: () => void;
  setData: (data: T) => void;
}

export interface UseCachedDataOptions<T> {
  userId: string | null | undefined;
  resource: string;
  fetcher: () => Promise<T>;
  enabled?: boolean;
  /** Awaited before each fetch (e.g. the startup-priority gate). */
  waitFor?: () => Promise<void>;
}

export function useCachedData<T>(options: UseCachedDataOptions<T>): CachedDataState<T> {
  const { userId, resource, enabled = true, waitFor } = options;
  const fetcherRef = useRef(options.fetcher);
  fetcherRef.current = options.fetcher;
  const waitForRef = useRef(waitFor);
  waitForRef.current = waitFor;

  const seedRef = useRef<PersistentCacheEntry<T> | null | undefined>(undefined);
  if (seedRef.current === undefined) {
    seedRef.current = enabled ? readPersistentCache<T>(userId, resource) : null;
  }
  const seed = seedRef.current;
  const [data, setDataState] = useState<T | null>(() => seed?.data ?? null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(() => seed?.fetchedAt ?? null);
  const [loading, setLoading] = useState<boolean>(() => enabled && !seed);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const dataRef = useRef(data);
  dataRef.current = data;

  const refresh = useCallback(() => setReloadTick(tick => tick + 1), []);

  const setData = useCallback(
    (next: T) => {
      setDataState(next);
      setUpdatedAt(Date.now());
      setError(false);
      writePersistentCache(userId, resource, next);
    },
    [userId, resource],
  );

  useEffect(() => {
    if (!enabled || !userId) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    const hasCached = dataRef.current !== null;
    if (hasCached) setRefreshing(true);
    else setLoading(true);
    void (async () => {
      try {
        if (waitForRef.current) await waitForRef.current();
        if (cancelled) return;
        const fresh = await fetcherRef.current();
        if (cancelled) return;
        setDataState(fresh);
        setUpdatedAt(Date.now());
        setError(false);
        writePersistentCache(userId, resource, fresh);
      } catch {
        if (cancelled) return;
        // Failed refresh keeps cached data on screen; the error
        // state exists only when there is nothing to show.
        if (dataRef.current === null) setError(true);
      } finally {
        if (!cancelled) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // resource/userId changes re-seed via the initial-state path on
    // remount; within one mount the resource is stable by contract.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, userId, resource, reloadTick]);

  return { data, loading, refreshing, updatedAt, error, refresh, setData };
}
