"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { apiJson, errorText } from "../../lib/api";
import { useApi } from "../../lib/useApi";
import { MEDIA_LABELS } from "../../lib/media-quality";
import { isDurationUnit } from "../../lib/duration";
import type {
  SettingsChange,
  SettingsDescription,
  SettingsResponse,
  ValidationError,
} from "../../lib/types";
import { Shell } from "../../components/Shell";
import { SettingsExport } from "../../components/SettingsExport";
import { MediaLabel } from "../../components/media-switcher/MediaSwitcher";
import { EncryptionCard } from "../../components/settings/EncryptionCard";
import {
  ScheduledTasksPanel,
  type JobSettingBinding,
} from "../../components/settings/ScheduledTasksPanel";
import { AccessPanel } from "../../components/settings/AccessPanel";
import { DownloadsPanel } from "../../components/settings/DownloadsPanel";
import { ProvidersPanel } from "../../components/settings/ProvidersPanel";
import { RadioStationsPanel } from "../../components/settings/RadioStationsPanel";
import { suggestRadioLocale } from "../../lib/radio";
import { RecoveryPanel } from "../../components/settings/RecoveryPanel";
import { EventLogPanel } from "../../components/settings/EventLogPanel";
import {
  CATEGORY_ALIASES,
  categoryForSettingKey,
  categoryOf,
  defaultTab,
  isTabFor,
  isTabbedCategory,
  tabForSettingKey,
} from "../../lib/settingsCategories";
import styles from "../../components/settings/settings.module.css";
import { Toggle } from "../../components/controls";
import {
  Button,
  Card,
  Empty,
  ErrorNote,
  Field,
  Loading,
  PageIntro,
  Table,
  ViewSwitcher,
  WarningNote,
  formatDate,
} from "../../components/ui";
import {
  RECOVERY_PANE,
  TOOLS_PANE,
  EVENTS_PANE,
  AUDIT_PANE,
  MORE_PANES,
  categoryTabKey,
  clientProblem,
  compareGroups,
  errorFor,
  groupSubtitle,
  groupTitle,
  isScope,
  sameValue,
  settingLabel,
  visibleTabs,
  type Scope,
  type SettingDraft,
} from "../../components/settings/settings-page-model";
import { SettingRow } from "../../components/settings/SettingRow";
import { AuditValue } from "../../components/settings/AuditValue";

