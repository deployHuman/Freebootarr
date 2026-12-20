/**
 * Presentation grouping for Settings categories that carry tabs.
 *
 * The settings store groups leaves by key prefix; that stays the source of
 * truth. This module only says which rail category and tab a stored group is
 * shown under, which old query values still open the same place, and which tab
 * a setting deep link belongs to.
 */

export interface SettingsTab {
  readonly id: string;
  readonly label: string;
  readonly groups: readonly string[];
}

export interface TabbedCategory {
  readonly title: string;
  readonly subtitle: string;
  readonly tabs: readonly SettingsTab[];
}

export const TABBED_CATEGORIES: Readonly<Record<"downloads" | "providers", TabbedCategory>> = {
  downloads: {
    title: "Downloads",
    subtitle: "Download clients and how a grab is given up on.",
    tabs: [
      { id: "clients", label: "Clients", groups: [] },
      { id: "policy", label: "Policy", groups: ["downloads"] },
    ],
  },
  providers: {
    title: "Providers",
    subtitle: "Indexers, metadata services and media servers.",
    tabs: [
      { id: "indexers", label: "Indexers", groups: ["indexers", "search"] },
      { id: "metadata", label: "Metadata", groups: ["tmdb", "lookups"] },
      { id: "subtitles", label: "Subtitles", groups: ["subtitles"] },
      { id: "servers", label: "Servers", groups: ["integrations", "discovery"] },
    ],
  },
};

export type TabbedCategoryId = keyof typeof TABBED_CATEGORIES;

/** Stored groups folded into another Shared category. */
const SHARED_GROUP_CATEGORY: Readonly<Record<string, string>> = {
  downloads: "downloads",
  indexers: "providers",
  search: "providers",
  tmdb: "providers",
  lookups: "providers",
  subtitles: "providers",
  integrations: "providers",
  discovery: "providers",
  artwork: "metadata",
  metrics: "logs",
};

/** Key prefixes that name a category when only a setting hash is given. */
const SETTING_PREFIX_CATEGORY: Readonly<Record<string, TabbedCategoryId>> = {
  downloads: "downloads",
  indexers: "providers",
  search: "providers",
  tmdb: "providers",
  lookups: "providers",
  subtitles: "providers",
  integrations: "providers",
  discovery: "providers",
};

/** Keys whose stored group is not their key prefix still belong to a tab. */
const KEY_TAB: Readonly<Record<string, { readonly category: TabbedCategoryId; readonly tab: string }>> = {
  "discover.language": { category: "providers", tab: "metadata" },
  "discover.tmdb_request_interval_ms": { category: "providers", tab: "metadata" },
  "lookups.opensubtitles_api_key": { category: "providers", tab: "subtitles" },
  "lookups.opensubtitles_username": { category: "providers", tab: "subtitles" },
  "lookups.opensubtitles_password": { category: "providers", tab: "subtitles" },
};

/** Old `?category=` values that now name a tab or a renamed category. */
export const CATEGORY_ALIASES: Readonly<
  Record<string, { readonly category: TabbedCategoryId; readonly tab: string }>
> = {
  indexers: { category: "providers", tab: "indexers" },
  search: { category: "providers", tab: "indexers" },
  tmdb: { category: "providers", tab: "metadata" },
  lookups: { category: "providers", tab: "metadata" },
  subtitles: { category: "providers", tab: "subtitles" },
  integrations: { category: "providers", tab: "servers" },
  discovery: { category: "providers", tab: "servers" },
};

export function isTabbedCategory(category: string | undefined): category is TabbedCategoryId {
  return category !== undefined && category in TABBED_CATEGORIES;
}

export function categoryOf(scope: string, group: string): string {
  if (scope !== "shared") return group;
  return SHARED_GROUP_CATEGORY[group] ?? group;
}

export function tabsFor(category: TabbedCategoryId): readonly SettingsTab[] {
  return TABBED_CATEGORIES[category].tabs;
}

export function defaultTab(category: TabbedCategoryId): string {
  return TABBED_CATEGORIES[category].tabs[0]?.id ?? "";
}

export function isTabFor(category: TabbedCategoryId, tab: string): boolean {
  return TABBED_CATEGORIES[category].tabs.some((entry) => entry.id === tab);
}

/** The tab whose group owns `key`, or null when the key names no group in `category`. */
export function tabForSettingKey(category: TabbedCategoryId, key: string): string | null {
  const known = KEY_TAB[key];
  if (known !== undefined) return known.category === category ? known.tab : null;
  const prefix = key.split(".", 1)[0] ?? "";
  for (const tab of TABBED_CATEGORIES[category].tabs) {
    if (tab.groups.includes(prefix)) return tab.id;
  }
  return null;
}

/** A setting hash opens its category and tab when no category query is given. */
export function categoryForSettingKey(
  key: string,
): { readonly category: TabbedCategoryId; readonly tab: string } | null {
  const known = KEY_TAB[key];
  if (known !== undefined) return known;
  const prefix = key.split(".", 1)[0] ?? "";
  const category = SETTING_PREFIX_CATEGORY[prefix];
  if (category === undefined) return null;
  return { category, tab: tabForSettingKey(category, key) ?? defaultTab(category) };
}
