/**
 * Which implementations this build can configure, and what a row for one may
 * contain.
 *
 * The built-ins are the adapters that exist: six download clients — qBittorrent,
 * Transmission, Deluge, rTorrent and aria2 over torrents, SABnzbd over usenet —
 * the Torznab/Newznab pair, which share one adapter because the two dialects
 * share one request generator and one caps negotiation, and the `definition`
 * implementation, which names a stored JSON definition rather than a URL.
 * Everything else comes from the indexer catalogue.
 *
 * Catalogue entries split in two, and the split is the honest part of this
 * module:
 *
 * - an entry whose kind is `torznab` or `newznab` speaks a standard API, so it
 *   is configurable through the generic adapter and its protocol and privacy
 *   come from the catalogue fact;
 * - an entry whose kind is `definition-required` is a name and a domain and
 *   nothing else. It is listed as unavailable with its reason, and an instance
 *   that names it throws `ProviderUnavailableError` instead of building a
 *   generic client that would silently search the wrong thing.
 *
 * A field list is data rather than a switch in validation so the
 * implementations route and the write path cannot disagree about what is
 * required.
 */

import { DOWNLOAD_PROTOCOL } from "../domain.js";
import {
  CATALOGUE_PRIVACY,
  CATALOGUE_PROTOCOLS,
  catalogue,
  findEntry,
} from "../indexers/catalogue/index.js";
import { definitionCredentials } from "./definition-credentials.js";
import { shippedImplementation, shippedImplementations } from "./shipped.js";
import type {
  ProviderFieldSpec,
  ProviderImplementation,
  ProviderKind,
  ProviderSecretSpec,
  ProviderUnavailableReason,
} from "./types.js";

const URL_FIELD: ProviderFieldSpec = {
  field: "baseUrl",
  kind: "url",
  required: true,
  help: "Absolute http or https URL. Credentials in the URL are refused; put a secret in the secret field.",
};

const PORT_FIELD: ProviderFieldSpec = {
  field: "port",
  kind: "integer",
  required: false,
  min: 1,
  max: 65_535,
  help: "Optional port override; it must agree with any port already written in baseUrl.",
};

const PROTOCOL_FIELD: ProviderFieldSpec = {
  field: "protocol",
  kind: "enum",
  required: false,
  values: [...CATALOGUE_PROTOCOLS],
  help: "What the endpoint serves. It is fixed for a generic adapter and checked against the catalogue entry.",
};

const PRIVACY_FIELD: ProviderFieldSpec = {
  field: "privacy",
  kind: "enum",
  required: false,
  values: [...CATALOGUE_PRIVACY],
  help: "Who can see the tracker's traffic; defaults to the catalogue fact, or public for a generic endpoint.",
};

const DOWNLOAD_HOSTS_FIELD: ProviderFieldSpec = {
  field: "downloadHosts",
  kind: "text-list",
  required: false,
  help: "Extra bare hosts a download link may point at, beyond the indexer's own origin.",
};

/**
 * The client↔importer path contract, one entry per namespace pair. Every
 * download client carries it: a container that cannot see the client's path
 * answers "source does not exist" until the two namespaces are related.
 */
const PATH_MAPPINGS_FIELD: ProviderFieldSpec = {
  field: "pathMappings",
  kind: "text-list",
  required: false,
  help: "<client path>=<local path>; applied to a download's files before planning",
};

const API_KEY_SECRET: ProviderSecretSpec = {
  field: "apiKey",
  required: false,
  help: "The indexer's API key or passphrase. It is encrypted at rest and never returned.",
};

const CATEGORY_FIELD: ProviderFieldSpec = {
  field: "category",
  kind: "text",
  required: false,
  help: "Category a grab is added into when the request names none. A decided grab names its media type's category (movies, tv, music) itself.",
};

const SAVE_PATH_FIELD: ProviderFieldSpec = {
  field: "savePath",
  kind: "text",
  required: false,
  help: "Download root the client writes into. Decided grabs are filed in the media sub-folders (movies, tv, music); a grab with no media type uses this path directly.",
};

const QBT_SETTINGS: readonly ProviderFieldSpec[] = [
  URL_FIELD,
  PORT_FIELD,
  {
    field: "username",
    kind: "text",
    required: false,
    help: "Web UI sign-in name. Omit when the client trusts this subnet.",
  },
  CATEGORY_FIELD,
  SAVE_PATH_FIELD,
  PATH_MAPPINGS_FIELD,
];

