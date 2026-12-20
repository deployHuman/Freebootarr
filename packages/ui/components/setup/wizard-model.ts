import type {
  MediaType,
  SettingsResponse,
  SetupResponse,
  StoragePurpose,
} from "../../lib/types";

export const DOWNLOAD_ROOT = "import.download_root";
export const LIBRARY_ROOT = "import.library_root";
export const MEDIA_TYPES: readonly MediaType[] = ["music", "movie", "tv"];
export const TIMEZONE_NOTE = "detected from the browser in /setup";
export const TIMEZONE_SETTINGS_LINK =
  "/settings?scope=shared&category=general#setting-general.timezone";

export type TimezoneStatus =
  | { state: "saving" }
  | { state: "saved"; zone: string }
  | { state: "error"; message: string };

export const STEPS = [
  {
    id: "discover",
    label: "Discovery",
    title: "Find the apps you already use",
    detail: "If you already run a media server or download client, find it here. You can also continue without scanning.",
    check: null,
  },
  {
    id: "lookups",
    label: "External lookups",
    title: "Add online lookups",
    detail:
      "Optional metadata, artwork and fingerprint matching from MusicBrainz, TMDb and AcoustID. None are required; each one switches on when its credential is saved.",
    check: "lookups",
  },
  {
    id: "folders",
    label: "Folders",
    title: "Give your library a home",
    detail: "Choose where finished downloads arrive and where Freebootarr should put your files.",
    check: "roots",
  },
  {
    id: "client",
    label: "Download client",
    title: "Connect a download client",
    detail: "Add or enable a client to handle downloads. Use Test to make sure Freebootarr can reach it.",
    check: "provider",
  },
  {
    id: "sites",
    label: "Sites",
    title: "Add a site to search",
    detail:
      "Pick a site this build knows and sign in, or paste a Torznab or Newznab address. One is enough to search.",
    check: "site",
  },
] as const;

export type Step = (typeof STEPS)[number];
export type Stage = Step["id"] | "welcome" | "review";
export type FolderPane = StoragePurpose | "library" | "network";

export const MEDIA_NAMES: Record<MediaType, string> = { music: "Music", movie: "Movies", tv: "TV shows" };

export function storedRoot(settings: SettingsResponse | null, key: string): string {
  const value = settings?.settings.find((entry) => entry.key === key)?.value;
  return typeof value === "string" ? value : "";
}

/** The switch is a setting; this is the one key each checkbox writes. */
export function enabledKey(type: MediaType): string {
  return `media.${type}.enabled`;
}

/** The same site counts in one line, for the Sites card and the review step. */
export function searchCountLine(search: SetupResponse["search"]): string {
  const plural = (count: number, one: string, many: string): string =>
    `${count} ${count === 1 ? one : many}`;
  return [
    plural(search.enabled, "enabled site", "enabled sites"),
    plural(search.direct, "direct site row", "direct site rows"),
    plural(search.generic, "generic endpoint", "generic endpoints"),
    plural(search.unavailable, "unavailable row", "unavailable rows"),
  ].join(" · ");
}
