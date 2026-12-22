import {
  categoryForSettingKey,
  categoryOf,
  isTabbedCategory,
  isTabFor,
  legacyAlias,
  pageDef,
  pageOf,
  pagesForScope,
  tabForSettingKey,
  tabsFor,
  type SettingsPageDef,
} from "../../../lib/settingsCategories";
import { keywordsFor } from "../../../lib/settingsCopy";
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
  categoryTabKey,
  clientProblem,
  errorFor,
  groupTitle,
  isScope,
  pageTitleFor,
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

/** The stored sections present in a scope, in first-seen order. */
export function presentSectionsFor(inScope: readonly SettingsDescription[]): string[] {
  return [...new Set(inScope.map((setting) => categoryOf(setting.scope, setting.group)))];
}

/** The scope's pages, including any page an unknown future group needs. */
export function pagesFor(
  inScope: readonly SettingsDescription[],
  activeTab: Scope,
): readonly SettingsPageDef[] {
  return pagesForScope(activeTab, presentSectionsFor(inScope));
}

/**
 * Where a scope opens when no page is named.
 *
 * Shared opens on Overview: the page that says what is missing and where to
 * go. A media scope opens on the first page that actually has rows in this
 * payload, so a fixture or a partly configured type lands on something it can
 * show instead of an empty preface.
 */
export function defaultPageFor(
  scope: Scope,
  pages: readonly SettingsPageDef[],
  inScope: readonly SettingsDescription[],
): string | undefined {
  if (scope === "shared") return "overview";
  const withRows = pages.find((page) =>
    inScope.some((setting) => pageOf(setting.scope, setting.group) === page.id),
  );
  return (withRows ?? pages[0])?.id;
}

/**
 * Tabs own stored groups, not presentation sections, so callers pass the raw
 * `setting.group` values present in the scope. A tab whose groups own rows
 * wins over the first tab, so `downloads` lands on Schedule for a jobs-only
 * payload and `providers` never lands on Notifications just because the shared
 * payload also carries notification leaves.
 */
