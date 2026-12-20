/**
 * The library record: the files we placed, and the decision that put them
 * there.
 *
 * An entry is **evidence, not a promise**. It says "this decision approved a
 * placement and the importer reported this path, this size and this mechanism".
 * It is not a claim that the file is still there, still whole, or still the best
 * one: those are questions for a scan or a future verification pass, and a scan
 * would report files nobody can explain — a person's own copy, a file another
 * tool moved — as if they were ours. So this module never reads the file system.
 * It records only what the importer did, and it records it once.
 *
 * The commit point is the caller's, exactly as in `import/`: the import places
 * bytes and this module writes the row, and the caller decides that both have
 * happened. There is no transaction that can span a file copy and a SQLite write,
 * so the row is written after the placement, and a crash between them leaves a
 * file that can be planned again rather than a row pointing at nothing.
 *
 * Idempotency is the schema's, not a read-then-write: `(decision_id, path)` is
 * UNIQUE, the insert is `ON CONFLICT DO NOTHING`, and `created` says whether this
 * call is the one that wrote the row. The natural key and its reasoning are in
 * the migration beside the constraint.
 */

import { isAbsolute } from "node:path";

import { CONFIG } from "../config/index.js";
import { getDecision } from "../decisions.js";
import {
  insertLibraryRows,
  selectLibraryCounts,
  selectLibraryPage,
  selectLibraryRow,
  selectLibraryRowByPath,
  selectLibrarySubjectExists,
  type LibraryInsert,
} from "../persist/library.js";
import { MEDIA_TYPES, OUTCOME, isMediaType, type MediaType } from "../domain.js";
import { requireText } from "../validators.js";
import type { PlacementResult } from "../import/types.js";
import { libraryEntryFromRow } from "./entry.js";
import type {
  LibraryEntry,
  LibraryPage,
  LibraryQualityCount,
  LibraryQuery,
  LibraryRecordInput,
  LibraryRecording,
  LibraryStats,
} from "./types.js";

export * from "./types.js";
export * from "./entry.js";
export * from "./scan-types.js";
export * from "./adopt.js";
export * from "./tags.js";
export * from "./name-facts.js";
export * from "./naming.js";
export * from "./episodes.js";
export * from "./local-metadata.js";
export * from "./artwork-cache.js";
export * from "./rating.js";
export * from "./fingerprint.js";
export * from "./tag-write.js";
export * from "./tag-repair.js";
export * from "./identity-source.js";
export * from "./template.js";
export * from "./organise.js";
export * from "./lookup.js";
export * from "./walk.js";
export * from "./identify.js";
export * from "./scan.js";
export * from "./catalog.js";
export * from "./catalog-projection.js";
export * from "./policy.js";
export * from "./tv-tracking.js";
export * from "./metadata-refresh.js";
export * from "./metadata-write.js";
export * from "./backfill.js";
export * from "./music-metadata.js";
export * from "./music-enrich.js";
export * from "./music-revert.js";

/** The page bounds are `config.list`'s, shared with `decisions` and `logs`. */

const PLACED_HOW = ["link", "copy", "move"] as const;

function positiveId(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw new TypeError(`${field} must be a positive integer`);
  }
  return value;
}

function optionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`${field} must be a finite number`);
  }
  return value;
}

function placedHow(value: unknown, field: string): PlacementResult["how"] {
  const match = PLACED_HOW.find((candidate) => candidate === value);
  if (match === undefined) {
    throw new TypeError(`${field} must be one of ${PLACED_HOW.join(", ")}`);
  }
  return match;
}

/**
 * Records the files one import placed, under the decision that approved it.
 *
 * The whole batch is one transaction and one timestamp: an import that placed a
 * season pack is one fact about many files. A placement whose natural key
 * already exists is not an error — the import ran twice, and the older row is
 * the evidence of when it first happened.
 *
 * An approved decision is required. A placement is what an approval authorises;
 * a rejection that nevertheless put bytes on disk is a bug to surface, not a
 * library row. The action (`grab`, `import`, …) is not constrained: which step
 * of the pipeline carried the approval is not the library's business.
 */
export function recordLibraryPlacements(input: LibraryRecordInput): LibraryRecording[] {
  if (typeof input !== "object" || input === null) {
    throw new TypeError("a library recording must be an object");
  }

  const decisionId = positiveId(input.decisionId, "decisionId");
  const decision = getDecision(decisionId);
  if (decision === null) throw new TypeError(`no decision ${decisionId}`);
  if (decision.outcome !== OUTCOME.approved) {
    throw new TypeError(
      `decision ${decisionId} is ${decision.outcome}; only an approved decision may place a file`,
    );
  }

  const rawPlacements: unknown = input.placements;
  if (!Array.isArray(rawPlacements)) {
    throw new TypeError("placements must be an array");
  }
  const recordedAt =
    input.recordedAt === undefined
      ? new Date().toISOString()
      : requireText(input.recordedAt, "recordedAt");

  const placements = input.placements.map((placement, index) => {
    if (typeof placement !== "object" || placement === null) {
      throw new TypeError(`placements[${index}] must be an object`);
    }
    const file = requireText(placement.path, `placements[${index}].path`);
    // A relative path would be relative to a working directory the row does not
    // know; the importer always reports the destination it wrote.
    if (!isAbsolute(file)) {
      throw new TypeError(`placements[${index}].path must be an absolute path`);
    }
    const bytes = placement.bytes;
    if (typeof bytes !== "number" || !Number.isInteger(bytes) || bytes < 0) {
      throw new TypeError(`placements[${index}].bytes must be a non-negative integer`);
    }
    return {
      path: file,
      bytes,
      how: placedHow(placement.how, `placements[${index}].how`),
    };
  });
  if (placements.length === 0) return [];

  const qualityJson = decision.quality === null ? null : JSON.stringify(decision.quality);
  const componentsJson =
    decision.components === null ? null : JSON.stringify(decision.components);

  const inserted = insertLibraryRows(
    placements.map(
      (placement): LibraryInsert => ({
        recordedAt,
        decidedAt: decision.at,
        decisionId: decision.id,
        origin: "import",
        mediaType: decision.mediaType,
        subjectKind: decision.subjectKind,
        subjectId: decision.subjectId,
        subjectName: decision.subjectName,
        path: placement.path,
        sizeBytes: placement.bytes,
        placedHow: placement.how,
        qualityJson,
        componentsJson,
        revisionJson: null,
        updatedAt: null,
      }),
    ),
  );

  return inserted.map(({ row, created }) => ({ entry: libraryEntryFromRow(row), created }));
}

