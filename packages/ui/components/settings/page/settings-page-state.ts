"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { apiJson, errorText } from "../../../lib/api";
import { isDurationUnit } from "../../../lib/duration";
import { MEDIA_LABELS } from "../../../lib/media-quality";
import { useApi } from "../../../lib/useApi";
import type {
  SettingsChange,
  SettingsDescription,
  SettingsResponse,
  ValidationError,
} from "../../../lib/types";
import {
  categoryOf,
  defaultTab,
  isTabbedCategory,
  isTabFor,
  tabForSettingKey,
} from "../../../lib/settingsCategories";
import {
  RECOVERY_PANE,
  categoryTabKey,
  sameValue,
  visibleTabs,
  type Scope,
  type SettingDraft,
} from "../settings-page-model";
import type { SettingsPageView } from "./types";
import {
  draftFor as draftForSetting,
  draftProblems,
  radiosSectionSettings,
  deriveSettingsView,
  newEditorKeys,
  radioLocaleFor,
  renderedCategories,
  resolveSettingsLocation,
  selectCategoryTab,
  settingsUrl,
  visibleSettings,
} from "./view-model";
import {
  jobSettingBinding,
  renderSettingRow,
  renderSettingSlot,
  type SettingRenderContext,
} from "./setting-renderers";
import type { JobSettingBinding } from "../ScheduledTasksPanel";

