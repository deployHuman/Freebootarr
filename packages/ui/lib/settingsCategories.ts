/**
 * Presentation grouping for Settings: which task page in the rail each stored
 * group is shown on, which tabs a page carries, and which old `?category=`
 * values still open the same place.
 *
 * The settings store groups leaves by key prefix; that stays the source of
 * truth. This module never owns a default or a value. A group the server adds
 * later and this table does not know yet becomes its own page, so it stays
 * reachable without a layout edit.
 */

export type SettingsScope = "shared" | "music" | "movie" | "tv";

export const SETTINGS_SCOPES: readonly SettingsScope[] = ["shared", "music", "movie", "tv"];

export interface SettingsTab {
  readonly id: string;
  readonly label: string;
  /** Stored categories whose rows belong to this tab. Empty for a panel tab. */
  readonly groups: readonly string[];
}

export interface SettingsPageDef {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly kind: "overview" | "rows" | "providers" | "downloads";
  /** Stored categories drawn as section cards on a `rows` page, in order. */
  readonly sections: readonly string[];
  readonly tabs?: readonly SettingsTab[];
}

const PROVIDER_TABS: readonly SettingsTab[] = [
  { id: "indexers", label: "Indexers", groups: ["indexers", "search"] },
  { id: "metadata", label: "Metadata", groups: ["tmdb", "lookups"] },
  { id: "subtitles", label: "Subtitles", groups: ["subtitles"] },
  { id: "servers", label: "Servers", groups: ["integrations", "discovery"] },
  { id: "notifications", label: "Notifications", groups: ["notifications"] },
];

/** Clients has no settings rows: the panel it draws owns its own state. */
const DOWNLOAD_TABS: readonly SettingsTab[] = [
  { id: "clients", label: "Clients", groups: [] },
  { id: "policy", label: "Policy", groups: ["downloads", "acquisition"] },
  { id: "import", label: "Import", groups: ["import"] },
  { id: "schedule", label: "Schedule", groups: ["jobs"] },
];

/**
 * The pages each scope's rail shows, in the order a new install needs them:
 * what to do first, then the pipeline, then the media defaults, then the server.
 * The order inside a media scope follows the work a person does there.
 */
export const SETTINGS_PAGES: Readonly<Record<SettingsScope, readonly SettingsPageDef[]>> = {
  shared: [
    {
      id: "overview",
      title: "Overview",
      subtitle: "What is set up, what is missing, and what changed recently.",
      kind: "overview",
      sections: [],
    },
    {
      id: "providers",
      title: "Connections",
      subtitle: "Trackers, metadata services, subtitles, media servers and notifications.",
      kind: "providers",
      sections: [],
      tabs: PROVIDER_TABS,
    },
    {
      id: "downloads",
      title: "Downloads & import",
      subtitle: "Clients, retry policy, import and the schedule.",
      kind: "downloads",
      sections: [],
      tabs: DOWNLOAD_TABS,
    },
    {
      id: "media",
      title: "Media",
      subtitle: "Shared defaults for metadata, playlists, discovery and scoring.",
      kind: "rows",
      sections: ["metadata", "playlists", "discover", "scoring"],
    },
    {
      id: "server",
      title: "Server",
      subtitle: "The install itself: its identity, access, logs and plugins.",
      kind: "rows",
      sections: ["general", "auth", "logs", "plugins", "setup"],
    },
  ],
  music: [
    {
      id: "media",
      title: "Library & quality",
      subtitle: "Where music goes, what quality is accepted and how files are named.",
      kind: "rows",
      sections: ["media"],
    },
    {
      id: "metadata",
      title: "Metadata & artwork",
      subtitle: "NFO, JSON, artwork and tags written for music.",
      kind: "rows",
      sections: ["metadata"],
    },
    {
      id: "wanted",
      title: "Wanted limits",
      subtitle: "Caps on discovery and the weights that decide when a music release is worth grabbing.",
      kind: "rows",
      sections: ["wanted", "scoring"],
    },
    {
      id: "taste",
      title: "Taste & radio",
      subtitle: "Genres and artists you prefer, and the radio stations that count as evidence.",
      kind: "rows",
      sections: ["taste", "radio"],
    },
  ],
  movie: [
    {
      id: "media",
      title: "Library & quality",
      subtitle: "Where movies go, what quality is accepted and how files are named.",
      kind: "rows",
      sections: ["media"],
    },
    {
      id: "metadata",
      title: "Metadata & artwork",
      subtitle: "NFO, JSON and artwork written for movies.",
      kind: "rows",
      sections: ["metadata"],
    },
    {
      id: "wanted",
      title: "Wanted limits",
      subtitle: "Caps on how many movies discovery may add to Wanted.",
      kind: "rows",
      sections: ["wanted"],
    },
  ],
  tv: [
    {
      id: "media",
      title: "Library & quality",
      subtitle: "Where TV goes, what quality is accepted and how files are named.",
      kind: "rows",
      sections: ["media"],
    },
    {
      id: "metadata",
      title: "Metadata & artwork",
      subtitle: "NFO, JSON and artwork written for TV.",
      kind: "rows",
      sections: ["metadata"],
    },
    {
      id: "wanted",
      title: "Wanted limits",
      subtitle: "Caps on discovery and what Want does for a show by default.",
      kind: "rows",
      sections: ["wanted", "tv_want"],
    },
  ],
};