/**
 * Newest first. Text matching uses `instr`, not `LIKE`, so a caller's `%` and
 * `_` are literal characters rather than wildcards; SQLite's `lower()` folds
 * ASCII case only, so a non-Latin title matches by exact case.
 */
export function listLibraryEntries(query: LibraryQuery = {}): LibraryPage {
  const where: string[] = [];
  const params: (string | number)[] = [];

  if (query.mediaType !== undefined) {
    if (!isMediaType(query.mediaType)) {
      throw new TypeError(`mediaType must be one of ${MEDIA_TYPES.join(", ")}`);
    }
    where.push("media_type = ?");
    params.push(query.mediaType);
  }

  if (query.text !== undefined) {
    const text = requireText(query.text, "text");
    where.push(
      "(instr(lower(subject_name), lower(?)) > 0 " +
        "OR instr(lower(subject_id), lower(?)) > 0 " +
        "OR instr(lower(path), lower(?)) > 0)",
    );
    params.push(text, text, text);
  }

  if (query.quality !== undefined) {
    const quality = requireText(query.quality, "quality");
    where.push("lower(json_extract(quality_json, '$.label')) = lower(?)");
    params.push(quality);
  }

  const requested = optionalNumber(query.limit, "limit");
  const limit = Math.min(
    Math.max(Math.trunc(requested ?? CONFIG.list.defaultLimit.default), 1),
    CONFIG.list.maxLimit.default,
  );
  const offset = Math.max(Math.trunc(optionalNumber(query.offset, "offset") ?? 0), 0);

  const rows = selectLibraryPage({ where, params, limit, offset });

  return { entries: rows.map(libraryEntryFromRow), limit, offset };
}

/**
 * The entry that owns one exact path, or null.
 *
 * An import that is about to write a name needs to know what is already there,
 * and a substring search cannot answer that: two albums can share a word, and
 * only an equality on the resolved path is evidence. Returns the newest row when
 * a path somehow appears twice, because the newer placement is what is on disk.
 */
export function getLibraryEntryByPath(filePath: string): LibraryEntry | null {
  const wanted = requireText(filePath, "path");
  const row = selectLibraryRowByPath(wanted);
  if (row === undefined) return null;
  return libraryEntryFromRow(row);
}

/**
 * Whether the library already owns this subject.
 *
 * The wanted engine asks this before it proposes a release; an adopted row is
 * an owner just as an imported row is. The match is exact on the subject's
 * identity, never on a title, so a rename cannot make an owned release wanted
 * again.
 */
export function libraryHasSubject(input: {
  readonly mediaType: MediaType;
  readonly subjectKind: string;
  readonly subjectId: string;
}): boolean {
  if (!isMediaType(input.mediaType)) {
    throw new TypeError(`mediaType must be one of ${MEDIA_TYPES.join(", ")}`);
  }
  const subjectKind = requireText(input.subjectKind, "subjectKind");
  const subjectId = requireText(input.subjectId, "subjectId");
  return selectLibrarySubjectExists({
    mediaType: input.mediaType,
    subjectKind,
    subjectId,
  });
}

export function getLibraryEntry(id: number): LibraryEntry | null {
  positiveId(id, "id");
  const row = selectLibraryRow(id);
  return row === undefined ? null : libraryEntryFromRow(row);
}

/**
 * Counts derived from the rows, never stored, so they cannot drift from the
 * list. `byMediaType` always carries all three keys: a dashboard should render
 * "0 movies", not an absent field.
 */
export function libraryStats(): LibraryStats {
  const { total, media: mediaRows, quality: byQuality } = selectLibraryCounts();

  const byMediaType: Record<MediaType, number> = { music: 0, movie: 0, tv: 0 };
  for (const row of mediaRows) {
    if (!isMediaType(row.media_type)) {
      throw new Error(`library_entries.media_type holds an unknown value: ${row.media_type}`);
    }
    byMediaType[row.media_type] = Number(row.count);
  }

  return {
    total: Number(total),
    byMediaType,
    byQuality: byQuality
      .filter((row): row is { label: string; count: number } => row.label !== null)
      .map(
        (row): LibraryQualityCount => ({ label: row.label, count: Number(row.count) }),
      ),
  };
}
