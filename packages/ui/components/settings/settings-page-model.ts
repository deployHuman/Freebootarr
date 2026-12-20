import {
  defaultDurationUnit,
  durationBoundsProblem,
  durationDraftProblem,
  formatDuration,
  isDurationUnit,
} from "../../lib/duration";
import { asRecord, isRecord } from "../../lib/values";
import { parseNumeric } from "../controls";
import { asTiers, tierProblems } from "../controls/tier-list";
import { fieldLabel } from "../controls/ProviderFields";
import { MEDIA_LABELS } from "../../lib/media-quality";
import { SETTINGS_PANE } from "../../lib/events/constants";
import {
  DISCOVER_SETTING_LABELS,
  SETTINGS_GROUP_COPY,
  SETTINGS_GROUP_IDS,
} from "../../lib/settingsCopy";
import { TABBED_CATEGORIES, isTabbedCategory } from "../../lib/settingsCategories";
import type {
  SettingsDescription,
  SettingsResponse,
  ValidationError,
} from "../../lib/types";

export type Scope = SettingsDescription["scope"];

export interface SettingDraft {
  value: unknown;
  text: string | undefined;
  durationUnit?: string | undefined;
}

const TABS: { id: Scope; label: string }[] = [
  { id: "shared", label: "Shared" },
  { id: "music", label: MEDIA_LABELS.music },
  { id: "movie", label: MEDIA_LABELS.movie },
  { id: "tv", label: MEDIA_LABELS.tv },
];

export function isScope(value: string | null): value is Scope {
  return value === "shared" || value === "music" || value === "movie" || value === "tv";
}

export function categoryTabKey(scope: Scope, category: string): string {
  return `${scope}:${category}`;
}

/**
 * The instance-wide panes are part of the same category rail as the setting
 * groups, so opening one replaces the content instead of stacking beneath
 * every group. They are not scope settings, so the rail shows them on every
 * tab; the ids cannot collide with a settings group.
 */
export const TOOLS_PANE = SETTINGS_PANE.tools;
export const RECOVERY_PANE = SETTINGS_PANE.recovery;
export const EVENTS_PANE = SETTINGS_PANE.events;
export const AUDIT_PANE = SETTINGS_PANE.audit;
export const MORE_PANES = [
  { id: TOOLS_PANE, label: "Settings tools" },
  { id: RECOVERY_PANE, label: "Recovery" },
  { id: EVENTS_PANE, label: "Event log" },
  { id: AUDIT_PANE, label: "Audit trail" },
] as const;

/**
 * Settings that create recovery copies. The link sits on the row itself, so a
 * person who just turned on tag writes or upgrades can see where the backups
 * are listed without hunting through the rail.
 */
export const RECOVERY_OWNERS = new Set(["music.write_tags", "import.allow_upgrades"]);

/**
 * The tabs to render: `shared` always, a media scope only while its switch is
 * on. The enabled list arrives on `/api/settings` itself rather than from a
 * second `/api/media` read — two async loads on one page is what made the spec
 * for this page unsettleable, and the server already knows which scopes it
 * describes. An absent list (an older server) shows every tab: a hidden tab is a
 * convenience, and hiding all of them is a broken page.
 */
export function visibleTabs(settings: SettingsResponse | null): { id: Scope; label: string }[] {
  const enabled = settings?.enabledMediaTypes;
  if (!Array.isArray(enabled)) return TABS;
  return TABS.filter((entry) => entry.id === "shared" || enabled.includes(entry.id));
}

/**
 * Category order inside a scope.
 *
 * The order is the order a *new install* needs the groups, not the order they
 * were built in: identity first, then the three things that make the pipeline
 * run, then diagnostics, then the music-only taste surfaces. `scoring` used to
 * be first, which put eleven taste weights above "where do downloads go" for
 * somebody who had not configured a client yet. A group the server adds later
 * sorts alphabetically after these.
 */
const GROUP_ORDER = [
  "general",
  "auth",
  "providers",
  "downloads",
  "media",
  SETTINGS_GROUP_IDS.playlists,
  "wanted",
  SETTINGS_GROUP_IDS.tvWant,
  "jobs",
  "import",
  "metadata",
  SETTINGS_GROUP_IDS.discover,
  "notifications",
  "logs",
  "plugins",
  "scoring",
  "taste",
  "radio",
];

