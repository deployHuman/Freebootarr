/**
 * The import-poll job handler: a finished grab with a linked decision becomes
 * a placed, recorded, committed import.
 */

import path from "node:path";
import {
  effectiveSettings,
  libraryRoots,
  SqlImportStore,
  type DownloadClient,
  type JobContext,
  type JobHandler,
} from "@freebootarr/core";
import { downloadClients, type AcquisitionDeps } from "../acquisition.js";
import {
  processGrab,
  type ImportPollRunSummary,
} from "./import-poll/handling.js";
import { buildImportPollSummary, sweepHeldDestinations } from "./import-poll/reporting.js";
import {
  scanOutsideMatches,
  selectFinishedGrabs,
} from "./import-poll/selection.js";
import type {
  ImportPollFailureView,
  ImportPollPlanView,
  ImportPollSummary,
} from "./import-poll/types.js";

export type {
  ImportPollFailureView,
  ImportPollHeldSweepView,
  ImportPollPlanView,
  ImportPollSummary,
} from "./import-poll/types.js";

/**
 * The import poll: a finished grab with a linked decision becomes a placed,
 * recorded, committed import.
 *
 * This is where the pipeline used to stop. The grab manager advances a download
 * to `finished` and nothing reacted; now this tick plans the client's reported
 * files through the same composition the HTTP route uses — `runImport`, whose
 * recorder writes the intent before any byte moves, places, records the library
 * row under the grab's decision and commits. A refusal is an import row with its
 * reason code and an `import.refused` event, never a silent skip.
 *
 * The import row is the idempotency key: a grab with a row is skipped, whatever
 * its state, so a second tick cannot place a file twice. A `placing` row
 * older than the grace is failed and left for a person. A verified `placed`
 * row can finish recording without writing a file; unverified placements
 * and terminal refusals are never replayed
 * (Radarr/Radarr#11466, #9358; merged #11649).
 *
 * A committed import ends the grab with `cleaned`. With
 * `downloads.delete_files_after_import` on, the client is asked to delete its
 * copy only when the placed files are outside the download root and a torrent
 * has reached `downloads.seed_goal_ratio`; a client that cannot delete records
 * the refusal instead of pretending the files are gone.
 *
 * One bad grab never fails the tick: each is caught, the failure is in the
 * summary, and where an import row exists it is failed with the same reason.
 */
export function createImportPollHandler(deps: AcquisitionDeps): JobHandler {
  // One store for the handler's life. A second instance per tick would still
  // work against SQLite, but the idempotency rule is easier to trust when the
  // reader is the writer.
  const importStore = new SqlImportStore();

  return async (context: JobContext): Promise<ImportPollSummary> => {
    const settings = effectiveSettings();
    const downloadRoot = settings.import.download_root.trim();
    const destinations = [...new Set(Object.values(libraryRoots(settings)).filter(Boolean))];
    if (downloadRoot.length === 0 || destinations.length === 0) {
      // Not an error: an operator who has not named the roots has not asked for
      // an automated import, and a failed run every minute would be noise.
      return {
        wired: false,
        reason: "import roots are not configured",
        imported: 0,
        refused: 0,
      };
    }

    const resolved =
      deps.clients === undefined
        ? downloadClients(deps.service, deps.logger).clients
        : deps.clients;
    const clients = new Map<string, DownloadClient>(
      resolved.map((client): [string, DownloadClient] => [client.id, client]),
    );

    const plans: ImportPollPlanView[] = [];
    const errors: ImportPollFailureView[] = [];
    const warnings: string[] = [];
    const resolvedDownloadRoot = path.resolve(downloadRoot);

    // Finished downloads with no approved grab are matched to active wanted
    // items (by a recorded release hash, otherwise by the parsed release name).
    // Matching them adopts each match: an approved decision is recorded, the
    // existing unapproved grab is linked (or one is created), and the wanted
    // item moves to grabbed — so this tick's import loop below can place it.
    const outsideMatches = settings.import.match_outside_downloads
      ? await scanOutsideMatches(clients, deps.store, context, warnings)
      : null;

    const grabs = await selectFinishedGrabs(deps.store);

    // One bounded query for the only question the poll asks: has this grab an
    // import already? `listImports` parsed every plan ever recorded to answer it.
    const byGrab = await importStore.latestForGrabs(grabs.map((grab) => grab.id));

    const summary: ImportPollRunSummary = {
      wired: true,
      candidates: grabs.length,
      imported: 0,
      refused: 0,
      skipped: 0,
    };
    const state = {
      deps,
      importStore,
      clients,
      settings,
      downloadRoot,
      resolvedDownloadRoot,
      summary,
      plans,
      errors,
      warnings,
    };

    for (const grab of grabs) {
      if (context.signal.aborted) throw new Error("import poll aborted before the next grab");
      await processGrab(state, grab, byGrab.get(grab.id), context);
    }

    const heldSweep = await sweepHeldDestinations({
      destinations,
      settings,
      context,
      warnings,
    });

    return buildImportPollSummary(summary, {
      plans,
      errors,
      heldSweep,
      outsideMatches,
      warnings,
    });
  };
}
