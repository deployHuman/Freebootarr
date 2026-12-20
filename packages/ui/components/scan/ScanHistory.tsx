"use client";

import { Badge, ShowMore, Table, formatDate, type PageWindow } from "../ui";
import type { LibraryScanView } from "../../lib/types";
import { HISTORY_PAGE, scanStateTone } from "./scan-model";

/**
 * Every run on record, newest first, in a table a page at a time.
 *
 * The runs used to be one chip each, which turned a real collection's history
 * into a wall of pills that carried the counts only in a `title` tooltip. A
 * table states the facts where a person can read them and stays the same height
 * whether the history holds eight runs or eight hundred.
 */
export function ScanHistory({
  runs,
  page,
  openId,
  busy,
  onOpen,
  onMore,
}: {
  runs: readonly LibraryScanView[];
  page: PageWindow | undefined;
  openId: string | null;
  busy: boolean;
  onOpen: (run: LibraryScanView) => void;
  onMore: () => void;
}) {
  if (runs.length === 0) return null;
  const total = page?.total ?? runs.length;
  const loaded = page?.returned ?? runs.length;
  return (
    <details style={{ marginBottom: 12 }}>
      <summary className="small">
        Scan history · {loaded < total ? `${loaded} of ${total}` : total} run
        {total === 1 ? "" : "s"}, newest first
      </summary>
      <Table label="Scan history" style={{ marginTop: 8 }}>
        <thead>
          <tr>
            <th>Started</th>
            <th>State</th>
            <th className="num">Confirmed</th>
            <th className="num">Possible</th>
            <th className="num">Unmatched</th>
            <th className="num">Total</th>
            <th>Preview</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => {
            const open = run.id === openId;
            return (
              <tr
                key={run.id}
                className={open ? "selected" : undefined}
                aria-current={open ? "true" : undefined}
              >
                <td className="small nowrap">{formatDate(run.startedAt)}</td>
                <td>
                  <Badge tone={scanStateTone(run.state)}>{run.state}</Badge>
                </td>
                <td className="num">{run.counts.byConfidence.confirmed ?? 0}</td>
                <td className="num">{run.counts.byConfidence.possible ?? 0}</td>
                <td className="num">{run.counts.byConfidence.unmatched ?? 0}</td>
                <td className="num">{run.counts.total}</td>
                <td>
                  {open ? (
                    <span className="small faint">open</span>
                  ) : (
                    <button
                      type="button"
                      className="table-action"
                      disabled={busy}
                      aria-label={`Open the scan from ${formatDate(run.startedAt)}`}
                      onClick={() => onOpen(run)}
                    >
                      Open
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </Table>
      <ShowMore page={page} step={HISTORY_PAGE} onMore={onMore} />
    </details>
  );
}
