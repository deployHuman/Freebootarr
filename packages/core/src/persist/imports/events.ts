import { appendEvent } from "../../events/stream.js";
import { EVENT_TYPE } from "../../events/types.js";
import { loggerFor } from "../../logs/root.js";
import { IMPORT_STATE, type RecordImportOutcome } from "./types.js";
import { messageOf } from "../../errors.js";

/** The event types an import result projects onto the event stream. */
export const IMPORT_PLACED_EVENT = EVENT_TYPE.importPlaced;
export const IMPORT_REFUSED_EVENT = EVENT_TYPE.importRefused;

/**
 * The row stays the record; this puts the same outcome on the event stream so
 * a notification subscriber hears about it. A projection failure is logged and
 * never changes the answer: the bytes are placed and the row is committed, and
 * turning that into an error would misreport a successful import.
 */
export function appendImportEvent(outcome: RecordImportOutcome): void {
  const record = outcome.record;
  const committed = record.state === IMPORT_STATE.committed;
  loggerFor("import").debug("import recorded", {
    importId: record.id,
    state: record.state,
    placed: outcome.placed.length,
    refused: outcome.refused.length,
  });
  try {
    appendEvent({
      type: committed ? IMPORT_PLACED_EVENT : IMPORT_REFUSED_EVENT,
      actor: "core:imports",
      subjectKind: "import",
      subjectId: record.id,
      payload: {
        importId: record.id,
        decisionId: record.decisionId,
        grabId: record.grabId ?? null,
        source: record.source,
        state: record.state,
        code: outcome.failure?.code ?? record.reasonCode,
        reason: outcome.failure?.reason ?? record.reason,
        targetRoot: record.targetRoot,
        files: outcome.placed.length,
        refused: outcome.refused.length,
        // The codes, not just the count: "two files were refused" is a number
        // an operator cannot act on, and the event is the audit trail that
        // outlives the prunable log line.
        codes: [...new Set(outcome.refused.map((refusal) => refusal.code))].slice(0, 12),
      },
    });
  } catch (error) {
    loggerFor("import").warn("import event was not recorded", {
      importId: record.id,
      state: record.state,
      reason: messageOf(error),
    });
  }
}
