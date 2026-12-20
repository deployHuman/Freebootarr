"use client";

import { useEffect, useRef, useState, type SubmitEvent } from "react";
import { api, apiJson, errorText } from "../../../lib/api";
import { useApi } from "../../../lib/useApi";
import { serviceName } from "../../../lib/services";
import type { ScanCandidate } from "../../scan";
import type {
  IntegrationInstanceView,
  MediaPlaylistsSyncReport,
  MediaServerImplementation,
  MediaServerImplementationsResponse,
  MusicBrainzTenant,
  MusicBrainzTenantResponse,
  SettingsDescription,
} from "../../../lib/types";
import {
  EMPTY_FORM,
  scanBaseUrl,
  type FormState,
  type IntegrationsPayload,
  type MediaItem,
  type SearchPayload,
  type TestResult,
} from "./provider-servers-model";

export function useServersTab(settings: readonly SettingsDescription[]) {
  const integrations = useApi<IntegrationsPayload>("/api/integrations");
  const implementations = useApi<MediaServerImplementationsResponse>(
    "/api/integrations/implementations",
  );
  const integrationSettings = settings.filter((setting) => setting.group === "integrations");
  const discoverySettings = settings.filter((setting) => setting.group === "discovery");
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [addingOpen, setAddingOpen] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, TestResult>>({});
  const [tenants, setTenants] = useState<Record<string, MusicBrainzTenant>>({});
  const [searchInstance, setSearchInstance] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [searchItems, setSearchItems] = useState<MediaItem[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [actionsFor, setActionsFor] = useState<string | null>(null);
  const [playlistPreviews, setPlaylistPreviews] = useState<Record<string, MediaPlaylistsSyncReport>>({});

  const mediaServers = implementations.data?.implementations ?? [];
  const availableServers = mediaServers.filter((implementation) => implementation.available);
  const implementationOf = (kind: string): MediaServerImplementation | null =>
    mediaServers.find((implementation) => implementation.id === kind) ?? null;

  /** The product's own name for a stored kind, or the raw kind when we do not know it. */
  const kindLabel = (kind: string): string => {
    const implementation = implementationOf(kind);
    return implementation === null ? kind : serviceName(implementation.id, implementation.label);
  };

  const instances = (integrations.data?.instances ?? []).filter(
    (instance) => instance.providerId === undefined && instance.kind !== "qbittorrent",
  );
  const searchableInstances = instances.filter(
    (instance) => implementationOf(instance.kind)?.capabilities.search === true,
  );
  const editing = form.id === "" ? null : instances.find((instance) => instance.id === form.id) ?? null;
  const editingId = editing?.id;
  const formOpen = addingOpen || editing !== null;
  const chosen = form.kind === "" ? availableServers[0] ?? null : implementationOf(form.kind);
  const kindOptions =
    editing === null ? availableServers : mediaServers.filter((implementation) => implementation.id === form.kind);
  const baseUrlField = chosen?.settings.find((field) => field.field === "baseUrl") ?? null;
  const secretField = chosen?.secrets[0] ?? null;
  const target = searchInstance !== "" ? searchInstance : searchableInstances[0]?.id ?? "";
  const selected = searchableInstances.find((instance) => instance.id === target);
  const selectedImplementation = selected === undefined ? null : implementationOf(selected.kind);
  const canSave =
    form.kind !== "" &&
    form.baseUrl.trim().length > 0 &&
    (form.id !== "" || form.apiKey.trim().length > 0);

  // The list is the source of the form's first kind. Filling it here rather
  // than in the markup keeps the inputs controlled and the defaults in one
  // place: the descriptor's `defaults`, never a URL typed into this page.
  useEffect(() => {
    if (form.id !== "" || form.kind !== "" || availableServers.length === 0) return;
    const first = availableServers[0];
    if (first === undefined) return;
    setForm({
      id: "",
      kind: first.id,
      name: serviceName(first.id, first.label),
      baseUrl: first.defaults.baseUrl ?? "",
      apiKey: "",
      playlistUserId: "",
    });
  }, [availableServers, form.id, form.kind]);

  useEffect(() => {
    if (editingId !== undefined) nameInput.current?.focus();
  }, [editingId]);

  function closeForm(): void {
    setAddingOpen(false);
    setForm(EMPTY_FORM);
  }

  function changeKind(kind: string): void {
    const implementation = implementationOf(kind);
    setForm({
      id: "",
      kind,
      name: implementation === null ? "" : serviceName(implementation.id, implementation.label),
      baseUrl: implementation?.defaults.baseUrl ?? "",
      apiKey: "",
      playlistUserId: "",
    });
    setFailure(null);
    setNotice(null);
  }

  function addFromScan(
    candidate: ScanCandidate,
    implementation: MediaServerImplementation,
  ): void {
    setAddingOpen(true);
    setForm({
      id: "",
      kind: implementation.id,
      name: serviceName(candidate.app, candidate.label),
      baseUrl: scanBaseUrl(candidate),
      apiKey: "",
      playlistUserId: "",
    });
    setFailure(null);
    setNotice(null);
  }

  async function refresh(): Promise<void> {
    integrations.reload();
  }

  async function save(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setBusy("save");
    setFailure(null);
    setNotice(null);
    try {
      const body: Record<string, unknown> = {
        name: form.name,
        baseUrl: form.baseUrl,
      };
      if (chosen?.capabilities.playlists === true) {
        body.playlistUserId = form.playlistUserId.trim();
      }
      if (form.id === "") {
        body.kind = form.kind;
        body.apiKey = form.apiKey;
      } else {
        body.id = form.id;
        if (form.apiKey.trim().length > 0) body.apiKey = form.apiKey;
      }
      await apiJson<{ instance: IntegrationInstanceView }>("/api/integrations", "POST", body);
      const label = chosen === null ? "Instance" : serviceName(chosen.id, chosen.label);
      setNotice(form.id === "" ? `${label} added.` : `${label} updated.`);
      closeForm();
      await refresh();
    } catch (error) {
      setFailure(errorText(error));
    } finally {
      setBusy(null);
    }
  }

  function edit(instance: IntegrationInstanceView): void {
    setAddingOpen(false);
    setForm({
      id: instance.id,
      kind: instance.kind,
      name: instance.name,
      baseUrl: instance.baseUrl,
      apiKey: "",
      playlistUserId: instance.playlistUserId ?? "",
    });
    setNotice(null);
    setFailure(null);
  }

  async function syncPlaylists(instance: IntegrationInstanceView, apply: boolean): Promise<void> {
    setBusy(`playlists:${instance.id}`);
    setFailure(null);
    setNotice(null);
    try {
      const report = await apiJson<MediaPlaylistsSyncReport>(
        `/api/integrations/${encodeURIComponent(instance.id)}/playlists/sync`,
        "POST",
        apply ? { dryRun: false, confirm: true } : { dryRun: true },
      );
      if (apply) {
        setPlaylistPreviews((current) => {
          const next = { ...current };
          delete next[instance.id];
          return next;
        });
        setNotice(
          `Playlist sync applied for ${instance.name}: ${report.totals.created} created, ` +
            `${report.totals.updated} updated, ${report.totals.deleted} deleted.`,
        );
        await refresh();
      } else {
        setPlaylistPreviews((current) => ({ ...current, [instance.id]: report }));
        setNotice(`Playlist preview for ${instance.name}.`);
      }
    } catch (error) {
      setFailure(errorText(error));
    } finally {
      setBusy(null);
    }
  }

  /**
   * Whether the server shares our MusicBrainz limit. Advisory: an unreadable
   * answer is `unknown` with its reason, never a page error.
   */
  async function checkTenant(instance: IntegrationInstanceView): Promise<void> {
    setBusy(`tenant:${instance.id}`);
    try {
      const answer = await api<MusicBrainzTenantResponse>(
        `/api/integrations/${encodeURIComponent(instance.id)}/musicbrainz-tenant`,
      );
      setTenants((current) => ({ ...current, [instance.id]: answer.tenant }));
    } catch (error) {
      setTenants((current) => ({
        ...current,
        [instance.id]: {
          verdict: "unknown",
          plugins: [],
          libraries: [],
          reason: errorText(error),
        },
      }));
    } finally {
      setBusy(null);
    }
  }

  async function test(instance: IntegrationInstanceView): Promise<void> {
    setBusy(`test:${instance.id}`);
    try {
      const result = await apiJson<TestResult>(
        `/api/integrations/${encodeURIComponent(instance.id)}/test`,
        "POST",
        {},
      );
      setResults((current) => ({ ...current, [instance.id]: result }));
    } catch (error) {
      setResults((current) => ({
        ...current,
        [instance.id]: {
          ok: false,
          error: { kind: "unavailable", message: errorText(error) },
        },
      }));
    } finally {
      setBusy(null);
    }
  }

  async function refreshLibrary(instance: IntegrationInstanceView): Promise<void> {
    setBusy(`refresh:${instance.id}`);
    setFailure(null);
    setNotice(null);
    try {
      await apiJson<{ ok: boolean }>(
        `/api/integrations/${encodeURIComponent(instance.id)}/refresh`,
        "POST",
        {},
      );
      setNotice(`Library refresh requested from ${instance.name}.`);
    } catch (error) {
      setFailure(errorText(error));
    } finally {
      setBusy(null);
    }
  }

  async function toggle(instance: IntegrationInstanceView): Promise<void> {
    setBusy(`toggle:${instance.id}`);
    setFailure(null);
    try {
      await apiJson<{ instance: IntegrationInstanceView }>("/api/integrations", "POST", {
        id: instance.id,
        enabled: !instance.enabled,
      });
      await refresh();
    } catch (error) {
      setFailure(errorText(error));
    } finally {
      setBusy(null);
    }
  }

  async function remove(instance: IntegrationInstanceView): Promise<void> {
    if (!window.confirm(`Delete the integration instance "${instance.name}"?`)) return;
    setBusy(`delete:${instance.id}`);
    setFailure(null);
    try {
      await api<{ removed: boolean }>(`/api/integrations/${encodeURIComponent(instance.id)}`, {
        method: "DELETE",
      });
      if (form.id === instance.id) setForm(EMPTY_FORM);
      await refresh();
    } catch (error) {
      setFailure(errorText(error));
    } finally {
      setBusy(null);
    }
  }

  async function search(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (target === "") return;
    setBusy("search");
    setSearchError(null);
    try {
      const payload = await api<SearchPayload>(
        `/api/integrations/${encodeURIComponent(target)}/search` +
          `?term=${encodeURIComponent(searchTerm)}`,
      );
      setSearchItems(payload.items);
    } catch (error) {
      setSearchItems(null);
      setSearchError(errorText(error));
    } finally {
      setBusy(null);
    }
  }

  return {
    integrations,
    implementations,
    integrationSettings,
    discoverySettings,
    form,
    setForm,
    addingOpen,
    setAddingOpen,
    nameInput,
    busy,
    notice,
    failure,
    results,
    tenants,
    searchInstance,
    setSearchInstance,
    searchTerm,
    setSearchTerm,
    searchItems,
    searchError,
    actionsFor,
    setActionsFor,
    playlistPreviews,
    implementationOf,
    kindLabel,
    instances,
    searchableInstances,
    editing,
    formOpen,
    chosen,
    kindOptions,
    baseUrlField,
    secretField,
    target,
    selected,
    selectedImplementation,
    canSave,
    closeForm,
    changeKind,
    addFromScan,
    save,
    edit,
    syncPlaylists,
    checkTenant,
    test,
    refreshLibrary,
    toggle,
    remove,
    search,
  };
}

export type ServersTabModel = ReturnType<typeof useServersTab>;
