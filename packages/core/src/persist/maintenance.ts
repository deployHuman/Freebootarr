import { CONFIG } from "../config/index.js";
import { db, tx } from "../db.js";
import { MS_PER_DAY } from "../time.js";

// A scan is a review unit: never remove part of a scan or lose an undo link.
// Rejected/never candidates and archived devices are durable user choices.
const cleanup = {
  tagWrites: `DELETE FROM library_tag_writes WHERE at_ms < ?
    AND outcome IN ('refused','failed') AND backup_path IS NULL`,
  moves: `DELETE FROM library_moves AS m WHERE at_ms < ?
    AND outcome IN ('refused','failed') AND reverses_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM library_moves WHERE reverses_id = m.id)`,
  scans: `DELETE FROM library_scans AS s WHERE finished_at_ms < ?
    AND NOT EXISTS (SELECT 1 FROM library_moves WHERE scan_id = s.id)
    AND NOT EXISTS (SELECT 1 FROM library_tag_writes WHERE scan_id = s.id)
    AND NOT EXISTS (
      SELECT 1 FROM library_scan_items AS i WHERE i.scan_id = s.id AND (
        EXISTS (SELECT 1 FROM library_moves WHERE item_id = i.id) OR
        EXISTS (SELECT 1 FROM library_tag_writes WHERE item_id = i.id)
      )
    )`,
  metadataRuns: "DELETE FROM metadata_refresh_runs WHERE finished_at_ms < ?",
  metadataWrites: `DELETE FROM library_metadata_writes WHERE at_ms < ?
    AND outcome IN ('failed','undone') AND backup_path IS NULL`,
  subtitleWrites: `DELETE FROM subtitle_writes WHERE at_ms < ?
    AND outcome IN ('refused','failed','undone') AND backup_path IS NULL
    AND run_id IN (SELECT id FROM subtitle_runs WHERE finished_at_ms IS NOT NULL)`,
  subtitleRuns: `DELETE FROM subtitle_runs AS r WHERE finished_at_ms < ?
    AND NOT EXISTS (SELECT 1 FROM subtitle_writes WHERE run_id = r.id)`,
  attempts: `DELETE FROM wanted_acquire_attempts AS a WHERE at_ms < ?
    AND id <> (SELECT id FROM wanted_acquire_attempts WHERE wanted_id = a.wanted_id
               ORDER BY at_ms DESC, id DESC LIMIT 1)`,
  enrichment: `DELETE FROM music_enrichment WHERE updated_at_ms < ?
    AND status IN ('done','skipped') AND release_mbid IS NULL
    AND NOT EXISTS (SELECT 1 FROM library_entries WHERE catalog_key = music_enrichment.catalog_key)`,
};

export function maintainDatabase(now: number): Record<string, number> {
  const cutoff = now - CONFIG.events.historyDays.default * MS_PER_DAY;
  const counts = tx((database) => {
    const result: Record<string, number> = {};
    for (const [name, statement] of Object.entries(cleanup)) {
      result[name] = Number(database.prepare(statement).run(cutoff).changes);
    }
    return result;
  });
  db().exec("PRAGMA optimize");
  return counts;
}
