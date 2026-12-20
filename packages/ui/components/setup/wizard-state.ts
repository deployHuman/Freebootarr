"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { apiJson, errorText } from "../../lib/api";
import { invalidateApi, useApi, type ApiState } from "../../lib/useApi";
import { browserTimeZone, TIMEZONE_SETTING_KEY } from "../../lib/timezone";
import type {
  MediaResponse,
  MediaType,
  ProvidersResponse,
  SettingsResponse,
  SetupResponse,
  SetupRootWarning,
  SetupVerifyResponse,
  StorageListResponse,
  StoragePurpose,
} from "../../lib/types";
import { useStorageInventory } from "../storage/StorageInventory";
import type { FsRootCandidate } from "../controls";
import { mediaRootKey } from "./LibraryConnect";
import { STORAGE_MOUNTS_ROUTE } from "../../lib/storage-view";
import {
  DOWNLOAD_ROOT,
  LIBRARY_ROOT,
  MEDIA_TYPES,
  STEPS,
  TIMEZONE_NOTE,
  enabledKey,
  storedRoot,
  type FolderPane,
  type Stage,
  type Step,
  type TimezoneStatus,
} from "./wizard-model";

export function useSetupWizardState(setup: ApiState<SetupResponse>) {
  const [stage, setStage] = useState<Stage>("welcome");
  // Keep visited steps mounted so Back preserves drafts and scan results.
  const [visited, setVisited] = useState<ReadonlySet<Step["id"]>>(() => new Set());
  const heading = useRef<HTMLHeadingElement>(null);
  const folderTabsId = useId();
  const navigated = useRef(false);
  const foldersVisited = visited.has("folders");
  const firstRun = setup.data?.firstRun === true;
  const roots = useApi<{ roots: FsRootCandidate[] }>(foldersVisited ? "/api/setup/roots" : null);
  // The first-run welcome needs the stored zone before any step is opened, so
  // it can fill the default without making someone hunt through Settings.
  const settings = useApi<SettingsResponse>(foldersVisited || firstRun ? "/api/settings" : null);
  const media = useApi<MediaResponse>(foldersVisited ? "/api/media" : null);
  const storage = useApi<StorageListResponse>(foldersVisited ? "/api/storage" : null);
  const providers = useApi<ProvidersResponse>(
    visited.has("client") ? "/api/providers?kind=download-client" : null,
  );
  const inventory = useStorageInventory(foldersVisited);
  const detectedZone = useMemo(browserTimeZone, []);
  const timezoneAttempted = useRef(false);
  const [timezoneStatus, setTimezoneStatus] = useState<TimezoneStatus | null>(null);

  const [rootDrafts, setRootDrafts] = useState<Record<string, string>>({});
  const [rootWarnings, setRootWarnings] = useState<SetupRootWarning[]>([]);
  const [busy, setBusy] = useState(false);
  /**
   * The discovery sweep runs inside the Discover card and outlives a step
   * change (visited steps stay mounted). The Folders step needs to know, so it
   * can say a device is still coming instead of showing an empty screen.
   */
  const [scanBusy, setScanBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mediaBusy, setMediaBusy] = useState<MediaType | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  /** Which folder tab is open; the value is a purpose, not a media type. */
  const [folderPane, setFolderPane] = useState<FolderPane>("download");
  /**
   * `null` derives the layout from what is stored: per-type folders when any
   * type has its own, the shared one only when the person asked for it. A fresh
   * install starts per-type, because that is where the suggestions land.
   */
  const [folderLayout, setFolderLayout] = useState<"shared" | "separate" | null>(null);

  const stepIndex = STEPS.findIndex((step) => step.id === stage);
  const active = STEPS[stepIndex];
  const ready = setup.data?.ready === true;
  const search = setup.data?.search ?? null;
  const resume = setup.data !== null && !setup.data.firstRun && !ready;
  const recommended = STEPS.find((step) => step.check === setup.data?.next);

  function navigate(next: Stage): void {
    if (next === stage) {
      heading.current?.focus();
      return;
    }
    navigated.current = true;
    if (next !== "welcome" && next !== "review") {
      setVisited((previous) => previous.has(next) ? previous : new Set(previous).add(next));
    }
    setStage(next);
  }

  useEffect(() => {
    if (navigated.current) heading.current?.focus();
  }, [stage]);

  // A fresh response updates clean fields; only matching saved values may
  // acknowledge a local draft. A refresh cannot turn an unsaved edit into
  // the previous value, including an explicit empty override.
  useEffect(() => {
    const snapshot = settings.data;
    if (snapshot === null) return;
    setRootDrafts((current) => {
      const entries = Object.entries(current);
      const pending = entries.filter(([key, value]) => storedRoot(snapshot, key) !== value.trim());
      return pending.length === entries.length ? current : Object.fromEntries(pending);
    });
  }, [settings.data]);

  // A fresh install has no time zone choice yet. The browser knows the only
  // answer most people want, so write it once, and never replace an override.
  useEffect(() => {
    if (!firstRun || timezoneAttempted.current || detectedZone === null) return;
    const snapshot = settings.data;
    if (snapshot === null || settings.loading) return;
    const entry = snapshot.settings.find((setting) => setting.key === TIMEZONE_SETTING_KEY);
    if (entry === undefined) return;
    timezoneAttempted.current = true;
    if (entry.isOverride === true || entry.value === detectedZone) return;

    setTimezoneStatus({ state: "saving" });
    void apiJson<{ changed: string[] }>("/api/settings", "PATCH", {
      updates: [{ key: TIMEZONE_SETTING_KEY, value: detectedZone, note: TIMEZONE_NOTE }],
    }).then(
      () => setTimezoneStatus({ state: "saved", zone: detectedZone }),
      (failure: unknown) =>
        setTimezoneStatus({ state: "error", message: errorText(failure) }),
    );
  }, [detectedZone, firstRun, settings.data, settings.loading]);

  const timezoneEntry = settings.data?.settings.find(
    (setting) => setting.key === TIMEZONE_SETTING_KEY,
  );
  const timezoneValue =
    typeof timezoneEntry?.value === "string" ? timezoneEntry.value : null;
  const storedTimezoneOverride =
    timezoneEntry?.isOverride === true && timezoneValue !== null ? timezoneValue : null;

  const rootValue = (key: string): string => rootDrafts[key] ?? storedRoot(settings.data, key);
  const downloadRoot = rootValue(DOWNLOAD_ROOT);
  const libraryRoot = rootValue(LIBRARY_ROOT);

  function changeRoot(key: string, value: string): void {
    setRootWarnings([]);
    setMessage(null);
    setRootDrafts((current) => ({ ...current, [key]: value }));
  }

  /** The draft each purpose holds, so a storage row can see it is already chosen. */
  function configuredRoots(): Partial<Record<StoragePurpose, string>> {
    const drafts: Partial<Record<StoragePurpose, string>> = { download: downloadRoot };
    for (const type of MEDIA_TYPES) drafts[type] = rootValue(mediaRootKey(type));
    return drafts;
  }

  /** A suggestion fills a draft; Save roots remains the only writer. */
  function pickStorage(purpose: StoragePurpose, path: string): void {
    changeRoot(purpose === "download" ? DOWNLOAD_ROOT : mediaRootKey(purpose), path);
  }

  const enabledTypes: readonly MediaType[] = media.data?.enabled ?? MEDIA_TYPES;
  // Only enabled types decide the layout: a root left on a disabled type is
  // hidden from this step, so it must not force the switch off either.
  const derivedShared =
    libraryRoot.trim() !== "" &&
    enabledTypes.every((type) => rootValue(mediaRootKey(type)).trim() === "");
  const sharedLayout = folderLayout === null ? derivedShared : folderLayout === "shared";
  const folderPanes: readonly FolderPane[] = sharedLayout
    ? ["download", "library"]
    : ["download", ...enabledTypes];
  const showStorage = (storage.data?.devices.length ?? 0) > 0 ||
    (inventory.data?.mounts.length ?? 0) > 0 || storage.error !== null || inventory.error !== null;
  const panes: readonly FolderPane[] =
    showStorage || scanBusy || folderPane === "network"
      ? ["network", ...folderPanes]
      : folderPanes;
  const pane: FolderPane = panes.includes(folderPane) ? folderPane : "download";

  /**
   * Switching to "one folder for all" carries the first chosen folder into the
   * shared key and clears the per-type keys, so one path is not set in two
   * places with two different meanings. Switching back seeds each type from the
   * shared folder, so nobody starts from a blank tab.
   */
  function chooseLayout(layout: "shared" | "separate"): void {
    setFolderLayout(layout);
    if (layout === "shared") {
      const first = enabledTypes
        .map((type) => rootValue(mediaRootKey(type)).trim())
        .find((value) => value !== "");
      if (libraryRoot.trim() === "" && first !== undefined) changeRoot(LIBRARY_ROOT, first);
      for (const type of enabledTypes) changeRoot(mediaRootKey(type), "");
      setFolderPane("library");
      return;
    }
    const shared = rootValue(LIBRARY_ROOT).trim();
    if (shared !== "") {
      for (const type of enabledTypes) {
        if (rootValue(mediaRootKey(type)).trim() === "") changeRoot(mediaRootKey(type), shared);
      }
    }
    setFolderPane(enabledTypes[0] ?? "download");
  }

  function refreshSettings(): void {
    invalidateApi("/api/settings", "/api/media", "/api/setup", STORAGE_MOUNTS_ROUTE);
  }

  const checkOf = (id: Step["check"]) =>
    setup.data?.checks.find((check) => check.id === id);

  /**
   * One checkbox, one key, one PATCH. The switch is a setting, so writing it is
   * the same call `settings set media.<type>.enabled` makes; there is no
   * media-only endpoint to call or to mock.
   */
  async function toggleMedia(type: MediaType, enabled: boolean): Promise<void> {
    setMediaBusy(type);
    setMediaError(null);

    try {
      await apiJson<{ changed: string[] }>("/api/settings", "PATCH", {
        updates: [{ key: enabledKey(type), value: enabled, note: "set from /setup" }],
      });
      // A disabled type loses its tab; an open pane moves to the next enabled
      // type, or Downloads when none is left.
      if (!enabled && folderPane === type) {
        setFolderPane(enabledTypes.find((entry) => entry !== type) ?? "download");
      }
      refreshSettings();
    } catch (failure) {
      setMediaError(errorText(failure));
    } finally {
      setMediaBusy(null);
    }
  }

  async function saveRoots(): Promise<void> {
    if (busy || settings.data === null || settings.loading) return;
    const download = downloadRoot.trim();
    const library = libraryRoot.trim();
    const mediaRoots: Partial<Record<MediaType, string>> = {};
    const updates = [
      { key: DOWNLOAD_ROOT, value: download },
      { key: LIBRARY_ROOT, value: library },
    ];
    for (const type of MEDIA_TYPES) {
      const key = mediaRootKey(type);
      const value = rootValue(key).trim();
      mediaRoots[type] = value;
      updates.push({ key, value });
    }
    const changed = updates.filter(({ key, value }) =>
      rootDrafts[key] !== undefined && value !== storedRoot(settings.data, key).trim(),
    );
    setBusy(true);
    setError(null);
    setMessage(null);
    setRootWarnings([]);

    try {
      // A preflight before the write, because a root that cannot be written is a
      // problem this page can catch and a first import cannot survive. The server
      // creates a probe file, reads it back and removes it, which is the only
      // honest answer: a permission check passes on a read-only SMB mount.
      const verdict = await apiJson<SetupVerifyResponse>("/api/setup/verify", "POST", {
        downloadRoot: download,
        libraryRoot: library,
        mediaRoots,
      });
      setRootWarnings(verdict.warnings ?? []);
      if (!verdict.ok) {
        setError(
          verdict.problems
            .map((problem) => `${problem.key} (${problem.path}): ${problem.reason}`)
            .join("; "),
        );
        return;
      }

      // A changed blank root is an explicit fallback, not an omitted update.
      const result = changed.length === 0
        ? { changed: [] }
        : await apiJson<{ changed: string[] }>("/api/settings", "PATCH", { updates: changed });
      setMessage(
        result.changed.length === 0
          ? "Every root already held its value."
          : `Saved ${result.changed.length} setting${result.changed.length === 1 ? "" : "s"}.`,
      );
      refreshSettings();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return {
    setup,
    stage,
    welcome: stage === "welcome",
    visited,
    heading,
    folderTabsId,
    foldersVisited,
    firstRun,
    roots,
    settings,
    media,
    storage,
    providers,
    inventory,
    detectedZone,
    timezoneStatus,
    rootWarnings,
    busy,
    scanBusy,
    setScanBusy,
    message,
    error,
    mediaBusy,
    mediaError,
    folderPane,
    setFolderPane,
    stepIndex,
    active,
    ready,
    search,
    resume,
    recommended,
    navigate,
    timezoneEntry,
    timezoneValue,
    storedTimezoneOverride,
    rootValue,
    downloadRoot,
    libraryRoot,
    changeRoot,
    configuredRoots,
    pickStorage,
    enabledTypes,
    sharedLayout,
    panes,
    pane,
    chooseLayout,
    refreshSettings,
    checkOf,
    toggleMedia,
    saveRoots,
    setRootWarnings,
  };
}

export type SetupWizardState = ReturnType<typeof useSetupWizardState>;
