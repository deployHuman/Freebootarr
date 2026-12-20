import { SCHEDULED_TASKS_HREF } from "../jobs";
import type { EventPruneScope, Severity } from "../types";

/**
 * The shared vocabulary for the Events page.
 *
 * Event types, class ids, routes, setting keys and labels are written once
 * here and referenced from the classifier, the explainers and the card. A
 * literal repeated in two modules drifts the first time one side is renamed.
 */

export const EVENT_CLASS_ID = {
  decisions: "decisions",
  wanted: "wanted",
  jobs: "jobs",
  library: "library",
  imports: "imports",
  downloads: "downloads",
  settings: "settings",
  providers: "providers",
  access: "access",
  taste: "taste",
  notifications: "notifications",
  plugins: "plugins",
  system: "system",
} as const;

export const EVENT_AREA = {
  decision: "decision",
  discover: "discover",
  wanted: "wanted",
  job: "job",
  library: "library",
  import: "import",
  grab: "grab",
  acquisition: "acquisition",
  settings: "settings",
  provider: "provider",
  auth: "auth",
  compat: "compat",
  taste: "taste",
  notifications: "notifications",
  plugin: "plugin",
  plugins: "plugins",
} as const;

export const EVENT_TYPE = {
  decisionRecorded: "decision.recorded",
  discoverWantApplied: "discover.want.applied",
  discoverDismissed: "discover.dismissed",
  discoverMusicRecommended: "discover.music.recommended",
  wantedAdded: "wanted.added",
  wantedStateChanged: "wanted.state.changed",
  wantedQualityChanged: "wanted.quality.changed",
  wantedRemoved: "wanted.removed",
  wantedBulkApplied: "wanted.bulk.applied",
  wantedCapHeld: "wanted.cap.held",
  wantedAcquireGrabbed: "wanted.acquire.grabbed",
  wantedAcquireFailed: "wanted.acquire.failed",
  jobFailed: "job.failed",
  jobFinished: "job.finished",
  jobStarted: "job.started",
  musicEnrichSettled: "music.enrich.settled",
  libraryAdopted: "library.adopted",
  libraryScanFinished: "library.scan.finished",
  libraryAutoImportFinished: "library.auto-import.finished",
  libraryMetadataRefreshed: "library.metadata.refreshed",
  libraryPolicyChanged: "library.policy.changed",
  libraryBackfillCompleted: "library.backfill.completed",
  libraryHeld: "library.held",
  libraryOrganised: "library.organised",
  libraryUndone: "library.undone",
  libraryMetadataResearched: "library.metadata.researched",
  libraryMetadataDecided: "library.metadata.decided",
  libraryMetadataWritten: "library.metadata.written",
  libraryMetadataUndone: "library.metadata.undone",
  libraryTagsRepaired: "library.tags.repaired",
  libraryMusicEnriched: "library.music.enriched",
  libraryMusicEnrichFailed: "library.music.enrich_failed",
  libraryMusicEnrichQueued: "library.music.enrich_queued",
  importPlaced: "import.placed",
  importRefused: "import.refused",
  importCleanupSkipped: "import.cleanup_skipped",
  importCleanupWaiting: "import.cleanup_waiting",
  importFilesDeleted: "import.files_deleted",
  importCleanupRefused: "import.cleanup_refused",
  importNamingFallback: "import.naming_fallback",
  importHeldSweep: "import.held_sweep",
  importOutsideMatch: "import.outside_match",
  subtitleWritten: "subtitle.written",
  subtitleRefused: "subtitle.refused",
  grabSent: "grab.sent",
  grabFailed: "grab.failed",
  acquisitionGrabRefused: "acquisition.grab_refused",
  acquisitionGrabUnapproved: "acquisition.grab_unapproved",
  settingsChanged: "settings.changed",
  providerCreated: "provider.created",
  providerUpdated: "provider.updated",
  providerEnabled: "provider.enabled",
  providerDisabled: "provider.disabled",
  providerArchived: "provider.archived",
  providerFoldersProvisioned: "provider.folders_provisioned",
  authTokenCreated: "auth.token.created",
  authTokenRevoked: "auth.token.revoked",
  authOriginRefused: "auth.origin_refused",
  compatCommand: "compat.command",
  compatCommandRefused: "compat.command.refused",
  compatCommandTargetRefused: "compat.command.target_refused",
  compatTitleCreated: "compat.title.created",
  compatTitleUpdated: "compat.title.updated",
  tasteArtistAdded: "taste.artist_added",
  tasteArtistRemoved: "taste.artist_removed",
  tasteArtistUpdated: "taste.artist_updated",
  tasteCandidateAccepted: "taste.candidate_accepted",
  tasteCandidateRejected: "taste.candidate_rejected",
  notificationsDeliveryFailed: "notifications.delivery_failed",
  setupArrImport: "setup.arr_import",
  recoveryPruned: "recovery.pruned",
  recoveryRestored: "recovery.restored",
  eventPruned: "events.pruned",
  pluginInstalled: "plugin.installed",
  pluginActivated: "plugin.activated",
  pluginDeactivated: "plugin.deactivated",
  pluginRemoved: "plugin.removed",
  pluginReady: "plugin.ready",
  pluginCrashed: "plugin.crashed",
  pluginDisabled: "plugin.disabled",
  pluginStopped: "plugin.stopped",
  pluginStartRefused: "plugin.start_refused",
} as const;

