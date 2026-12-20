/**
 * The saved taste artists: seed and blocked lists with their display facts.
 *
 * This is the one place a write decides. It owns the "one list only" rule, the
 * audit event and the distinction between a real save and a name refresh, so
 * the HTTP route and the discovery engine cannot disagree about any of them.
 * The SQL is in `persist/taste-artists.ts`; the identity shape is
 * `taste/artist.ts`.
 *
 * A name is display, not identity. `rememberTasteArtistFacts` is a cache fill
 * from a lookup: it never adds a row, never changes a role and writes no event,
 * because "the provider finally named this id" is not a person's decision.
 */

import { EVENT_TYPE } from "../events/types.js";
import { appendEvent } from "../events/stream.js";
import { normaliseMbid } from "./mbid.js";
import { requireTrimmedText } from "../validators.js";
import {
  TasteArtist,
  type TasteArtistInput,
  type TasteArtistRole,
} from "./artist.js";
import {
  inTasteArtistTransaction,
  selectTasteArtistRow,
  selectTasteArtistRows,
  type TasteArtistRow,
} from "../persist/taste-artists.js";

export interface TasteArtistSave {
  readonly artist: TasteArtist;
  readonly added: boolean;
  /** True when display facts were refreshed on an artist already saved. */
  readonly changed: boolean;
}

export type TasteArtistSaveResult =
  | ({ readonly ok: true } & TasteArtistSave)
  | { readonly ok: false; readonly reason: "role-conflict"; readonly existing: TasteArtist };

function rowToArtist(row: TasteArtistRow): TasteArtist {
  return new TasteArtist({
    role: row.role as TasteArtistRole,
    mbid: row.mbid,
    name: row.name,
    disambiguation: row.disambiguation,
  });
}

/** Every saved artist, seed and blocked, in the order they were added. */
export function listTasteArtists(): TasteArtist[] {
  return selectTasteArtistRows().map(rowToArtist);
}

export function findTasteArtist(mbid: string): TasteArtist | undefined {
  const id = normaliseMbid(mbid);
  if (id === "") return undefined;
  const row = selectTasteArtistRow(id);
  return row === undefined ? undefined : rowToArtist(row);
}

/**
 * Save an artist, creating it or refreshing the display facts of the row that
 * already holds the id.
 *
 * An id already in the other list is refused rather than moved: the request
 * named one list, and silently taking the artist out of the other would turn a
 * rejected duplicate into an unblocking. The caller can remove it first.
 */
export function saveTasteArtist(input: TasteArtistInput, actor: string): TasteArtistSaveResult {
  const by = requireTrimmedText(actor, "actor");
  const incoming = new TasteArtist(input);
  const at = new Date().toISOString();

  return inTasteArtistTransaction((writer) => {
    const row = writer.read(incoming.mbid);
    if (row !== undefined) {
      const existing = rowToArtist(row);
      if (existing.role !== incoming.role) {
        return { ok: false, reason: "role-conflict", existing } as const;
      }
      const next = existing.withFacts(incoming.name, incoming.disambiguation);
      const changed = next.name !== existing.name || next.disambiguation !== existing.disambiguation;
      if (changed) {
        writer.updateFacts({
          mbid: next.mbid,
          name: next.name,
          disambiguation: next.disambiguation,
        });
        appendEvent({
          type: EVENT_TYPE.tasteArtistUpdated,
          actor: by,
          mediaType: "music",
          subjectKind: "artist",
          subjectId: next.mbid,
          payload: {
            role: next.role,
            name: next.name,
            disambiguation: next.disambiguation,
          },
        });
      }
      return { ok: true, artist: next, added: false, changed } as const;
    }

    writer.insert({
      role: incoming.role,
      mbid: incoming.mbid,
      name: incoming.name,
      disambiguation: incoming.disambiguation,
      added_at: at,
      added_by: by,
    });
    appendEvent({
      type: EVENT_TYPE.tasteArtistAdded,
      actor: by,
      at,
      mediaType: "music",
      subjectKind: "artist",
      subjectId: incoming.mbid,
      payload: {
        role: incoming.role,
        name: incoming.name,
        disambiguation: incoming.disambiguation,
      },
    });
    return { ok: true, artist: incoming, added: true, changed: false } as const;
  });
}

/** Remove an artist from one list. False when it is absent or in the other list. */
export function removeTasteArtist(role: TasteArtistRole, mbid: string, actor: string): boolean {
  const by = requireTrimmedText(actor, "actor");
  const id = normaliseMbid(mbid);
  if (id === "") return false;

  return inTasteArtistTransaction((writer) => {
    const row = writer.read(id);
    if (row === undefined || row.role !== role) return false;
    writer.remove(id);
    appendEvent({
      type: EVENT_TYPE.tasteArtistRemoved,
      actor: by,
      mediaType: "music",
      subjectKind: "artist",
      subjectId: id,
      payload: { role },
    });
    return true;
  });
}

/**
 * Fill display facts learned from a provider. Saves no new artist and records
 * no event: a cache fill is not an edit. False when nothing was there to fill
 * or the stored facts already match.
 */
export function rememberTasteArtistFacts(
  mbid: string,
  name: string | null,
  disambiguation: string | null,
): boolean {
  const id = normaliseMbid(mbid);
  if (id === "") return false;

  return inTasteArtistTransaction((writer) => {
    const row = writer.read(id);
    if (row === undefined) return false;
    const current = rowToArtist(row);
    const next = current.withFacts(name, disambiguation);
    if (next.name === current.name && next.disambiguation === current.disambiguation) return false;
    writer.updateFacts({ mbid: id, name: next.name, disambiguation: next.disambiguation });
    return true;
  });
}
