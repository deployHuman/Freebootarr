/**
 * The taste artist table's statements.
 *
 * One row is one saved artist: the MusicBrainz id that identifies it, the list
 * it belongs to, and the name/disambiguation last learned from a provider. The
 * id is the primary key because an artist may sit in one list only — a seed
 * says "always consider" and a block says "never publish", and holding both is
 * a contradiction the schema refuses rather than the reader resolving.
 *
 * As with every store here, only the SQL lives in this module. The decision to
 * write, the actor and the event belong to `taste/artists.ts`.
 */

import { db, tx } from "../db.js";

export interface TasteArtistRow {
  role: string;
  mbid: string;
  name: string | null;
  disambiguation: string | null;
  added_at: string;
  added_by: string;
}

const COLUMNS = "role, mbid, name, disambiguation, added_at, added_by";

/** Saved rows in the order they were added, so a list does not reshuffle. */
export function selectTasteArtistRows(): TasteArtistRow[] {
  return db()
    .prepare(`SELECT ${COLUMNS} FROM taste_artists ORDER BY added_at_ms, rowid`)
    .all() as unknown as TasteArtistRow[];
}

export function selectTasteArtistRow(mbid: string): TasteArtistRow | undefined {
  return db()
    .prepare(`SELECT ${COLUMNS} FROM taste_artists WHERE mbid = ?`)
    .get(mbid) as unknown as TasteArtistRow | undefined;
}

/** What a write transaction can do; the caller owns the decisions. */
export interface TasteArtistWriter {
  read(mbid: string): TasteArtistRow | undefined;
  insert(row: TasteArtistRow): void;
  updateFacts(row: { mbid: string; name: string | null; disambiguation: string | null }): void;
  remove(mbid: string): boolean;
}

export function inTasteArtistTransaction<T>(run: (writer: TasteArtistWriter) => T): T {
  return tx((database) => {
    const read = database.prepare(`SELECT ${COLUMNS} FROM taste_artists WHERE mbid = ?`);
    const insert = database.prepare(
      `INSERT INTO taste_artists (role, mbid, name, disambiguation, added_at_ms, added_by)
       VALUES (?, ?, ?, ?, epoch_ms(?), ?)`,
    );
    const update = database.prepare(
      "UPDATE taste_artists SET name = ?, disambiguation = ? WHERE mbid = ?",
    );
    const remove = database.prepare("DELETE FROM taste_artists WHERE mbid = ?");

    return run({
      read(mbid) {
        return read.get(mbid) as unknown as TasteArtistRow | undefined;
      },
      insert(row) {
        insert.run(
          row.role,
          row.mbid,
          row.name,
          row.disambiguation,
          row.added_at,
          row.added_by,
        );
      },
      updateFacts(row) {
        update.run(row.name, row.disambiguation, row.mbid);
      },
      remove(mbid) {
        return Number(remove.run(mbid).changes) > 0;
      },
    });
  });
}
