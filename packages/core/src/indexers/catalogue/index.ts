/**
 * The indexer catalogue: facts about sites, never recipes for querying them.
 *
 * A catalogue entry says a site exists, where it lives and what it indexes. It
 * deliberately cannot say how to log in, which path to request or how to read
 * the response: those are the parts of an indexer that belong to a
 * site-specific definition.
 *
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DOWNLOAD_PROTOCOL, DOWNLOAD_PROTOCOLS } from "../../domain.js";
import { isRecord } from "../../json.js";

export const CATALOGUE_KINDS = ["torznab", "newznab", "definition-required"] as const;
export type CatalogueKind = (typeof CATALOGUE_KINDS)[number];

export const CATALOGUE_PROTOCOLS = DOWNLOAD_PROTOCOLS;
export type CatalogueProtocol = (typeof CATALOGUE_PROTOCOLS)[number];

export const CATALOGUE_PRIVACY = ["public", "semi-private", "private"] as const;
export type CataloguePrivacy = (typeof CATALOGUE_PRIVACY)[number];

export const CATALOGUE_MEDIA_TYPES = [
  "movie",
  "tv",
  "music",
  "book",
  "game",
  "anime",
  "software",
] as const;
export type CatalogueMediaType = (typeof CATALOGUE_MEDIA_TYPES)[number];

export const CATALOGUE_CATEGORIES = [
  "movies",
  "tv",
  "audio",
  "books",
  "games",
  "software",
  "anime",
  "xxx",
] as const;
export type CatalogueCategory = (typeof CATALOGUE_CATEGORIES)[number];

export interface CatalogueEntry {
  /** Stable slug; a user's saved configuration refers to this, so it never changes. */
  readonly id: string;
  readonly name: string;
  readonly kind: CatalogueKind;
  readonly protocol: CatalogueProtocol;
  readonly privacy: CataloguePrivacy;
  readonly mediaTypes: readonly CatalogueMediaType[];
  readonly categories: readonly CatalogueCategory[];
  /** Empty when we are not confident of a current domain; a wrong link is worse than none. */
  readonly domains: readonly string[];
  readonly notes?: string;
}

/** What a UI form needs to create an indexer from a catalogue entry. */
export interface IndexerPreset {
  readonly id: string;
  readonly name: string;
  readonly protocol: CatalogueProtocol;
  readonly privacy: CataloguePrivacy;
  readonly kind: CatalogueKind;
  /** True when the user must supply an endpoint that speaks the standard API. */
  readonly requiresUrl: true;
  /** True when this entry cannot work until a definition exists. */
  readonly requiresDefinition: boolean;
  readonly suggestedDomains: readonly string[];
}

const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const UNKNOWN_ID = "<unknown id>";

function invalid(id: string, message: string): never {
  throw new TypeError(`catalogue entry "${id}": ${message}`);
}

function requireObject(value: unknown, id: string): Record<string, unknown> {
  if (!isRecord(value)) invalid(id, "must be an object");
  return value;
}

function requireText(value: unknown, id: string, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    invalid(id, `${field} must be a non-empty string`);
  }
  return value;
}

function requireEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  id: string,
  field: string,
): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    invalid(id, `${field} must be one of ${allowed.join(", ")} (got ${String(value)})`);
  }
  return value as T;
}

function requireEnumList<T extends string>(
  value: unknown,
  allowed: readonly T[],
  id: string,
  field: string,
  options: { readonly allowEmpty: boolean },
): T[] {
  if (!Array.isArray(value)) invalid(id, `${field} must be an array`);
  if (!options.allowEmpty && value.length === 0) {
    invalid(id, `${field} must not be empty`);
  }
  return value.map((item, index) => requireEnum(item, allowed, id, `${field}[${index}]`));
}

/**
 * A domain is a bare host. Schemes, paths and whitespace all mean the value is
 * actually a URL, which would be copied into a form field that expects a host.
 */
