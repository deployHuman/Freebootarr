import {
  DEFAULT_INTERVAL_BOUNDS_SECONDS,
  JOB_MANIFESTS,
  jobSettingKeys,
} from "../jobs/registry.js";
import { MS_PER_SECOND } from "../time.js";
import type { SettingSpec } from "./spec.js";
import { bool, num } from "./spec.js";

/**
 * The generated `jobs.*` leaves.
 *
 * The manifest is the one extension point: a new job contributes its enable
 * switch and, for an interval schedule, its cadence here without a second list
 * in `config/`, the settings page or the CLI. Cron manifests expose only the
 * enable switch until a validated cron editor exists.
 */
function jobSettingSpecs(): Readonly<Record<string, SettingSpec>> {
  const specs: Record<string, SettingSpec> = {};
  for (const manifest of JOB_MANIFESTS) {
    const keys = jobSettingKeys(manifest.id);
    specs[keys.enabled] = bool(
      keys.enabled,
      manifest.defaultEnabled,
      `Run the ${manifest.label} job on its schedule.`,
    );
    if (manifest.schedule.kind === "interval" && keys.intervalSeconds !== null) {
      const bounds =
        "intervalBounds" in manifest ? manifest.intervalBounds : DEFAULT_INTERVAL_BOUNDS_SECONDS;
      specs[keys.intervalSeconds] = num(
        keys.intervalSeconds,
        Math.round(manifest.schedule.everyMs / MS_PER_SECOND),
        bounds.min,
        bounds.max,
        `How often the ${manifest.label} job runs.`,
        "seconds",
      );
    }
  }
  return Object.freeze(specs);
}

export const jobsConfig = jobSettingSpecs();
