import {
  CATEGORY_ALIASES,
  categoryForSettingKey,
  categoryOf,
  defaultTab,
  isTabbedCategory,
  isTabFor,
  tabForSettingKey,
} from "../../../lib/settingsCategories";
import { suggestRadioLocale, type RadioLocaleSuggestion } from "../../../lib/radio";
import type {
  SettingsDescription,
  SettingsResponse,
  ValidationError,
} from "../../../lib/types";
import {
  MORE_PANES,
  AUDIT_PANE,
  EVENTS_PANE,
  RECOVERY_PANE,
  TOOLS_PANE,
  categoryTabKey,
  clientProblem,
  compareGroups,
  errorFor,
  groupTitle,
  isScope,
  sameValue,
  settingLabel,
  type Scope,
  type SettingDraft,
} from "../settings-page-model";

/**
 * Read clean rows from the latest payload. A write response supplies the new
 * baseline while the GET is in flight; neither replaces local drafts. A hidden
 * leaf has a dedicated editor where it is consumed, not a row here.
 */
export function visibleSettings(
  acknowledged: { previous: SettingsResponse; settings: SettingsDescription[] } | null,
  data: SettingsResponse | null,
): SettingsDescription[] {
  return (
    acknowledged !== null && acknowledged.previous === data
      ? acknowledged.settings
      : data?.settings ?? []
  ).filter(
    (setting) =>
      setting.hidden !== true &&
      !(setting.scope === "shared" && setting.group === "lookups") &&
      // The guard switch has one control: the confirm-button card in Access.
      setting.key !== "auth.enabled",
  );
}

export function draftFor(
  drafts: Record<string, SettingDraft>,
  setting: SettingsDescription,
): SettingDraft {
  return drafts[setting.key] ?? { value: setting.value, text: undefined };
}

export function stringDraft(
  all: readonly SettingsDescription[],
  drafts: Record<string, SettingDraft>,
  key: string,
): string {
  const setting = all.find((entry) => entry.key === key);
  if (setting === undefined) return "";
  const value = draftFor(drafts, setting).value;
  return typeof value === "string" ? value : "";
}

export function radioLocaleFor(
  all: readonly SettingsDescription[],
  drafts: Record<string, SettingDraft>,
): RadioLocaleSuggestion {
  return suggestRadioLocale({
    radioCountry: stringDraft(all, drafts, "radio.country"),
    radioLanguage: stringDraft(all, drafts, "radio.language"),
    discoverRegion: stringDraft(all, drafts, "discover.region"),
    discoverLanguage: stringDraft(all, drafts, "discover.language"),
  });
}

export function draftProblems(
  all: readonly SettingsDescription[],
  drafts: Record<string, SettingDraft>,
): { dirty: { setting: SettingsDescription; draft: SettingDraft }[]; invalid: Set<string> } {
  const dirty: { setting: SettingsDescription; draft: SettingDraft }[] = [];
  const invalid = new Set<string>();

  for (const setting of all) {
    const draft = draftFor(drafts, setting);
    const problem = clientProblem(setting, draft.value, draft.text, draft.durationUnit);
    if (problem !== null) {
      invalid.add(setting.key);
      continue;
    }
    if (!sameValue(draft.value, setting.value)) dirty.push({ setting, draft });
  }

  return { dirty, invalid };
}

/**
 * "Changed" means "differs from the default", which is a stored override OR an
 * unsaved edit — comparing the draft to the wire value alone answered the
 * wrong question (it is always equal just after a load).
 */
export function isSettingChanged(
  setting: SettingsDescription,
  drafts: Record<string, SettingDraft>,
  invalid: ReadonlySet<string>,
): boolean {
  return (
    setting.isOverride ||
    (drafts[setting.key] !== undefined &&
      (invalid.has(setting.key) || !sameValue(draftFor(drafts, setting).value, setting.value)))
  );
}

