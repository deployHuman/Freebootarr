/**
 * The scrape read side.
 *
 * These are SQL counts over rows the record already writes, so they live under
 * `persist/` with every other read and the shapes stay in `metrics.ts`. Nothing
 * here is stored: a scrape is a snapshot of the tables at that instant, which
 * is why it cannot drift from the page that shows the same rows.
 *
 * Single-writer only, like every store here: the process `db()` connection,
 * never a second one.
 */

import { userVersion, type DatabaseSync } from "../db.js";
import { requireDatabase } from "./fields.js";
import type { MetricCount, MetricsCounts } from "../metrics.js";

export function selectMetricsCounts(database?: DatabaseSync): MetricsCounts {
  const connection = requireDatabase(database);

  const decisions = connection
    .prepare(
      "SELECT media_type, outcome, COUNT(*) AS count FROM decisions " +
        "GROUP BY media_type, outcome ORDER BY media_type, outcome",
    )
    .all() as unknown as { media_type: string; outcome: string; count: number }[];

  const events = connection
    .prepare("SELECT COUNT(*) AS count FROM events")
    .get() as unknown as { count: number };

  const grabs = connection
    .prepare("SELECT state, COUNT(*) AS count FROM grabs GROUP BY state ORDER BY state")
    .all() as unknown as { state: string; count: number }[];

  const imports = connection
    .prepare("SELECT state, COUNT(*) AS count FROM imports GROUP BY state ORDER BY state")
    .all() as unknown as { state: string; count: number }[];

  const library = connection
    .prepare(
      "SELECT media_type, COUNT(*) AS count, COALESCE(SUM(size_bytes), 0) AS bytes " +
        "FROM library_entries GROUP BY media_type ORDER BY media_type",
    )
    .all() as unknown as { media_type: string; count: number; bytes: number }[];

  return {
    schemaVersion: userVersion(connection),
    decisions: decisions.map(
      (row): MetricCount => ({
        labels: { media_type: row.media_type, outcome: row.outcome },
        value: Number(row.count),
      }),
    ),
    events: Number(events.count),
    grabs: grabs.map((row): MetricCount => ({ labels: { state: row.state }, value: Number(row.count) })),
    imports: imports.map(
      (row): MetricCount => ({ labels: { state: row.state }, value: Number(row.count) }),
    ),
    library: library.map(
      (row): MetricCount => ({
        labels: { media_type: row.media_type, bytes: String(row.bytes) },
        value: Number(row.count),
      }),
    ),
  };
}
