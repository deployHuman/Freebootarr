/**
 * The row-to-record mapping, in one place.
 *
 * Both the recorder and the adopter write rows and read them back; keeping the
 * mapping here means an adopted row and an imported row are validated by the
 * same code, and a change to the stored shape cannot give one path a different
 * answer than the other.
 */

import type { DecisionQuality } from "../decisions.js";
import type { ExistingFile } from "../decide/upgrade.js";
import { isRecord, tryParseJson } from "../json.js";
import type { LibraryRow } from "../persist/library.js";
import type { LibraryEntry, LibraryOrigin } from "./types.js";
import { LIBRARY_ORIGINS } from "./types.js";

const PLACED_HOW = ["link", "copy", "move", "adopted"] as const;

function placedHow(value: unknown, field: string): LibraryEntry["placedHow"] {
  const match = PLACED_HOW.find((candidate) => candidate === value);
  if (match === undefined) {
    throw new TypeError(`${field} must be one of ${PLACED_HOW.join(", ")}`);
  }
  return match;
}

function originOf(value: unknown): LibraryOrigin {
  const match = LIBRARY_ORIGINS.find((candidate) => candidate === value);
  if (match === undefined) {
    throw new Error(`library_entries.origin holds an unknown value: ${String(value)}`);
  }
  return match;
}

function jsonObject(value: string | null, field: string): Record<string, number> | null {
  if (value === null) return null;
  const parsed = tryParseJson(value);
  if (!parsed.ok) throw new Error(`${field} is not valid JSON`);
  if (!isRecord(parsed.value)) {
    throw new Error(`${field} is not an object`);
  }
  return parsed.value as Record<string, number>;
}

function revisionOf(value: string | null): LibraryEntry["revision"] {
  if (value === null) return null;
  const parsed = tryParseJson(value);
  if (!parsed.ok) throw new Error("library_entries.revision_json is not valid JSON");
  const revision: unknown = parsed.value;
  if (
    typeof revision !== "object" ||
    revision === null ||
    !("version" in revision) ||
    !("proper" in revision)
  ) {
    throw new Error("library_entries.revision_json is not a revision");
  }
  if (
    typeof revision.version !== "number" ||
    !Number.isInteger(revision.version) ||
    revision.version < 0 ||
    typeof revision.proper !== "boolean"
  ) {
    throw new Error("library_entries.revision_json is not a revision");
  }
  return { version: revision.version, proper: revision.proper };
}

function qualityOf(value: string | null): DecisionQuality | null {
  if (value === null) return null;
  const parsed = tryParseJson(value);
  if (!parsed.ok) throw new Error("library_entries.quality_json is not valid JSON");
  return parsed.value as DecisionQuality;
}

export function libraryEntryFromRow(row: LibraryRow): LibraryEntry {
  if (row.media_type !== "music" && row.media_type !== "movie" && row.media_type !== "tv") {
    throw new Error(`library_entries.media_type holds an unknown value: ${row.media_type}`);
  }
  return {
    id: Number(row.id),
    recordedAt: row.recorded_at,
    decidedAt: row.decided_at,
    decisionId: row.decision_id === null ? null : Number(row.decision_id),
    origin: originOf(row.origin),
    mediaType: row.media_type,
    subjectKind: row.subject_kind,
    subjectId: row.subject_id,
    subjectName: row.subject_name,
    path: row.path,
    sizeBytes: Number(row.size_bytes),
    placedHow: placedHow(row.placed_how, "library_entries.placed_how"),
    // Written by decisions.ts, which validated it on the way in; re-validating
    // here would be a second copy of a rule that already ran.
    quality: qualityOf(row.quality_json),
    components: jsonObject(row.components_json, "library_entries.components_json"),
    revision: revisionOf(row.revision_json),
    updatedAt: row.updated_at,
  };
}

/**
 * The copy in place, in `decideUpgrade` terms.
 *
 * The row carries its own rating and components now, so an adopted file can be
 * compared without a decision. An unrated row answers rank -1, which the
 * comparator treats as incomparable; ranking it 0 would make every release look
 * like an upgrade.
 */
export function libraryEntryAsExistingFile(entry: LibraryEntry): ExistingFile {
  const rank = entry.quality?.rank;
  return {
    qualityRank:
      typeof rank === "number" && Number.isInteger(rank) && rank >= 0 ? rank : -1,
    revision: entry.revision,
    components: entry.components,
    importedAt: entry.recordedAt,
    raterId: entry.quality?.raterId ?? null,
    raterVersion: entry.quality?.raterVersion ?? null,
  };
}