const SAB_SETTINGS: readonly ProviderFieldSpec[] = [
  URL_FIELD,
  PORT_FIELD,
  {
    field: "category",
    kind: "text",
    required: false,
    help: "Category a grab is added into when the request names none; `*` is SABnzbd's Default. A decided grab names its media type's category (movies, tv, music), which must exist in SABnzbd.",
  },
  PATH_MAPPINGS_FIELD,
];

const SAB_SECRETS: readonly ProviderSecretSpec[] = [
  {
    field: "apiKey",
    required: true,
    help: "SABnzbd API key. It travels in the query string the protocol specifies, so every error message is scrubbed.",
  },
];

const QBT_SECRETS: readonly ProviderSecretSpec[] = [
  {
    field: "password",
    required: false,
    requiredWith: "username",
    help: "Web UI password. Required together with a username.",
  },
];

const INDEXER_SETTINGS: readonly ProviderFieldSpec[] = [
  URL_FIELD,
  PORT_FIELD,
  PROTOCOL_FIELD,
  PRIVACY_FIELD,
  DOWNLOAD_HOSTS_FIELD,
];

const INDEXER_SECRETS: readonly ProviderSecretSpec[] = [API_KEY_SECRET];

/**
 * A definition carries its own URL, protocol, privacy and capabilities; the row
 * names it and nothing else. The id is checked against the definition store the
 * moment the row is written, so a typo is a refusal with a field rather than a
 * search that quietly reaches nothing.
 */
const DEFINITION_SETTINGS: readonly ProviderFieldSpec[] = [
  {
    field: "definitionId",
    kind: "text",
    required: true,
    help: "The id of a stored definition. It supplies the site's URL, protocol, privacy and declared capabilities, and — for an HTML site — the login and the selectors that read its results page.",
  },
];

/**
 * What a site definition's login form or API can be filled with. The generic
 * kind declares all four as optional because it does not know the document yet;
 * a shipped site is described by `definitionSecrets`, which reads it.
 */
const DEFINITION_SECRETS: readonly ProviderSecretSpec[] = definitionCredentials();

const TRANSMISSION_SETTINGS: readonly ProviderFieldSpec[] = [
  URL_FIELD,
  {
    field: "username",
    kind: "text",
    required: false,
    help: "HTTP basic-auth user for the RPC endpoint. Omit when the client trusts this subnet.",
  },
  {
    field: "downloadDir",
    kind: "text",
    required: false,
    help: "Download root the client writes into. Decided grabs are filed in the media sub-folders (movies, tv, music); a grab with no media type uses this directory directly.",
  },
  PATH_MAPPINGS_FIELD,
];

const TRANSMISSION_SECRETS: readonly ProviderSecretSpec[] = [
  {
    field: "password",
    required: false,
    requiredWith: "username",
    help: "HTTP basic-auth password. Required together with a username.",
  },
];

const DELUGE_SETTINGS: readonly ProviderFieldSpec[] = [
  URL_FIELD,
  CATEGORY_FIELD,
  SAVE_PATH_FIELD,
  PATH_MAPPINGS_FIELD,
];

const DELUGE_SECRETS: readonly ProviderSecretSpec[] = [
  {
    field: "password",
    required: true,
    help: "Deluge web-UI password. The RPC login has no username, so this alone is the credential.",
  },
];

const RTORRENT_SETTINGS: readonly ProviderFieldSpec[] = [
  URL_FIELD,
  {
    field: "username",
    kind: "text",
    required: false,
    help: "HTTP basic-auth user for the reverse proxy rTorrent must sit behind; the daemon itself has no credentials.",
  },
  CATEGORY_FIELD,
  SAVE_PATH_FIELD,
  PATH_MAPPINGS_FIELD,
];

const RTORRENT_SECRETS: readonly ProviderSecretSpec[] = [
  {
    field: "password",
    required: false,
    requiredWith: "username",
    help: "HTTP basic-auth password for the reverse proxy. Required together with a username.",
  },
];

const ARIA2_SETTINGS: readonly ProviderFieldSpec[] = [URL_FIELD, SAVE_PATH_FIELD, PATH_MAPPINGS_FIELD];

const ARIA2_SECRETS: readonly ProviderSecretSpec[] = [
  {
    field: "secret",
    required: false,
    help: "aria2's `--rpc-secret`. Omit when the endpoint accepts unauthenticated calls.",
  },
];

