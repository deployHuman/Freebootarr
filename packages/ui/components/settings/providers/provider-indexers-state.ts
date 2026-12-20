"use client";

import { useEffect, useState } from "react";
import { ApiError, api, apiJson, errorText } from "../../../lib/api";
import { useApi } from "../../../lib/useApi";
import type {
  DefinitionProbeResponse,
  DefinitionRemoveResponse,
  DefinitionsResponse,
  Feature,
  IndexerCapabilitiesReport,
  IndexerProbeResponse,
  ProviderImplementationsResponse,
  ProvidersResponse,
  SearchResponse,
  SettingsDescription,
  SitesResponse,
} from "../../../lib/types";
import { featureOf } from "../../ui";
import {
  sendFeedback,
  type GrabOutcome,
  type SendFeedback,
} from "../../../lib/grab-feedback";
import {
  declaredModes,
  type IndexerDescriptor,
  type IndexerEntry,
  type SearchMode,
} from "./provider-indexers-model";

export function useIndexersTab(
  settings: readonly SettingsDescription[],
  initialQuery: string,
) {
  const providers = useApi<ProvidersResponse>("/api/providers?kind=site");
  const implementations = useApi<ProviderImplementationsResponse>("/api/providers/implementations");
  const features = useApi<{ counts: unknown; features: Feature[] }>("/api/features");
  const native = featureOf(features.data?.features, "sites.native");
  const indexerSettings = settings.filter((setting) => setting.group === "indexers");
  const searchSettings = settings.filter((setting) => setting.group === "search");

  const [probes, setProbes] = useState<Record<string, IndexerProbeResponse["result"]>>({});
  const [probeBusy, setProbeBusy] = useState<string | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [snapshots, setSnapshots] = useState<Record<string, IndexerCapabilitiesReport>>({});
  const [snapshotsBusy, setSnapshotsBusy] = useState(false);
  const [snapshotsError, setSnapshotsError] = useState<string | null>(null);

  const [definitions, setDefinitions] = useState<DefinitionsResponse | null>(null);
  const [definitionsBusy, setDefinitionsBusy] = useState(false);
  const [definitionsError, setDefinitionsError] = useState<string | null>(null);
  const [definitionProbes, setDefinitionProbes] = useState<Record<string, DefinitionProbeResponse>>({});
  const [definitionProbeBusy, setDefinitionProbeBusy] = useState<string | null>(null);
  const [definitionProbeError, setDefinitionProbeError] = useState<string | null>(null);
  const [definitionRemoveBusy, setDefinitionRemoveBusy] = useState<string | null>(null);

  const [query, setQuery] = useState(initialQuery);
  // A page that owns a wanted item links here with `?q=`; it fills the box and
  // stops: a search reaches every tracker, so it stays a button press.
  useEffect(() => {
    if (initialQuery === "") return;
    setQuery(initialQuery);
    document.getElementById("search")?.scrollIntoView?.({ block: "start" });
  }, [initialQuery]);
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchMode, setSearchMode] = useState<SearchMode>("text");
  const [search, setSearch] = useState<SearchResponse | null>(null);
  const [showAllCandidates, setShowAllCandidates] = useState(false);
  /** The candidate currently being sent, by row id. */
  const [sendBusy, setSendBusy] = useState<string | null>(null);
  /** The candidate whose grab confirmation is open, by row id. */
  const [sendDraft, setSendDraft] = useState<string | null>(null);
  const [sendResult, setSendResult] = useState<(SendFeedback & { candidateId: string }) | null>(
    null,
  );

  const descriptors = new Map<string, IndexerDescriptor>(
    (implementations.data?.implementations ?? [])
      .filter((impl) => impl.kind === "site")
      .map((impl) => [impl.id, impl]),
  );
  const entries: IndexerEntry[] = (providers.data?.providers ?? []).map((provider) => ({
    provider,
    descriptor: descriptors.get(provider.implementation),
  }));

  const modesSeen: string[] = [];
  for (const row of entries) {
    const probe = probes[row.provider.id];
    if (probe?.ok === true && probe.capabilities !== undefined) {
      for (const mode of declaredModes(probe.capabilities.modes)) {
        if (!modesSeen.includes(mode)) modesSeen.push(mode);
      }
    }
  }

  async function probe(entry: IndexerEntry): Promise<void> {
    setProbeBusy(entry.provider.id);
    setProbeError(null);
    try {
      const response = await apiJson<IndexerProbeResponse>(
        `/api/providers/${encodeURIComponent(entry.provider.id)}/test`,
        "POST",
        {},
      );
      setProbes((current) => ({ ...current, [entry.provider.id]: response.result }));
    } catch (failure) {
      setProbeError(errorText(failure));
    } finally {
      setProbeBusy(null);
    }
  }

  /**
   * Load the capability report the server holds: a cached snapshot for a
   * Torznab site, or a stateless adapter's declaration. This is the only
   * request on the page that can reach a tracker (a cold cache asks for a caps
   * document), which is why it is a button and not a page-load fetch.
   */
  async function loadSnapshots(): Promise<void> {
    setSnapshotsBusy(true);
    setSnapshotsError(null);
    try {
      const response = await api<SitesResponse>("/api/sites?capabilities=true");
      const next: Record<string, IndexerCapabilitiesReport> = {};
      for (const row of response.sites) {
        if (row.capabilitiesStatus !== undefined) next[row.id] = row.capabilitiesStatus;
      }
      setSnapshots(next);
    } catch (failure) {
      setSnapshotsError(errorText(failure));
    } finally {
      setSnapshotsBusy(false);
    }
  }

  async function runSearch(): Promise<void> {
    const q = query.trim();
    if (q.length === 0 || sendBusy !== null || searchBusy) return;
    setSearchBusy(true);
    setSearchError(null);
    setSendDraft(null);
    setSendResult(null);
    setShowAllCandidates(false);
    try {
      const params = new URLSearchParams({ mode: searchMode, q });
      setSearch(await api<SearchResponse>(`/api/search?${params.toString()}`));
    } catch (failure) {
      setSearch(null);
      setSearchError(errorText(failure));
    } finally {
      setSearchBusy(false);
    }
  }

  /**
   * Definitions are read on demand, never on mount: a stored file is not a
   * running site search, and this dashboard has already lost a spec to a page
   * holding two async loads.
   */
  async function loadDefinitions(): Promise<void> {
    setDefinitionsBusy(true);
    setDefinitionsError(null);
    try {
      setDefinitions(await api<DefinitionsResponse>("/api/definitions"));
    } catch (failure) {
      setDefinitions(null);
      setDefinitionsError(errorText(failure));
    } finally {
      setDefinitionsBusy(false);
    }
  }

  /** One request through one definition; a refusal is `ok: false`, not an error. */
  async function probeDefinition(id: string): Promise<void> {
    setDefinitionProbeBusy(id);
    setDefinitionProbeError(null);
    try {
      const response = await api<DefinitionProbeResponse>(
        `/api/definitions/${encodeURIComponent(id)}/test`,
        { method: "POST" },
      );
      setDefinitionProbes((current) => ({ ...current, [id]: response }));
    } catch (failure) {
      setDefinitionProbeError(errorText(failure));
    } finally {
      setDefinitionProbeBusy(null);
    }
  }

  async function removeDefinition(id: string): Promise<void> {
    if (
      !window.confirm(
        `Remove the definition ${id}?\n\nIts file is deleted from the server's definitions directory. A stored file that no longer validates cannot be probed; removing it is how an operator withdraws it.`,
      )
    ) {
      return;
    }
    setDefinitionRemoveBusy(id);
    setDefinitionsError(null);
    try {
      await api<DefinitionRemoveResponse>(`/api/definitions/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      setDefinitionProbes((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
      await loadDefinitions();
    } catch (failure) {
      setDefinitionsError(errorText(failure));
    } finally {
      setDefinitionRemoveBusy(null);
    }
  }

  const sendCandidate = async (candidate: SearchResponse["candidates"][number]): Promise<void> => {
    if (sendBusy !== null || sendDraft !== candidate.id) return;

    setSendBusy(candidate.id);
    setSendResult(null);
    try {
      // The reference identifies the result; the private link stays on the server.
      // `approve` lets the server record the approved decision the importer needs,
      // so the operator never has to copy a decision id out of Events.
      const payload = await apiJson<{ grab: GrabOutcome }>(
        "/api/acquisition/grab",
        "POST",
        {
          candidate: {
            indexerId: candidate.origin.indexerId,
            guid: candidate.release.guid,
            title: candidate.release.title,
          },
          approve: true,
          ...(searchMode === "text" ? {} : { mediaType: searchMode }),
        },
      );
      setSendDraft(null);
      setSendResult({ candidateId: candidate.id, ...sendFeedback(payload.grab) });
    } catch (failure) {
      const refused = failure instanceof ApiError && failure.status < 500;
      setSendResult({
        candidateId: candidate.id,
        label: refused ? "Refused" : "Not confirmed",
        tone: refused ? "rejected" : "deferred",
        message: refused ? errorText(failure) : `${errorText(failure)}. Check Downloads before retrying.`,
      });
    } finally {
      setSendBusy(null);
    }
  };

  return {
    implementations,
    native,
    indexerSettings,
    searchSettings,
    probes,
    probeBusy,
    probeError,
    snapshots,
    snapshotsBusy,
    snapshotsError,
    definitions,
    definitionsBusy,
    definitionsError,
    definitionProbes,
    definitionProbeBusy,
    definitionProbeError,
    definitionRemoveBusy,
    query,
    setQuery,
    searchBusy,
    searchError,
    searchMode,
    setSearchMode,
    search,
    showAllCandidates,
    setShowAllCandidates,
    sendBusy,
    sendDraft,
    setSendDraft,
    sendResult,
    setSendResult,
    entries,
    modesSeen,
    probe,
    loadSnapshots,
    runSearch,
    loadDefinitions,
    probeDefinition,
    removeDefinition,
    sendCandidate,
  };
}

export type IndexersTabModel = ReturnType<typeof useIndexersTab>;