export function radiosSectionSettings(all: readonly SettingsDescription[]): {
  radioStationsSetting: SettingsDescription | undefined;
  radioLabelsSetting: SettingsDescription | undefined;
} {
  return {
    radioStationsSetting: all.find((setting) => setting.key === "radio.stations"),
    radioLabelsSetting: all.find((setting) => setting.key === "radio.station_labels"),
  };
}

export function radioErrorFor(
  stationsSetting: SettingsDescription | undefined,
  labelsSetting: SettingsDescription | undefined,
  drafts: Record<string, SettingDraft>,
  errors: readonly ValidationError[],
): string | null {
  const parts: string[] = [];
  if (stationsSetting !== undefined) {
    const draft = draftFor(drafts, stationsSetting);
    const problem =
      clientProblem(stationsSetting, draft.value, draft.text) ??
      errorFor(stationsSetting.key, errors);
    if (problem !== null) parts.push(problem);
  }
  if (labelsSetting !== undefined) {
    const draft = draftFor(drafts, labelsSetting);
    const problem =
      clientProblem(labelsSetting, draft.value, draft.text) ??
      errorFor(labelsSetting.key, errors);
    if (problem !== null) parts.push(problem);
  }
  return parts.length > 0 ? parts.join(" ") : null;
}

/**
 * A category can fold several stored groups (Providers holds indexers, metadata
 * services and servers; Downloads holds its policy and the client views).
 */
export function settingCategoriesFor(inScope: readonly SettingsDescription[]): string[] {
  return [
    ...new Set(inScope.map((setting) => categoryOf(setting.scope, setting.group))),
  ].sort(compareGroups);
}

export function scopeGroupsFor(
  inScope: readonly SettingsDescription[],
  activeTab: Scope,
  hasData: boolean,
): string[] {
  // Providers and Downloads own panels as well as settings rows (clients,
  // lookups, media servers); keep both reachable on Shared even when this
  // payload carries no visible leaf for them.
  return [
    ...new Set([
      ...settingCategoriesFor(inScope),
      ...(activeTab === "shared" && hasData ? ["providers", "downloads"] : []),
    ]),
  ].sort(compareGroups);
}

export function selectCategoryTab(
  categoryTabs: Partial<Record<string, string>>,
  scope: Scope,
  category: string | undefined,
): string | undefined {
  if (category === undefined || !isTabbedCategory(category)) return undefined;
  const stored = categoryTabs[categoryTabKey(scope, category)];
  if (stored !== undefined && isTabFor(category, stored)) return stored;
  return defaultTab(category);
}

export interface SettingsLocation {
  readonly scope: Scope;
  readonly scopeRequested: boolean;
  readonly category: string | undefined;
  readonly tab: string | undefined;
  readonly query: string | null;
  readonly setting: string | null;
}

/**
 * Settings links carry ?scope=...&category=..., and the quality and wanted
 * shortcuts land on ?scope=movie&category=media with a setting hash. Resolve
 * the query to the canonical scope, category and tab so a reload or a copied
 * URL opens the same place.
 */
export function resolveSettingsLocation(href: string): SettingsLocation | null {
  const url = new URL(href);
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
    return null;
  }
  const scope: Scope = isScope(requestedScope) ? requestedScope : "shared";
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
    const keyTab =
      requestedSetting === null ? null : tabForSettingKey(category, requestedSetting);
    if (keyTab !== null) tab = keyTab;
    else if (requestedTab !== null && isTabFor(category, requestedTab)) tab = requestedTab;
  }
  return {
    scope,
    scopeRequested: isScope(requestedScope),
    category: category ?? undefined,
    tab: tab ?? undefined,
    query: requestedQuery,
    setting: requestedSetting,
  };
}

export function settingsUrl(
  href: string,
  scope: Scope,
  category: string | undefined,
  tab: string | undefined,
  query: string,
): string {
  const url = new URL(href);
  url.searchParams.set("scope", scope);
  if (category !== undefined && category !== "") url.searchParams.set("category", category);
  else url.searchParams.delete("category");
  if (tab !== undefined && tab !== "") url.searchParams.set("tab", tab);
  else url.searchParams.delete("tab");
  if (category === "providers" && query !== "") url.searchParams.set("q", query);
  else url.searchParams.delete("q");
  return `${url.pathname}${url.search}${url.hash}`;
}