export const WANTED_BULK_ACTION = {
  state: "state",
  delete: "delete",
} as const;

export const ROUTE = {
  discover: "/discover",
  scheduledTasks: SCHEDULED_TASKS_HREF,
  logs: "/logs",
  library: "/library",
  downloads: "/downloads",
  settings: "/settings",
  taste: "/taste",
  plugins: "/plugins",
  events: "/events",
} as const;

export const API_PATH = {
  decisionDetailPrefix: "/api/decisions/",
} as const;

export const EVENT_PRUNE_SCOPE = {
  retention: "retention",
  before: "before",
  all: "all",
} as const satisfies Record<string, EventPruneScope>;

/** The typed phrase the server requires to apply a full event-log wipe. */
export const DELETE_ALL_EVENTS_CONFIRMATION = "DELETE ALL EVENTS";

export const EVENT_QUERY = {
  eventClass: "eventClass",
  type: "type",
  mediaType: "mediaType",
  outcome: "outcome",
  gate: "gate",
  reasonCode: "reasonCode",
  subjectId: "subjectId",
  runId: "runId",
  releaseIdentity: "releaseIdentity",
  limit: "limit",
} as const;

export const EVENT_INITIAL_LIMIT = 50;

export const DECISION_EVENTS_HREF =
  `${ROUTE.events}?${EVENT_QUERY.type}=${EVENT_TYPE.decisionRecorded}`;

export const SETTING_SCOPE = {
  shared: "shared",
  music: "music",
  movie: "movie",
  tv: "tv",
} as const;

export const SETTING_CATEGORY = {
  scoring: "scoring",
  jobs: "jobs",
  logs: "logs",
  notifications: "notifications",
  import: "import",
  providers: "providers",
  indexers: "indexers",
  search: "search",
  media: "media",
  taste: "taste",
  radio: "radio",
  auth: "auth",
  discover: "discover",
  general: "general",
  downloads: "downloads",
  plugins: "plugins",
} as const;

/** Tab ids inside a tabbed Settings category. */
export const SETTING_TAB = {
  clients: "clients",
  policy: "policy",
  indexers: "indexers",
  metadata: "metadata",
  servers: "servers",
} as const;

export const SETTING_KEY = {
  minScore: "min_score",
  lookbackDays: "lookback_days",
  maxSubjects: "max_subjects",
  genreTopN: "genre_top_n",
  preferredGenres: "preferred_genres",
  extraGenres: "extra_genres",
  excludeGenres: "exclude_genres",
  weightChart: "weights.chart",
  weightRadio: "weights.radio",
  weightPrefix: "weights.",
  rssSyncInterval: "jobs.rss_sync_interval_seconds",
  eventsRetentionDays: "events.retention_days",
} as const;

/** Synthetic settings-pane ids; they live in the category rail without being settings groups. */
export const SETTINGS_PANE = {
  tools: "__tools",
  recovery: "__recovery",
  events: "__events",
  audit: "__audit",
} as const;

export const SETTING_PREFIX = {
  jobs: "jobs.",
  logs: "logs.",
  notifications: "notifications.",
  import: "import.",
  indexers: "indexers.",
  search: "search.",
  mediaMusic: "media.music.",
  mediaMovie: "media.movie.",
  mediaTv: "media.tv.",
  taste: "taste.",
  radio: "radio.",
  auth: "auth.",
  discover: "discover.",
  general: "general.",
  downloads: "downloads.",
  discovery: "discovery.",
  integrations: "integrations.",
  lookups: "lookups.",
  plugins: "plugins.",
} as const;