export default function SettingsPage() {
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
    if (category === undefined || !isTabbedCategory(category)) return undefined;
    const stored = categoryTabs[categoryTabKey(scope, category)];
    if (stored !== undefined && isTabFor(category, stored)) return stored;
    return defaultTab(category);
  }

  function writeSettingsUrl(
    scope: Scope,
    category: string | undefined,
    tab: string | undefined,
    query: string = linkedQuery,
  ): void {
    const url = new URL(window.location.href);
    url.searchParams.set("scope", scope);
    if (category !== undefined && category !== "") url.searchParams.set("category", category);
    else url.searchParams.delete("category");
    if (tab !== undefined && tab !== "") url.searchParams.set("tab", tab);
    else url.searchParams.delete("tab");
    if (category === "providers" && query !== "") url.searchParams.set("q", query);
    else url.searchParams.delete("q");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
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
    const url = new URL(window.location.href);
    const requestedScope = url.searchParams.get("scope");
    const requestedCategory = url.searchParams.get("category");
    const requestedTab = url.searchParams.get("tab");
    const requestedQuery = url.searchParams.get("q");
    const requestedSetting = /^#setting-(.+)$/.exec(url.hash)?.[1] ?? null;
    if (
      requestedScope === null &&
      requestedCategory === null &&
      requestedTab === null &&
      requestedQuery === null &&
      requestedSetting === null
    ) {
      return;
    }
    if (requestedQuery !== null) setLinkedQuery(requestedQuery);
    const scope: Scope = isScope(requestedScope) ? requestedScope : "shared";
    if (isScope(requestedScope)) setTab(requestedScope);
    let category = requestedCategory;
    let tab: string | null = null;
    if (category === "artwork") category = "metadata";
    if (category === "metrics") category = "logs";
    if (category !== null) {
      const alias = CATEGORY_ALIASES[category];
      if (alias !== undefined) {
        category = alias.category;
        tab = alias.tab;
      }
    } else if (requestedSetting !== null) {
      const resolved = categoryForSettingKey(requestedSetting);
      if (resolved !== null) {
        category = resolved.category;
        tab = resolved.tab;
      }
    }
    if (category !== null && isTabbedCategory(category)) {
      const keyTab = requestedSetting === null ? null : tabForSettingKey(category, requestedSetting);
      if (keyTab !== null) tab = keyTab;
      else if (requestedTab !== null && isTabFor(category, requestedTab)) tab = requestedTab;
    }
    if (category !== null) {
      setCategories((current) => ({ ...current, [scope]: category }));
      if (tab !== null && isTabbedCategory(category)) {
        const validTab = isTabFor(category, tab) ? tab : defaultTab(category);
        setCategoryTabs((current) => ({
          ...current,
          [categoryTabKey(scope, category)]: validTab,
        }));
      }
    }
    writeSettingsUrl(scope, category ?? undefined, tab ?? undefined, requestedQuery ?? "");
    if (requestedSetting !== null) setFocusTarget({ key: requestedSetting });
  }, []);

  // Read clean rows from the latest payload. A write response supplies the
  // new baseline while the GET is in flight; neither replaces local drafts.
  // A hidden leaf has a dedicated editor where it is consumed, not a row here.
  const all = (
    acknowledged !== null && acknowledged.previous === settings.data
      ? acknowledged.settings
      : settings.data?.settings ?? []
  ).filter(
    (setting) =>
      setting.hidden !== true &&
      !(setting.scope === "shared" && setting.group === "lookups") &&
      // The guard switch has one control: the confirm-button card in Access.
      setting.key !== "auth.enabled",
  );
  const draftFor = (setting: SettingsDescription): SettingDraft =>
    drafts[setting.key] ?? { value: setting.value, text: undefined };
  const radioStationsSetting = all.find((setting) => setting.key === "radio.stations");
  const radioLabelsSetting = all.find((setting) => setting.key === "radio.station_labels");
  const radioPanelReady = radioStationsSetting !== undefined && radioLabelsSetting !== undefined;
  const stringDraft = (setting: SettingsDescription | undefined): string => {
    if (setting === undefined) return "";
    const value = draftFor(setting).value;
    return typeof value === "string" ? value : "";
  };
  const radioLocale = suggestRadioLocale({
    radioCountry: stringDraft(all.find((setting) => setting.key === "radio.country")),
    radioLanguage: stringDraft(all.find((setting) => setting.key === "radio.language")),
    discoverRegion: stringDraft(all.find((setting) => setting.key === "discover.region")),
    discoverLanguage: stringDraft(all.find((setting) => setting.key === "discover.language")),
  });

  const dirty: { setting: SettingsDescription; draft: SettingDraft }[] = [];
  const invalid = new Set<string>();

  for (const setting of all) {
    const draft = draftFor(setting);
    const problem = clientProblem(setting, draft.value, draft.text, draft.durationUnit);
    if (problem !== null) {
      invalid.add(setting.key);
      continue;
    }
    if (!sameValue(draft.value, setting.value)) dirty.push({ setting, draft });
  }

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
    const blankSecret = setting.writeOnly === true && typeof value === "string" && value.trim() === "";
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
  // "Changed" means "differs from the default", which is a stored override OR an
  // unsaved edit — comparing the draft to the wire value alone answered the
  // wrong question (it is always equal just after a load).
  const isChanged = (setting: SettingsDescription): boolean =>
    setting.isOverride || (
      drafts[setting.key] !== undefined &&
      (invalid.has(setting.key) || !sameValue(draftFor(setting).value, setting.value))
    );
  const changedCount = inScope.filter(isChanged).length;
  const query = filter.trim();
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const filtering = terms.length > 0 || changedOnly;
  // A category can fold several stored groups (Providers holds indexers, metadata
  // services and servers; Downloads holds its policy and the client views).
  const settingCategories = [
    ...new Set(inScope.map((setting) => categoryOf(setting.scope, setting.group))),
  ].sort(compareGroups);
  // Providers and Downloads own panels as well as settings rows (clients,
  // lookups, media servers); keep both reachable on Shared even when this
  // payload carries no visible leaf for them.
  const scopeGroups = [
    ...new Set([
      ...settingCategories,
      ...(activeTab === "shared" && settings.data !== null ? ["providers", "downloads"] : []),
    ]),
  ].sort(compareGroups);
  const defaultCategory = settingCategories[0];
  const selected = categories[activeTab];
  // A token with only the `tokens` grant cannot read /api/settings, but it can
  // still manage tokens and read the guard status. The Access deep link renders
  // its panel without the rest of Settings rather than an empty error card.
  const showingAccessOnly = settings.data === null && activeTab === "shared" && selected === "auth";
  const selectedPane = MORE_PANES.some((pane) => pane.id === selected);
  const activeCategory =
    selected !== undefined && (selectedPane || scopeGroups.includes(selected))
      ? selected
      : defaultCategory;
  const showingTools = !filtering && activeCategory === TOOLS_PANE;
  const showingRecovery = !filtering && activeCategory === RECOVERY_PANE;
  const showingEvents = !filtering && activeCategory === EVENTS_PANE;
  const showingAudit = !filtering && activeCategory === AUDIT_PANE;
  const showingTabbedCategory =
    !filtering &&
    settings.data !== null &&
    activeCategory !== undefined &&
    isTabbedCategory(activeCategory);
  const scopeLabel = tabs.find((entry) => entry.id === activeTab)?.label ?? activeTab;
  const visible = inScope.filter((setting) => {
    if (!filtering) return categoryOf(setting.scope, setting.group) === activeCategory;
    if (changedOnly && !isChanged(setting)) return false;
    const category = categoryOf(setting.scope, setting.group);
    const haystack = [
      settingLabel(setting),
      groupTitle(setting.group, activeTab),
      groupTitle(category, activeTab),
      setting.key,
      setting.help,
    ].join(" ").toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
  const visibleKeys = new Set(visible.map(({ key }) => key));

  // List, map and tier controls own in-progress input (an unadded chip, an
  // invalid JSON draft or tier drag state), so keep those editors mounted once
  // opened.
  const newEditors = visible.filter(({ group, kind, key }) =>
    group !== "taste" &&
    (kind === "list" || kind === "map" || kind === "tiers") &&
    !retainedEditors.has(key),
  );
  if (newEditors.length > 0) {
    setRetainedEditors(new Set([...retainedEditors, ...newEditors.map(({ key }) => key)]));
  }
  const renderedCategories = new Map<string, { category: string; scope: Scope; rows: SettingsDescription[] }>();
  for (const setting of all) {
    if (!visibleKeys.has(setting.key) && !retainedEditors.has(setting.key)) continue;
    const { scope, group } = setting;
    const category = categoryOf(scope, group);
    const categoryId = `${scope}-${category}`;
    const entry = renderedCategories.get(categoryId);
    if (entry === undefined) renderedCategories.set(categoryId, { scope, category, rows: [setting] });
    else entry.rows.push(setting);
  }
  const sortedCategories = [...renderedCategories].sort(([, a], [, b]) => compareGroups(a.category, b.category));

  function clearFilters(): void {
    setFilter("");
    setChangedOnly(false);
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

  const hiddenInvalid = all.filter(({ key }) => invalid.has(key) && !visibleKeys.has(key));
  const firstHiddenInvalid = hiddenInvalid.find(({ scope }) => tabs.some(({ id }) => id === scope));

  function showInvalid(): void {
    if (firstHiddenInvalid === undefined) return;
    const { scope, group, key } = firstHiddenInvalid;
    clearFilters();
    const category = categoryOf(scope, group);
    openCategory(scope, category);
    if (isTabbedCategory(category)) {
      const tab = tabForSettingKey(category, key) ?? defaultTab(category);
      setCategoryTab(scope, category, tab);
    }
    setFocusTarget({ key });
  }

  function settingRow(setting: SettingsDescription): ReactNode {
    const draft = draftFor(setting);
    return (
      <div className={styles.rowSlot} key={setting.key}>
        <SettingRow
          setting={setting}
          draft={draft.value}
          text={draft.text}
          durationUnit={draft.durationUnit}
          busy={busy}
          serverError={errorFor(setting.key, errors)}
          clientError={clientProblem(setting, draft.value, draft.text, draft.durationUnit)}
          onChange={(value, nextText, nextUnit) => change(setting, value, nextText, nextUnit)}
          onReset={() => void reset(setting)}
          onOpenRecovery={() => openCategory(activeTab, RECOVERY_PANE)}
        />
      </div>
    );
  }

  function settingSlot(setting: SettingsDescription): ReactNode {
    const draft = draftFor(setting);
    return (
      <div
        className={styles.rowSlot}
        key={setting.key}
        hidden={!visibleKeys.has(setting.key)}
      >
        <SettingRow
          setting={setting}
          draft={draft.value}
          text={draft.text}
          durationUnit={draft.durationUnit}
          busy={busy}
          serverError={errorFor(setting.key, errors)}
          clientError={clientProblem(setting, draft.value, draft.text, draft.durationUnit)}
          onChange={(value, nextText, nextUnit) => change(setting, value, nextText, nextUnit)}
          onReset={() => void reset(setting)}
          onOpenRecovery={() => openCategory(activeTab, RECOVERY_PANE)}
        />
      </div>
    );
  }

  function jobSetting(setting: SettingsDescription): JobSettingBinding {
    const draft = draftFor(setting);
    return {
      setting,
      label: settingLabel(setting),
      value: draft.value,
      text: draft.text,
      durationUnit: draft.durationUnit,
      error:
        clientProblem(setting, draft.value, draft.text, draft.durationUnit) ??
        errorFor(setting.key, errors),
      dirty: !sameValue(draft.value, setting.value),
      busy,
      onChange: (value, nextText, nextUnit) => change(setting, value, nextText, nextUnit),
      onReset: () => void reset(setting),
    };
  }

  return (
    <Shell
      title="Settings"
      subtitle="Change how this server behaves"
      actions={
        <Button
          variant="primary"
          small
          onClick={() => void save()}
          disabled={busy || dirty.length === 0 || invalid.size > 0}
        >
          {busy ? "Saving…" : `Save${dirty.length > 0 ? ` (${dirty.length})` : ""}`}
        </Button>
      }
    >
      <PageIntro>
        Choose what to configure, then open a category. Default values stay visible when you
        change them. For a first install, start with <Link href="/setup">Setup</Link>.
      </PageIntro>

      <ViewSwitcher label="Settings scopes">
        {tabs.map((entry) => (
          <button
            key={entry.id}
            type="button"
            className={`tab${activeTab === entry.id ? " active" : ""}`}
            aria-pressed={activeTab === entry.id}
            onClick={() => chooseScope(entry.id)}
          >
            {entry.id === "shared" ? entry.label : <MediaLabel scope={entry.id} />}
          </button>
        ))}
      </ViewSwitcher>

      {requestedScopeDisabled && (
        <WarningNote title={`${MEDIA_LABELS[tab]} is not enabled`}>
          Enable this media type in <Link href="/setup">Setup</Link> or Settings → Media before
          opening its settings.
        </WarningNote>
      )}

      {message !== null && (
        <div className={`${styles.success} card`} role="status">
          <div className="card-body small">{message}</div>
        </div>
      )}

      {errors.length > 0 && (
        <ErrorNote>
          <strong>Nothing was written.</strong> These values need attention:
          <ul style={{ margin: "6px 0 0 18px" }}>
            {errors.map((error, index) => (
              <li key={`${error.path}-${index}`}>
                <span className="mono">{error.path}</span> — {error.message}
              </li>
            ))}
          </ul>
        </ErrorNote>
      )}

      {settings.error !== null && !showingAccessOnly && <ErrorNote>{settings.error}</ErrorNote>}

      {hiddenInvalid.length > 0 && (
        <ErrorNote>
          {hiddenInvalid.length === 1
            ? "One setting outside this view needs attention before you can save."
            : `${hiddenInvalid.length} settings outside this view need attention before you can save.`}
          {firstHiddenInvalid !== undefined && (
            <Button small variant="ghost" onClick={showInvalid}>
              Show {settingLabel(firstHiddenInvalid)}
            </Button>
          )}
        </ErrorNote>
      )}

      {settings.data === null ? (
        settings.loading ? (
          <Loading />
        ) : showingAccessOnly ? (
          <div className={`${styles.workspace} stack`}>
            <div className="small muted">
              Settings could not be read with this token, so only Access is shown. Everything else
              needs a token with read or settings access.
            </div>
            <div className={`${styles.category} stack`}>
              <AccessPanel settings={[]} renderSetting={() => null} />
            </div>
          </div>
        ) : (
          <Empty title="Settings unavailable" />
        )
      ) : (
        <div className={`${styles.workspace} stack`}>
          <div className={`${styles.filters} toolbar`}>
            <Field label="Find a setting">
              <input
                className="input"
                type="search"
                ref={searchInput}
                value={filter}
                placeholder="output, retention, seeders…"
                onChange={(event) => setFilter(event.target.value)}
              />
            </Field>
            <Toggle
              label="Changed only"
              checked={changedOnly}
              onChange={setChangedOnly}
              hint={`${changedCount} changed in ${scopeLabel}`}
            />
            {filtering && (
              <Button
                small
                variant="ghost"
                onClick={() => {
                  clearFilters();
                  searchInput.current?.focus();
                }}
              >
                Clear filters
              </Button>
            )}
          </div>

          <div className={filtering ? undefined : styles.layout}>
            {!filtering && (
              <nav className={`${styles.categories} card`} aria-label="Settings categories">
                <h2 className={styles.categoriesTitle}>Categories</h2>
                <ul>
                  {scopeGroups.map((group) => {
                    const rows = inScope.filter(
                      (setting) => categoryOf(setting.scope, setting.group) === group,
                    );
                    const needsAttention = rows.some(({ key }) => invalid.has(key) || errorFor(key, errors) !== null);
                    const hasChanges = rows.some(isChanged);
                    return (
                      <li key={group}>
                        <button
                          type="button"
                          className={styles.categoryButton}
                          aria-current={group === activeCategory ? "true" : undefined}
                          onClick={() => openCategory(activeTab, group)}
                        >
                          <span>{groupTitle(group, activeTab)}</span>
                          {needsAttention ? (
                            <span className={`${styles.categoryNote} field-error`}>Needs attention</span>
                          ) : hasChanges ? (
                            <span className={`${styles.categoryNote} muted`}>Changed</span>
                          ) : null}
                        </button>
                      </li>
                    );
                  })}
                  {scopeGroups.length > 0 && (
                    <li className={styles.categoryDivider} aria-hidden="true" />
                  )}
                  {MORE_PANES.map((pane) => (
                    <li key={pane.id}>
                      <button
                        type="button"
                        className={styles.categoryButton}
                        aria-current={activeCategory === pane.id ? "true" : undefined}
                        onClick={() => openCategory(activeTab, pane.id)}
                      >
                        <span>{pane.label}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </nav>
            )}

            <div className={`${styles.content} stack`}>
              {filtering && inScope.length > 0 && (
                <p className="muted" role="status">
                  {visible.length} {changedOnly ? "changed " : ""}
                  {visible.length === 1 ? "setting" : "settings"} in {scopeLabel}
                  {query === "" ? "" : ` matching “${query}”`}
                </p>
              )}
              {!filtering && activeCategory === "providers" && activeTab === "shared" && (
                <div className={styles.category}>
                  <ProvidersPanel
                    activeTab={selectedCategoryTab(activeTab, "providers") ?? defaultTab("providers")}
                    onTabChange={(tab) => setCategoryTab(activeTab, "providers", tab)}
                    rows={inScope.filter(
                      (setting) => categoryOf(setting.scope, setting.group) === "providers",
                    )}
                    renderSetting={settingRow}
                    initialQuery={linkedQuery}
                    onSettingsSaved={() => history.reload()}
                  />
                </div>
              )}
              {!filtering && activeCategory === "downloads" && activeTab === "shared" && (
                <div className={styles.category}>
                  <DownloadsPanel
                    activeTab={selectedCategoryTab(activeTab, "downloads") ?? defaultTab("downloads")}
                    onTabChange={(tab) => setCategoryTab(activeTab, "downloads", tab)}
                    rows={inScope.filter(
                      (setting) => categoryOf(setting.scope, setting.group) === "downloads",
                    )}
                    renderSetting={settingRow}
                  />
                </div>
              )}
              {sortedCategories.map(([id, { category, scope, rows }]) => {
                const radioGroup = category === "radio" && scope === "music" && radioPanelReady;
                const radioVisible =
                  radioGroup &&
                  (visibleKeys.has("radio.stations") || visibleKeys.has("radio.station_labels"));
                const rowSettings = radioGroup
                  ? rows.filter(
                      (setting) =>
                        setting.key !== "radio.stations" &&
                        setting.key !== "radio.station_labels",
                    )
                  : rows;
                const artworkSettings =
                  category === "metadata" && scope === "shared"
                    ? rows.filter((setting) => setting.group === "artwork")
                    : [];
                const cardRows =
                  artworkSettings.length > 0
                    ? rowSettings.filter((setting) => setting.group !== "artwork")
                    : rowSettings;
                const radioStations = radioStationsSetting === undefined
                  ? undefined
                  : draftFor(radioStationsSetting);
                const radioLabels = radioLabelsSetting === undefined
                  ? undefined
                  : draftFor(radioLabelsSetting);
                const radioErrorParts: string[] = [];
                if (radioStationsSetting !== undefined && radioStations !== undefined) {
                  const problem =
                    clientProblem(radioStationsSetting, radioStations.value, radioStations.text) ??
                    errorFor(radioStationsSetting.key, errors);
                  if (problem !== null) radioErrorParts.push(problem);
                }
                if (radioLabelsSetting !== undefined && radioLabels !== undefined) {
                  const problem =
                    clientProblem(radioLabelsSetting, radioLabels.value, radioLabels.text) ??
                    errorFor(radioLabelsSetting.key, errors);
                  if (problem !== null) radioErrorParts.push(problem);
                }
                const radioError = radioErrorParts.length > 0 ? radioErrorParts.join(" ") : null;
                if (category === "jobs" && scope === "shared" && !filtering) {
                  return (
                    <div className={styles.category} key={id}>
                      <Card title={groupTitle(category, scope)} subtitle={groupSubtitle(category, scope)}>
                        <ScheduledTasksPanel
                          settings={rows}
                          renderSetting={settingRow}
                          jobSetting={jobSetting}
                        />
                      </Card>
                    </div>
                  );
                }
                if (category === "auth" && scope === "shared" && !filtering) {
                  return (
                    <div className={styles.category} key={id}>
                      <AccessPanel settings={rows} renderSetting={settingRow} />
                    </div>
                  );
                }
                if (isTabbedCategory(category) && !filtering) return null;
                return (
                  <div
                    className={styles.category}
                    key={id}
                    hidden={!rows.some(({ key }) => visibleKeys.has(key))}
                  >
                    <Card title={groupTitle(category, scope)} subtitle={groupSubtitle(category, scope)}>
                      {category === "metadata" && scope === "shared" && (
                        <div className={`${styles.tool} row`}>
                          <Link className="button small" href="/library?panel=metadata">
                            Open Metadata &amp; artwork
                          </Link>
                          <span className="small muted">
                            Refresh metadata from TMDB and follow with NFO and artwork writes when
                            the switch below is on; the Write card still previews, applies and
                            undoes standalone writes. The local artwork cache and its cleanup live
                            on the Library page; its settings are below. Banners, clearart, disc
                            art and landscapes need the Fanart.tv key under Providers → Metadata.
                          </span>
                        </div>
                      )}
                      {radioVisible &&
                        radioStationsSetting !== undefined &&
                        radioLabelsSetting !== undefined &&
                        radioStations !== undefined &&
                        radioLabels !== undefined && (
                          <div
                            id="setting-radio.stations"
                            data-setting="radio.stations"
                            data-scope="music"
                          >
                            <span id="setting-radio.station_labels" aria-hidden="true" />
                            <RadioStationsPanel
                              stations={radioStations.value}
                              labels={radioLabels.value}
                              defaults={{
                                stations: radioStationsSetting.default,
                                labels: radioLabelsSetting.default,
                              }}
                              locale={radioLocale}
                              onChange={(stations, labels) => {
                                change(radioStationsSetting, stations);
                                change(radioLabelsSetting, labels);
                              }}
                              onReset={() =>
                                void resetRadio([radioStationsSetting, radioLabelsSetting])
                              }
                              canReset={
                                radioStationsSetting.isOverride || radioLabelsSetting.isOverride
                              }
                              disabled={busy}
                              error={radioError}
                            />
                          </div>
                        )}
                      <div>{cardRows.map(settingSlot)}</div>
                      {artworkSettings.length > 0 && (
                        <div>
                          <div className="divider" />
                          <h3 className="field-label" style={{ marginTop: 0 }}>
                            Artwork cache
                          </h3>
                          <p className="small muted" style={{ marginTop: 0 }}>
                            Provider images cached outside your media folders so pages load
                            posters locally and library writes copy them instead of downloading
                            them again. Status, fetching and pruning are in{" "}
                            <Link href="/library?panel=metadata">Library → Metadata &amp; artwork</Link>.
                          </p>
                          <div>{artworkSettings.map(settingSlot)}</div>
                        </div>
                      )}
                    </Card>
                  </div>
                );
              })}
              {visible.length === 0 &&
                !showingTools &&
                !showingRecovery &&
                !showingEvents &&
                !showingAudit &&
                !showingTabbedCategory && (
                <Card title={`${scopeLabel} settings`}>
                  {inScope.length > 0 ? (
                    <Empty title={query === "" ? "No changed settings" : "Nothing matches"}>
                      {query === ""
                        ? `There are no saved overrides or unsaved edits in ${scopeLabel}.`
                        : changedOnly
                          ? "Try a different search, or turn off Changed only to include defaults."
                          : "Try a different name or key, or switch scopes to search elsewhere."}
                    </Empty>
                  ) : (
                    <Empty
                      title={
                        activeTab === "movie"
                          ? "No movie-specific settings yet"
                          : activeTab === "tv"
                            ? "No TV-specific settings yet"
                            : "No settings in this scope"
                      }
                    >
                      Every setting is shared for now; nothing in this scope is separate yet.
                    </Empty>
                  )}
                </Card>
              )}
              {showingTools && (
                <Card title="Settings tools">
                  <div className="stack">
                    <EncryptionCard />
                    <SettingsExport />
                    <div className={`${styles.tool} row`}>
                      <Link className="button small" href="/setup">Setup wizard</Link>
                      <span className="small muted">
                        Re-run the startup wizard to add roots, a download client or a site. Your
                        settings change only when you save a step.
                      </span>
                    </div>
                    <div className={`${styles.tool} row`}>
                      <Link className="button small" href="/events">Delivery status</Link>
                      <span className="small muted">
                        Check notification delivery or send a test on Events. Configure the webhook
                        and its events in the Notifications category.
                      </span>
                    </div>
                  </div>
                </Card>
              )}
              {showingRecovery && settings.data !== null && (
                <Card
                  title="Recovery"
                  subtitle="Backups kept before disk writes, restore previews, pruning and the recovery action log"
                >
                  <RecoveryPanel
                    settings={settings.data.settings}
                    onSettingsSaved={paneSettingsSaved}
                  />
                </Card>
              )}
              {showingEvents && settings.data !== null && (
                <Card
                  title="Event log"
                  subtitle="Retention, expired rows and manual cleanup for the append-only event stream"
                >
                  <EventLogPanel
                    settings={settings.data.settings}
                    onSettingsSaved={paneSettingsSaved}
                  />
                </Card>
              )}
              {showingAudit && settings.data !== null && (
                <Card
                  title="Audit trail"
                  subtitle="Every saved change and reset, newest first"
                  actions={
                    <Button small variant="ghost" onClick={history.reload}>
                      Refresh
                    </Button>
                  }
                  tight
                >
                  {history.data === null || history.data.changes.length === 0 ? (
                    <Empty title="No settings changes yet" />
                  ) : (
                    <Table label="Settings audit trail">
                      <thead>
                        <tr>
                          <th>When</th>
                          <th>Key</th>
                          <th>By</th>
                          <th>Before</th>
                          <th>After</th>
                        </tr>
                      </thead>
                      <tbody>
                        {history.data.changes.map((change) => (
                          <tr key={change.id}>
                            <td className="small nowrap">{formatDate(change.at)}</td>
                            <td className="mono small">{change.key}</td>
                            <td className="mono small">{change.by}</td>
                            <td className="mono small faint"><AuditValue value={change.before} /></td>
                            <td className="mono small"><AuditValue value={change.after} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </Table>
                  )}
                </Card>
              )}
            </div>
          </div>
        </div>
      )}
    </Shell>
  );
}