export function compareGroups(left: string, right: string): number {
  const a = GROUP_ORDER.indexOf(left);
  const b = GROUP_ORDER.indexOf(right);
  if (a === -1 && b === -1) return left.localeCompare(right);
  if (a === -1) return 1;
  if (b === -1) return -1;
  return a - b;
}

export function groupTitle(group: string, scope: Scope): string {
  if (isTabbedCategory(group)) return TABBED_CATEGORIES[group].title;
  const copy = SETTINGS_GROUP_COPY[group];
  if (copy !== undefined) return copy.title;
  if (group === "scoring") return scope === "music" ? "Music scoring" : "Scoring";
  if (group === "wanted") return "Wanted limits";
  if (group === "taste") return "Taste";
  if (group === "radio") return "Radio evidence";
  if (group === "general") return "Instance identity";
  if (group === "jobs") return "Scheduled tasks";
  if (group === "indexers") return "Indexers";
  if (group === "import") return "Import";
  if (group === "metadata") return "Metadata & artwork";
  if (group === "lookups") return "Online lookups";
  if (group === "logs") return "Logs & metrics";
  if (group === "search") return "Search";
  if (group === "auth") return "Access";
  return fieldLabel({ field: group });
}

export function groupSubtitle(group: string, scope: Scope): string | undefined {
  if (isTabbedCategory(group)) return TABBED_CATEGORIES[group].subtitle;
  const copy = SETTINGS_GROUP_COPY[group];
  if (copy !== undefined) return copy.subtitle;
  if (group === "wanted") {
    return scope === "music"
      ? "Caps on how many music releases discovery may add to Wanted per run and per day, and how many may stay active."
      : "Caps on how many titles discovery may add to Wanted per run and per day, and how many may stay active.";
  }
  if (group === "scoring") {
    return scope === "music"
      ? "The weights that decide when a music release is worth grabbing."
      : "The weights that decide when a release is worth grabbing.";
  }
  if (group === "taste") {
    return "The genres and artists you prefer.";
  }
  if (group === "radio") {
    return "Radio stations from registered directories, and how many plays count as evidence.";
  }
  if (group === "general") {
    return "How this install names and presents itself.";
  }
  if (group === "indexers") {
    return "Limits that apply to every indexer.";
  }
  if (group === "import") {
    return "What happens to a finished download before it reaches the library.";
  }
  if (group === "metadata") {
    return scope === "shared"
      ? "The global switch for writing NFO, JSON and artwork beside media files, plus the settings for the local artwork cache. Refresh and cache maintenance are in Library → Metadata & artwork; each media tab picks what its type writes."
      : "NFO, JSON, artwork and tags written for this media type when the global Metadata & artwork switch is on.";
  }
  if (group === "integrations") {
    return "Media-server search and refresh bounds, and Plex's client identity.";
  }
  if (group === "lookups") {
    return "Services that add metadata, artwork and fingerprint matching.";
  }
  if (group === "logs") {
    return "What is recorded, how long it is kept, and whether Prometheus may scrape /metrics.";
  }
  if (group === "search") {
    return "How a search spreads across indexers and how long it may take.";
  }
  if (group === "jobs") {
    return "When the recurring work runs, whether each job is enabled, and what ran last.";
  }
  if (group === "auth") {
    return "Whether every request must present a token.";
  }
  return undefined;
}

