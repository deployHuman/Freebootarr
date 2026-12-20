/**
 * Read-only views over journaled subtitle runs.
 */

import {
  listSubtitleRuns,
  selectSubtitleRun,
  selectSubtitleWritesForRun,
  type SubtitleRunRow,
  type SubtitleWriteRow,
} from "../../persist/subtitles.js";

export function listSubtitleRunsView(limit = 50): readonly SubtitleRunRow[] {
  return listSubtitleRuns(limit);
}

export function getSubtitleRunView(runId: string): {
  readonly run: SubtitleRunRow;
  readonly writes: readonly SubtitleWriteRow[];
} | null {
  const run = selectSubtitleRun(runId);
  if (run === null) return null;
  return { run, writes: selectSubtitleWritesForRun(runId) };
}