export interface SettingsViewInput {
  readonly inScope: readonly SettingsDescription[];
  readonly activeTab: Scope;
  readonly selectedCategory: string | undefined;
  readonly hasData: boolean;
  readonly drafts: Record<string, SettingDraft>;
  readonly invalid: ReadonlySet<string>;
  readonly filter: string;
  readonly changedOnly: boolean;
}

export interface DerivedSettingsView {
  readonly changedCount: number;
  readonly query: string;
  readonly filtering: boolean;
  readonly scopeGroups: string[];
  readonly activeCategory: string | undefined;
  readonly showingAccessOnly: boolean;
  readonly showingTools: boolean;
  readonly showingRecovery: boolean;
  readonly showingEvents: boolean;
  readonly showingAudit: boolean;
  readonly showingTabbedCategory: boolean;
  readonly visible: SettingsDescription[];
  readonly visibleKeys: ReadonlySet<string>;
}

export function deriveSettingsView(input: SettingsViewInput): DerivedSettingsView {
  const {
    inScope,
    activeTab,
    selectedCategory,
    hasData,
    drafts,
    invalid,
    filter,
    changedOnly,
  } = input;
  const isChanged = (setting: SettingsDescription): boolean =>
    isSettingChanged(setting, drafts, invalid);
  const changedCount = inScope.filter(isChanged).length;
  const query = filter.trim();
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const filtering = terms.length > 0 || changedOnly;
  const scopeGroups = scopeGroupsFor(inScope, activeTab, hasData);
  const defaultCategory = settingCategoriesFor(inScope)[0];
  const selected = selectedCategory;
  // A token with only the `tokens` grant cannot read /api/settings, but it can
  // still manage tokens and read the guard status. The Access deep link renders
  // its panel without the rest of Settings rather than an empty error card.
  const showingAccessOnly = !hasData && activeTab === "shared" && selected === "auth";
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
    !filtering && hasData && activeCategory !== undefined && isTabbedCategory(activeCategory);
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

  return {
    changedCount,
    query,
    filtering,
    scopeGroups,
    activeCategory,
    showingAccessOnly,
    showingTools,
    showingRecovery,
    showingEvents,
    showingAudit,
    showingTabbedCategory,
    visible,
    visibleKeys,
  };
}

// List, map and tier controls own in-progress input (an unadded chip, an
// invalid JSON draft or tier drag state), so keep those editors mounted once
// opened.
export function newEditorKeys(
  visible: readonly SettingsDescription[],
  retainedEditors: ReadonlySet<string>,
): string[] {
  return visible
    .filter(
      ({ group, kind, key }) =>
        group !== "taste" &&
        (kind === "list" || kind === "map" || kind === "tiers") &&
        !retainedEditors.has(key),
    )
    .map(({ key }) => key);
}

export interface RenderedCategory {
  readonly id: string;
  readonly scope: Scope;
  readonly category: string;
  readonly rows: SettingsDescription[];
}

export function renderedCategories(
  all: readonly SettingsDescription[],
  visibleKeys: ReadonlySet<string>,
  retainedEditors: ReadonlySet<string>,
): RenderedCategory[] {
  const rendered = new Map<string, RenderedCategory>();
  for (const setting of all) {
    if (!visibleKeys.has(setting.key) && !retainedEditors.has(setting.key)) continue;
    const { scope, group } = setting;
    const category = categoryOf(scope, group);
    const categoryId = `${scope}-${category}`;
    const entry = rendered.get(categoryId);
    if (entry === undefined) {
      rendered.set(categoryId, { id: categoryId, scope, category, rows: [setting] });
    } else {
      entry.rows.push(setting);
    }
  }
  return [...rendered.values()].sort((a, b) => compareGroups(a.category, b.category));
}
