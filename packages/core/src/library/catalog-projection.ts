/**
 * The catalog's read model: one row per canonical title, paged in SQL.
 *
 * [catalog.ts](./catalog.ts) still owns every rule — the key derivation, the
 * TV series rollup, the owned/partial/wanted/missing/never status. This module
 * asks it for the merged titles, computes each sort's exact position once, and
 * writes the narrow result to `catalog_titles`. A page then filters, orders and
 * slices rows in SQL; it never rebuilds the library.
 *
 * Freshness is a version, not a TTL. One trigger per SQL source table
 * (`library_entries`, `subject_policies`, `subject_metadata`) bumps
 * `catalog_state.version`; the projection records the version it was built
 * from, and a read that sees a mismatch rebuilds before answering. A crash
 * between a source write and the rebuild therefore leaves a stale stamp, not a
 * stale page.
 *
 * The wanted list is a JSON file, not SQL, so it has no trigger. Its revision
 * is the stat identity of the file the store writes: device, inode, size and
 * nanosecond timestamps. `WantedStore` commits with write-to-temp plus rename,
 * so every commit publishes a different inode; a file whose stat identity is
 * unchanged has not been replaced. If the stat cannot be taken the revision is
 * unverifiable, and every read rebuilds — the read path fails closed rather
 * than trusting a signal it could not see.
 */

import { isMediaType } from "../domain.js";
import { tryParseJson } from "../json.js";
import {
  replaceCatalogProjection,
  selectCatalogProjectionCounts,
  selectCatalogProjectionRows,
  selectCatalogProjectionStamp,
  selectSubjectMetadataByKeys,
  selectSubjectPoliciesByKeys,
  type CatalogProjectionRow,
  type CatalogProjectionTitle,
} from "../persist/metadata.js";
import type { WantedStoreRevision } from "../wanted/store.js";
import {
  CATALOG_SORTS,
  collectCatalogTitles,
  compareCatalogTitles,
  type CatalogDeps,
  type CatalogPage,
  type CatalogQuery,
  type CatalogSort,
  type CatalogStatus,
  type CatalogTitle,
  type CatalogTracking,
} from "./catalog.js";

export interface CatalogProjectionDeps extends CatalogDeps {
  /** The wanted store's own change signal; the store owns its file path. */
  readonly wantedRevision: () => WantedStoreRevision;
}

function projectionIsCurrent(deps: CatalogProjectionDeps): boolean {
  const stamp = selectCatalogProjectionStamp();
  if (stamp.builtVersion !== stamp.version) return false;
  const wanted = deps.wantedRevision();
  return wanted.verifiable && stamp.wantedRevision === wanted.revision;
}

/** Each sort's exact position, from the one comparator the catalog uses. */
function ranksFor(
  titles: readonly CatalogTitle[],
): Readonly<Record<CatalogSort, ReadonlyMap<string, number>>> {
  const ranks = {} as Record<CatalogSort, Map<string, number>>;
  for (const sort of CATALOG_SORTS) {
    const ordered = [...titles].sort((left, right) =>
      compareCatalogTitles(left, right, sort),
    );
    ranks[sort] = new Map(
      ordered.map((title, index) => [title.catalogKey, index] as const),
    );
  }
  return ranks;
}

/**
 * Rebuild the read model from `buildCatalog`, with no limit.
 *
 * The version is read before the sources: a write that lands while they are
 * being read stamps the projection with the older version and the next read
 * rebuilds. Serving a page that missed that write is the failure this ordering
 * exists to make impossible.
 */
export function rebuildCatalogProjection(deps: CatalogProjectionDeps): void {
  const version = selectCatalogProjectionStamp().version;
  const wanted = deps.wantedRevision();
  const titles = collectCatalogTitles({
    groups: deps.groups(),
    wanted: deps.wanted(),
    policies: deps.policies(),
    metadata: deps.metadata(),
  });
  const ranks = ranksFor(titles);
  const rows: CatalogProjectionTitle[] = titles.map((title) => ({
    catalogKey: title.catalogKey,
    mediaType: title.mediaType,
    subjectKind: title.subjectKind,
    subjectId: title.subjectId,
    name: title.name,
    nameFold: title.name.toLowerCase(),
    subjectIdFold: title.subjectId.toLowerCase(),
    status: title.status,
    tracking: title.tracking,
    priority: title.priority,
    fileCount: title.fileCount,
    totalBytes: title.totalBytes,
    wantedCount: title.wantedCount,
    qualityLabels: title.qualityLabels,
    metadataState: title.metadataState,
    year: title.year,
    lastAddedAt: title.lastAddedAt,
    rankRecent: ranks.recent.get(title.catalogKey) ?? 0,
    rankTitle: ranks.title.get(title.catalogKey) ?? 0,
    rankYear: ranks.year.get(title.catalogKey) ?? 0,
    rankPriority: ranks.priority.get(title.catalogKey) ?? 0,
    rankSize: ranks.size.get(title.catalogKey) ?? 0,
  }));
  replaceCatalogProjection({
    version,
    wantedRevision: wanted.revision,
    builtAt: new Date().toISOString(),
    rows,
  });
}