function requireDomain(value: unknown, id: string, field: string): string {
  const domain = requireText(value, id, field);
  if (domain.includes("://")) invalid(id, `${field} must not contain a scheme (got ${domain})`);
  if (domain.includes("/")) invalid(id, `${field} must not contain a path (got ${domain})`);
  if (/\s/.test(domain)) invalid(id, `${field} must not contain whitespace (got ${domain})`);
  if (domain.startsWith(".") || domain.endsWith(".")) {
    invalid(id, `${field} must be a bare host (got ${domain})`);
  }
  return domain.toLowerCase();
}

function validateEntry(
  value: unknown,
  index: number,
  seen: Set<string>,
): CatalogueEntry {
  const raw = requireObject(value, UNKNOWN_ID);
  const rawId = raw["id"];
  const id = typeof rawId === "string" && rawId.length > 0 ? rawId : `${UNKNOWN_ID} at index ${index}`;

  if (typeof rawId !== "string" || rawId.length === 0) {
    invalid(id, "id must be a non-empty string");
  }
  if (!ID_PATTERN.test(rawId)) {
    invalid(id, `id must be kebab-case (lowercase words joined by single hyphens)`);
  }
  if (seen.has(rawId)) invalid(id, "duplicate id");
  seen.add(rawId);

  const name = requireText(raw["name"], id, "name");
  const kind = requireEnum(raw["kind"], CATALOGUE_KINDS, id, "kind");
  const protocol = requireEnum(raw["protocol"], CATALOGUE_PROTOCOLS, id, "protocol");
  const privacy = requireEnum(raw["privacy"], CATALOGUE_PRIVACY, id, "privacy");
  const mediaTypes = requireEnumList(raw["mediaTypes"], CATALOGUE_MEDIA_TYPES, id, "mediaTypes", {
    allowEmpty: false,
  });
  const categories = requireEnumList(raw["categories"], CATALOGUE_CATEGORIES, id, "categories", {
    allowEmpty: true,
  });

  const rawDomains = raw["domains"];
  if (!Array.isArray(rawDomains)) invalid(id, "domains must be an array");
  const domains = rawDomains.map((domain, domainIndex) =>
    requireDomain(domain, id, `domains[${domainIndex}]`),
  );

  // A standard-API entry without a domain can never be added: the operator has
  // nothing to point the client at. Rejecting it at load keeps a placeholder
  // from looking like a working indexer.
  if (kind !== "definition-required" && domains.length === 0) {
    invalid(id, `a ${kind} entry needs at least one domain`);
  }

  // Torznab is the torrent dialect of the Newznab protocol and Newznab the
  // usenet one; a mismatched pair would make the UI request the wrong kind of
  // endpoint and fail at the first fetch.
  if (kind === "torznab" && protocol !== DOWNLOAD_PROTOCOL.torrent) {
    invalid(id, "a torznab entry must use the torrent protocol");
  }
  if (kind === "newznab" && protocol !== DOWNLOAD_PROTOCOL.usenet) {
    invalid(id, "a newznab entry must use the usenet protocol");
  }

  const notes = raw["notes"];
  if (notes !== undefined && typeof notes !== "string") {
    invalid(id, "notes must be a string when present");
  }

  return Object.freeze({
    id: rawId,
    name,
    kind,
    protocol,
    privacy,
    mediaTypes: Object.freeze(mediaTypes),
    categories: Object.freeze(categories),
    domains: Object.freeze(domains),
    ...(notes === undefined ? {} : { notes }),
  });
}

/**
 * Validates raw catalogue data. Exported so a test can prove the rejection
 * rules with a fixture instead of corrupting the shipped data.
 */