export function settingLabel(setting: SettingsDescription): string {
  const discoverLabel = DISCOVER_SETTING_LABELS[setting.key];
  if (discoverLabel !== undefined) return discoverLabel;
  const parts = setting.key.split(".");
  const leaf = parts.at(-1) ?? setting.key;
  if (parts[0] === "jobs") {
    if (leaf.endsWith("_enabled")) {
      return `${fieldLabel({ field: leaf.slice(0, -"_enabled".length) })} enabled`;
    }
    if (leaf.endsWith("_interval_seconds")) {
      return `${fieldLabel({ field: leaf.slice(0, -"_interval_seconds".length) })} interval`;
    }
  }
  if (parts[0] === "weights") return `${fieldLabel({ field: leaf })} weight`;
  if (parts[0] === "playlists") {
    switch (leaf) {
      case "enabled":
        return "Maintain playlists";
      case "new_this_month_enabled":
        return "Maintain New this month";
      case "new_this_month_name":
        return "New this month playlist name";
      case "discovery_enabled":
        return "Maintain monthly Discovery playlists";
      case "discovery_name_template":
        return "Discovery playlist name template";
      case "retention_months":
        return "Discovery playlists kept";
    }
  }
  if (parts[0] === "media" && parts[2] === "wanted") {
    if (parts[3] === "max_per_run") return "Wanted items per run";
    if (parts[3] === "max_per_day") return "Wanted items per day";
    if (parts[3] === "max_total") return "Wanted items in total";
  }
  if (parts[0] === "media" && parts[2] === "acquire") return "Auto-download";
  if (parts[0] === "media" && parts[2] === "discover") return "Auto-discovery";
  if (parts[0] === "media" && parts[2] === "indexers") {
    if (parts[3] === "tiers") return "Search order";
    if (parts[3] === "categories") return "Categories searched";
  }
  if (parts[0] === "media" && parts[2] === "metadata" && parts[3] === "layout") {
    return "Metadata layout";
  }
  if (parts[0] === "media" && parts[2] === "metadata" && parts[3] === "cast_images") {
    return "Actor headshots";
  }
  if (parts[0] === "media" && parts[2] === "metadata" && parts[3] === "cast_images_path") {
    return "Media-server library path";
  }
  switch (setting.key) {
    case "general.timezone": return "Time zone";
    case "min_score": return "Minimum score";
    case "genre_top_n": return "Titles per genre";
    case "exclude_genres": return "Excluded genres";
    case "import.mode": return "Import mode";
    case "import.match_outside_downloads": return "Match outside downloads";
    case "notifications.events": return "Notification events";
    case "radio.stations": return "Radio stations";
    case "radio.station_labels": return "Station labels";
    case "radio.country": return "Radio country";
    case "radio.language": return "Radio language";
    case "radio.min_plays": return "Minimum plays";
    case "artwork.enabled": return "Cache artwork locally";
    case "metrics.enabled": return "Serve Prometheus metrics";
    case "artwork.max_image_mb": return "Largest image";
    case "artwork.max_total_mb": return "Cache size limit";
    case "artwork.retention_days": return "Keep images for";
    case "artwork.fetch_timeout_ms": return "Download timeout";
    case "artwork.max_per_run": return "Images per fetch run";
    default: return fieldLabel({ field: leaf });
  }
}

/** `count` is a shape, not a unit; printing it beside every count adds nothing. */
function displayUnit(unit: string | null): string | null {
  return unit === null || unit.length === 0 || unit === "count" ? null : unit;
}

/** The default line, formatted for its kind instead of as raw JSON. */
export function formatValue(setting: SettingsDescription, value: unknown): string {
  if (value === null || value === undefined) return "—";
  switch (setting.kind) {
    case "boolean":
      return value === true ? "true" : "false";
    case "integer":
    case "number": {
      if (isDurationUnit(setting.unit) && typeof value === "number") {
        return formatDuration(value, setting.unit);
      }
      const unit = displayUnit(setting.unit);
      const text =
        typeof value === "number" || typeof value === "boolean"
          ? String(value)
          : typeof value === "string"
            ? value
            : "—";
      return unit === null ? text : `${text} ${unit}`;
    }
    case "list": {
      const list = Array.isArray(value) ? value : [];
      return list.length === 0 ? "empty" : list.map((item) => String(item)).join(", ");
    }
    case "tiers": {
      const tiers = asTiers(value);
      return tiers.length === 0
        ? "all sites"
        : tiers
            .map(
              (ids, index) =>
                `Tier ${index + 1}: ${ids.length === 0 ? "—" : ids.join(", ")}`,
            )
            .join(" · ");
    }
    case "map": {
      const record = asRecord(value);
      const entries = record === null ? [] : Object.entries(record);
      return entries.length === 0
        ? "empty"
        : entries.map(([key, entry]) => `${key}: ${String(entry)}`).join(", ");
    }
    case "enum":
    case "text":
    case "path":
    default:
      return typeof value === "string" && value.trim().length > 0 ? value : "blank";
  }
}

/** Key-order-insensitive: the same map typed in another order is not a change. */
export function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => sameValue(item, right[index]))
    );
  }
  if (isRecord(left) && isRecord(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(right, key) &&
        sameValue(
          (left)[key],
          (right)[key],
        ),
    );
  }
  return false;
}