function parseStatus(value: string): CatalogStatus {
  switch (value) {
    case "owned":
    case "partial":
    case "wanted":
    case "missing":
    case "never":
      return value;
    default:
      throw new Error(`catalog_titles holds status ${value}`);
  }
}

function parseTracking(value: string): CatalogTracking {
  switch (value) {
    case "never":
    case "owned":
    case "future":
    case "all":
      return value;
    default:
      throw new Error(`catalog_titles holds tracking ${value}`);
  }
}

function parseQualityLabels(text: string): readonly string[] {
  const parsed = tryParseJson(text);
  if (!parsed.ok || !Array.isArray(parsed.value)) return [];
  return parsed.value.filter((label): label is string => typeof label === "string");
}

function rowIdentityOf(row: CatalogProjectionRow): {
  readonly catalogKey: string;
  readonly mediaType: CatalogTitle["mediaType"];
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly name: string;
  readonly year: number | null;
  readonly status: CatalogStatus;
  readonly tracking: CatalogTracking;
  readonly priority: number;
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly wantedCount: number;
  readonly qualityLabels: readonly string[];
  readonly metadataState: CatalogTitle["metadataState"];
  readonly lastAddedAt: string | null;
} {
  if (!isMediaType(row.media_type)) {
    throw new Error(`catalog_titles holds media_type ${row.media_type}`);
  }
  const metadataState = row.metadata_state;
  if (
    metadataState !== "local" &&
    metadataState !== "online" &&
    metadataState !== "partial" &&
    metadataState !== "stale" &&
    metadataState !== "missing" &&
    metadataState !== "review"
  ) {
    throw new Error(`catalog_titles holds metadata_state ${metadataState}`);
  }
  return {
    catalogKey: row.catalog_key,
    mediaType: row.media_type,
    subjectKind: row.subject_kind,
    subjectId: row.subject_id,
    name: row.name,
    year: row.year,
    status: parseStatus(row.status),
    tracking: parseTracking(row.tracking),
    priority: row.priority,
    fileCount: row.file_count,
    totalBytes: row.total_bytes,
    wantedCount: row.wanted_count,
    qualityLabels: parseQualityLabels(row.quality_labels_json),
    metadataState,
    lastAddedAt: row.last_added_at,
  };
}

/**
 * One page of the catalog, answered from the projection.
 *
 * The display fields the read model deliberately omits — overview, poster,
 * backdrop and favourite — are loaded for this page's keys only, so a page
 * costs O(limit) reads no matter how large the library is. The label set is on
 * the row: re-aggregating it from episode rows was measured at 45–282 ms for a
 * page of 100 series.
 */
export function selectCatalogPage(
  deps: CatalogProjectionDeps,
  query: CatalogQuery,
): CatalogPage {
  if (!projectionIsCurrent(deps)) rebuildCatalogProjection(deps);

  const { rows, total } = selectCatalogProjectionRows({
    ...(query.mediaType === undefined ? {} : { mediaType: query.mediaType }),
    ...(query.status === undefined ? {} : { status: query.status }),
    ...(query.withFiles ? { withFiles: true } : {}),
    ...(query.catalogKey === undefined ? {} : { catalogKey: query.catalogKey }),
    ...(query.text === undefined ? {} : { text: query.text }),
    sort: query.sort ?? "recent",
    limit: query.limit,
    offset: query.offset,
  });
  const identities = rows.map(rowIdentityOf);
  const keys = identities.map((identity) => identity.catalogKey);
  const metadataByKey = new Map(
    selectSubjectMetadataByKeys(keys).map((record) => [record.catalogKey, record] as const),
  );
  const policiesByKey = new Map(
    selectSubjectPoliciesByKeys(keys).map((record) => [record.catalogKey, record] as const),
  );

  const titles = identities.map((identity): CatalogTitle => {
    const metadata = metadataByKey.get(identity.catalogKey);
    const policy = policiesByKey.get(identity.catalogKey);
    return {
      catalogKey: identity.catalogKey,
      mediaType: identity.mediaType,
      subjectKind: identity.subjectKind,
      subjectId: identity.subjectId,
      name: identity.name,
      sortName: metadata?.sortName ?? null,
      year: identity.year,
      overview: metadata?.overview ?? null,
      status: identity.status,
      tracking: identity.tracking,
      favourite: policy?.favourite ?? false,
      priority: identity.priority,
      fileCount: identity.fileCount,
      totalBytes: identity.totalBytes,
      qualityLabels: identity.qualityLabels,
      wantedCount: identity.wantedCount,
      poster: metadata?.poster ?? null,
      backdrop: metadata?.backdrop ?? null,
      metadataState: identity.metadataState,
      lastAddedAt: identity.lastAddedAt,
    };
  });

  return {
    titles,
    page: {
      limit: query.limit,
      offset: Math.min(query.offset, total),
      returned: titles.length,
    },
    counts: selectCatalogProjectionCounts(query.mediaType),
  };
}
