/**
 * Everything that differs between the four apps, as data.
 *
 * A new fork or a new resource is an entry here plus a reader, never another
 * `if (kind === "sonarr")` in the planner. The mapping tables are the same
 * idea for the provider side: which *arr implementation means ours, and which
 * source field feeds which target field.
 */

import { DOWNLOAD_PROTOCOL, type DownloadProtocol, type MediaType } from "../domain.js";
import type { IndexerDefinition } from "../indexers/definition/types.js";
import { shippedDefinitions } from "../indexers/definitions/shipped.js";
import type { IndexerPrivacy } from "../indexers/types.js";
import type { ArrIndexer, ArrKind, ArrResourceName } from "./types.js";

export interface ArrKindDescriptor {
  readonly kind: ArrKind;
  readonly label: string;
  /** The `appName` the app reports; the identity check compares against it. */
  readonly appName: string;
  /** The settings namespace this app fills; null for a manager that owns none. */
  readonly mediaType: MediaType | null;
  /** Fields carrying this app's download category, in priority order. */
  readonly categoryFields: readonly string[];
  /** The resources this app answers. Prowlarr has no root folders or path maps. */
  readonly resources: readonly ArrResourceName[];
  /**
   * True when the app serves its indexers as its own feeds rather than as
   * tracker endpoints. Prowlarr masks the passkeys, so each row becomes a
   * proxy at `{app}/{indexerId}/api` with the app's own key.
   */
  readonly proxyIndexers: boolean;
}

/** The one non-list endpoint the reader calls. */
export const ARR_STATUS_PATH = "system/status";

/** How a report names a resource; the key is an implementation detail. */
export const ARR_RESOURCE_LABELS: Readonly<Record<ArrResourceName, string>> = Object.freeze({
  rootFolders: "root folders",
  downloadClients: "download clients",
  indexers: "indexers",
  remotePathMappings: "remote path mappings",
  applications: "applications",
});

/** The URL under an API root for each resource. */
export const ARR_RESOURCE_PATHS: Readonly<Record<ArrResourceName, string>> = Object.freeze({
  rootFolders: "rootfolder",
  downloadClients: "downloadclient",
  indexers: "indexer",
  remotePathMappings: "remotepathmapping",
  applications: "applications",
});

const MANAGER_RESOURCES: readonly ArrResourceName[] = [
  "downloadClients",
  "indexers",
  "applications",
];

const MEDIA_RESOURCES: readonly ArrResourceName[] = [
  "rootFolders",
  "downloadClients",
  "indexers",
  "remotePathMappings",
];

/**
 * One row per app. `mediaType` is the only place a kind becomes a settings
 * namespace; the planner never spells `media.tv.library_root` by kind.
 */
export const ARR_KIND_DESCRIPTORS: Readonly<Record<ArrKind, ArrKindDescriptor>> = Object.freeze({
  sonarr: {
    kind: "sonarr",
    label: "Sonarr",
    appName: "Sonarr",
    mediaType: "tv",
    categoryFields: ["tvCategory"],
    resources: MEDIA_RESOURCES,
    proxyIndexers: false,
  },
  radarr: {
    kind: "radarr",
    label: "Radarr",
    appName: "Radarr",
    mediaType: "movie",
    categoryFields: ["movieCategory"],
    resources: MEDIA_RESOURCES,
    proxyIndexers: false,
  },
  lidarr: {
    kind: "lidarr",
    label: "Lidarr",
    appName: "Lidarr",
    mediaType: "music",
    categoryFields: ["musicCategory"],
    resources: MEDIA_RESOURCES,
    proxyIndexers: false,
  },
  prowlarr: {
    kind: "prowlarr",
    label: "Prowlarr",
    appName: "Prowlarr",
    mediaType: null,
    categoryFields: [],
    resources: MANAGER_RESOURCES,
    proxyIndexers: true,
  },
});

/**
 * Target field names the planner treats specially. Everything else it copies
 * is named by the target descriptor and the source mapping table.
 */
export const ARR_PROVIDER_FIELDS = Object.freeze({
  baseUrl: "baseUrl",
  category: "category",
  port: "port",
  pathMappings: "pathMappings",
  protocol: "protocol",
  privacy: "privacy",
  definitionId: "definitionId",
} as const);

/** The category is one target field; these source names are tried in order. */
export const ARR_CATEGORY_FALLBACKS: readonly string[] = ["category"];

/**
 * Which of our download-client implementations an *arr class name means.
 * Keys are lower-case because the class name is not part of a contract.
 */
export const ARR_CLIENT_IMPLEMENTATIONS: Readonly<Record<string, string>> = Object.freeze({
  qbittorrent: "qbittorrent",
  sabnzbd: "sabnzbd",
  transmission: "transmission",
  deluge: "deluge",
  rtorrent: "rtorrent",
  aria2: "aria2",
});

/** Which of our indexer implementations a standard *arr implementation means. */
export const ARR_INDEXER_IMPLEMENTATIONS: Readonly<
  Record<
    string,
    { readonly implementation: "torznab" | "newznab"; readonly protocol: DownloadProtocol }
  >
> = Object.freeze({
  torznab: { implementation: "torznab", protocol: DOWNLOAD_PROTOCOL.torrent },
  newznab: { implementation: "newznab", protocol: DOWNLOAD_PROTOCOL.usenet },
});

/**
 * Prowlarr does not expose a standard implementation for an indexer it owns;
 * its protocol is what decides which of our two dialects its feed speaks.
 */
export const ARR_PROXY_IMPLEMENTATIONS: Readonly<
  Record<
    DownloadProtocol,
    { readonly implementation: "torznab" | "newznab"; readonly protocol: DownloadProtocol }
  >