export function validateCatalogue(value: unknown): CatalogueEntry[] {
  if (!Array.isArray(value)) {
    throw new TypeError("catalogue must be an array of entries");
  }
  const seen = new Set<string>();
  return value.map((entry, index) => validateEntry(entry, index, seen));
}

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * `tsc` emits only TypeScript, so `dist/` has no `entries.json`. Resolving the
 * package's `src/` tree keeps the catalogue working from a build until the
 * package grows an asset-copy step; the first candidate covers `src/` itself.
 */
const DATA_CANDIDATES = [
  join(HERE, "entries.json"),
  join(HERE, "..", "..", "..", "src", "indexers", "catalogue", "entries.json"),
];

function readCatalogueData(): unknown {
  for (const candidate of DATA_CANDIDATES) {
    try {
      return JSON.parse(readFileSync(candidate, "utf8")) as unknown;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  throw new Error(
    `indexer catalogue data not found; looked in ${DATA_CANDIDATES.join(", ")}`,
  );
}

const ENTRIES: readonly CatalogueEntry[] = Object.freeze(validateCatalogue(readCatalogueData()));
const BY_ID = new Map(ENTRIES.map((entry) => [entry.id, entry] as const));

/** Parsed, validated, frozen. The data is checked once, at module load. */
export function catalogue(): readonly CatalogueEntry[] {
  return ENTRIES;
}

export function findEntry(id: string): CatalogueEntry | null {
  return BY_ID.get(id) ?? null;
}

/**
 * Rank tiers, lowest first. An exact id match must win so that typing a slug
 * in a command palette selects that indexer rather than a site whose name
 * merely contains the text.
 */
function rank(entry: CatalogueEntry, needle: string): number | null {
  const id = entry.id.toLowerCase();
  const name = entry.name.toLowerCase();
  const domains = entry.domains.map((domain) => domain.toLowerCase());

  if (id === needle) return 0;
  if (id.startsWith(needle)) return 1;
  if (name === needle || name.startsWith(needle)) return 2;
  if (domains.some((domain) => domain === needle || domain.startsWith(`${needle}.`))) return 3;
  if (id.includes(needle)) return 4;
  if (name.includes(needle)) return 5;
  if (domains.some((domain) => domain.includes(needle))) return 6;
  return null;
}

export function searchCatalogue(
  query: string,
  options: { readonly limit?: number } = {},
): readonly CatalogueEntry[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return Object.freeze([]);

  const ranked: { entry: CatalogueEntry; rank: number }[] = [];
  for (const entry of ENTRIES) {
    const score = rank(entry, needle);
    if (score !== null) ranked.push({ entry, rank: score });
  }
  ranked.sort((left, right) => left.rank - right.rank || (left.entry.id < right.entry.id ? -1 : 1));

  const limit = options.limit;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
    throw new TypeError("limit must be a non-negative integer");
  }
  const chosen = limit === undefined ? ranked : ranked.slice(0, limit);
  return Object.freeze(chosen.map((item) => item.entry));
}

export function filterCatalogue(filter: {
  readonly protocol?: CatalogueProtocol;
  readonly privacy?: CataloguePrivacy;
  readonly kind?: CatalogueKind;
  readonly mediaType?: string;
}): readonly CatalogueEntry[] {
  return Object.freeze(
    ENTRIES.filter(
      (entry) =>
        (filter.protocol === undefined || entry.protocol === filter.protocol) &&
        (filter.privacy === undefined || entry.privacy === filter.privacy) &&
        (filter.kind === undefined || entry.kind === filter.kind) &&
        (filter.mediaType === undefined ||
          (entry.mediaTypes as readonly string[]).includes(filter.mediaType)),
    ),
  );
}

export function presetFor(id: string): IndexerPreset | null {
  const entry = findEntry(id);
  if (entry === null) return null;
  return Object.freeze({
    id: entry.id,
    name: entry.name,
    protocol: entry.protocol,
    privacy: entry.privacy,
    kind: entry.kind,
    requiresUrl: true as const,
    requiresDefinition: entry.kind === "definition-required",
    suggestedDomains: entry.domains,
  });
}