/** Stored groups that share a presentation section under the Shared scope. */
const SHARED_GROUP_SECTION: Readonly<Record<string, string>> = {
  downloads: "downloads",
  acquisition: "downloads",
  import: "import",
  jobs: "jobs",
  indexers: "providers",
  search: "providers",
  tmdb: "providers",
  lookups: "providers",
  subtitles: "providers",
  integrations: "providers",
  discovery: "providers",
  notifications: "notifications",
  artwork: "metadata",
  metadata: "metadata",
  library: "metadata",
  playlists: "playlists",
  discover: "discover",
  scoring: "scoring",
  logs: "logs",
  metrics: "logs",
  general: "general",
  auth: "auth",
  plugins: "plugins",
  setup: "setup",
};

function sectionsOfPage(page: SettingsPageDef): string[] {
  return [
    ...page.sections,
    ...(page.tabs ?? []).flatMap((tab) => tab.groups),
  ];
}

/** Stored section (after `categoryOf`) -> the rail page that draws it. */
const SECTION_PAGE: Readonly<Record<SettingsScope, Readonly<Record<string, string>>>> =
  Object.fromEntries(
    SETTINGS_SCOPES.map((scope) => [
      scope,
      Object.fromEntries(
        SETTINGS_PAGES[scope].flatMap((page) =>
          sectionsOfPage(page).map((section) => [section, page.id] as const),
        ),
      ),
    ]),
  ) as Record<SettingsScope, Record<string, string>>;

/** The stored group a setting belongs to, folded into its presentation section. */
export function categoryOf(scope: string, group: string): string {
  if (scope === "shared") return SHARED_GROUP_SECTION[group] ?? group;
  // Music write-tags is a metadata-write switch, edited beside the other writes.
  if (scope === "music" && group === "music") return "metadata";
  return group;
}

/** The rail page a stored group is drawn on, or its own id when the layout does not know it. */
export function pageOf(scope: string, group: string): string {
  const section = categoryOf(scope, group);
  const scopePages = SECTION_PAGE[scope as SettingsScope];
  if (scopePages === undefined) return section;
  return scopePages[section] ?? section;
}

/** A static page definition, or undefined for a page added from an unknown group. */
export function pageDef(scope: SettingsScope, id: string | undefined): SettingsPageDef | undefined {
  if (id === undefined) return undefined;
  return SETTINGS_PAGES[scope].find((page) => page.id === id);
}

/**
 * The scope's pages plus one page for each present section the static layout
 * does not know yet, sorted after the known pages so it stays reachable.
 */
export function pagesForScope(
  scope: SettingsScope,
  presentSections: readonly string[] = [],
): readonly SettingsPageDef[] {
  const known = SETTINGS_PAGES[scope];
  const knownSections = new Set(known.flatMap(sectionsOfPage));
  const knownIds = new Set(known.map((page) => page.id));
  const extras = [...new Set(presentSections)]
    .filter((section) => !knownSections.has(section) && !knownIds.has(section))
    .sort()
    .map((section): SettingsPageDef => ({
      id: section,
      title: section,
      subtitle: "",
      kind: "rows",
      sections: [section],
    }));
  return extras.length === 0 ? known : [...known, ...extras];
}

export function tabsFor(category: string): readonly SettingsTab[] {
  return SETTINGS_PAGES.shared.find((page) => page.id === category)?.tabs ?? [];
}

export function isTabbedCategory(category: string | undefined): category is string {
  return category !== undefined && tabsFor(category).length > 0;
}

export function defaultTab(category: string): string {
  return tabsFor(category)[0]?.id ?? "";
}

export function isTabFor(category: string, tab: string): boolean {
  return tabsFor(category).some((entry) => entry.id === tab);
}

/**
 * Keys whose stored group is not their key prefix still belong to a tab, or a
 * key whose prefix names a group that now lives on another page.
 */
const KEY_TAB: Readonly<
  Record<string, { readonly category: string; readonly tab?: string }>
> = {
  "discover.language": { category: "providers", tab: "metadata" },
  "discover.display_original_titles": { category: "providers", tab: "metadata" },
  "discover.tmdb_request_interval_ms": { category: "providers", tab: "metadata" },
  "lookups.opensubtitles_api_key": { category: "providers", tab: "subtitles" },
  "lookups.opensubtitles_username": { category: "providers", tab: "subtitles" },
  "lookups.opensubtitles_password": { category: "providers", tab: "subtitles" },
};

/** The tab whose groups own the stored group of `key`, or null when none does. */
export function tabForSettingKey(category: string, key: string): string | null {
  const known = KEY_TAB[key];
  if (known !== undefined) {
    return known.category === category ? (known.tab ?? null) : null;
  }
  const prefix = key.split(".", 1)[0] ?? "";
  for (const tab of tabsFor(category)) {
    if (tab.groups.includes(prefix)) return tab.id;
  }
  return null;
}

