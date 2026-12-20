"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorText } from "../../lib/api";
import type {
  LibraryAdoptResponse,
  LibraryScanDetailResponse,
  LibraryScanImportResponse,
  LibraryScanListResponse,
  LibraryScanStartResponse,
  LibraryScanView,
  OrganisePlanResponse,
  SettingsDescription,
  SettingsResponse,
  TagRepairResponse,
  UndoPlanResponse,
} from "../../lib/types";
import type { PageWindow } from "../ui";
import {
  EMPTY_SECTION,
  HISTORY_PAGE,
  MAX_PAGE,
  POLL_MS,
  SECTION_PAGE,
  emptySections,
  firstSection,
  terminal,
  type SectionData,
  type SectionKey,
} from "./scan-model";

/**
 * State, effects and actions behind the library scan panel.
 *
 * The open run, its paged sections, the follow loop, the history table and the
 * adoption, organise and tag-repair actions live here, so the panel component
 * only composes the surfaces this hook feeds.
 */
export function useLibraryScan({
  onAdopted,
  attention,
}: {
  onAdopted: () => void;
  attention: boolean;
}) {
  const [run, setRun] = useState<LibraryScanView | null>(null);
  const [sections, setSections] = useState<Record<SectionKey, SectionData>>(emptySections);
  const [tab, setTab] = useState<SectionKey>("confirmed");
  const [history, setHistory] = useState<LibraryScanView[]>([]);
  const [historyPage, setHistoryPage] = useState<PageWindow | undefined>(undefined);
  /** The history page size; a ref because the follow effect must not restart. */
  const historySize = useRef(HISTORY_PAGE);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [result, setResult] = useState<LibraryAdoptResponse | null>(null);
  const [importResult, setImportResult] = useState<LibraryScanImportResponse | null>(null);
  const [fingerprint, setFingerprint] = useState(false);
  const [organisePlan, setOrganisePlan] = useState<OrganisePlanResponse | null>(null);
  const [undoPlan, setUndoPlan] = useState<UndoPlanResponse | null>(null);
  const [tagRepair, setTagRepair] = useState<TagRepairResponse | null>(null);
  const [template, setTemplate] = useState("");
  const [settings, setSettings] = useState<SettingsDescription[] | null>(null);
  const [allowBulk, setAllowBulk] = useState(false);
  const [busy, setBusy] = useState(false);
  /**
   * Which scan the panel is already following. A ref, not state: the follow
   * effect must not restart itself, and setting state from inside an effect that
   * depends on that state cancels it on the next render.
   */
  const following = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /**
   * The follow loop reads the open tab and its loaded rows without depending on
   * them: a dependency would restart the wait on every tick.
   */
  const tabRef = useRef<SectionKey>(tab);
  const sectionsRef = useRef(sections);
  const resultsRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    tabRef.current = tab;
  }, [tab]);
  useEffect(() => {
    sectionsRef.current = sections;
  }, [sections]);

  function revealResults(): void {
    requestAnimationFrame(() => {
      resultsRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    });
  }

  const loadHistory = useCallback(async () => {
    try {
      const list = await api<LibraryScanListResponse>(
        `/api/library/scans?limit=${historySize.current}`,
      );
      setHistory(list.scans);
      setHistoryPage(list.page);
      return list.scans;
    } catch (failure) {
      setError(errorText(failure));
      return [];
    }
  }, []);

  const fetchSection = useCallback(
    async (id: string, key: SectionKey, offset: number, limit: number) =>
      api<LibraryScanDetailResponse>(
        `/api/library/scans/${encodeURIComponent(id)}?confidence=${key}&limit=${limit}&offset=${offset}`,
      ),
    [],
  );

  /**
   * Open one run at its first useful section.
   *
   * Only that section is fetched; the others load when their tab is opened.
   * At 3 000 files the old preview fetched one flat page and split it in the
   * browser, so a section's count never matched the run and "raise the item
   * count" was the only way to see more.
   */
  const openScan = useCallback(
    async (id: string, known: LibraryScanView | null) => {
      const key = firstSection(known);
      setRun(known);
      setTab(key);
      setSelected(new Set());
      setResult(null);
      setOrganisePlan(null);
      setUndoPlan(null);
      setTagRepair(null);
      setImportResult(null);
      setSections({ ...emptySections(), [key]: { ...EMPTY_SECTION, loading: true } });
      const detail = await fetchSection(id, key, 0, SECTION_PAGE);
      // A history row was written before the walk finished, so the section it
      // pointed at can be empty while another has rows. Follow the counts the
      // run itself just reported rather than leaving an empty tab open.
      const actual = firstSection(detail.scan);
      if (actual !== key && detail.items.length === 0) {
        const fallback = await fetchSection(id, actual, 0, SECTION_PAGE);
        setTab(actual);
        setRun(fallback.scan);
        setSections({
          ...emptySections(),
          [actual]: { items: fallback.items, page: fallback.page, loading: false },
        });
        return fallback;
      }
      setRun(detail.scan);
      setSections({
        ...emptySections(),
        [key]: { items: detail.items, page: detail.page, loading: false },
      });
      return detail;
    },
    [fetchSection],
  );

  const loadSettings = useCallback(async () => {
    try {
      const answer = await api<SettingsResponse>("/api/settings");
      setSettings(answer.settings);
    } catch {
      // A settings read is a convenience here: without it the field still falls
      // back to the configured template, it just cannot name it.
      setSettings([]);
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  useEffect(() => {
    void (async () => {
      const scans = await loadHistory();
      const latest = scans[0];
      // A running scan is opened too. A first scan of a real collection takes
      // long enough that somebody will reload the page in the middle of it, and
      // "No scan has been read yet" beside a scan that is visibly working reads
      // as broken. Opening it costs one request and the follow below keeps it
      // current.
      if (latest !== undefined) {
        await openScan(latest.id, latest).catch((failure: unknown) =>
          setError(errorText(failure)),
        );
      }
    })();
  }, [loadHistory, openScan]);

  /**
   * Follow a running scan until it is finished.
   *
   * The panel used to poll inside the click handler that started a scan, so a
   * reload lost the follow and the preview sat still while the walk went on.
   * Polling belongs to the *view*: whichever scan is open and running is
   * followed, whether it was started here or an hour ago from a terminal.
   */
  useEffect(() => {
    const running = run !== null && run.state === "running" ? run.id : null;
    if (running === null || following.current === running) return;
    following.current = running;
    let cancelled = false;
    void (async () => {
      let current = run;
      let failures = 0;
      while (!cancelled && current !== null && !terminal(current.state)) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        if (cancelled) return;
        const key = tabRef.current;
        const loaded = sectionsRef.current[key].items.length;
        try {
          // One request refreshes the run view *and* the tab a person is
          // looking at. The limit covers what is already on screen, so a loaded
          // page is not replaced by a shorter one mid-walk.
          const detail = await fetchSection(
            running,
            key,
            0,
            Math.min(MAX_PAGE, Math.max(SECTION_PAGE, loaded)),
          );
          current = detail.scan;
          setRun(detail.scan);
          setSections((previous) => ({
            ...previous,
            [key]: { items: detail.items, page: detail.page, loading: false },
          }));
          // Keep the history row in step with the preview it names. Without
          // this the row says "running · 0" beside a panel reading 500, and
          // the stale number is the one a person is looking at.
          setHistory((rows) =>
            rows.map((row) => (row.id === running ? { ...row, ...detail.scan } : row)),
          );
          failures = 0;
        } catch (failure) {
          // A server that restarted mid-scan answers with an error until it is
          // back; a few misses are normal and a permanent loop of them is not.
          failures += 1;
          if (failures >= 5) {
            setError(errorText(failure));
            break;
          }
        }
      }
      if (!cancelled) {
        // The walk is over: drop the sections loaded mid-run so opening one
        // later reads the finished rows instead of a slice from the middle.
        const active = tabRef.current;
        setSections((previous) => ({ ...emptySections(), [active]: previous[active] }));
        await loadHistory();
        if (!cancelled && current?.state === "done") onAdopted();
      }
    })().finally(() => {
      if (following.current === running) following.current = null;
    });
    return () => {
      cancelled = true;
    };
    // Only the identity and the state are dependencies: every poll replaces the
    // scan object, and re-running the effect on that would restart the wait.
  }, [run?.id, run?.state, fetchSection, loadHistory]);

  function openRun(next: LibraryScanView): void {
    setBusy(true);
    setError(null);
    void openScan(next.id, next)
      .catch((failure: unknown) => setError(errorText(failure)))
      .finally(() => setBusy(false));
  }

  function chooseSection(key: SectionKey): void {
    setTab(key);
    if (run === null) return;
    if (sections[key].page !== null || sections[key].loading) return;
    setSections((previous) => ({ ...previous, [key]: { ...previous[key], loading: true } }));
    void fetchSection(run.id, key, 0, SECTION_PAGE)
      .then((detail) => {
        setRun(detail.scan);
        setSections((previous) => ({
          ...previous,
          [key]: { items: detail.items, page: detail.page, loading: false },
        }));
      })
      .catch((failure: unknown) => {
        setError(errorText(failure));
        setSections((previous) => ({ ...previous, [key]: { ...previous[key], loading: false } }));
      });
  }

  useEffect(() => {
    if (attention) chooseSection("unmatched");
    // Load once per run or when entering the Unidentified files view.
  }, [attention, run?.id]);

  function loadMore(key: SectionKey): void {
    if (run === null) return;
    const section = sections[key];
    const offset = section.items.length;
    setSections((previous) => ({ ...previous, [key]: { ...previous[key], loading: true } }));
    void fetchSection(run.id, key, offset, SECTION_PAGE)
      .then((detail) => {
        setRun(detail.scan);
        setSections((previous) => {
          const seen = new Set(previous[key].items.map((item) => item.id));
          const items = [
            ...previous[key].items,
            ...detail.items.filter((item) => !seen.has(item.id)),
          ];
          return {
            ...previous,
            [key]: { items, page: { ...detail.page, offset }, loading: false },
          };
        });
      })
      .catch((failure: unknown) => {
        setError(errorText(failure));
        setSections((previous) => ({ ...previous, [key]: { ...previous[key], loading: false } }));
      });
  }

  function showOlder(): void {
    historySize.current += HISTORY_PAGE;
    setBusy(true);
    void loadHistory().finally(() => setBusy(false));
  }

  async function start(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const started = await api<LibraryScanStartResponse>("/api/library/scan", {
        method: "POST",
        body: JSON.stringify({
          autoImport: true,
          ...(fingerprint ? { fingerprint: true } : {}),
        }),
      });
      // Open the new scan; the follow effect above takes it from here, so the
      // page keeps updating after a reload.
      await openScan(started.scan.id, started.scan);
      await loadHistory();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  /** Reload the section on screen, for an action that changes its rows. */
  async function refreshActive(id: string): Promise<void> {
    const key = tabRef.current;
    const loaded = sectionsRef.current[key].items.length;
    const detail = await fetchSection(
      id,
      key,
      0,
      Math.min(MAX_PAGE, Math.max(SECTION_PAGE, loaded)),
    );
    setRun(detail.scan);
    setSections((previous) => ({
      ...previous,
      [key]: { items: detail.items, page: detail.page, loading: false },
    }));
  }

  async function organise(dryRun: boolean): Promise<void> {
    if (run === null) return;
    const confirmedIds = new Set(
      sections.confirmed.items.filter((item) => item.confidence === "confirmed").map((item) => item.id),
    );
    const items = [...selected].filter((id) => confirmedIds.has(id));
    if (items.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const plan = await api<OrganisePlanResponse>("/api/library/organise", {
        method: "POST",
        body: JSON.stringify({
          scanId: run.id,
          items,
          dryRun,
          ...(template.trim().length === 0 ? {} : { template: template.trim() }),
          ...(allowBulk ? { allowBulk: true } : {}),
        }),
      });
      setOrganisePlan(plan);
      setUndoPlan(null);
      if (!dryRun) {
        await refreshActive(run.id);
        await loadHistory();
        onAdopted();
      }
      revealResults();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function undo(dryRun: boolean): Promise<void> {
    if (organisePlan?.runId === null || organisePlan?.runId === undefined) return;
    setBusy(true);
    setError(null);
    try {
      const plan = await api<UndoPlanResponse>(
        `/api/library/organise/${encodeURIComponent(organisePlan.runId)}/undo`,
        { method: "POST", body: JSON.stringify({ dryRun }) },
      );
      setUndoPlan(plan);
      if (!dryRun) {
        if (run !== null) await refreshActive(run.id);
        await loadHistory();
        onAdopted();
      }
      revealResults();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function repair(dryRun: boolean): Promise<void> {
    if (run === null) return;
    const musicConfirmed = new Set(
      sections.confirmed.items
        .filter((item) => item.mediaType === "music" && item.confidence === "confirmed")
        .map((item) => item.id),
    );
    const items = [...selected].filter((id) => musicConfirmed.has(id));
    if (items.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const outcome = await api<TagRepairResponse>("/api/library/tag-repair", {
        method: "POST",
        body: JSON.stringify({
          scanId: run.id,
          items,
          dryRun,
          ...(dryRun ? {} : { confirm: true }),
        }),
      });
      setTagRepair(outcome);
      revealResults();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function cancel(): Promise<void> {
    if (run === null) return;
    setBusy(true);
    try {
      await api(`/api/library/scans/${encodeURIComponent(run.id)}/cancel`, { method: "POST" });
      await refreshActive(run.id);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function importAllMatched(): Promise<void> {
    if (run === null) return;
    setBusy(true);
    setError(null);
    setImportResult(null);
    try {
      const outcome = await api<LibraryScanImportResponse>(
        `/api/library/scans/${encodeURIComponent(run.id)}/import`,
        { method: "POST" },
      );
      setImportResult(outcome);
      await refreshActive(run.id);
      await loadHistory();
      onAdopted();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  async function adopt(dryRun: boolean): Promise<void> {
    if (run === null || selected.size === 0) return;
    setBusy(true);
    setError(null);
    try {
      const outcome = await api<LibraryAdoptResponse>("/api/library/adopt", {
        method: "POST",
        body: JSON.stringify({
          scanId: run.id,
          items: [...selected],
          dryRun,
        }),
      });
      setResult(outcome);
      if (!dryRun) {
        await refreshActive(run.id);
        await loadHistory();
        onAdopted();
      }
      revealResults();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  function toggle(id: number): void {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  /**
   * A group is one title: ticking it means "adopt all of these", unticking it
   * means "none of these". A partly ticked group is displayed indeterminate and
   * one more tick selects the rest.
   */
  function toggleGroup(ids: readonly number[]): void {
    setSelected((previous) => {
      const next = new Set(previous);
      const all = ids.every((id) => next.has(id));
      for (const id of ids) {
        if (all) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }

  const running = run?.state === "running";
  const done = run?.state === "done";
  const counts = run?.counts.byConfidence;
  const confirmedTotal = counts?.confirmed ?? 0;
  const possibleTotal = counts?.possible ?? 0;
  const unmatchedTotal = counts?.unmatched ?? 0;
  const musicSelected = sections.confirmed.items.filter(
    (item) => selected.has(item.id) && item.mediaType === "music" && item.confidence === "confirmed",
  ).length;
  const confirmedIds = new Set(
    sections.confirmed.items.filter((item) => item.confidence === "confirmed").map((item) => item.id),
  );
  const organiseSelected = [...selected].filter((id) => confirmedIds.has(id)).length;
  const applied = result !== null && result.dryRun === false;
  const hasSelection = selected.size > 0;
  const hasResults = result !== null || organisePlan !== null || tagRepair !== null;
  const templates = (settings ?? []).filter(
    (setting) =>
      (setting.key.startsWith("media.") && setting.key.includes(".naming.")) ||
      setting.key === "music.write_tags",
  );
  const musicFolderTemplate = templates.find(
    (setting) => setting.key === "media.music.naming.folder_template",
  )?.value;
  const musicFileTemplate = templates.find(
    (setting) => setting.key === "media.music.naming.template",
  )?.value;

  function selectAllConfirmed(): void {
    setSelected(
      new Set(
        sections.confirmed.items
          .filter((item) => item.confidence === "confirmed" && item.subject !== null)
          .map((item) => item.id),
      ),
    );
  }

  function clearSelection(): void {
    setSelected(new Set());
  }

  const onLidarrSaved = useCallback(
    (next: readonly SettingsDescription[] | null): void => {
      if (next !== null) setSettings([...next]);
      else void loadSettings();
    },
    [loadSettings],
  );

  return {
    run,
    sections,
    tab,
    history,
    historyPage,
    selected,
    result,
    importResult,
    fingerprint,
    organisePlan,
    undoPlan,
    tagRepair,
    template,
    settings,
    allowBulk,
    busy,
    error,
    resultsRef,
    running,
    done,
    confirmedTotal,
    possibleTotal,
    unmatchedTotal,
    musicSelected,
    organiseSelected,
    applied,
    hasSelection,
    hasResults,
    templates,
    musicFolderTemplate,
    musicFileTemplate,
    setFingerprint,
    setTemplate,
    setAllowBulk,
    openRun,
    chooseSection,
    loadMore,
    showOlder,
    start,
    organise,
    undo,
    repair,
    cancel,
    importAllMatched,
    adopt,
    toggle,
    toggleGroup,
    selectAllConfirmed,
    revealResults,
    clearSelection,
    onLidarrSaved,
  };
}
