/**
 * Tick reporting for the import-poll job: the `.held` sweep over every
 * library destination and the final summary envelope.
 */

import {
  EVENT_TYPE,
  heldRetentionDays,
  messageOf,
  sweepHeldCopies,
  type JobContext,
} from "@freebootarr/core";
import type { ImportPollRunSummary } from "./handling.js";
import type {
  ImportPollFailureView,
  ImportPollHeldSweepView,
  ImportPollPlanView,
  ImportPollSettings,
  ImportPollSummary,
} from "./types.js";

/**
 * The retention window as the settings store resolves it.
 *
 * The value is a config-owned leaf, so `effectiveSettings()` already carries it
 * and `configDefaults()` supplies the default. The fallback is the code default
 * from `config/`, never a second number typed here: a settings row that is
 * absent is not a reason to invent a window.
 */

/**
 * The sweep runs after the attempt, whatever its outcome: an upgrade that
 * just held a copy and a tick that placed nothing both leave the tree
 * needing the same pruning. A failure here is a warning, never a failed
 * import: the import already committed, and losing that record because a
 * cleanup could not stat a directory would be the worse trade.
 */
export async function sweepHeldDestinations(input: {
  readonly destinations: readonly string[];
  readonly settings: ImportPollSettings;
  readonly context: JobContext;
  readonly warnings: string[];
}): Promise<ImportPollHeldSweepView | undefined> {
  const { destinations, settings, context, warnings } = input;
  let heldSweep: ImportPollHeldSweepView | undefined;
  for (const destination of destinations) {
    try {
      const swept = await sweepHeldCopies(destination, {
        apply: settings.import.mode === "apply",
        retentionDays: heldRetentionDays(settings),
        now: () => context.now,
      });
      const counts = {
        removed: swept.removed.length,
        kept: swept.kept.length,
        refused: swept.refused.length,
        warnings: swept.warnings.length,
      };
      heldSweep = {
        removed: (heldSweep?.removed ?? 0) + counts.removed,
        kept: (heldSweep?.kept ?? 0) + counts.kept,
        refused: (heldSweep?.refused ?? 0) + counts.refused,
        warnings: (heldSweep?.warnings ?? 0) + counts.warnings,
      };
      warnings.push(...swept.warnings);
      if (counts.removed > 0 || counts.refused > 0 || counts.warnings > 0) {
        context.log.info("held copies swept", { ...counts });
        context.emit(EVENT_TYPE.importHeldSweep, { ...counts });
      }
      for (const entry of swept.refused) {
        context.log.warn("a held copy was refused by the sweep", {
          path: entry.path,
          target: entry.target,
          detail: entry.detail ?? "unknown",
        });
      }
    } catch (error) {
      const message = `the held-copy sweep failed: ${messageOf(error)}`;
      warnings.push(message);
      context.log.warn(message);
    }
  }
  return heldSweep;
}

/** Assemble the tick summary, omitting absent optional fields. */
export function buildImportPollSummary(
  summary: ImportPollRunSummary,
  extras: {
    readonly plans: readonly ImportPollPlanView[];
    readonly errors: readonly ImportPollFailureView[];
    readonly heldSweep: ImportPollHeldSweepView | undefined;
    readonly outsideMatches: number | null;
    readonly warnings: readonly string[];
  },
): ImportPollSummary {
  const { plans, errors, heldSweep, outsideMatches, warnings } = extras;
  return {
    ...summary,
    ...(plans.length === 0 ? {} : { plans }),
    ...(errors.length === 0 ? {} : { errors }),
    ...(heldSweep === undefined ? {} : { heldSweep }),
    ...(outsideMatches === null ? {} : { outsideMatches }),
    ...(warnings.length === 0 ? {} : { warnings }),
  };
}
