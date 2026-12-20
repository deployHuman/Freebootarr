import { db } from "../../db.js";
import type { MediaType } from "../../domain.js";

export interface SubjectAliasInput {
  readonly catalogKey: string;
  readonly provider: string;
  readonly providerId: string;
  readonly kind: string;
}

export interface SubjectAliasRecord {
  readonly catalogKey: string;
  readonly provider: string;
  readonly providerId: string;
  readonly kind: string;
}

interface SubjectAliasRow {
  readonly catalog_key: string;
  readonly provider: string;
  readonly provider_id: string;
  readonly kind: string;
}

function aliasFromRow(row: SubjectAliasRow): SubjectAliasRecord {
  return {
    catalogKey: row.catalog_key,
    provider: row.provider,
    providerId: row.provider_id,
    kind: row.kind,
  };
}

/** Provider identities for every catalog title of one media type (or all). */
export function selectSubjectAliasesForMedia(mediaType?: MediaType): SubjectAliasRecord[] {
  const rows = (
    mediaType === undefined
      ? db()
          .prepare(
            `SELECT catalog_key, provider, provider_id, kind
               FROM subject_aliases
              ORDER BY catalog_key, provider, provider_id`,
          )
          .all()
      : db()
          .prepare(
            `SELECT catalog_key, provider, provider_id, kind
               FROM subject_aliases
              WHERE catalog_key LIKE ? ESCAPE '\\'
              ORDER BY catalog_key, provider, provider_id`,
          )
          .all(`${mediaType}:%`)
  ) as unknown as SubjectAliasRow[];
  return rows.map(aliasFromRow);
}

/** Every provider identity recorded for one catalog title. */
export function selectSubjectAliases(catalogKey: string): SubjectAliasRecord[] {
  const rows = db()
    .prepare(
      `SELECT catalog_key, provider, provider_id, kind
         FROM subject_aliases
        WHERE catalog_key = ?
        ORDER BY provider, provider_id`,
    )
    .all(catalogKey) as unknown as SubjectAliasRow[];
  return rows.map(aliasFromRow);
}

/**
 * A provider id is an alias of our subject, never the subject. A repeated write
 * is the same alias; a different subject claiming the same provider id is
 * refused by the unique constraint rather than silently re-pointed.
 */
/** Whether a (provider, id, kind) triple was free; false when another key owns it. */
export function writeSubjectAlias(input: SubjectAliasInput): boolean {
  const result = db()
    .prepare(
      `INSERT INTO subject_aliases (catalog_key, provider, provider_id, kind)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (provider, provider_id, kind) DO NOTHING`,
    )
    .run(input.catalogKey, input.provider, input.providerId, input.kind);
  return result.changes > 0;
}