export function selectCategoryTab(
  categoryTabs: Partial<Record<string, string>>,
  scope: Scope,
  category: string | undefined,
  presentGroups: readonly string[] = [],
): string | undefined {
  if (category === undefined || !isTabbedCategory(category)) return undefined;
  const stored = categoryTabs[categoryTabKey(scope, category)];
  if (stored !== undefined && isTabFor(category, stored)) return stored;
  const tabs = tabsFor(category);
  const withRows = tabs.find((tab) =>
    tab.groups.some((group) => presentGroups.includes(group)),
  );
  return (withRows ?? tabs[0])?.id;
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
 * shortcuts land on ?scope=movie&category=media with a setting hash. Old
 * category names map to the page and tab that now hold the same rows, so a
 * copied URL or an event link still opens the right place.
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
  let scope: Scope = isScope(requestedScope) ? requestedScope : "shared";
  let category: string | null = requestedCategory;
  let tab: string | null = null;
  const pane = MORE_PANES.some((entry) => entry.id === category);
  // A setting hash is the most specific destination a URL can carry, so it
  // wins over a stale or generic `category` and can infer the scope when none
  // was given.
  const keyResolved =
    requestedSetting !== null && !pane ? categoryForSettingKey(requestedSetting) : null;

  if (keyResolved !== null) {
    if (!isScope(requestedScope) && keyResolved.scope !== undefined) scope = keyResolved.scope;
    category = keyResolved.category;
    tab = keyResolved.tab ?? null;
  } else if (category !== null && !pane) {
    const known = pagesForScope(scope).some((page) => page.id === category);
    if (!known) {
      const alias = legacyAlias(scope, category);
      if (alias !== null) {
        category = alias.category;
        tab = alias.tab ?? null;
      }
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
  /** Every visible row across the scopes, so search can point at other scopes. */
  readonly all: readonly SettingsDescription[];
  readonly activeTab: Scope;
  readonly selectedCategory: string | undefined;
  readonly hasData: boolean;
  readonly drafts: Record<string, SettingDraft>;
  readonly invalid: ReadonlySet<string>;
  readonly filter: string;
  readonly changedOnly: boolean;
}

export interface OtherScopeMatch {
  readonly scope: Scope;
  readonly count: number;
}

export interface DerivedSettingsView {
  readonly changedCount: number;
  readonly query: string;
  readonly filtering: boolean;
  readonly pages: readonly SettingsPageDef[];
  readonly activeCategory: string | undefined;
  readonly activePageKind: SettingsPageDef["kind"] | undefined;
  readonly showingAccessOnly: boolean;
  readonly showingOverview: boolean;
  readonly showingRecovery: boolean;
  readonly showingEvents: boolean;
  readonly showingAudit: boolean;
  readonly showingTabbedCategory: boolean;
  readonly visible: SettingsDescription[];
  readonly visibleKeys: ReadonlySet<string>;
  readonly otherScopes: readonly OtherScopeMatch[];
}

/** One haystack for search; every word a person might type lives here. */
export function searchHaystack(setting: SettingsDescription): string {
  const section = categoryOf(setting.scope, setting.group);
  return [
    settingLabel(setting),
    pageTitleFor(setting.scope, pageOf(setting.scope, setting.group)),
    groupTitle(section, setting.scope),
    groupTitle(setting.group, setting.scope),
    setting.key,
    setting.help,
    keywordsFor(setting.key, setting.group),
  ]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" ")
    .toLowerCase();
}

export function deriveSettingsView(input: SettingsViewInput): DerivedSettingsView {
  const {
    inScope,
    all,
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
  const matches = (setting: SettingsDescription): boolean => {
    if (changedOnly && !isChanged(setting)) return false;
    if (terms.length === 0) return true;
    const haystack = searchHaystack(setting);
    return terms.every((term) => haystack.includes(term));
  };
  const changedCount = inScope.filter(isChanged).length;
  const query = filter.trim();
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const filtering = terms.length > 0 || changedOnly;
  const pages = pagesFor(inScope, activeTab);
  const selected = selectedCategory;
  // A token with only the `tokens` grant cannot read /api/settings, but it can
  // still manage tokens and read the guard status. The Access deep link renders
  // its panel without the rest of Settings rather than an empty error card.
  const showingAccessOnly = !hasData && activeTab === "shared" && selected === "server";
  const selectedPane = MORE_PANES.some((pane) => pane.id === selected);
  const activeCategory =
    selected !== undefined && (selectedPane || pages.some((page) => page.id === selected))
      ? selected
      : defaultPageFor(activeTab, pages, inScope);
  const activePage = pageDef(activeTab, activeCategory);
  const activePageKind = selectedPane ? undefined : activePage?.kind;
  const showingOverview = !filtering && activePageKind === "overview";
  const showingRecovery = !filtering && activeCategory === RECOVERY_PANE;
  const showingEvents = !filtering && activeCategory === EVENTS_PANE;
  const showingAudit = !filtering && activeCategory === AUDIT_PANE;
  const showingTabbedCategory =
    !filtering && hasData && activeCategory !== undefined && isTabbedCategory(activeCategory);
  const visible = inScope.filter((setting) => {
    if (!filtering) return pageOf(setting.scope, setting.group) === activeCategory;
    return matches(setting);
  });
  const visibleKeys = new Set(visible.map(({ key }) => key));
  const otherScopes: OtherScopeMatch[] = [];
  if (filtering) {
    for (const scope of ["shared", "music", "movie", "tv"] as const) {
      if (scope === activeTab) continue;
      const count = all.filter((setting) => setting.scope === scope && matches(setting)).length;
      if (count > 0) otherScopes.push({ scope, count });
    }
  }

  return {
    changedCount,
    query,
    filtering,
    pages,
    activeCategory,
    activePageKind,
    showingAccessOnly,
    showingOverview,
    showingRecovery,
    showingEvents,
    showingAudit,
    showingTabbedCategory,
    visible,
    visibleKeys,
    otherScopes,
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

export interface RenderedGroup {
  readonly id: string;
  readonly scope: Scope;
  readonly page: string;
  /** The stored section inside the page; null when results are grouped by page. */
  readonly section: string | null;
  readonly rows: SettingsDescription[];
}

function orderMap(items: readonly string[]): Map<string, number> {
  return new Map(items.map((item, index) => [item, index]));
}

/**
 * The cards to draw: the active page's sections first, then every retained
 * editor from another page or scope (kept mounted and hidden, so an uncommitted
 * map row or chip survives navigation). Search groups matches by destination
 * page so the heading names where a setting lives.
 */
export function renderedGroups(
  all: readonly SettingsDescription[],
  visibleKeys: ReadonlySet<string>,
  retainedEditors: ReadonlySet<string>,
  mode:
    | { readonly kind: "page"; readonly scope: Scope; readonly page: string }
    | { readonly kind: "filter"; readonly scope: Scope; readonly presentSections: readonly string[] },
): RenderedGroup[] {
  const rows = all.filter(
    (setting) => visibleKeys.has(setting.key) || retainedEditors.has(setting.key),
  );
  if (mode.kind === "page") {
    const page = pageDef(mode.scope, mode.page);
    const pageOrder = orderMap(
      page === undefined
        ? []
        : [...page.sections, ...(page.tabs ?? []).flatMap((tab) => tab.groups)],
    );
    const activeKey = `${mode.scope}:${mode.page}`;
    const groups = new Map<string, RenderedGroup>();
    for (const setting of rows) {
      const pageId = pageOf(setting.scope, setting.group);
      const section = categoryOf(setting.scope, setting.group);
      const id = `${setting.scope}-${pageId}-${section}`;
      const entry = groups.get(id);
      if (entry === undefined) {
        groups.set(id, {
          id,
          scope: setting.scope,
          page: pageId,
          section,
          rows: [setting],
        });
      } else {
        entry.rows.push(setting);
      }
    }
    return [...groups.values()].sort((left, right) => {
      const leftActive = `${left.scope}:${left.page}` === activeKey;
      const rightActive = `${right.scope}:${right.page}` === activeKey;
      if (leftActive !== rightActive) return leftActive ? -1 : 1;
      if (leftActive && rightActive) {
        const li = pageOrder.get(left.section ?? "") ?? Number.MAX_SAFE_INTEGER;
        const ri = pageOrder.get(right.section ?? "") ?? Number.MAX_SAFE_INTEGER;
        return li - ri || (left.section ?? "").localeCompare(right.section ?? "");
      }
      return (
        left.scope.localeCompare(right.scope) ||
        left.page.localeCompare(right.page) ||
        (left.section ?? "").localeCompare(right.section ?? "")
      );
    });
  }

  const order = orderMap(lenientPages(mode.scope, mode.presentSections).map((page) => page.id));
  const groups = new Map<string, RenderedGroup>();
  for (const setting of rows) {
    const page = pageOf(setting.scope, setting.group);
    const id = `${setting.scope}-${page}`;
    const entry = groups.get(id);
    if (entry === undefined) {
      groups.set(id, { id, scope: setting.scope, page, section: null, rows: [setting] });
    } else {
      entry.rows.push(setting);
    }
  }
  return [...groups.values()].sort((left, right) => {
    const leftActive = left.scope === mode.scope;
    const rightActive = right.scope === mode.scope;
    if (leftActive !== rightActive) return leftActive ? -1 : 1;
    if (leftActive) {
      return (
        (order.get(left.page) ?? Number.MAX_SAFE_INTEGER) -
          (order.get(right.page) ?? Number.MAX_SAFE_INTEGER) ||
        left.page.localeCompare(right.page)
      );
    }
    return left.scope.localeCompare(right.scope) || left.page.localeCompare(right.page);
  });
}

function lenientPages(scope: Scope, presentSections: readonly string[]) {
  return pagesForScope(scope, presentSections);
}
