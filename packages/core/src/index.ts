/**
 * Public surface of the shared kernel. Consumers import from here; the
 * `node:sqlite` handle itself stays behind `db()` so no worker opens the file.
 */

export * from "./db.js";
export * from "./domain.js";
export * from "./json.js";
export * from "./errors.js";
export * from "./fields.js";
export * from "./event-classes.js";
export * from "./events.js";
export * from "./event-cleanup.js";
export { maintainDatabase } from "./persist/maintenance.js";
export * from "./migrations.js";
export * from "./decisions.js";
export * from "./settings.js";
export * from "./secrets/index.js";
export * from "./settings/transfer.js";
export * from "./backup/index.js";
export * from "./taste/index.js";
export * from "./stats.js";
export * from "./dashboard.js";
export * from "./clients/index.js";
export * from "./engine/index.js";
export * from "./plugins/index.js";
export * from "./parser/index.js";
export * from "./auth/index.js";
export * from "./indexers/index.js";
export * from "./search/index.js";
export * from "./metadata/index.js";
export * from "./subtitles/index.js";
export * from "./decide/index.js";
export * from "./downloads/index.js";
export * from "./import/index.js";
export * from "./http/index.js";
export * from "./integrations/index.js";
export * from "./logs/index.js";
export * from "./metrics.js";
export * from "./wanted/index.js";
export * from "./playlists/index.js";
export * from "./radio/index.js";
export * from "./discover/index.js";
export * from "./foreground.js";
export * from "./library/index.js";
export * from "./recovery/index.js";
export * from "./persist/index.js";
/** What this process can reach, and whether a write there survives a container. */
export * from "./fs/index.js";
export * from "./storage/index.js";
export * from "./runtime.js";
/** The setup picker's visibility rules and its one-level folder listing. */
export * from "./setup/index.js";
/** What else is on the network: probes as data, and a ranker that refuses to guess. */
export * from "./discovery/index.js";
/** Reading a running *arr's config: read, preview, and write through the existing ports. */
export * from "./arr-import/index.js";
/** One pacing queue per host, and the attribution of a provider refusal. */
export * from "./provider-pacing.js";
export * from "./jobs/index.js";
export * from "./registry/index.js";
export {
  BYTES_PER_MB,
  CONFIG,
  DISCOVER_SETTING_KEYS,
  SETTINGS_GROUPS,
} from "./config/index.js";
/** Region and language vocabularies: one home for validators, pickers and TMDB options. */
export * from "./locales.js";

/** Duration units, so no module declares its own `MS_PER_DAY`. */
export * from "./time.js";
/** Torrent hash identity, so no adapter declares its own hex pattern. */
export * from "./torrent/index.js";

export * from "./compat/index.js";
export * from "./text/index.js";
export * from "./notifications/index.js";
export * from "./media/index.js";
