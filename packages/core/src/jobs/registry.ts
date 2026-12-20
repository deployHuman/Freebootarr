/**
 * The job registry: one manifest per shipped job, and the rules that turn an id
 * into the settings leaves an operator edits.
 *
 * This is the extension point. A new job adds one manifest here and one handler
 * slot at the composition, and then the scheduler, `CONFIG.jobs`, the settings
 * page and the CLI all know about it. Nothing else carries a second list of job
 * ids or cadences.
 *
 * The manifests are metadata only. Handlers live in `defaults.ts` and the
 * server composition so this module stays importable from `config/` without a
 * path back through settings, notifications or the database.
 */

import { MS_PER_HOUR, MS_PER_MINUTE, MS_PER_SECOND } from "../time.js";
import type { JobManifest, JobSettingKeys } from "./types.js";

/** Ten seconds is the floor for any editable interval; a day is the ceiling. */
export const DEFAULT_INTERVAL_BOUNDS_SECONDS = Object.freeze({ min: 10, max: 86_400 });

export const JOB_MANIFESTS = [
  {
    id: "music-discovery",
    label: "Music discovery",
    description:
      "Run the taste-aware music discovery sources and promote approved releases to the wanted list.",
    defaultEnabled: true,
    schedule: { kind: "interval", everyMs: 24 * MS_PER_HOUR },
    intervalBounds: { min: 300, max: 86_400 },
    timeoutMs: 15 * MS_PER_MINUTE,
  },
  {
    id: "wanted-acquire",
    label: "Wanted acquisition",
    description:
      "Search indexers for wanted items, record decisions and send approved releases to a download client.",
    defaultEnabled: false,
    schedule: { kind: "interval", everyMs: 15 * MS_PER_MINUTE },
    intervalBounds: { min: 60, max: 86_400 },
    timeoutMs: 15 * MS_PER_MINUTE,
  },
  {
    id: "music-enrich",
    label: "Music metadata enrichment",
    description:
      "Resolve imported music releases on MusicBrainz, organise them and write tags, cover art and sidecars according to settings.",
    defaultEnabled: true,
    schedule: { kind: "interval", everyMs: 5 * MS_PER_MINUTE },
    intervalBounds: { min: 60, max: 86_400 },
    timeoutMs: 15 * MS_PER_MINUTE,
  },
  {
    id: "media-playlists",
    label: "Media server playlists",
    description:
      "Keep media-server playlists in step with Freebootarr's music imports: the rolling New this month playlist and the monthly Discovery playlist.",
    defaultEnabled: true,
    schedule: { kind: "interval", everyMs: 15 * MS_PER_MINUTE },
    intervalBounds: { min: 60, max: 86_400 },
    timeoutMs: 15 * MS_PER_MINUTE,
  },
  {
    id: "import-poll",
    label: "Import watcher",
    description: "Look for completed downloads that are ready to import.",
    defaultEnabled: true,
    schedule: { kind: "interval", everyMs: MS_PER_MINUTE },
    intervalBounds: { min: 10, max: 3_600 },
  },
  {
    id: "download-poll",
    label: "Download poll",
    description: "Refresh the state of tracked grabs from the download clients.",
    defaultEnabled: true,
    schedule: { kind: "interval", everyMs: 30 * MS_PER_SECOND },
    intervalBounds: { min: 10, max: 3_600 },
  },
  {
    id: "cleanup",
    label: "Cleanup",
    description: "Prune expired tags, settle stale grabs and rotate operational state.",
    defaultEnabled: true,
    schedule: { kind: "interval", everyMs: MS_PER_HOUR },
    intervalBounds: { min: 300, max: 86_400 },
  },
  {
    id: "events-retention",
    label: "Event retention",
    description:
      "Remove expired events and old operational history; decisions and recovery evidence are kept.",
    defaultEnabled: true,
    schedule: { kind: "cron", cron: "0 4 * * 0" },
    timeoutMs: 5 * MS_PER_MINUTE,
  },
  {
    id: "notifications-poll",
    label: "Notification dispatch",
    description: "Deliver subscribed events to the configured webhook, one bounded page per tick.",
    defaultEnabled: true,
    schedule: { kind: "interval", everyMs: MS_PER_MINUTE },
    intervalBounds: { min: 10, max: 3_600 },
  },
  {
    id: "metadata-refresh",
    label: "Metadata refresh",
    description:
      "Refresh catalog metadata from local files and online providers, then write NFO and artwork when library.write_metadata is on.",
    defaultEnabled: true,
    schedule: { kind: "cron", cron: "0 3 * * *" },
    timeoutMs: 60 * MS_PER_MINUTE,
  },
  {
    id: "series-tracking",
    label: "Series tracking",
    description:
      "Refresh tracked TV series and add wanted season packs for new seasons and missing whole seasons according to each series policy.",
    defaultEnabled: true,
    schedule: { kind: "interval", everyMs: 6 * MS_PER_HOUR },
    intervalBounds: { min: 300, max: 86_400 },
    timeoutMs: 15 * MS_PER_MINUTE,
  },
  {
    id: "subtitles-fetch",
    label: "Subtitle fetch",
    description:
      "Look up and write missing subtitle sidecars for imported films and TV episodes using the configured providers.",
    defaultEnabled: true,
    schedule: { kind: "interval", everyMs: 30 * MS_PER_MINUTE },
    intervalBounds: { min: 60, max: 86_400 },
    timeoutMs: 30 * MS_PER_MINUTE,
  },
] as const satisfies readonly JobManifest[];

