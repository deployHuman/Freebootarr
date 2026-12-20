/**
 * The catalog read model: a title, not a file row.
 *
 * `library_entries` is the evidence for what exists, one row per placed file.
 * This module groups those rows by subject, unions the things we are pursuing
 * and the policies a person set, and left-joins the display cache. It is a
 * projection, never a second inventory: a title with no file and no policy is
 * not in the catalog just because a provider once answered for it.
 *
 * The SQLite writer registers this same key derivation for indexed file rows.
 * Movies and music are their subject; TV episodes map to one series card.
 */

import type { MediaType } from "../domain.js";
import type { ScreenMetadataDetails } from "../metadata/screen.js";
import { WANTED_STATE } from "../wanted/types.js";
import { tvSeriesKeyOf } from "./episodes.js";

export const CATALOG_STATUSES = ["owned", "partial", "wanted", "missing", "never"] as const;
export type CatalogStatus = (typeof CATALOG_STATUSES)[number];

export const CATALOG_TRACKING = ["never", "owned", "future", "all"] as const;
export type CatalogTracking = (typeof CATALOG_TRACKING)[number];

export const CATALOG_METADATA_STATES = [
  "local",
  "online",
  "partial",
  "stale",
  "missing",
  "review",
] as const;
export type CatalogMetadataState = (typeof CATALOG_METADATA_STATES)[number];

export const CATALOG_SORTS = ["recent", "title", "year", "priority", "size"] as const;
export type CatalogSort = (typeof CATALOG_SORTS)[number];

export type ArtworkKind = "poster" | "backdrop" | "banner" | "thumb" | "season-poster";
export type ArtworkSource =
  | "local-nfo"
  | "embedded"
  | "tmdb"
  | "fanarttv"
  | "cover-art-archive"
  | "manual";

/** A reference to artwork. Local paths are served only from a configured root. */
export interface ArtworkRef {
  /**
   * `embedded` names a media file whose own tags carry the image. It is a path,
   * not a copy: the artwork route extracts the bytes when a browser asks for
   * them, so the catalog never duplicates a file the library already owns.
   */
  readonly kind: "local" | "embedded" | "provider" | "none";
  readonly path?: string;
  readonly provider?: string;
  readonly id?: string;
  readonly size?: string;
  readonly mime?: string;
  readonly width?: number;
  readonly height?: number;
  readonly source?: ArtworkSource;
}

/** The artwork kinds a screen metadata refresh can collect from providers. */
export const METADATA_ARTWORK_KINDS = [
  "poster",
  "backdrop",
  "logo",
  "banner",
  "landscape",
  "clearart",
  "discart",
] as const;
export type MetadataArtworkKind = (typeof METADATA_ARTWORK_KINDS)[number];

/** One provider artwork reference with the type the writer places it as. */
export interface MetadataArtworkEntry {
  readonly kind: MetadataArtworkKind;
  readonly ref: ArtworkRef;
}

/** One subject's aggregate from `library_entries`; not one file. */
export interface CatalogGroup {
  readonly mediaType: MediaType;
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly qualityLabels: readonly string[];
  readonly firstAddedAt: string | null;
  readonly lastAddedAt: string | null;
}

export interface SubjectMetadataRecord {
  readonly catalogKey: string;
  readonly mediaType: MediaType;
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly name: string;
  readonly sortName: string | null;
  readonly year: number | null;
  readonly overview: string | null;
  readonly provider: string | null;
  readonly providerId: string | null;
  readonly poster: ArtworkRef | null;
  readonly backdrop: ArtworkRef | null;
  /** Rich screen facts used to build a complete Kodi/TMM-style NFO. */
  readonly details: ScreenMetadataDetails | null;
  /** Every provider artwork reference the screen title offers. */
  readonly artwork: readonly MetadataArtworkEntry[];
  readonly localNfoPath: string | null;
  readonly localArt: readonly ArtworkRef[];
  readonly provenance: Readonly<Record<string, string>>;
  readonly state: CatalogMetadataState;
  readonly fetchedAt: string | null;
  readonly updatedAt: string;
}

export interface SubjectPolicyRecord {
  readonly catalogKey: string;
  readonly mediaType: MediaType;
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly tracking: CatalogTracking;
  readonly favourite: boolean;
  readonly priority: number;
  readonly origin: "manual" | "import-list" | "delete" | "migration";
  readonly reason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly updatedBy: string | null;
}