export function useSettingsPage() {
  const [tab, setTab] = useState<Scope>("shared");
  const settings = useApi<SettingsResponse>("/api/settings");
  const history = useApi<{ changes: SettingsChange[] }>("/api/settings/history?limit=15");

  const tabs = visibleTabs(settings.data);
  // A disabled type can be the selected tab: the switch is changed on `/setup`
  // or by the CLI while this page is open, and the payload then arrives without
  // it. Falling back rather than clearing the state keeps `tab` a preference
  // instead of a second source of truth about what exists.
  const activeTab: Scope = tabs.some((entry) => entry.id === tab) ? tab : "shared";
  const requestedScopeDisabled =
    settings.data !== null && tab !== "shared" && !tabs.some((entry) => entry.id === tab);

  const [drafts, setDrafts] = useState<Record<string, SettingDraft>>({});
  const [acknowledged, setAcknowledged] = useState<{
    previous: SettingsResponse;
    settings: SettingsDescription[];
  } | null>(null);
  const [errors, setErrors] = useState<ValidationError[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState("");
  const [changedOnly, setChangedOnly] = useState(false);
  const [categories, setCategories] = useState<Partial<Record<Scope, string>>>({});
  const [categoryTabs, setCategoryTabs] = useState<Partial<Record<string, string>>>({});
  const [linkedQuery, setLinkedQuery] = useState("");
  const [retainedEditors, setRetainedEditors] = useState<ReadonlySet<string>>(new Set());
  const [focusTarget, setFocusTarget] = useState<{ key: string } | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);

  function selectedCategoryTab(scope: Scope, category: string | undefined): string | undefined {
    return selectCategoryTab(categoryTabs, scope, category);
  }

  function writeSettingsUrl(
    scope: Scope,
    category: string | undefined,
    tab: string | undefined,
    query: string = linkedQuery,
  ): void {
    window.history.replaceState(
      null,
      "",
      settingsUrl(window.location.href, scope, category, tab, query),
    );
  }

  function setCategoryTab(scope: Scope, category: string, tab: string): void {
    if (!isTabbedCategory(category)) return;
    const valid = isTabFor(category, tab) ? tab : defaultTab(category);
    setCategoryTabs((current) => ({ ...current, [categoryTabKey(scope, category)]: valid }));
    writeSettingsUrl(scope, category, valid);
  }

  useEffect(() => {
    if (focusTarget === null) return;
    const target = document.getElementById(`setting-${focusTarget.key}`);
    if (target === null) {
      if (settings.data !== null) setFocusTarget(null);
      return;
    }
    const control = target.querySelector<HTMLElement>('input, select, textarea, [role="switch"]');
    if (control === null) {
      setFocusTarget(null);
      return;
    }
    control.focus();
    target.scrollIntoView?.({ block: "center" });
    setFocusTarget(null);
  }, [focusTarget, activeTab, categories, categoryTabs, settings.data]);

  // Settings links carry ?scope=...&category=..., and the quality and wanted
  // shortcuts land on ?scope=movie&category=media with a setting hash. Apply
  // the query once and rewrite it to the canonical keys, so a reload or a
  // copied URL opens the same scope, category and tab.
  useEffect(() => {
    const location = resolveSettingsLocation(window.location.href);
    if (location === null) return;
    if (location.query !== null) setLinkedQuery(location.query);
    if (location.scopeRequested) setTab(location.scope);
    const category = location.category;
    if (category !== undefined) {
      setCategories((current) => ({ ...current, [location.scope]: category }));
      if (location.tab !== undefined && isTabbedCategory(category)) {
        const validTab = isTabFor(category, location.tab) ? location.tab : defaultTab(category);
        const tabKey = categoryTabKey(location.scope, category);
        setCategoryTabs((current) => ({ ...current, [tabKey]: validTab }));
      }
    }
    writeSettingsUrl(location.scope, location.category, location.tab, location.query ?? "");
    if (location.setting !== null) setFocusTarget({ key: location.setting });
  }, []);

  const all = visibleSettings(acknowledged, settings.data);
  const draftFor = (setting: SettingsDescription): SettingDraft =>
    draftForSetting(drafts, setting);
  const { radioStationsSetting, radioLabelsSetting } = radiosSectionSettings(all);
  const radioLocale = radioLocaleFor(all, drafts);

  const { dirty, invalid } = draftProblems(all, drafts);

  function change(
    setting: SettingsDescription,
    value: unknown,
    text?: string,
    durationUnit?: string,
  ): void {
    // A duration's draft text is an amount in its chosen unit, not the stored
    // number, so comparing it to `value` would drop the unit the person picked.
    const isSaved = isDurationUnit(setting.unit)
      ? false
      : sameValue(value, setting.value) && (text === undefined || text === String(value));
    // A blank password field is untouched, not an instruction to clear.
    const blankSecret =
      setting.writeOnly === true && typeof value === "string" && value.trim() === "";
    setDrafts((current) => {
      const next = { ...current };
      if (isSaved || blankSecret) delete next[setting.key];
      else next[setting.key] = { value, text, durationUnit };
      return next;
    });
    setErrors([]);
  }

  function accept(
    rows: SettingsDescription[] | undefined,
    submitted: readonly { key: string; draft: SettingDraft | undefined }[],
  ): void {
    if (rows !== undefined && settings.data !== null) {
      setAcknowledged({ previous: settings.data, settings: rows });
    }
    setDrafts((current) => {
      const next = { ...current };
      for (const { key, draft } of submitted) {
        if (next[key] === draft) delete next[key];
      }
      return next;
    });
    settings.reload();
    history.reload();
  }

  async function save(): Promise<void> {
    setBusy(true);
    setErrors([]);
    setMessage(null);

    try {
      const updates = dirty.map(({ setting, draft }) => ({
        key: setting.key,
        value: draft.value,
      }));
      const result = await apiJson<{ changed: string[]; settings?: SettingsDescription[] }>(
        "/api/settings",
        "PATCH",
        { updates },
      );
      accept(result.settings, dirty.map(({ setting, draft }) => ({ key: setting.key, draft })));
      setMessage(`Saved ${result.changed.length} setting${result.changed.length === 1 ? "" : "s"}.`);
    } catch (failure) {
      if (failure instanceof Error && "details" in failure) {
        const details = (failure as { details?: ValidationError[] }).details;
        if (Array.isArray(details)) setErrors(details);
      }
      setErrors((current) =>
        current.length > 0 ? current : [{ path: "request", message: errorText(failure) }],
      );
    } finally {
      setBusy(false);
    }
  }

  async function reset(setting: SettingsDescription): Promise<void> {
    const { key } = setting;
    setBusy(true);
    setErrors([]);
    setMessage(null);

    try {
      const result = await apiJson<{ settings?: SettingsDescription[] }>(
        `/api/settings/${encodeURIComponent(key)}`,
        "DELETE",
        {},
      );
      accept(result.settings, [{ key, draft: drafts[key] }]);
      setMessage(setting.writeOnly === true ? `Cleared ${key}.` : `Reset ${key} to its default.`);
    } catch (failure) {
      setErrors([{ path: key, message: errorText(failure) }]);
    } finally {
      setBusy(false);
    }
  }

  async function resetRadio(rows: readonly SettingsDescription[]): Promise<void> {
    const keys = rows.filter((row) => row.isOverride).map((row) => row.key);
    if (keys.length === 0) return;
    setBusy(true);
    setErrors([]);
    setMessage(null);

    try {
      let latest: SettingsDescription[] | undefined;
      for (const key of keys) {
        const result = await apiJson<{ settings?: SettingsDescription[] }>(
          `/api/settings/${encodeURIComponent(key)}`,
          "DELETE",
          {},
        );
        latest = result.settings;
      }
      accept(
        latest,
        keys.map((key) => ({ key, draft: drafts[key] })),
      );
      setMessage("Reset radio stations to their defaults.");
    } catch (failure) {
      setErrors([{ path: keys[0] ?? "radio.stations", message: errorText(failure) }]);
    } finally {
      setBusy(false);
    }
  }

  const inScope = all.filter((setting) => setting.scope === activeTab);
  const derived = deriveSettingsView({
    inScope,
    activeTab,
    selectedCategory: categories[activeTab],
    hasData: settings.data !== null,
    drafts,
    invalid,
    filter,
    changedOnly,
  });
  const scopeLabel = tabs.find((entry) => entry.id === activeTab)?.label ?? activeTab;

  const newEditors = newEditorKeys(derived.visible, retainedEditors);
  if (newEditors.length > 0) {
    setRetainedEditors(new Set([...retainedEditors, ...newEditors]));
  }
  const sortedCategories = renderedCategories(all, derived.visibleKeys, retainedEditors);

  function clearFilters(): void {
    setFilter("");
    setChangedOnly(false);
  }

  function clearFiltersAndFocus(): void {
    clearFilters();
    searchInput.current?.focus();
  }

  function openCategory(scope: Scope, category: string): void {
    setTab(scope);
    setCategories((current) => ({ ...current, [scope]: category }));
    const categoryTab = isTabbedCategory(category)
      ? (categoryTabs[categoryTabKey(scope, category)] ?? defaultTab(category))
      : undefined;
    writeSettingsUrl(scope, category, categoryTab);
  }

  function chooseScope(scope: Scope): void {
    if (scope === tab) return;
    setTab(scope);
    const category = categories[scope];
    const categoryTab =
      category !== undefined && isTabbedCategory(category)
        ? (categoryTabs[categoryTabKey(scope, category)] ?? defaultTab(category))
        : undefined;
    writeSettingsUrl(scope, category, categoryTab);
  }

  function paneSettingsSaved(rows?: readonly SettingsDescription[]): void {
    if (rows !== undefined && settings.data !== null) {
      setAcknowledged({ previous: settings.data, settings: [...rows] });
    }
    settings.reload();
    history.reload();
  }

  const hiddenInvalid = all.filter(
    ({ key }) => invalid.has(key) && !derived.visibleKeys.has(key),
  );
  const firstHiddenInvalid = hiddenInvalid.find(({ scope }) =>
    tabs.some(({ id }) => id === scope),
  );

  function showInvalid(): void {
    if (firstHiddenInvalid === undefined) return;
    const { scope, group, key } = firstHiddenInvalid;
    clearFilters();
    const category = categoryOf(scope, group);
    openCategory(scope, category);
    if (isTabbedCategory(category)) {
      const categoryTab = tabForSettingKey(category, key) ?? defaultTab(category);
      setCategoryTab(scope, category, categoryTab);
    }
    setFocusTarget({ key });
  }

  const rowContext: SettingRenderContext = {
    drafts,
    visibleKeys: derived.visibleKeys,
    busy,
    errors,
    onChange: change,
    onReset: (setting: SettingsDescription) => void reset(setting),
    onOpenRecovery: () => openCategory(activeTab, RECOVERY_PANE),
  };
  const renderSetting = (setting: SettingsDescription): ReactNode =>
    renderSettingRow(rowContext, setting);
  const renderSlot = (setting: SettingsDescription): ReactNode =>
    renderSettingSlot(rowContext, setting);
  const jobSetting = (setting: SettingsDescription): JobSettingBinding =>
    jobSettingBinding(rowContext, setting);

  const view: SettingsPageView = {
    activeTab,
    scopeLabel,
    changedOnly,
    changedCount: derived.changedCount,
    query: derived.query,
    filtering: derived.filtering,
    inScope,
    visible: derived.visible,
    visibleKeys: derived.visibleKeys,
    invalid,
    scopeGroups: derived.scopeGroups,
    activeCategory: derived.activeCategory,
    showingAccessOnly: derived.showingAccessOnly,
    showingTools: derived.showingTools,
    showingRecovery: derived.showingRecovery,
    showingEvents: derived.showingEvents,
    showingAudit: derived.showingAudit,
    showingTabbedCategory: derived.showingTabbedCategory,
    drafts,
    errors,
    busy,
    radioLocale,
    radioStationsSetting,
    radioLabelsSetting,
    linkedQuery,
    categoryTabs,
    draftFor,
    selectedCategoryTab,
    change,
    reset: (setting) => void reset(setting),
    resetRadio: (rows) => void resetRadio(rows),
    openCategory,
    setCategoryTab,
    reloadHistory: history.reload,
    onSettingsSaved: paneSettingsSaved,
    renderSetting,
    renderSlot,
    jobSetting,
  };

  const disabledScope = requestedScopeDisabled ? MEDIA_LABELS[tab] : null;

  return {
    settings,
    history,
    tabs,
    activeTab,
    disabledScope,
    message,
    errors,
    busy,
    searchInput,
    filter,
    setFilter,
    changedOnly,
    setChangedOnly,
    dirtyCount: dirty.length,
    invalidCount: invalid.size,
    save,
    chooseScope,
    clearFiltersAndFocus,
    showInvalid,
    hiddenInvalid,
    firstHiddenInvalid,
    sortedCategories,
    view,
  };
}

export type SettingsPageState = ReturnType<typeof useSettingsPage>;