/** Prefix -> the tab on the Connections page that owns it. */
const PROVIDER_PREFIX_TAB: Readonly<Record<string, string>> = {
  indexers: "indexers",
  search: "indexers",
  tmdb: "metadata",
  lookups: "metadata",
  subtitles: "subtitles",
  integrations: "servers",
  discovery: "servers",
};

/**
 * Old `?category=` values and links from before pages were grouped by task.
 * Each still opens the page and tab that now holds the same rows.
 */
const LEGACY_CATEGORY_ALIASES: Readonly<
  Record<SettingsScope, Readonly<Record<string, { readonly category: string; readonly tab?: string }>>>
> = {
  shared: {
    indexers: { category: "providers", tab: "indexers" },
    search: { category: "providers", tab: "indexers" },
    tmdb: { category: "providers", tab: "metadata" },
    lookups: { category: "providers", tab: "metadata" },
    subtitles: { category: "providers", tab: "subtitles" },
    integrations: { category: "providers", tab: "servers" },
    discovery: { category: "providers", tab: "servers" },
    notifications: { category: "providers", tab: "notifications" },
    artwork: { category: "media" },
    metadata: { category: "media" },
    discover: { category: "media" },
    playlists: { category: "media" },
    scoring: { category: "media" },
    acquisition: { category: "downloads", tab: "policy" },
    import: { category: "downloads", tab: "import" },
    jobs: { category: "downloads", tab: "schedule" },
    general: { category: "server" },
    auth: { category: "server" },
    logs: { category: "server" },
    metrics: { category: "server" },
    plugins: { category: "server" },
    setup: { category: "server" },
    __tools: { category: "server" },
  },
  music: {
    radio: { category: "taste" },
    music: { category: "metadata" },
    scoring: { category: "wanted" },
  },
  movie: {
    scoring: { category: "wanted" },
  },
  tv: {
    tv_want: { category: "wanted" },
    scoring: { category: "wanted" },
  },
};

export function legacyAlias(
  scope: SettingsScope,
  category: string,
): { readonly category: string; readonly tab?: string } | null {
  return LEGACY_CATEGORY_ALIASES[scope][category] ?? null;
}

export function isSettingsScope(value: unknown): value is SettingsScope {
  return typeof value === "string" && (SETTINGS_SCOPES as readonly string[]).includes(value);
}

/** Lookup over both key prefixes and the explicit key exceptions. */
export function categoryForSettingKey(
  key: string,
): { readonly scope?: SettingsScope; readonly category: string; readonly tab?: string } | null {
  const known = KEY_TAB[key];
  if (known !== undefined) return { scope: "shared", ...known };
  if (key.startsWith("media.")) {
    const parts = key.split(".");
    const type = parts[1];
    if (isSettingsScope(type) && type !== "shared") {
      const segment = parts[2] ?? "";
      if (segment === "metadata" || segment === "artwork") {
        return { scope: type, category: "metadata" };
      }
      if (segment === "wanted") return { scope: type, category: "wanted" };
      return { scope: type, category: "media" };
    }
  }
  if (key === "discover.tv_want") return { scope: "tv", category: "wanted" };
  if (key === "music.write_tags") return { scope: "music", category: "metadata" };
  if (key === "weights.chart" || key === "weights.radio") {
    return { scope: "music", category: "wanted" };
  }
  const prefix = key.split(".", 1)[0] ?? "";
  if (prefix === "jobs") return { scope: "shared", category: "downloads", tab: "schedule" };
  if (prefix === "import") return { scope: "shared", category: "downloads", tab: "import" };
  if (prefix === "downloads" || prefix === "acquisition") {
    return { scope: "shared", category: "downloads", tab: "policy" };
  }
  if (prefix === "notifications") return { scope: "shared", category: "providers", tab: "notifications" };
  const providerTab = PROVIDER_PREFIX_TAB[prefix];
  if (providerTab !== undefined) {
    return { scope: "shared", category: "providers", tab: providerTab };
  }
  if (
    prefix === "general" ||
    prefix === "auth" ||
    prefix === "logs" ||
    prefix === "metrics" ||
    prefix === "plugins" ||
    prefix === "setup"
  ) {
    return { scope: "shared", category: "server" };
  }
  if (
    prefix === "metadata" ||
    prefix === "artwork" ||
    prefix === "library" ||
    prefix === "discover" ||
    prefix === "playlists" ||
    prefix === "scoring" ||
    prefix === "weights" ||
    key === "min_score" ||
    key === "lookback_days" ||
    key === "max_subjects"
  ) {
    return { scope: "shared", category: "media" };
  }
  if (
    prefix === "taste" ||
    prefix === "radio" ||
    key === "preferred_genres" ||
    key === "extra_genres" ||
    key === "exclude_genres" ||
    key === "genre_top_n"
  ) {
    return { scope: "music", category: "taste" };
  }
  return null;
}