/** The control's own client-side rule: an invalid draft disables Save and shows inline. */
export function clientProblem(
  setting: SettingsDescription,
  value: unknown,
  text: string | undefined,
  durationUnit?: string,
): string | null {
  switch (setting.kind) {
    case "number":
    case "integer": {
      if (isDurationUnit(setting.unit)) {
        const bounds = { min: setting.min, max: setting.max, integer: setting.kind === "integer" };
        if (text !== undefined) {
          const unit = isDurationUnit(durationUnit)
            ? durationUnit
            : defaultDurationUnit(
                typeof value === "number" ? value : null,
                setting.unit,
                setting.max,
              );
          return durationDraftProblem(text, unit, setting.unit, bounds);
        }
        if (typeof value !== "number") return "A duration is required.";
        return durationBoundsProblem(value, bounds, setting.unit);
      }
      const raw = text ?? (typeof value === "number" ? String(value) : "");
      const parsed = parseNumeric(raw, setting.kind === "integer");
      if (!parsed.ok) {
        if (parsed.reason === "empty") return "A value is required.";
        if (parsed.reason === "not-an-integer") return "Enter a whole number.";
        return "Enter a number.";
      }
      if (setting.min !== null && parsed.value < setting.min) {
        return `Must be at least ${setting.min}.`;
      }
      if (setting.max !== null && parsed.value > setting.max) {
        return `Must be at most ${setting.max}.`;
      }
      return null;
    }
    case "text":
    case "path": {
      const blank = typeof value === "string" ? value.trim().length === 0 : value === null;
      return blank && !setting.allowEmpty ? "A value is required." : null;
    }
    case "list": {
      const length = Array.isArray(value) ? value.length : 0;
      const required = setting.minItems ?? 0;
      if (length >= required) return null;
      return `At least ${required} ${required === 1 ? "value is" : "values are"} required.`;
    }
    case "tiers":
      return tierProblems(asTiers(value))[0] ?? null;
    default:
      return null;
  }
}

/**
 * One server refusal can implicate a second row: a fail window that must exceed
 * the stall window, a seed that is also blocked, an extra that is also excluded.
 * Either row can be the mistake, so both are lit.
 */
const CROSS_FIELD: Readonly<Record<string, readonly string[]>> = {
  "downloads.fail_hours": ["downloads.stall_hours"],
  "downloads.stall_hours": ["downloads.fail_hours"],
  extra_genres: ["exclude_genres"],
  exclude_genres: ["extra_genres"],
};

export function errorFor(key: string, errors: readonly ValidationError[]): string | null {
  const match = errors.find(
    (error) => error.path === key || (CROSS_FIELD[error.path] ?? []).includes(key),
  );
  return match?.message ?? null;
}

/** A read-only line for a setting whose editor is the Taste page. */
export function tasteSummary(setting: SettingsDescription): string {
  const value = setting.value;
  if (setting.kind === "map") {
    const record = asRecord(value);
    const entries = record === null ? [] : Object.entries(record);
    if (entries.length === 0) return "No genre weights; every genre is unweighted.";
    const shown = entries
      .slice(0, 4)
      .map(([genre, weight]) => `${genre} ${String(weight)}`)
      .join(", ");
    const tail = entries.length > 4 ? `, +${entries.length - 4} more` : "";
    return `${entries.length} genre${entries.length === 1 ? "" : "s"} weighted: ${shown}${tail}.`;
  }
  if (setting.kind === "list") {
    const list = Array.isArray(value) ? value : [];
    const noun = setting.itemKind === "mbid" ? "artist id" : "genre";
    if (list.length === 0) return `No ${noun}s.`;
    const shown = list
      .slice(0, 4)
      .map((item) => String(item))
      .join(", ");
    const tail = list.length > 4 ? `, +${list.length - 4} more` : "";
    return `${list.length} ${noun}${list.length === 1 ? "" : "s"}: ${shown}${tail}.`;
  }
  if (setting.key === "genre_top_n") return `${String(value)} titles read per genre.`;
  return formatValue(setting, value);
}

/** Past this many characters an audit value collapses to a summary that expands. */
export const AUDIT_VALUE_PREVIEW = 60;
