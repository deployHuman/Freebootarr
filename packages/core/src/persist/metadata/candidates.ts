import { db, tx, type DatabaseSync } from "../../db.js";
import {
  type MetadataCandidateInput,
  type MetadataCandidatePage,
  type MetadataCandidateQuery,
  type MetadataCandidateRecord,
  type MetadataCandidateState,
  type SubjectMetadataRecord,
} from "../../library/catalog.js";
import { PersistConflictError } from "../errors.js";
import { writeSubjectAlias } from "./aliases.js";
import { escapeLikePattern } from "./parse.js";
import { CANDIDATE_COLUMNS, candidateFromRow, type MetadataCandidateRow } from "./rows.js";
import { writeSubjectMetadata } from "./writes.js";

/**
 * Re-running a search updates a pending candidate in place. A candidate a
 * person already accepted, rejected or never-ed is not overwritten by a later
 * provider answer; the decision is the record.
 */
export function insertMetadataCandidates(inputs: readonly MetadataCandidateInput[]): number {
  if (inputs.length === 0) return 0;
  return tx((database: DatabaseSync) => {
    const statement = database.prepare(
      `INSERT INTO metadata_candidates
         (catalog_key, media_type, subject_name, provider, provider_id, kind, name,
          original_title, overview, poster_path, year, score, source, evidence_json,
          state, created_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', epoch_ms(?))
       ON CONFLICT (catalog_key, provider, provider_id, kind) DO UPDATE SET
         name = excluded.name,
         original_title = excluded.original_title,
         overview = excluded.overview,
         poster_path = excluded.poster_path,
         year = excluded.year,
         score = excluded.score,
         source = excluded.source,
         evidence_json = excluded.evidence_json
       WHERE metadata_candidates.state = 'pending'`,
    );
    let changed = 0;
    for (const input of inputs) {
      const result = statement.run(
        input.catalogKey,
        input.mediaType,
        input.subjectName,
        input.provider,
        input.providerId,
        input.kind,
        input.name,
        input.originalTitle,
        input.overview,
        input.posterPath,
        input.year,
        input.score,
        input.source,
        JSON.stringify(input.evidence),
        input.createdAt,
      );
      changed += Number(result.changes);
    }
    return changed;
  });
}

export function selectMetadataCandidates(query: MetadataCandidateQuery): MetadataCandidatePage {
  const clauses: string[] = [];
  const params: (string | number | null)[] = [];
  if (query.state !== undefined) {
    clauses.push("state = ?");
    params.push(query.state);
  }
  if (query.mediaType !== undefined) {
    clauses.push("media_type = ?");
    params.push(query.mediaType);
  }
  if (query.catalogKey !== undefined) {
    clauses.push("catalog_key = ?");
    params.push(query.catalogKey);
  }
  const text = query.text?.trim().toLowerCase() ?? "";
  if (text.length > 0) {
    clauses.push("(lower(name) LIKE ? ESCAPE '\\' OR lower(subject_name) LIKE ? ESCAPE '\\')");
    const pattern = `%${escapeLikePattern(text)}%`;
    params.push(pattern, pattern);
  }
  const where = clauses.length === 0 ? "" : `WHERE ${clauses.join(" AND ")}`;
  const rows = db()
    .prepare(
      `SELECT ${CANDIDATE_COLUMNS} FROM metadata_candidates ${where}
        ORDER BY CASE state WHEN 'pending' THEN 0 ELSE 1 END, id
        LIMIT ? OFFSET ?`,
    )
    .all(...params, query.limit, query.offset) as unknown as MetadataCandidateRow[];
  return {
    candidates: rows.map(candidateFromRow),
    page: { limit: query.limit, offset: query.offset, returned: rows.length },
  };
}

export function selectMetadataCandidate(id: number): MetadataCandidateRecord | null {
  const row = db()
    .prepare(`SELECT ${CANDIDATE_COLUMNS} FROM metadata_candidates WHERE id = ?`)
    .get(id) as unknown as MetadataCandidateRow | undefined;
  return row === undefined ? null : candidateFromRow(row);
}

export function decideMetadataCandidate(input: {
  readonly id: number;
  readonly state: Exclude<MetadataCandidateState, "pending">;
  readonly actor: string;
  readonly reason: string | null;
  readonly at: string;
}): MetadataCandidateRecord | null {
  db()
    .prepare(
      `UPDATE metadata_candidates
          SET state = ?, decided_at_ms = epoch_ms(?), decided_by = ?, reason = ?
        WHERE id = ?`,
    )
    .run(input.state, input.at, input.actor, input.reason, input.id);
  return selectMetadataCandidate(input.id);
}

/**
 * Record an accepted candidate: its metadata, its alias and the decision, in
 * one transaction.
 *
 * Three statements, and the middle one can refuse — a provider id already bound
 * to another catalog key is exactly the case the alias table's `UNIQUE` exists
 * for. Run separately, a later failure left the metadata written, the candidate
 * still pending and the request returning 500: a half-accepted title that reads
 * as a failed one.
 *
 * The refusal is raised rather than swallowed. `writeSubjectAlias` answers a
 * conflict with `DO NOTHING`, so on its own the alias would silently not be
 * written while the metadata and the decision committed — leaving two titles
 * that both believe they are the same provider id, with the alias table naming
 * only the older one. Nothing here may commit unless all three land.
 */
export function acceptMetadataCandidate(input: {
  readonly metadata: SubjectMetadataRecord;
  readonly alias: Parameters<typeof writeSubjectAlias>[0];
  readonly decision: Parameters<typeof decideMetadataCandidate>[0];
}): SubjectMetadataRecord {
  return tx(() => {
    writeSubjectMetadata(input.metadata);
    if (!writeSubjectAlias(input.alias)) {
      throw new PersistConflictError(
        "subject_aliases",
        `${input.alias.provider}:${input.alias.providerId} already belongs to another title`,
      );
    }
    decideMetadataCandidate(input.decision);
    return input.metadata;
  });
}