export const JOB_ID = {
  rssSync: "rss-sync",
  importPoll: "import-poll",
  downloadPoll: "download-poll",
  cleanup: "cleanup",
  eventsRetention: "events-retention",
  notificationsPoll: "notifications-poll",
  musicEnrich: "music-enrich",
} as const;

export const JOB_LABEL: Readonly<Record<string, string>> = {
  [JOB_ID.rssSync]: "RSS sync",
  [JOB_ID.importPoll]: "Import watcher",
  [JOB_ID.downloadPoll]: "Download poll",
  [JOB_ID.cleanup]: "Cleanup",
  [JOB_ID.eventsRetention]: "Event retention",
  [JOB_ID.notificationsPoll]: "Notification dispatch",
  [JOB_ID.musicEnrich]: "Music enrichment",
};

export const PROVIDER_KIND = {
  downloadClient: "download-client",
  site: "site",
} as const;

export const DECISION_OUTCOME = {
  published: "published",
  belowFloor: "below_floor",
  rejected: "rejected",
  deferred: "deferred",
  approved: "approved",
} as const;

export const DECISION_GATE = {
  superseded: "superseded",
  sourceCap: "source_cap",
} as const;

export const DECISION_ACTION = {
  search: "search",
} as const;

export const DECISION_SEVERITY = {
  reject: "reject",
  defer: "defer",
} as const satisfies Record<string, Severity>;

/** The badge tone that matches each reason severity. */
export const DECISION_SEVERITY_TONE: Readonly<Record<Severity, string>> = {
  [DECISION_SEVERITY.reject]: "rejected",
  [DECISION_SEVERITY.defer]: "deferred",
};

export const JOB_STATUS = {
  started: "started",
  failed: "failed",
  finished: "finished",
  skipped: "skipped",
  timedOut: "timed-out",
} as const;

export const MEDIA_TYPE = {
  music: "music",
  movie: "movie",
  tv: "tv",
  all: "all",
} as const;

export const MEDIA_OPTIONS = [MEDIA_TYPE.music, MEDIA_TYPE.movie, MEDIA_TYPE.tv] as const;

export const OUTCOME_OPTIONS = [
  { value: DECISION_OUTCOME.published, label: "published" },
  { value: DECISION_OUTCOME.belowFloor, label: "below floor" },
  { value: DECISION_OUTCOME.approved, label: "approved" },
  { value: DECISION_OUTCOME.deferred, label: "deferred" },
  { value: DECISION_OUTCOME.rejected, label: "rejected" },
] as const;

export const QUALITY_LABEL = {
  unranked: "unranked",
} as const;

export const ACTION_LABEL = {
  decisions: "Decisions",
  wantedList: "Wanted list",
  scoreFloor: "Score floor & weights",
  rssSchedule: "RSS sync schedule",
  scheduledTasks: "Scheduled tasks",
  library: "Library",
  downloads: "Downloads",
  settings: "Settings",
  openSetting: "Open setting",
  sites: "Sites",
  clients: "Clients",
  access: "Access",
  apiTokens: "API tokens",
  taste: "Taste",
  notificationSettings: "Notification settings",
  events: "Events",
  eventLog: "Event log settings",
  plugins: "Plugins",
} as const;

export const EVENT_CARD_LABEL = {
  whyDecision: "Why this decision",
  scoreComponents: "Score components:",
  reasons: "Reasons",
  noReasons: "Nothing rejected or held this release back.",
  readingDecision: "Reading decision",
  decisionUnreadable: "The full decision record could not be read.",
  noReason: "No free-text reason was recorded for this decision.",
  allComponentsZero: "All score components were zero.",
  manageHere: "Where to manage this",
  affectedItems: "Affected items",
  affectedItem: "Item",
  affectedChange: "Change",
  rawEventData: "Raw event data",
  details: "Details",
  hide: "Hide",
  showDetailsForEvent: "Show details for event",
  hideDetailsForEvent: "Hide details for event",
} as const;

