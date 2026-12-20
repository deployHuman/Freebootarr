/**
 * The wanted-acquire job handler: the scheduled wanted -> search -> grab pass.
 */

import {
  effectiveSettings,
  runWantedAcquire,
  type JobContext,
  type JobHandler,
  type Logger,
  type ProviderService,
  type SearchRequest,
  type Settings,
  type WantedAcquireGrabInput,
  type WantedAcquireGrabResult,
  type WantedAcquireReport,
  type WantedAcquireSearchResult,
  type WantedStore,
} from "@freebootarr/core";
import {
  defaultAcquisitionDeps,
  subjectIdsWithActiveGrabs,
  wantedAcquireTransports,
  type AcquisitionDeps,
} from "../acquisition.js";
import { defaultWantedStore } from "../wanted.js";

export interface WantedAcquireHandlerOptions {
  readonly service?: ProviderService;
  /** Test seam: replaces the tiered search with a fixed answer. */
  readonly search?: (
    request: SearchRequest,
    options: { readonly signal?: AbortSignal },
  ) => Promise<WantedAcquireSearchResult>;
  /** Test seam: replaces the guarded grab helper. */
  readonly grab?: (input: WantedAcquireGrabInput) => Promise<WantedAcquireGrabResult>;
  /** Wanted store to read; defaults to the shared process store. */
  readonly wantedStore?: WantedStore;
  /** Acquisition deps (grab store + registry); defaults to the process composition. */
  readonly acquisition?: AcquisitionDeps;
  readonly settings?: Settings;
  readonly now?: () => string;
  readonly logger?: Logger;
}

/**
 * The scheduled wanted -> search -> grab pass.
 *
 * It reads the same wanted store `music-discovery` writes and the same guarded
 * grab helper the HTTP route uses, so an unattended grab is recorded and
 * approved exactly like a dashboard grab. Each attempt is journaled with a
 * cooldown so a release that cannot be found is not searched every tick.
 */
export function createWantedAcquireHandler(
  options: WantedAcquireHandlerOptions = {},
): JobHandler {
  const acquisition = options.acquisition ?? defaultAcquisitionDeps();

  return async (context: JobContext): Promise<WantedAcquireReport> => {
    const settings = options.settings ?? effectiveSettings();
    const now = options.now?.() ?? new Date(context.now).toISOString();
    const logger = options.logger ?? context.log;
    const store = options.wantedStore ?? defaultWantedStore();
    const transports = wantedAcquireTransports(acquisition, {
      settings,
      ...(logger === undefined ? {} : { logger }),
    });
    if (options.search === undefined && transports.indexerCount === 0) {
      return {
        wired: false,
        reason: "no enabled indexers are configured",
        runId: "",
        dryRun: false,
        items: [],
        totals: { processed: 0, grabbed: 0, previewed: 0, noMatch: 0, refused: 0, errors: 0, skipped: 0 },
      };
    }
    const activeSubjects = await subjectIdsWithActiveGrabs(acquisition);
    const report = await runWantedAcquire({
      store,
      settings,
      now,
      ...(logger === undefined ? {} : { logger }),
      ...(context.signal === undefined ? {} : { signal: context.signal }),
      search:
        options.search ??
        ((request) => transports.search(request)),
      grab:
        options.grab ??
        ((input) => transports.grab(input)),
      hasActiveGrab: (wanted) => activeSubjects.has(wanted.subjectId),
      emit: (type, payload) => context.emit(type, payload),
    });

    context.log.info("wanted acquisition run finished", {
      runId: report.runId,
      processed: report.totals.processed,
      grabbed: report.totals.grabbed,
      noMatch: report.totals.noMatch,
      refused: report.totals.refused,
      errors: report.totals.errors,
      skipped: report.totals.skipped,
    });
    return report;
  };
}