export type DefaultJobId = (typeof JOB_MANIFESTS)[number]["id"];

export const DEFAULT_JOB_IDS: readonly DefaultJobId[] = JOB_MANIFESTS.map(
  (manifest) => manifest.id,
);

const BY_ID = new Map<string, JobManifest>(
  JOB_MANIFESTS.map((manifest) => [manifest.id, manifest]),
);

/**
 * The settings token for an id. Job ids may carry dots, hyphens and
 * underscores; a settings key may not gain a second path segment from a dot, so
 * every run of other characters becomes one underscore.
 */
function settingToken(id: string): string {
  const token = id.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (token.length === 0) throw new TypeError(`job id ${JSON.stringify(id)} has no settings token`);
  return token;
}

const TOKEN_OWNER = new Map<string, string>();
for (const manifest of JOB_MANIFESTS) {
  const token = settingToken(manifest.id);
  const owner = TOKEN_OWNER.get(token);
  if (owner !== undefined) {
    throw new TypeError(
      `job ids ${JSON.stringify(owner)} and ${JSON.stringify(manifest.id)} share the settings token ${JSON.stringify(token)}`,
    );
  }
  TOKEN_OWNER.set(token, manifest.id);
}

/** The manifest for a known id. An unknown id is a composition error. */
export function jobManifest(id: string): JobManifest {
  const manifest = BY_ID.get(id);
  if (manifest === undefined) throw new RangeError(`job ${id} has no manifest`);
  return manifest;
}

/**
 * The generated leaves for one job. The keys are full dotted settings paths;
 * the settings store exposes the part after the leading `jobs.` as its leaf.
 */
export function jobSettingKeys(id: string): JobSettingKeys {
  const manifest = jobManifest(id);
  const token = settingToken(manifest.id);
  return {
    enabled: `jobs.${token}_enabled`,
    intervalSeconds:
      manifest.schedule.kind === "interval" ? `jobs.${token}_interval_seconds` : null,
  };
}

/** The part of a full key that `effectiveSettings().jobs` is keyed by. */
export function jobSettingLeaf(key: string): string {
  return key.startsWith("jobs.") ? key.slice("jobs.".length) : key;
}

export interface JobSettingValues {
  readonly enabled: boolean;
  /** Null for a cron job, which has no editable interval. */
  readonly intervalSeconds: number | null;
}

/**
 * Read one job's values from the resolved `jobs` group, falling back to the
 * manifest. The fallback keeps a definition usable in a unit test that has no
 * settings store, without a second copy of the default.
 */
export function jobSettingValues(
  jobs: Readonly<Record<string, unknown>>,
  id: string,
): JobSettingValues {
  const manifest = jobManifest(id);
  const keys = jobSettingKeys(id);
  const enabled = jobs[jobSettingLeaf(keys.enabled)];
  const interval =
    keys.intervalSeconds === null ? undefined : jobs[jobSettingLeaf(keys.intervalSeconds)];
  const defaultEveryMs =
    manifest.schedule.kind === "interval" ? manifest.schedule.everyMs : null;
  return {
    enabled: typeof enabled === "boolean" ? enabled : manifest.defaultEnabled,
    intervalSeconds:
      defaultEveryMs === null
        ? null
        : typeof interval === "number"
          ? interval
          : Math.round(defaultEveryMs / MS_PER_SECOND),
  };
}

/** The default interval in milliseconds, or null for a cron job. */
export function defaultEveryMsOf(id: string): number | null {
  const schedule = jobManifest(id).schedule;
  return schedule.kind === "interval" ? schedule.everyMs : null;
}

/** A read-only view of the interval defaults, kept for callers that ask by map. */
export const DEFAULT_JOB_SCHEDULES: Readonly<Record<string, { everyMs: number }>> = Object.freeze(
  Object.fromEntries(
    JOB_MANIFESTS.flatMap((manifest) =>
      manifest.schedule.kind === "interval"
        ? [[manifest.id, { everyMs: manifest.schedule.everyMs }]]
        : [],
    ),
  ),
);