export const FACT_LABEL = {
  score: "Score",
  stage: "Stage",
  quality: "Quality",
  gate: "Gate",
  reasons: "Reasons",
  run: "Run",
  itemId: "Item id",
  itemName: "Download",
  matchedBy: "Matched by",
  domain: "Domain",
  state: "State",
  why: "Why",
  wantedId: "Wanted id",
  from: "From",
  to: "To",
  action: "Action",
  matched: "Matched",
  changed: "Changed",
  unchanged: "Unchanged",
  refused: "Refused",
  setting: "Setting",
  before: "Before",
  after: "After",
  note: "Note",
  changedBy: "Changed by",
  jobId: "Job id",
  status: "Status",
  error: "Error",
  duration: "Duration",
  path: "Path",
  media: "Media",
  scan: "Scan",
  scanItem: "Scan item",
  origin: "Origin",
  filesRecorded: "Files recorded",
  warnings: "Warnings",
  refusals: "Refusals",
  imported: "Imported",
  alreadyOwned: "Already owned",
  catalogKeys: "Catalog keys",
  target: "Target",
  filesPlaced: "Files placed",
  filesRefused: "Files refused",
  code: "Code",
  reason: "Reason",
  import: "Import",
  client: "Client",
  release: "Release",
  releaseKey: "Release key",
  attempts: "Attempts",
  grab: "Grab",
  provider: "Provider",
  kind: "Kind",
  implementation: "Implementation",
  token: "Token",
  id: "Id",
  event: "Event",
  type: "Type",
  subject: "Subject",
  scope: "Scope",
  retention: "Retention",
  cutoff: "Cut-off",
  deleted: "Deleted",
  remaining: "Remaining",
  classes: "Classes",
  held: "Held",
  daily: "Daily",
  total: "Total",
  metadataScanned: "Titles checked",
  metadataSaved: "Catalog records saved",
  metadataLocal: "Local metadata",
  metadataOnline: "Online matches",
  metadataReview: "Needs review",
  metadataMissing: "No match",
  metadataSkipped: "Already up to date",
  metadataErrors: "Errors",
  writesEnabled: "Library writes",
  writePages: "Write pages",
  writeScanned: "Titles written",
  writeFilesWritten: "Files written",
  writeFilesSkipped: "Files skipped",
  writeFilesRefused: "Files refused",
  writeFilesFailed: "Files failed",
  catalogKey: "Catalog key",
  releaseMbid: "Release MBID",
  releaseId: "Release id",
  retryAt: "Retry at",
  artist: "Artist",
  artistMbid: "Artist MBID",
  genre: "Genre",
  weight: "Weight",
  candidateId: "Candidate id",
  providerId: "Provider id",
  query: "Query",
  year: "Year",
  found: "Found",
  written: "Written",
  accepted: "Accepted",
  rejected: "Rejected",
  removed: "Removed",
  skipped: "Skipped",
  files: "Files",
  pages: "Pages",
  titles: "Titles",
  items: "Items",
  complete: "Complete",
  nextOffset: "Next offset",
  tagsWritten: "Tags written",
  tagsSkipped: "Tags skipped",
  tagsRefused: "Tags refused",
  artifactsWritten: "Artifacts written",
  artifactsSkipped: "Artifacts skipped",
  artifactsRefused: "Artifacts refused",
  changes: "Changes",
  backupPath: "Backup path",
  writeId: "Write id",
  targetPath: "Target path",
  sha256: "SHA-256",
  bytes: "Bytes",
  subjectName: "Subject name",
  reversedMoveId: "Reversed move id",
  plugin: "Plugin",
  pluginId: "Plugin id",
  folder: "Folder",
  version: "Version",
  manifestHash: "Manifest hash",
  forced: "Forced",
  command: "Command",
  method: "Method",
  endpoint: "Endpoint",
  message: "Message",
  title: "Title",
  monitored: "Monitored",
  qualityProfileId: "Quality profile id",
  rootFolderPath: "Root folder",
  language: "Language",
  languages: "Languages",
  subtitle: "Subtitle",
  file: "File",
  outcome: "Outcome",
  grabbed: "Grabbed",
  searched: "Searched",
  failed: "Failed",
  ratio: "Ratio",
  goal: "Goal",
  waiting: "Waiting",
  kept: "Kept",
  count: "Count",
  decisionId: "Decision id",
  decisionIds: "Decision ids",
  tmdbId: "TMDb id",
  mode: "Mode",
  tracking: "Tracking",
  seasons: "Seasons",
  created: "Created",
  createdIds: "Created IDs",
  dismissed: "Dismissed",
  fingerprint: "Taste fingerprint",
  restore: "Restore",
  counts: "Counts",
  bytesFreed: "Bytes freed",
  displacedTo: "Displaced to",
  address: "Address",
  keySource: "Key source",
  settingsSet: "Settings set",
  alreadyPresent: "Already present",
  tagsPlanned: "Tags planned",
  tagsFailed: "Tags failed",
  artifactsPlanned: "Artifacts planned",
  artifactsFailed: "Artifacts failed",
} as const;
