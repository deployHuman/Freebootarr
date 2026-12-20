/**
 * The one place the generated `jobs.*` settings are pushed into the running
 * scheduler.
 *
 * This mirrors `log-settings.ts`: the scheduler is built before a settings row
 * can be read, so the process entry point composes the definitions with the
 * effective values, and every settings write reconciles the live timer state
 * afterwards. The HTTP router only says "the settings changed, apply them".
 *
 * A settings write must not fail because of a scheduler bug. `configure()` is
 * idempotent, so applying the whole current set after every write is safe: a
 * save that did not touch a job leaves its due time alone.
 */

import {
  JOB_MANIFESTS,
  effectiveSettings,
  jobSettingValues,
  loggerFor,
  type JobConfiguration,
  type JobScheduler,
  type Settings,
} from "@freebootarr/core";

/** The effective runtime values for every manifest, keyed by job id in order. */
export function jobConfigurationFrom(settings: Settings = effectiveSettings()): JobConfiguration[] {
  return JOB_MANIFESTS.map((manifest) => {
    const values = jobSettingValues(settings.jobs, manifest.id);
    return {
      id: manifest.id,
      enabled: values.enabled,
      ...(manifest.schedule.kind === "interval" && values.intervalSeconds !== null
        ? { everyMs: values.intervalSeconds * 1_000 }
        : {}),
    };
  });
}

export function applyJobSettings(
  scheduler: JobScheduler,
  settings: Settings = effectiveSettings(),
): void {
  try {
    // A test or another composition may register a subset of the manifests.
    // Configure what this scheduler actually knows; the composition already
    // validates the definitions it was given.
    const known = new Set(scheduler.list().map((job) => job.id));
    scheduler.configure(jobConfigurationFrom(settings).filter((update) => known.has(update.id)));
  } catch (error) {
    // The settings row is already written and audited; losing that write
    // because a timer could not be re-armed would be the worse trade. The
    // next settings save or process start applies it again.
    loggerFor("jobs").warn("the scheduler did not accept the new job settings", {
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}
