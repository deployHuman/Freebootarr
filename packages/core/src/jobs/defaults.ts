/**
 * The shipped jobs: their handlers and the runtime values the manifest declares.
 *
 * The manifest in `registry.ts` owns identity, labels, descriptions and the
 * default cadence. This module adds the handler slots and applies the effective
 * configuration the server resolved from the generated settings leaves.
 *
 * The handlers are slots. Nothing in `core` imports the indexer registry, the
 * download manager or the importer here — those live in `server` and in other
 * groups, so those default handlers record `wired: false` and the scheduler's
 * history says plainly that the tick did nothing. That is a truthful no-op, not
 * a placeholder pretending to work.
 *
 * `notifications-poll` is the exception: its dispatcher is core, so its default
 * handler is real. A server composition may still replace the slot, as it may
 * for any job.
 */

import { createNotificationsPollHandler } from "../notifications/defaults.js";
import {
  DEFAULT_JOB_IDS,
  DEFAULT_JOB_SCHEDULES,
  JOB_MANIFESTS,
  jobSettingKeys,
  type DefaultJobId,
} from "./registry.js";
import type { JobConfiguration, JobDefinition, JobHandler, JobManifest } from "./types.js";

export { DEFAULT_JOB_IDS, DEFAULT_JOB_SCHEDULES };
export type { DefaultJobId };

export type DefaultJobHandlers = Partial<Record<DefaultJobId, JobHandler>>;

export interface DefaultJobOptions {
  /** Replaces the slot for a job; an omitted slot stays a recorded no-op. */
  readonly handlers?: DefaultJobHandlers;
  /** Applied to jobs that do not set their own bound. */
  readonly timeoutMs?: number;
  /** Effective runtime values; an omitted job uses its manifest defaults. */
  readonly configuration?: readonly JobConfiguration[];
}

const unwired: JobHandler = async () => ({ wired: false });

function job(
  manifest: JobManifest,
  options: DefaultJobOptions,
  fallback: JobHandler = unwired,
): JobDefinition {
  const configured = options.configuration?.find((entry) => entry.id === manifest.id);
  const enabled = configured?.enabled ?? manifest.defaultEnabled;
  const everyMs =
    manifest.schedule.kind === "interval"
      ? configured?.everyMs ?? manifest.schedule.everyMs
      : undefined;
  const timeoutMs = manifest.timeoutMs ?? options.timeoutMs;
  return {
    id: manifest.id,
    label: manifest.label,
    description: manifest.description,
    ...(everyMs === undefined ? {} : { everyMs }),
    ...(manifest.schedule.kind === "cron" ? { cron: manifest.schedule.cron } : {}),
    enabled,
    settings: jobSettingKeys(manifest.id),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    handler: options.handlers?.[manifest.id as DefaultJobId] ?? fallback,
  };
}

/**
 * A fresh set of definitions. `runOnStart` is deliberately false: a server
 * restart is not a reason to hammer every indexer before the listener is even
 * up, and `POST /api/jobs/:id/run` exists for the impatient case.
 */
export function defaultJobDefinitions(options: DefaultJobOptions = {}): JobDefinition[] {
  return JOB_MANIFESTS.map((manifest) =>
    job(
      manifest,
      options,
      manifest.id === "notifications-poll" ? createNotificationsPollHandler() : unwired,
    ),
  );
}
