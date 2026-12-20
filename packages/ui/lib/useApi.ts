"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { api, errorText, isUnauthorized } from "./api";
import { onTokenChange, tokenGeneration } from "./auth";

export interface ApiState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
}

interface QueryKey {
  readonly path: string | null;
  readonly generation: number;
}

interface Reply<T> {
  readonly key: QueryKey;
  readonly revision: number;
  readonly data: T | null;
  readonly error: string | null;
}

const invalidationListeners = new Set<(paths: readonly string[]) => void>();
const initialGeneration = (): number => 0;

/** Refresh mounted consumers of exact paths, including a bare route's query variants. */
export function invalidateApi(...paths: string[]): void {
  for (const key of [...sharedCache.keys()]) {
    if (paths.some((value) => value === key || value === key.split("?", 1)[0])) {
      sharedCache.delete(key);
    }
  }
  for (const listener of invalidationListeners) listener(paths);
}

interface SharedEntry {
  readonly data: unknown;
  readonly at: number;
  readonly generation: number;
}

/**
 * Reads the shell repeats on every route, kept for a short while.
 *
 * `useApi` is right for a page: its own data must be current. The chrome is
 * different — the feature matrix is 25 KB and changes on deploy, and the counts
 * are decoration. Fetching all of it again on every click is the cost this cache
 * removes: a cached entry paints at once, and only a stale one revalidates in
 * the background. `invalidateApi` still clears it, so a write that changes the
 * chrome refreshes it exactly as before.
 */
const sharedCache = new Map<string, SharedEntry>();

export interface SharedApiOptions {
  /** How long a cached answer is used without asking again. */
  readonly ttlMs?: number;
}

export function useSharedApi<T>(path: string, options: SharedApiOptions = {}): ApiState<T> {
  const ttlMs = options.ttlMs ?? 15_000;
  const generation = useSyncExternalStore(onTokenChange, tokenGeneration, initialGeneration);
  const key = useMemo((): QueryKey => ({ path, generation }), [path, generation]);
  const [reply, setReply] = useState<Reply<T> | null>(() => {
    const cached = sharedCache.get(path);
    return cached === undefined || cached.generation !== generation
      ? null
      : { key, revision: 0, data: cached.data as T, error: null };
  });
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((previous) => previous + 1), []);

  useEffect(() => {
    const base = path.split("?", 1)[0];
    const invalidate = (paths: readonly string[]): void => {
      if (paths.some((value) => value === path || value === base)) reload();
    };
    invalidationListeners.add(invalidate);
    return () => { invalidationListeners.delete(invalidate); };
  }, [path, reload]);

  useEffect(() => {
    if (key.path === null) return;
    const entry = sharedCache.get(key.path);
    const cached = entry?.generation === key.generation ? entry : undefined;
    // A fresh entry answers without a request; a stale one stays on screen while
    // the revalidation below replaces it, so navigation never flashes empty.
    if (cached !== undefined && revision === 0 && Date.now() - cached.at < ttlMs) return;
    const controller = new AbortController();
    void api<T>(key.path, { signal: controller.signal }).then(
      (data) => {
        if (controller.signal.aborted) return;
        sharedCache.set(key.path as string, { data, at: Date.now(), generation: key.generation });
        setReply({ key, revision, data, error: null });
      },
      (failure: unknown) => {
        if (controller.signal.aborted) return;
        setReply({
          key,
          revision,
          data: (cached?.data as T | undefined) ?? null,
          error: isUnauthorized(failure) ? null : errorText(failure),
        });
      },
    );
    return () => controller.abort();
  }, [key, revision, ttlMs]);

  const current = reply?.key === key ? reply : null;
  return {
    data: current?.data ?? null,
    error: current?.revision === revision ? current.error : null,
    loading: path !== null && current === null,
    reload,
  };
}

/** Test seam: forget every shared entry. */
export function resetSharedApiCache(): void {
  sharedCache.clear();
}

/** Refetch on path or credential change. Only a same-key refresh keeps the old reply. */
export function useApi<T>(path: string | null): ApiState<T> {
  const generation = useSyncExternalStore(onTokenChange, tokenGeneration, initialGeneration);
  const key = useMemo((): QueryKey => ({ path, generation }), [path, generation]);
  const [reply, setReply] = useState<Reply<T> | null>(null);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((previous) => previous + 1), []);

  useEffect(() => {
    if (path === null) return;
    const base = path.split("?", 1)[0];
    const invalidate = (paths: readonly string[]): void => {
      if (paths.some((value) => value === path || value === base)) reload();
    };
    invalidationListeners.add(invalidate);
    return () => { invalidationListeners.delete(invalidate); };
  }, [path, reload]);

  useEffect(() => {
    if (key.path === null) return;
    const controller = new AbortController();

    void api<T>(key.path, { signal: controller.signal }).then(
      (data) => {
        if (controller.signal.aborted) return;
        setReply({ key, revision, data, error: null });
      },
      (failure: unknown) => {
        if (controller.signal.aborted) return;
        // A 401 prompts sign-in; a 403 remains an explanation on this page.
        setReply({ key, revision, data: null, error: isUnauthorized(failure) ? null : errorText(failure) });
      },
    );

    return () => controller.abort();
  }, [key, revision]);

  // Check the identity during render, not in an effect after old rows have
  // already been painted under the new filter or credential.
  const current = reply?.key === key ? reply : null;
  return {
    data: current?.data ?? null,
    error: current?.revision === revision ? current.error : null,
    loading: path !== null && current?.revision !== revision,
    reload,
  };
}