export const METADATA_CANDIDATE_STATES = ["pending", "accepted", "rejected", "never"] as const;
export type MetadataCandidateState = (typeof METADATA_CANDIDATE_STATES)[number];
export const METADATA_CANDIDATE_STATE = {
  pending: "pending",
  accepted: "accepted",
  rejected: "rejected",
  never: "never",
} as const satisfies Readonly<Record<MetadataCandidateState, MetadataCandidateState>>;

export const METADATA_CANDIDATE_SOURCES = ["local", "online", "manual"] as const;
export type MetadataCandidateSource = (typeof METADATA_CANDIDATE_SOURCES)[number];

export interface MetadataCandidateRecord {
  readonly id: number;
  readonly catalogKey: string;
  readonly mediaType: MediaType;
  readonly subjectName: string;
  readonly provider: string;
  readonly providerId: string;
  readonly kind: string;
  readonly name: string;
  readonly originalTitle: string | null;
  readonly overview: string | null;
  readonly posterPath: string | null;
  readonly year: number | null;
  readonly score: number | null;
  readonly source: MetadataCandidateSource;
  readonly evidence: Readonly<Record<string, unknown>>;
  readonly state: MetadataCandidateState;
  readonly createdAt: string;
  readonly decidedAt: string | null;
  readonly decidedBy: string | null;
  readonly reason: string | null;
}