> = Object.freeze({
  torrent: { implementation: "torznab", protocol: DOWNLOAD_PROTOCOL.torrent },
  usenet: { implementation: "newznab", protocol: DOWNLOAD_PROTOCOL.usenet },
});

/** Two names compare only when their letters and digits are identical. */
function definitionKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/**
 * The shipped definition an *arr indexer names, or null when none is exact.
 *
 * Prowlarr's `definitionName` is the definition's own id; a Sonarr or Radarr
 * indexer has no such field, so its name is the next best thing. The candidates
 * are tried in that order and compared, normalised, against each shipped
 * definition's id and name. The match is exact on purpose — a near miss would
 * send a tracker's login to the wrong site, which is worse than a proxy row.
 * Two documents answering the same key are ambiguous, so they are no match.
 */
export function matchShippedDefinition(indexer: ArrIndexer): IndexerDefinition | null {
  const candidates = [indexer.definitionName, indexer.name, indexer.implementationName]
    .filter((value): value is string => typeof value === "string")
    .map(definitionKey)
    .filter((value) => value.length > 0);
  for (const candidate of candidates) {
    const matches = shippedDefinitions().filter(
      (definition) =>
        definitionKey(definition.id) === candidate || definitionKey(definition.name) === candidate,
    );
    if (matches.length === 1) return matches[0] ?? null;
  }
  return null;
}

/** A built-in named adapter a Prowlarr indexer can be imported as. */
export interface ArrNamedSite {
  readonly implementation: string;
  readonly name: string;
  readonly protocol: DownloadProtocol;
  readonly privacy: IndexerPrivacy;
}

const ARR_NAMED_SITES: readonly ArrNamedSite[] = Object.freeze([
  {
    implementation: "knaben",
    name: "Knaben",
    protocol: DOWNLOAD_PROTOCOL.torrent,
    privacy: "public",
  },
]);

/**
 * A named built-in site for a source indexer, or null when none is exact.
 *
 * These are adapters, not documents: they carry no settings and no credential,
 * so the import only needs the implementation id. The match is exact for the
 * same reason as a definition match.
 */
export function matchNamedSite(indexer: ArrIndexer): ArrNamedSite | null {
  const candidates = [indexer.definitionName, indexer.name, indexer.implementationName]
    .filter((value): value is string => typeof value === "string")
    .map(definitionKey)
    .filter((value) => value.length > 0);
  for (const candidate of candidates) {
    const matches = ARR_NAMED_SITES.filter(
      (site) =>
        definitionKey(site.implementation) === candidate || definitionKey(site.name) === candidate,
    );
    if (matches.length === 1) return matches[0] ?? null;
  }
  return null;
}

/**
 * Target setting field → source field candidates. `baseUrl` and `category` are
 * computed (they combine several source fields), so they are not here.
 * A target field absent from this table is not imported, even if the source
 * happens to carry a value with that name.
 */
export const ARR_CLIENT_SETTING_SOURCES: Readonly<Record<string, readonly string[]>> =
  Object.freeze({
    username: ["username"],
    savePath: ["savePath", "completedDirectory", "downloadDirectory", "directory"],
    downloadDir: [
      "tvDirectory",
      "movieDirectory",
      "musicDirectory",
      "downloadDirectory",
      "directory",
    ],
  });

/** Target secret field → source field candidates. A masked source value is `needs`. */
export const ARR_CLIENT_SECRET_SOURCES: Readonly<Record<string, readonly string[]>> =
  Object.freeze({
    password: ["password"],
    apiKey: ["apiKey"],
    secret: ["secretToken"],
  });

/** The secret every indexer row carries; a Prowlarr proxy row uses Prowlarr's key. */
export const ARR_INDEXER_KEY_FIELD = "apiKey";

/** The same table for indexers. */
export const ARR_INDEXER_SECRET_SOURCES: Readonly<Record<string, readonly string[]>> =
  Object.freeze({
    [ARR_INDEXER_KEY_FIELD]: [ARR_INDEXER_KEY_FIELD],
  });

/** Prowlarr serialises `SemiPrivate` as `semiPrivate`; ours is hyphenated. */
const PRIVACY_ALIASES: Readonly<Record<string, IndexerPrivacy>> = Object.freeze({
  public: "public",
  private: "private",
  semiprivate: "semi-private",
  "semi-private": "semi-private",
  semi_private: "semi-private",
});

export function arrPrivacy(value: unknown): IndexerPrivacy | null {
  if (typeof value !== "string") return null;
  return PRIVACY_ALIASES[value.trim().toLowerCase()] ?? null;
}

/**
 * What every app leaves behind because Freebootarr has no target for it yet.
 * Named per kind, so the report says what the old app keeps instead of a vague
 * "some settings were not imported".
 */
export const ARR_NOT_IMPORTED: Readonly<Record<ArrKind, readonly string[]>> = Object.freeze({
  sonarr: [
    "quality profiles and custom formats",
    "naming templates and media-management switches",
    "tags, delay profiles and release profiles",
    "library series and episode files",
  ],
  radarr: [
    "quality profiles and custom formats",
    "naming templates and media-management switches",
    "tags, delay profiles and release profiles",
    "library movies and files",
  ],
  lidarr: [
    "quality profiles and custom formats",
    "naming templates and media-management switches",
    "tags, delay profiles and release profiles",
    "library artists, albums and files",
  ],
  prowlarr: [
    "app profiles and the applications it fills",
    "indexer proxies and per-indexer priorities",
    "indexer definitions (another project's licensed corpus)",
  ],
});

export function arrDescriptor(kind: ArrKind): ArrKindDescriptor {
  return ARR_KIND_DESCRIPTORS[kind];
}