const BUILT_INS: readonly ProviderImplementation[] = Object.freeze([
  Object.freeze({
    id: "qbittorrent",
    kind: "download-client",
    label: "qBittorrent",
    available: true,
    unavailableReason: null,
    adapter: "qbittorrent" as const,
    settings: QBT_SETTINGS,
    secrets: QBT_SECRETS,
    defaults: Object.freeze({}),
    protocol: DOWNLOAD_PROTOCOL.torrent,
    privacy: null,
    catalogueId: null,
    suggestedDomains: Object.freeze([]),
    requiresDefinition: false,
  }),
  Object.freeze({
    id: "sabnzbd",
    kind: "download-client",
    label: "SABnzbd",
    available: true,
    unavailableReason: null,
    adapter: "sabnzbd" as const,
    settings: SAB_SETTINGS,
    secrets: SAB_SECRETS,
    defaults: Object.freeze({}),
    protocol: DOWNLOAD_PROTOCOL.usenet,
    privacy: null,
    catalogueId: null,
    suggestedDomains: Object.freeze([]),
    requiresDefinition: false,
  }),
  Object.freeze({
    id: "torznab",
    kind: "site",
    label: "Torznab (any endpoint)",
    available: true,
    unavailableReason: null,
    adapter: "torznab" as const,
    settings: INDEXER_SETTINGS,
    secrets: INDEXER_SECRETS,
    defaults: Object.freeze({ protocol: DOWNLOAD_PROTOCOL.torrent, privacy: "public" }),
    protocol: DOWNLOAD_PROTOCOL.torrent,
    privacy: null,
    catalogueId: null,
    suggestedDomains: Object.freeze([]),
    requiresDefinition: false,
  }),
  Object.freeze({
    id: "newznab",
    kind: "site",
    label: "Newznab (any endpoint)",
    available: true,
    unavailableReason: null,
    adapter: "torznab" as const,
    settings: INDEXER_SETTINGS,
    secrets: INDEXER_SECRETS,
    defaults: Object.freeze({ protocol: DOWNLOAD_PROTOCOL.usenet, privacy: "public" }),
    protocol: DOWNLOAD_PROTOCOL.usenet,
    privacy: null,
    catalogueId: null,
    suggestedDomains: Object.freeze([]),
    requiresDefinition: false,
  }),
  Object.freeze({
    id: "knaben",
    kind: "site",
    label: "Knaben (public meta-search)",
    available: true,
    unavailableReason: null,
    adapter: "knaben" as const,
    settings: Object.freeze([]),
    secrets: Object.freeze([]),
    defaults: Object.freeze({}),
    protocol: DOWNLOAD_PROTOCOL.torrent,
    privacy: "public" as const,
    catalogueId: null,
    suggestedDomains: Object.freeze(["knaben.org"]),
    requiresDefinition: false,
  }),
  Object.freeze({
    id: "definition",
    kind: "site",
    label: "Stored site definition",
    available: true,
    unavailableReason: null,
    adapter: "definition" as const,
    settings: DEFINITION_SETTINGS,
    // The document is not a credential: its request headers are visible in the
    // listing, and the login it may declare is filled from these three.
    secrets: DEFINITION_SECRETS,
    defaults: Object.freeze({}),
    // The document decides both; the row has no independent answer.
    protocol: null,
    privacy: null,
    catalogueId: null,
    suggestedDomains: Object.freeze([]),
    requiresDefinition: false,
  }),
  Object.freeze({
    id: "transmission",
    kind: "download-client",
    label: "Transmission",
    available: true,
    unavailableReason: null,
    adapter: "transmission" as const,
    settings: TRANSMISSION_SETTINGS,
    secrets: TRANSMISSION_SECRETS,
    defaults: Object.freeze({}),
    protocol: DOWNLOAD_PROTOCOL.torrent,
    privacy: null,
    catalogueId: null,
    suggestedDomains: Object.freeze([]),
    requiresDefinition: false,
  }),
  Object.freeze({
    id: "deluge",
    kind: "download-client",
    label: "Deluge",
    available: true,
    unavailableReason: null,
    adapter: "deluge" as const,
    settings: DELUGE_SETTINGS,
    secrets: DELUGE_SECRETS,
    defaults: Object.freeze({}),
    protocol: DOWNLOAD_PROTOCOL.torrent,
    privacy: null,
    catalogueId: null,
    suggestedDomains: Object.freeze([]),
    requiresDefinition: false,
  }),
  Object.freeze({
    id: "rtorrent",
    kind: "download-client",
    label: "rTorrent",
    available: true,
    unavailableReason: null,
    adapter: "rtorrent" as const,
    settings: RTORRENT_SETTINGS,
    secrets: RTORRENT_SECRETS,
    defaults: Object.freeze({}),
    protocol: DOWNLOAD_PROTOCOL.torrent,
    privacy: null,
    catalogueId: null,
    suggestedDomains: Object.freeze([]),
    requiresDefinition: false,
  }),
  Object.freeze({
    id: "aria2",
    kind: "download-client",
    label: "aria2",
    available: true,
    unavailableReason: null,
    adapter: "aria2" as const,
    settings: ARIA2_SETTINGS,
    secrets: ARIA2_SECRETS,
    defaults: Object.freeze({}),
    protocol: DOWNLOAD_PROTOCOL.torrent,
    privacy: null,
    catalogueId: null,
    suggestedDomains: Object.freeze([]),
    requiresDefinition: false,
  }),
]);