export interface MetadataCandidateInput {
  readonly catalogKey: string;
  readonly mediaType: MediaType;
  readonly subjectName: string;
  readonly provider: string;
  readonly providerId: string;
  readonly kind: string;
  readonly name: string;
  readonly originalTitle: string | null;
  readonly overview: string | null;
  readonly posterPath: string | null;
  readonly year: number | null;
  readonly score: number | null;
  readonly source: MetadataCandidateSource;
  readonly evidence: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

export interface MetadataCandidateQuery {
  readonly state?: MetadataCandidateState | undefined;
  readonly mediaType?: MediaType | undefined;
  readonly catalogKey?: string | undefined;
  readonly text?: string | undefined;
  readonly limit: number;
  readonly offset: number;
}

export interface MetadataCandidatePage {
  readonly candidates: readonly MetadataCandidateRecord[];
  readonly page: { readonly limit: number; readonly offset: number; readonly returned: number };
}

export interface MetadataSummary {
  readonly counts: Readonly<Record<CatalogMetadataState, number>>;
  readonly pendingCandidates: number;
  readonly missingArtwork: number;
}

export interface CatalogWantedItem {
  readonly mediaType: MediaType;
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly state: string;
  readonly updatedAt: string;
}

export interface CatalogTitle {
  readonly catalogKey: string;
  readonly mediaType: MediaType;
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly name: string;
  readonly sortName: string | null;
  readonly year: number | null;
  readonly overview: string | null;
  readonly status: CatalogStatus;
  readonly tracking: CatalogTracking;
  readonly favourite: boolean;
  readonly priority: number;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly qualityLabels: readonly string[];
  readonly wantedCount: number;
  readonly poster: ArtworkRef | null;
  readonly backdrop: ArtworkRef | null;
  readonly metadataState: CatalogMetadataState;
  readonly lastAddedAt: string | null;
}

export interface CatalogCounts {
  readonly titles: number;
  readonly owned: number;
  readonly partial: number;
  readonly wanted: number;
  readonly missing: number;
  readonly never: number;
}

export interface CatalogQuery {
  readonly mediaType?: MediaType | undefined;
  readonly status?: CatalogStatus | undefined;
  readonly withFiles?: boolean | undefined;
  /** Exact catalog key, for a detail read. */
  readonly catalogKey?: string | undefined;
  /** Case-insensitive substring of the title or subject id. */
  readonly text?: string | undefined;
  readonly sort?: CatalogSort | undefined;
  readonly limit: number;
  readonly offset: number;
}

export interface CatalogPage {
  readonly titles: readonly CatalogTitle[];
  readonly page: { readonly limit: number; readonly offset: number; readonly returned: number };
  readonly counts: CatalogCounts;
}

export interface CatalogInput {
  readonly groups: readonly CatalogGroup[];
  readonly wanted: readonly CatalogWantedItem[];
  readonly policies: readonly SubjectPolicyRecord[];
  readonly metadata: readonly SubjectMetadataRecord[];
  readonly query: CatalogQuery;
}

/** The read side a caller supplies; the query rules stay in this module. */
export interface CatalogDeps {
  /**
   * The placement aggregate. A detail read names one catalog key so the
   * aggregate answers about one subject instead of the whole library; a page
   * read leaves it out.
   */
  groups(mediaType?: MediaType, catalogKey?: string): readonly CatalogGroup[];
  /** Full list for a page; one exact row for a detail read. */
  policies(catalogKey?: string): readonly SubjectPolicyRecord[];
  /** Full cache for a page; one exact row for a detail read. */
  metadata(catalogKey?: string): readonly SubjectMetadataRecord[];
  /** The wanted list; a detail read passes its key so the store can filter. */
  wanted(catalogKey?: string): readonly CatalogWantedItem[];
}

export { tvSeriesKeyOf } from "./episodes.js";

/** The one key used by the catalog, policies and the review queue. */
export function catalogKeyOf(
  mediaType: MediaType,
  subjectKind: string,
  subjectId: string,
): string {
  if (mediaType === "tv") return `tv:series:${tvSeriesKeyOf(subjectId)}`;
  return `${mediaType}:${subjectKind}:${subjectId}`;
}

/**
 * The identity a catalog key spells. A subject id may itself contain colons
 * (`tmdb:603`, `release:<uuid>`), so only the first two separators are
 * structural.
 */
export function catalogIdentityOf(catalogKey: string): {
  readonly mediaType: MediaType;
  readonly subjectKind: string;
  readonly subjectId: string;
} {
  const first = catalogKey.indexOf(":");
  const second = first < 0 ? -1 : catalogKey.indexOf(":", first + 1);
  if (first <= 0 || second <= first + 1 || second === catalogKey.length - 1) {
    throw new TypeError("a catalog key is <mediaType>:<subjectKind>:<subjectId>");
  }
  const mediaType = catalogKey.slice(0, first);
  if (mediaType !== "music" && mediaType !== "movie" && mediaType !== "tv") {
    throw new TypeError(`a catalog key names an unknown media type: ${mediaType}`);
  }
  return {
    mediaType,
    subjectKind: catalogKey.slice(first + 1, second),
    subjectId: catalogKey.slice(second + 1),
  };
}

export function catalogKeyOfWanted(item: CatalogWantedItem): string {
  return catalogKeyOf(item.mediaType, item.subjectKind, item.subjectId);
}

export function isCatalogStatus(value: unknown): value is CatalogStatus {
  return typeof value === "string" && (CATALOG_STATUSES as readonly string[]).includes(value);
}

export function isCatalogTracking(value: unknown): value is CatalogTracking {
  return typeof value === "string" && (CATALOG_TRACKING as readonly string[]).includes(value);
}

export function isCatalogSort(value: unknown): value is CatalogSort {
  return typeof value === "string" && (CATALOG_SORTS as readonly string[]).includes(value);
}

/** Wanted states that still mean "we are pursuing this"; imported/ignored do not. */
export function isActiveWantedState(state: string): boolean {
  return (
    state === WANTED_STATE.wanted ||
    state === WANTED_STATE.found ||
    state === WANTED_STATE.grabbed
  );
}

export function defaultPolicyFor(
  catalogKey: string,
  mediaType: MediaType,
  subjectKind: string,
  subjectId: string,
  at: string,
): SubjectPolicyRecord {
  return {
    catalogKey,
    mediaType,
    subjectKind,
    subjectId,
    tracking: "owned",
    favourite: false,
    priority: 0,
    origin: "manual",
    reason: null,
    createdAt: at,
    updatedAt: at,
    updatedBy: null,
  };
}

/**
 * The status a card shows. A policy is checked first so "never" is visible even
 * when a file exists; then the presence of files and active wanted items decide.
 * A policy-only title with no file is `missing` only when the policy actually
 * asks us to pursue it.
 */
export function catalogStatusOf(input: {
  readonly fileCount: number;
  readonly wantedCount: number;
  readonly tracking: CatalogTracking;
}): CatalogStatus {
  if (input.tracking === "never") return "never";
  if (input.fileCount === 0) {
    return input.wantedCount > 0 || input.tracking === "future" || input.tracking === "all"
      ? "wanted"
      : "missing";
  }
  return input.wantedCount > 0 ? "partial" : "owned";
}

interface MutableTitle {
  catalogKey: string;
  mediaType: MediaType;
  subjectKind: string;
  subjectId: string;
  name: string;
  wantedName: string | null;
  fileCount: number;
  totalBytes: number;
  qualityLabels: Set<string>;
  wantedCount: number;
  firstAddedAt: string | null;
  lastAddedAt: string | null;
  policy: SubjectPolicyRecord | null;
  metadata: SubjectMetadataRecord | null;
}

function newer(left: string | null, right: string | null): string | null {
  if (left === null) return right;
  if (right === null) return left;
  return left >= right ? left : right;
}

function older(left: string | null, right: string | null): string | null {
  if (left === null) return right;
  if (right === null) return left;
  return left <= right ? left : right;
}

function titleOf(row: MutableTitle): CatalogTitle {
  const metadata = row.metadata;
  const policy = row.policy;
  const tracking = policy?.tracking ?? "owned";
  const name = metadata?.name.trim() || row.name.trim() || row.wantedName || row.catalogKey;
  const status = catalogStatusOf({
    fileCount: row.fileCount,
    wantedCount: row.wantedCount,
    tracking,
  });
  return {
    catalogKey: row.catalogKey,
    mediaType: row.mediaType,
    subjectKind: row.subjectKind,
    subjectId: row.subjectId,
    name,
    sortName: metadata?.sortName ?? null,
    year: metadata?.year ?? null,
    overview: metadata?.overview ?? null,
    status,
    tracking,
    favourite: policy?.favourite ?? false,
    priority: policy?.priority ?? 0,
    fileCount: row.fileCount,
    totalBytes: row.totalBytes,
    qualityLabels: [...row.qualityLabels].sort((left, right) => left.localeCompare(right)),
    wantedCount: row.wantedCount,
    poster: metadata?.poster ?? null,
    backdrop: metadata?.backdrop ?? null,
    metadataState: metadata?.state ?? "missing",
    lastAddedAt: row.lastAddedAt,
  };
}

/**
 * The one ordering every catalog page uses. Exported so the projection can
 * precompute a rank per sort with the same comparison rather than teaching SQL
 * a second, weaker collation.
 */
export function compareCatalogTitles(
  left: CatalogTitle,
  right: CatalogTitle,
  sort: CatalogSort,
): number {
  switch (sort) {
    case "title":
      return left.name.localeCompare(right.name, undefined, { sensitivity: "base" });
    case "year":
      return (right.year ?? 0) - (left.year ?? 0) || left.name.localeCompare(right.name);
    case "priority":
      return (
        right.priority - left.priority ||
        Number(right.favourite) - Number(left.favourite) ||
        left.name.localeCompare(right.name)
      );
    case "size":
      return right.totalBytes - left.totalBytes || left.name.localeCompare(right.name);
    case "recent":
    default:
      return (
        (right.lastAddedAt ?? "").localeCompare(left.lastAddedAt ?? "") ||
        left.name.localeCompare(right.name, undefined, { sensitivity: "base" })
      );
  }
}

function countStatuses(titles: readonly CatalogTitle[]): CatalogCounts {
  const counts = {
    titles: titles.length,
    owned: 0,
    partial: 0,
    wanted: 0,
    missing: 0,
    never: 0,
  };
  for (const title of titles) counts[title.status] += 1;
  return counts;
}

/**
 * Merge the four sources into one title per canonical key, in merge order.
 *
 * This is the single pass `buildCatalog` maps; the catalog page derives both
 * its rows and its counts from it, and the projection writes the same list to
 * its own table. A second pass over the same map was four milliseconds of
 * duplicate work on a 35 000-file library.
 */
export function collectCatalogTitles(input: Omit<CatalogInput, "query">): CatalogTitle[] {
  const rows = new Map<string, MutableTitle>();

  function ensure(
    mediaType: MediaType,
    subjectKind: string,
    subjectId: string,
    name: string,
  ): MutableTitle {
    const key = catalogKeyOf(mediaType, subjectKind, subjectId);
    const canonicalKind = mediaType === "tv" ? "series" : subjectKind;
    const canonicalId = mediaType === "tv" ? tvSeriesKeyOf(subjectId) : subjectId;
    let row = rows.get(key);
    if (row === undefined) {
      row = {
        catalogKey: key,
        mediaType,
        subjectKind: canonicalKind,
        subjectId: canonicalId,
        name,
        wantedName: null,
        fileCount: 0,
        totalBytes: 0,
        qualityLabels: new Set<string>(),
        wantedCount: 0,
        firstAddedAt: null,
        lastAddedAt: null,
        policy: null,
        metadata: null,
      };
      rows.set(key, row);
    } else if (name.trim().length > 0 && row.name.trim().length === 0) {
      row.name = name;
    }
    return row;
  }

  for (const group of input.groups) {
    const row = ensure(group.mediaType, group.subjectKind, group.subjectId, group.subjectName);
    row.fileCount += group.fileCount;
    row.totalBytes += group.totalBytes;
    for (const label of group.qualityLabels) {
      if (label.trim().length > 0) row.qualityLabels.add(label);
    }
    row.firstAddedAt = older(row.firstAddedAt, group.firstAddedAt);
    row.lastAddedAt = newer(row.lastAddedAt, group.lastAddedAt);
  }

  for (const item of input.wanted) {
    if (!isActiveWantedState(item.state)) continue;
    const row = ensure(item.mediaType, item.subjectKind, item.subjectId, item.subjectName);
    row.wantedCount += 1;
    if (row.wantedName === null) row.wantedName = item.subjectName;
    row.lastAddedAt = newer(row.lastAddedAt, item.updatedAt);
  }

  for (const policy of input.policies) {
    const row = ensure(policy.mediaType, policy.subjectKind, policy.subjectId, policy.catalogKey);
    row.policy = policy;
  }

  for (const metadata of input.metadata) {
    const row = rows.get(metadata.catalogKey);
    // Metadata alone is a cache entry for something a scan saw, not a title a
    // person owns or wants. It becomes a card when a group, wanted item or
    // policy gives it a reason to exist.
    if (row !== undefined) row.metadata = metadata;
  }

  return [...rows.values()].map(titleOf);
}

/** Fetch through the caller's stores, then apply the catalog's own rules. */
export function queryCatalog(deps: CatalogDeps, query: CatalogQuery): CatalogPage {
  return buildCatalog({
    // The three SQL sources all take the key. A drawer that rebuilt every
    // policy and every metadata row to answer about one title paid 37 % of the
    // measured page cost for nothing; only the wanted list stays full, because
    // it is a JSON document without a keyed read.
    groups: deps.groups(query.mediaType, query.catalogKey),
    wanted: deps.wanted(query.catalogKey),
    policies: deps.policies(query.catalogKey),
    metadata: deps.metadata(query.catalogKey),
    query,
  });
}

/**
 * Build the paged catalog. Inputs are already fetched; this function owns the
 * merge and the status, never the database.
 */
export function buildCatalog(input: CatalogInput): CatalogPage {
  const all = collectCatalogTitles(input);

  const text = input.query.text?.trim().toLowerCase() ?? "";
  const matching = all
    .filter((title) => input.query.mediaType === undefined || title.mediaType === input.query.mediaType)
    .filter((title) => input.query.status === undefined || title.status === input.query.status)
    .filter((title) => !input.query.withFiles || title.fileCount > 0)
    .filter((title) => input.query.catalogKey === undefined || title.catalogKey === input.query.catalogKey)
    .filter(
      (title) =>
        text.length === 0 ||
        title.name.toLowerCase().includes(text) ||
        title.subjectId.toLowerCase().includes(text),
    );

  const counts = countStatuses(
    all.filter((title) => input.query.mediaType === undefined || title.mediaType === input.query.mediaType),
  );

  matching.sort((left, right) => compareCatalogTitles(left, right, input.query.sort ?? "recent"));
  const start = Math.min(input.query.offset, matching.length);
  const titles = matching.slice(start, start + input.query.limit);

  return {
    titles,
    page: { limit: input.query.limit, offset: start, returned: titles.length },
    counts,
  };
}
