"use client";

import { useEffect, useState } from "react";
import { api, errorText } from "./api";
import type {
  DiscoverableApp,
  DiscoverableResponse,
  MediaServerImplementation,
  MediaServerImplementationsResponse,
  ProviderImplementation,
  ProviderImplementationsResponse,
  ProvidersResponse,
} from "./types";

/**
 * Load once, when `enabled` first becomes true, and keep the answer or the
 * reason.
 *
 * Every caller passes a module-level loader, so its identity cannot restart the
 * effect; a failure is a sentence rather than a retry on each render. These are
 * catalogues of what the build can do, not live state, so one read is enough.
 */
function useOnce<T>(
  enabled: boolean,
  load: () => Promise<T>,
): { data: T | null; error: string | null } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled || data !== null || error !== null) return;
    let live = true;
    void load()
      .then((answer) => {
        if (live) setData(answer);
      })
      .catch((failure: unknown) => {
        if (live) setError(errorText(failure));
      });
    return () => {
      live = false;
    };
  }, [enabled, data, error, load]);

  return { data, error };
}

export interface ProviderCatalogue {
  readonly adapters: readonly ProviderImplementation[] | null;
  /** Ids are unique across kinds and archived rows still own theirs. */
  readonly takenIds: readonly string[];
  readonly error: string | null;
}

const loadProviders = async (): Promise<Omit<ProviderCatalogue, "error">> => {
  const [published, rows] = await Promise.all([
    api<ProviderImplementationsResponse>("/api/providers/implementations?kind=download-client"),
    // The check must see every row the registry holds, not just this kind.
    api<ProvidersResponse>("/api/providers?includeArchived=true"),
  ]);
  return {
    adapters: published.implementations,
    takenIds: rows.providers.map((provider) => provider.id),
  };
};

/**
 * The download-client adapters, fetched only when something can use them: a scan
 * has confirmed a client, the picker is open, or a manual pick is one. A wizard
 * that probes the API on mount would be noise.
 */
export function useProviderCatalogue(wanted: boolean): ProviderCatalogue {
  const { data, error } = useOnce(wanted, loadProviders);
  return { adapters: data?.adapters ?? null, takenIds: data?.takenIds ?? [], error };
}

export interface MediaServerCatalogue {
  readonly implementations: readonly MediaServerImplementation[] | null;
  readonly error: string | null;
}

const loadMediaServers = async (): Promise<readonly MediaServerImplementation[]> =>
  (await api<MediaServerImplementationsResponse>("/api/integrations/implementations"))
    .implementations;

/**
 * The media-server descriptors. Same rule as the client adapters: fetch when
 * something can use them, so the picker and a scan hit share one declaration.
 */
export function useMediaServerCatalogue(wanted: boolean): MediaServerCatalogue {
  const { data, error } = useOnce(wanted, loadMediaServers);
  return { implementations: data, error };
}

export interface DiscoverableCatalogue {
  /** `GET /api/setup/discoverable`, empty until it lands. */
  readonly apps: readonly DiscoverableApp[];
  readonly picked: readonly string[];
  /** The picks this build can actually store; an unaddable entry never counts. */
  readonly pickedApps: readonly DiscoverableApp[];
  toggle(id: string): void;
}

const loadDiscoverable = async (): Promise<readonly DiscoverableApp[]> =>
  (await api<DiscoverableResponse>("/api/setup/discoverable")).apps;

/**
 * The apps this build recognises, plus what was picked from them. Read when the
 * picker opens: before that nothing displays it, and a wizard that calls the API
 * on mount is noise.
 */
export function useDiscoverableCatalogue(enabled: boolean): DiscoverableCatalogue {
  const { data } = useOnce(enabled, loadDiscoverable);
  const [picked, setPicked] = useState<readonly string[]>([]);
  const apps = data ?? [];

  const pickedApps = picked
    .map((id) => apps.find((entry) => entry.id === id))
    .filter((app): app is DiscoverableApp => app !== undefined && app.addable);

  return {
    apps,
    picked,
    pickedApps,
    toggle: (id: string) =>
      setPicked((current) =>
        current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
      ),
  };
}