const fromCatalogue = new Map<string, ProviderImplementation>();

function catalogueImplementation(id: string): ProviderImplementation | null {
  const cached = fromCatalogue.get(id);
  if (cached !== undefined) return cached;

  const entry = findEntry(id);
  if (entry === null) return null;

  const requiresDefinition = entry.kind === "definition-required";
  const adapter = requiresDefinition ? null : "torznab";
  const reason: ProviderUnavailableReason | null = requiresDefinition
    ? "definition-required"
    : null;

  const implementation: ProviderImplementation = Object.freeze({
    id: entry.id,
    kind: "site",
    label: entry.name,
    available: !requiresDefinition,
    unavailableReason: reason,
    adapter,
    settings: INDEXER_SETTINGS,
    secrets: INDEXER_SECRETS,
    defaults: Object.freeze({
      protocol: entry.protocol,
      privacy: entry.privacy,
    }),
    protocol: entry.protocol,
    privacy: entry.privacy,
    catalogueId: entry.id,
    suggestedDomains: entry.domains,
    requiresDefinition,
  });
  fromCatalogue.set(id, implementation);
  return implementation;
}

/**
 * Resolves one implementation. The built-ins win a name collision so a
 * catalogue entry can never shadow the adapter ids the registry documents.
 */
export function implementationFor(
  kind: ProviderKind,
  id: string,
): ProviderImplementation | null {
  if (typeof id !== "string" || id.length === 0) return null;
  const builtIn = BUILT_INS.find((entry) => entry.kind === kind && entry.id === id);
  if (builtIn !== undefined) return builtIn;
  if (kind !== "site") return null;
  // A shipped definition upgrades the catalogue's placeholder for the same id:
  // the site is no longer "known by name, needs a definition" — it has one.
  return shippedImplementation(id) ?? catalogueImplementation(id);
}

/**
 * What a person is choosing between, in the order the form should offer it.
 *
 * A shipped definition is a site by name with a login; a catalogue entry with a
 * standard API is a site by name with a key; the generic adapters are the
 * fallback for anything else. Ordering by that rank keeps the ~100 real sites
 * above the three boxes that ask for a URL — the list is the same data either
 * way, but the first row should be something a person recognises.
 */
function siteRank(entry: ProviderImplementation): number {
  if (entry.adapter === "definition" && entry.id !== "definition") return 0;
  if (entry.catalogueId !== null) return 1;
  return 2;
}

/**
 * Every implementation a form may offer, optionally one kind only. Catalogue
 * entries are included even when unavailable: the list says so, rather than
 * hiding a site the operator has heard of.
 */
export function listImplementations(kind?: ProviderKind): readonly ProviderImplementation[] {
  const builtIns = kind === undefined ? BUILT_INS : BUILT_INS.filter((entry) => entry.kind === kind);
  if (kind === "download-client") return Object.freeze([...builtIns]);

  const shipped = shippedImplementations();
  const shippedIds = new Set(shipped.map((entry) => entry.id));
  const builtInIds = new Set(BUILT_INS.map((entry) => entry.id));
  const entries = catalogue()
    .filter((entry) => !shippedIds.has(entry.id) && !builtInIds.has(entry.id))
    .map((entry) => catalogueImplementation(entry.id))
    .filter((entry): entry is ProviderImplementation => entry !== null);
  const sites = [...builtIns, ...entries, ...shipped];
  if (kind === undefined) return Object.freeze(sites);
  return Object.freeze(sites.sort((left, right) =>
    siteRank(left) - siteRank(right) || left.label.localeCompare(right.label)));
}
