export type MediaType = "music" | "movie" | "tv";
export type Outcome = "published" | "below_floor" | "approved" | "deferred" | "rejected";
export type Severity = "reject" | "defer";

export interface DecisionReason {
  code: string;
  severity: Severity;
  message: string;
  /** Absent when the reason was recorded before attribution existed. */
  source?: string | null;
}

export interface DecisionQuality {
  raterId: string;
  raterVersion: number;
  rank: number;
  label: string;
}

/** The release a decision judged, when the caller supplied it. */
export interface DecisionRelease {
  indexerId: string;
  guid: string | null;
  infoHash: string | null;
  sizeBytes: number | null;
  identityTier: "hash" | "guid" | "none";
  identity: string | null;
}

export interface Decision {
  id: number;
  at: string;
  mediaType: MediaType;
  subjectKind: string;
  subjectId: string;
  subjectName: string;
  action: string;
  outcome: Outcome;
  gate: string | null;
  reasons: DecisionReason[] | null;
  quality: DecisionQuality | null;
  /** Null when the decision was recorded before a release identity was known. */
  release: DecisionRelease | null;
  components: Record<string, number> | null;
  score: number | null;
  reason: string | null;
  runId: string | null;
}

export interface EventRecord {
  id: number;
  at: string;
  type: string;
  actor: string;
  mediaType: MediaType | null;
  subjectKind: string | null;
  subjectId: string | null;
  runId: string | null;
  payload: Record<string, unknown>;
}

export type EventPruneScope = "retention" | "before" | "all";

export interface EventClassCount {
  eventClass: string;
  count: number;
}

export interface EventRetentionStats {
  total: number;
  oldestAt: string | null;
  newestAt: string | null;
  retentionDays: number;
  cutoff: string | null;
  expired: number;
  expiredByClass: EventClassCount[];
  byClass: EventClassCount[];
}

export interface EventPruneResponse {
  dryRun: boolean;
  scope: EventPruneScope;
  retentionDays: number;
  cutoff: string | null;
  eventClass: string | null;
  matched: number;
  deleted: number;
  remaining: number;
  oldestAt: string | null;
  newestAt: string | null;
  byClass: EventClassCount[];
  prunedAt: string;
  markerEventId: number | null;
}

export interface PolicyMember {
  id: string;
  version: number;
  priority: number;
}

export interface PolicyScorer extends PolicyMember {
  component: string;
}

export interface MediaPolicyView {
  mediaType: MediaType;
  activeRater: string | null;
  raters: PolicyMember[];
  scorers: PolicyScorer[];
  validators: PolicyMember[];
}

export type FeatureStatus = "ready" | "partial" | "planned";

export interface Feature {
  id: string;
  area: "monitor" | "acquire" | "configure" | "system";
  label: string;
  status: FeatureStatus;
  summary: string;
  blockedBy?: string;
  route?: string;
  doc?: string;
}

export interface FeaturesResponse {
  counts: FeatureCounts;
  features: Feature[];
  /**
   * The page bounds every list route clamps to. Optional because a deployed
   * client may be talking to a server older than the field; a client that
   * requires it would crash against the previous release.
   */
  limits?: { defaultLimit: number; maxLimit: number };
  /** The reconnect cadence the event stream sends as an SSE `retry:` directive. */
  stream?: { retryMs: number };
}

export interface FeatureCounts {
  ready: number;
  partial: number;
  planned: number;
}

export interface Overview {
  schema: number;
  decisions: {
    total: number;
    byOutcome: Partial<Record<Outcome, number>>;
    byMediaType: Partial<Record<MediaType, number>>;
    byGate: { gate: string; count: number }[];
    byReasonCode: { code: string; count: number }[];
    latestAt: string | null;
    since: string | null;
  };
  events: { total: number; latestId: number | null; latestAt: string | null };
  policies: MediaPolicyView[];
  features: FeatureCounts;
  generatedAt: string;
}

export type DashboardWindowKey = "today" | "7d" | "30d";

export interface DashboardWindowView {
  key: DashboardWindowKey;
  days: number;
  since: string;
  until: string;
  timezone: string;
}

export interface DashboardMediaCounts {
  music: number;
  movie: number;
  tv: number;
}

export interface DashboardMediaAmount {
  items: number;
  bytes: number;
}

export interface DashboardMediaSummary {
  evaluated: number;
  approved: number;
  filtered: number;
  discovered: number;
  wantedTotal: number;
  wantedByState: Record<string, number>;
  libraryItems: number;
  libraryBytes: number;
}

export interface DashboardReleaseSummary {
  evaluated: number;
  approved: number;
  filtered: number;
}

export interface DashboardGrabSummary {
  total: number;
  byState: Record<string, number>;
}

export interface DashboardImportSummary {
  total: number;
  byState: Record<string, number>;
  committed: number;
  failed: number;
  refused: number;
  files: number;
  bytes: number;
}

export interface DashboardLibrarySummary {
  items: number;
  bytes: number;
  byMediaType: Record<MediaType, DashboardMediaAmount>;
  added: DashboardMediaAmount;
}

export interface DashboardLogModule {
  module: string;
  errors: number;
  warnings: number;
}

export interface DashboardLogSummary {
  total: number;
  errors: number;
  warnings: number;
  byLevel: Record<string, number>;
  modules: DashboardLogModule[];
}

export interface DashboardRootView {
  path: string;
  kind: "library" | "download";
  mediaTypes: MediaType[];
  items: number | null;
  bytes: number | null;
  accessible: boolean;
  freeBytes: number | null;
  totalBytes: number | null;
  lastScanAt: string | null;
  lastScanState: string | null;
  lastScanWarnings: number | null;
}

export interface DashboardJobView {
  id: string;
  label: string;
  enabled: boolean;
  running: boolean;
  nextDue: string | null;
  lastStatus: string | null;
  lastFinishedAt: string | null;
  lastError: string | null;
}

export interface DashboardJobsSummary {
  running: boolean;
  enabled: number;
  failed: number;
  jobs: DashboardJobView[];
}

export interface DashboardDayView {
  day: string;
  decisions: DashboardMediaCounts;
  approved: DashboardMediaCounts;
  wantedAdded: DashboardMediaCounts;
  libraryAdded: DashboardMediaCounts;
  grabs: number;
  importsCommitted: number;
  importedBytes: number;
}

export interface DashboardSummary {
  generatedAt: string;
  window: DashboardWindowView;
  releases: DashboardReleaseSummary;
  media: Record<MediaType, DashboardMediaSummary>;
  grabs: DashboardGrabSummary;
  imports: DashboardImportSummary;
  library: DashboardLibrarySummary;
  logs: DashboardLogSummary;
  jobs: DashboardJobsSummary;
  storage: DashboardRootView[];
  series: DashboardDayView[];
}

export type SettingKind =
  | "boolean"
  | "integer"
  | "number"
  | "enum"
  | "text"
  | "path"
  | "timezone"
  | "region"
  | "language"
  | "list"
  | "map"
  | "tiers";

export interface SettingsDescription {
  key: string;
  value: unknown;
  default: unknown;
  isOverride: boolean;
  note: string | null;
  help: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  kind: SettingKind;
  values: string[] | null;
  min: number | null;
  max: number | null;
  itemKind: string | null;
  opaque: boolean;
  group: string;
  scope: "shared" | "music" | "movie" | "tv";
  unit: string | null;
  allowEmpty: boolean;
  minItems: number | null;
  writeOnly?: true;
  hidden?: true;
}

export interface SettingsDocumentView {
  format: string;
  version: number;
  exportedAt: string;
  settings: Record<string, unknown>;
}

export interface SettingsApplyView {
  dryRun: boolean;
  added: string[];
  changed: string[];
  unchanged: string[];
  applied: string[];
}

/** The artwork cache's size, freshness and the volume's own space. */
export interface ArtworkCacheStats {
  dir: string;
  enabled: boolean;
  writable: boolean;
  images: number;
  bytes: number;
  oldestFetchedAt: string | null;
  newestFetchedAt: string | null;
  totalBytes: number | null;
  freeBytes: number | null;
  maxTotalBytes: number;
  retentionDays: number;
}

export interface ArtworkCacheResponse {
  cache: ArtworkCacheStats;
}

export interface ArtworkFetchResponse {
  dryRun: boolean;
  requested: number;
  fetched: number;
  failed: number;
  bytes: number;
  limit: number;
}

export interface ArtworkPruneResponse {
  dryRun: boolean;
  images: number;
  bytes: number;
  removed: number;
  bytesFreed: number;
  keptReferenced: number;
}

export interface SettingsResponse {
  settings: SettingsDescription[];
  values: Record<string, unknown>;
  defaults: Record<string, unknown>;
  leafKeys: string[];
  actor: string;
  /**
   * The media types whose switch is on, in `MEDIA_TYPES` order.
   *
   * Optional because a server older than this field does not send it, and an
   * absent list must read as "every scope is live" rather than "none is": the
   * settings page hides a tab, and hiding them all is a worse failure than
   * showing a disabled one.
   */
  enabledMediaTypes?: MediaType[];
}

export interface ValidationError {
  path: string;
  message: string;
}

/** One registered radio directory or evidence source. */
export interface RadioSourceSummary {
  id: string;
  label: string;
  /** ISO region codes covered; empty means global. */
  countries: string[];
  catalogue: boolean;
  evidence: boolean;
}

export interface RadioSourcesResponse {
  sources: RadioSourceSummary[];
}

/** One station from a radio directory, addressed by its source-qualified ref. */
export interface RadioStation {
  ref: string;
  source: string;
  id: string;
  name: string;
  country: string;
  language: string;
  type: string;
  tags: string[];
  homepage: string;
}

export interface RadioStationsResponse {
  source: string;
  stations: RadioStation[];
}

export interface RadioSourceFailure {
  ref: string;
  source: string;
  message: string;
}

export interface RadioResolveResponse {
  stations: RadioStation[];
  failures: RadioSourceFailure[];
}

export interface SettingsChange {
  id: number;
  at: string;
  by: string;
  key: string;
  before: unknown;
  after: unknown;
  note: string | null;
}

export type PluginRisk = "low" | "medium" | "high";
export type PluginFindingSeverity = "blocking" | "warning" | "info";

export interface PluginFinding {
  id: string;
  severity: PluginFindingSeverity;
  title: string;
  detail?: string;
  evidence?: string;
}

export interface PluginGrants {
  network: string[];
  readPaths: string[];
  writePaths: string[];
  secrets: string[];
  events: string[];
}

export interface PluginAnalysis {
  findings: PluginFinding[];
  risk: PluginRisk;
  blocking: boolean;
  summary: string[];
}

export interface PluginManifestView {
  id: string;
  name: string;
  version: string;
  coreApi: number;
  kinds: string[];
  mediaTypes: string[];
  components: string[];
  protocol: string | null;
  capabilities: PluginGrants;
}

export interface DiscoveredPlugin {
  folder: string;
  manifestPath: string;
  status: "valid" | "incompatible" | "invalid";
  manifest: PluginManifestView | null;
  error: string | null;
  installed: boolean;
  enabled: boolean;
  modified: boolean;
  risk: PluginRisk | null;
  blocking: boolean;
  findings: PluginFinding[];
  grants: PluginGrants;
}

export interface PluginStateView {
  id: string;
  folder: string;
  enabled: boolean;
  installedAt: string;
  installedBy: string;
  activatedAt: string | null;
  activatedBy: string | null;
  manifestHash: string;
  modified: boolean;
}

export interface PluginInstallResult {
  plugin: PluginStateView;
  analysis: PluginAnalysis;
}

export interface PluginAnalysisView {
  id: string;
  folder: string;
  enabled: boolean;
  modified: boolean;
  manifest: PluginManifestView | null;
  analysis: PluginAnalysis;
}

/** Mirrors `PluginHostStatus` in `packages/core/src/plugins/host.ts`. */
export type PluginHostState =
  | "stopped"
  | "starting"
  | "ready"
  | "crashed"
  | "refused"
  | "disabled";

export interface PluginHostRegistration {
  kind: "rater" | "scorer" | "validator";
  id: string;
  version: number;
  mediaType: string;
  priority?: number;
  /** Present on a rater, best first. */
  ladder?: string[];
  /** Present on a scorer: the one component it owns. */
  component?: string;
}

export interface PluginHostStatus {
  id: string;
  state: PluginHostState;
  code: string | null;
  reason: string | null;
  restarts: number;
  /** Epoch milliseconds; null until the plugin has had a state change. */
  since: number | null;
  registrations: PluginHostRegistration[];
}

export interface PluginHostListResponse {
  plugins: PluginHostStatus[];
}

export interface PluginHostStatusResponse {
  status: PluginHostStatus;
}


export interface PluginRemoval {
  removed: { id: string; folder: string; forced: boolean };
}

export interface Diagnostics {
  /** Present on a server that reports its own runtime. */
  runtime?: {
    container: boolean;
    dockerDesktop: boolean;
    evidence: string[];
  };
  system: {
    schema: number;
    latestSchema: number;
    /** `applied` is the runner's rule: at or below the schema version. */
    migrations: { version: number; name: string; applied: boolean }[];
    dbPath: string;
    stateDir: string;
    pending: boolean;
    /** Null when the database could not answer the version query. */
    sqliteVersion: string | null;
  };
  decisions: Overview["decisions"];
  events: Overview["events"];
  /** The setting, the tool it resolved to and that tool's version line. */
  unpack: {
    configured: "auto" | "none" | "7zz";
    tool: string | null;
    version: string | null;
  };
  /** The `fpcalc` probe: the configured command, its path and version, or why it is absent. */
  fingerprint?: {
    configured: string;
    enabled: boolean;
    path: string | null;
    version: string | null;
    reason: string | null;
  };
  /** Payloads kept in the persistent metadata cache, one row per provider. */
  metadataCache?: MetadataCacheStats[];
}

export interface MetadataCacheStats {
  provider: string;
  entries: number;
  bytes: number;
  /** Rows whose TTL passed; kept for a short time as an outage fallback. */
  expired: number;
  oldestFetchedAt: string | null;
  newestFetchedAt: string | null;
}

/**
 * `GET /api/setup`. `library` is informational and never blocks `ready`, so a
 * consumer must read `next` rather than assume the first `ok: false` is next.
 */
export type SetupCheckId = "roots" | "provider" | "site" | "library" | "lookups";

export interface SetupCheck {
  id: SetupCheckId;
  ok: boolean;
  detail: string;
}

/** One app a scan can recognise, and whether it can be added. */
export interface DiscoverableApp {
  id: string;
  label: string;
  kind: "media-server" | "download-client" | "manager";
  /** True when an adapter exists, so a form for it would work. */
  addable: boolean;
  /** Where the create call goes, or null when nothing can be added. */
  addRoute: string | null;
}

/** The probe catalogue, so a picker is generated rather than typed beside it. */
export interface DiscoverableResponse {
  apps: DiscoverableApp[];
  count: number;
}

/** One range the setup page can offer to scan, with where it came from. */
export interface SetupNetworkCandidate {
  target: string;
  source: "opened-on" | "gateway" | "request-peer" | "own-interface";
  detail: string;
  /** False when this is the server's own container network rather than the LAN. */
  useful: boolean;
}

/** One fixed range a person can pick when nothing could be detected. */
export interface SetupTargetChoice {
  target: string;
  label: string;
}

/** Which range to scan before anyone types one. Every candidate names its source. */
export interface SetupNetworkResponse {
  target: string | null;
  source: SetupNetworkCandidate["source"] | null;
  useful: boolean;
  detail: string | null;
  candidates: SetupNetworkCandidate[];
  /** Common home ranges, derived from the router addresses the check probes. */
  commonTargets: SetupTargetChoice[];
}

/** One router address that answered, and what the answer proved. */
export interface SetupGatewayAnswer {
  host: string;
  port: number;
  via: "open" | "refused";
  label: string;
}

/**
 * The answer to `POST /api/setup/network/detect`.
 *
 * `target` is the router's own range when one answered, so the action has one
 * meaning; `summary` is the sentence that says which signal spoke.
 */
export interface SetupGatewayDetectResponse {
  probed: string[];
  answers: SetupGatewayAnswer[];
  gateway: SetupGatewayAnswer | null;
  target: string | null;
  source: SetupNetworkCandidate["source"] | null;
  useful: boolean;
  detail: string | null;
  /**
   * The networks one click will scan: where the request came from, plus every
   * network whose router answered. Older servers omit it; `target` is the
   * single-range fallback.
   */
  targets?: { target: string; source: SetupNetworkCandidate["source"]; detail: string }[];
  summary: string;
  candidates: SetupNetworkCandidate[];
  commonTargets: SetupTargetChoice[];
  durationMs: number;
}

/**
 * The site rows behind the built-in search service, counted by `GET /api/setup`.
 * A read-only fact: the route never probes an endpoint.
 */
export interface SetupSearchSummary {
  enabled: number;
  /** Enabled rows this build searches itself. */
  direct: number;
  /** Enabled rows that stand for an external Torznab/Newznab endpoint or a stored definition. */
  generic: number;
  /** Rows whose implementation this build cannot build, enabled or not. */
  unavailable: number;
}

export interface SetupResponse {
  firstRun: boolean;
  checks: SetupCheck[];
  ready: boolean;
  next: "roots" | "provider" | "site" | null;
  search: SetupSearchSummary;
}

export interface SetupRootWarning {
  key: string;
  path: string;
  code: "separate-mounts" | "read-only";
  /** Absent for `read-only`. */
  downloadMount?: string;
  libraryMount?: string;
  reason: string;
}

/** One row of `GET /api/setup/folders`: a folder, with the identity it inherits. */
export interface PathEntryView {
  name: string;
  path: string;
  mount: boolean;
  ephemeral: boolean;
  writable: boolean;
  source?: string;
  fstype?: string;
  share?: { protocol: "smb" | "nfs"; host: string; name: string };
}

/** One level of a directory, or the origin list when `origins` is true. */
export interface FolderListingView {
  path: string;
  parent: string | null;
  origins: boolean;
  entries: PathEntryView[];
  total: number;
  truncated: boolean;
  unreadable: string | null;
}

export interface FolderListingResponse {
  listing: FolderListingView;
}

export interface SetupVerifyResponse {
  ok: boolean;
  roots: {
    key: string;
    path: string;
    exists: boolean;
    directory: boolean;
    /** A library root only needs read; organise and tag repair need write. */
    readable: boolean;
    writable: boolean;
    mount: boolean;
    ephemeral: boolean;
    probe?: { ok: boolean; reason?: string; detail?: string };
    /** The path's owner and mode, and the uid/gid this server runs as. */
    ownerUid: number | null;
    ownerGid: number | null;
    mode: string | null;
    serverUid: number | null;
    serverGid: number | null;
  }[];
  problems: { key: string; path: string; reason: string; detail: string | null }[];
  warnings?: SetupRootWarning[];
}

/** What a mounted share can become: a library root or the download folder. */
export type StoragePurpose = MediaType | "download";

/** The share behind a mount, as the kernel reported its source. */
export interface ShareSource {
  protocol: "smb" | "nfs";
  host: string;
  name: string;
}

/**
 * `GET /api/setup/storage/suggestions`: a mounted share that looks like a
 * library root. `reason` is part of the answer, so a row can say why it exists.
 */
export interface StorageRootSuggestion {
  purpose: StoragePurpose;
  path: string;
  source: string;
  share: ShareSource;
  mountTarget: string;
  writable: boolean;
  readOnly: boolean;
  matchedBy: "share-name" | "path-name";
  reason: string;
}

export interface SetupStorageResponse {
  suggestions: StorageRootSuggestion[];
}

/** The protocol a storage device serves. */
export type StorageProtocol = "smb" | "nfs" | "webdav";

/** How a share's listing was obtained; `unknown` is a share a person recorded. */
export type StorageShareAccess = "anonymous" | "restricted" | "unknown";

/** One share a device listed, as the storage routes report it. */
export interface StorageShareView {
  protocol: StorageProtocol;
  /** The share's name as the device spells it — for NFS, the export path. */
  name: string;
  path?: string;
  comment?: string;
  access: StorageShareAccess;
  readOnly?: boolean;
}

/** Where Docker runs. The wizard asks it because the server cannot see it. */
export type StorageMountEnvironment =
  | "linux"
  | "proxmox-vm"
  | "proxmox-lxc"
  | "nas-host"
  | "docker-desktop"
  | "windows";

/** How the share reaches the container. */
export type StorageMountStyle = "compose-volume" | "host-mount" | "docker-run" | "lxc-bind";

/** The credential kind, never the credential itself where a file is written. */
export type StorageMountAuth = "guest" | "account" | "nfs";

/** The last setup a device was planned for, remembered with the saved row. */
export interface StorageMountView {
  environment: StorageMountEnvironment;
  style: StorageMountStyle;
  hostPath?: string;
  containerPath: string;
  auth: StorageMountAuth;
  /** The share the plan was made for, so a diagnostic can name it. */
  share?: string;
  plannedAt: string;
}

/** One saved device, as the storage routes report it. */
export interface StorageDeviceView {
  id: string;
  name?: string;
  vendor?: string;
  product?: string;
  model?: string;
  serverGuid?: string;
  host: string;
  addresses: string[];
  protocols: StorageProtocol[];
  shares: StorageShareView[];
  evidence: { seen: string; strength: "confirm" | "hint" }[];
  mount?: StorageMountView;
  confidence: "confirmed" | "possible";
  /**
   * Whether the path this device was set up for is visible now. An older
   * server omits it, which reads as `unknown` — not as a failure.
   */
  mountState?: "mounted" | "missing" | "unknown";
  discoveredAt: string;
  lastSeenAt: string;
  archivedAt?: string;
}

/**
 * What a save carries: the snapshot and labels, never the store's timestamps.
 * An omitted optional label keeps the stored value; an empty string clears it.
 */
export interface StorageDeviceInput {
  id?: string;
  name?: string;
  vendor?: string;
  product?: string;
  model?: string;
  serverGuid?: string;
  host: string;
  addresses: string[];
  protocols: StorageProtocol[];
  shares: StorageShareView[];
  evidence: { seen: string; strength: "confirm" | "hint" }[];
  mount?: StorageMountView;
  confidence: "confirmed" | "possible";
}

/** One storage device the optional scan pass named, before it is saved. */
export interface StorageCandidate {
  host: string;
  /** The `.local` or NetBIOS name, when the host gave one. Never invented. */
  name?: string;
  /** The NAS's own identity, when a probe read it; optional on older servers. */
  serverGuid?: string;
  /** The hardware model, when a probe read it; optional on older servers. */
  model?: string;
  vendor: "truenas" | "synology" | "generic";
  /** The catalogue's label for the vendor, or `File server` when nothing named it. */
  label: string;
  product?: string;
  confidence: "confirmed" | "possible";
  protocols: StorageProtocol[];
  shares: StorageShareView[];
  evidence: { seen: string; strength: "confirm" | "hint" }[];
}

export interface StorageListResponse {
  devices: StorageDeviceView[];
}

export interface VisibleStorageMount {
  path: string;
  source: string;
  share: { protocol: "smb" | "nfs"; host: string; name: string };
  mode: "ro" | "rw" | "unknown";
  usedBy: (StoragePurpose | "library")[];
  suggestedPurpose?: StoragePurpose;
  matches: { deviceId: string; protocol: StorageProtocol; name: string }[];
}

export interface StorageMountsResponse {
  mounts: VisibleStorageMount[];
}

export interface MountPermissionView {
  status: "allowed" | "denied" | "read-only" | "unavailable" | "timed-out";
  code?: string;
}

export interface StorageMountCheckResponse {
  path: string;
  mode: VisibleStorageMount["mode"] | null;
  identity: { uid: number | null; gid: number | null };
  access: { read: MountPermissionView; write: MountPermissionView } | null;
  command: string;
  script: MountPlanFileView;
  deployEnv?: MountPlanFileView;
}

export interface StorageDeviceResponse {
  device: StorageDeviceView;
}

/** One file the plan wrote; `content` is the whole file, not a diff. */
export interface MountPlanFileView {
  name: string;
  mediaType: string;
  language: "yaml" | "sh" | "conf" | "text";
  content: string;
}

/** One reason the plan refused to be generated, in the words of the generator. */
export interface MountPlanRefusalView {
  field: string;
  reason: string;
  suggestion?: string;
}

/** The generated bundle: the files, the steps a person follows and the warnings. */
export interface StorageMountPlanResponse {
  plan: {
    environment: StorageMountEnvironment;
    style: StorageMountStyle;
    files: MountPlanFileView[];
    steps: string[];
    warnings: string[];
    refusals: MountPlanRefusalView[];
  };
}

/** One media type's switch, domains and counts, as `GET /api/media` reports it. */
export interface MediaQualityGate {
  profile: string;
  ceiling: string;
  cutoff: string;
  upgradeAllowed: boolean;
}

export interface MediaRow {
  mediaType: MediaType;
  enabled: boolean;
  /** Whether acquisition is on; absent from an older server. */
  acquire?: boolean;
  /** The quality gate a wanted item is judged against; absent from an older server. */
  quality?: MediaQualityGate;
  /** Wanted-domain ids registered for this type. */
  domains: string[];
  /** Library rows of this type; reported even when the type is disabled. */
  library: number;
  /** Wanted rows of this type; reported even when the type is disabled. */
  wanted: number;
  /** Declared settings leaves carrying this type's scope. */
  settings: number;
}

export interface MediaResponse {
  media: MediaRow[];
  enabled: MediaType[];
  count: number;
}

export interface Rating {
  raterId: string;
  raterVersion: number;
  rank: number;
  label: string;
  components: Record<string, number>;
}

export interface Validation {
  outcome: Outcome;
  gate: string | null;
  reasons: PolicyReason[];
}

export interface PolicyReason {
  code: string;
  severity: Severity;
  message: string;
  source: string;
}

export interface Evaluation {
  rating: Rating;
  validation: Validation;
  decision?: Decision;
}

/**
 * Provider registry views. Mirrors `packages/core/src/registry/types.ts` as the
 * server serialises it — one shape for `/sites` and `/clients`, because both
 * render the same manager.
 */
export type ProviderKind = "site" | "download-client";

export type ProviderFieldKind = "url" | "text" | "integer" | "enum" | "text-list";

export interface ProviderFieldSpec {
  field: string;
  /** Human label for a generated form; `field` when absent. */
  label?: string;
  kind: ProviderFieldKind;
  required: boolean;
  values?: readonly string[];
  min?: number;
  max?: number;
  help: string;
}

export interface ProviderSecretSpec {
  field: string;
  /** Human label for a generated form; `field` when absent. */
  label?: string;
  required: boolean;
  requiredWith?: string;
  help: string;
}

/**
 * Media-server implementations. Mirrors
 * `packages/core/src/integrations/types.ts` as the server serialises it.
 * Capability is data, so a page never asks `kind === "jellyfin"`.
 */
export type IntegrationSecretLabel = "api-key" | "plex-token" | "password";

export interface MediaServerCapabilities {
  search: boolean;
  item: boolean;
  recentlyAdded: boolean;
  refresh: boolean;
  libraries: boolean;
  users: boolean;
  favourites: boolean;
  playlists: boolean;
}

export interface MediaServerImplementation {
  id: string;
  label: string;
  available: boolean;
  unavailableReason: string | null;
  secretLabel: IntegrationSecretLabel;
  settings: readonly ProviderFieldSpec[];
  secrets: readonly ProviderSecretSpec[];
  defaults: Readonly<Record<string, string>>;
  capabilities: MediaServerCapabilities;
}

export interface MediaServerImplementationsResponse {
  implementations: MediaServerImplementation[];
}

export interface IntegrationInstanceView {
  id: string;
  providerId?: string;
  kind: string;
  name: string;
  baseUrl: string;
  username?: string;
  category?: string;
  playlistUserId?: string;
  enabled: boolean;
  createdAt: string;
  createdBy: string;
  hasApiKey: boolean;
  source: "stored" | "env";
  secretLabel: IntegrationSecretLabel;
  available: boolean;
  unavailableReason: string | null;
}

export interface IntegrationsResponse {
  instances: IntegrationInstanceView[];
  envFallback: boolean;
}

export interface ProviderImplementation {
  id: string;
  kind: ProviderKind;
  label: string;
  available: boolean;
  unavailableReason: string | null;
  settings: readonly ProviderFieldSpec[];
  secrets: readonly ProviderSecretSpec[];
  /** Values applied when the settings omit a field. */
  defaults?: Readonly<Record<string, unknown>>;
}

export interface ProviderView {
  id: string;
  kind: ProviderKind;
  implementation: string;
  name: string;
  enabled: boolean;
  archived: boolean;
  /** Non-secret settings. A secret never appears here. */
  settings: Record<string, unknown>;
  available: boolean;
  unavailableReason: string | null;
  /** Masked only (`••••f9bc`); the real value is never sent to a client. */
  secrets: Record<string, string>;
  hasSecrets: boolean;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

export interface ProviderImplementationsResponse {
  implementations: ProviderImplementation[];
}

export interface ProvidersResponse {
  providers: ProviderView[];
  count: number;
}

export interface ProviderTestResult {
  ok: boolean;
  message?: string;
  code?: string;
  detail?: unknown;
}

/**
 * API tokens. Mirrors `packages/core/src/auth/types.ts` as the server
 * serialises it: the listable shape never carries the hash, and only the
 * create response carries `secret`.
 */
/**
 * The scope vocabulary. `read` and `write` are blanket grants that predate the
 * fine ones; a fine grant admits its own area and nothing else.
 */
export type TokenScope = "read" | "write" | "logs" | "settings" | "plugins" | "tokens";

export interface ApiTokenView {
  id: string;
  name: string;
  prefix: string;
  scopes: TokenScope[];
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

export interface TokenScopeDefinition {
  name: TokenScope;
  kind: "blanket" | "fine";
  group: string;
  summary: string;
}

/** `GET /api/auth/status`: the switch and the caller, without needing a key to ask. */
export interface AuthStatusResponse {
  enabled: boolean;
  authenticated: boolean;
  actor: string;
  scope: TokenScope | null;
  scopes: TokenScope[];
  /** Counts only, and only to a caller who may enumerate; null otherwise. */
  tokens: { active: number; expired: number; revoked: number } | null;
}

export interface TokensResponse {
  tokens: ApiTokenView[];
  /** `own` means the rows were filtered to the caller; `all` needs the `tokens` grant. */
  scope: "own" | "all";
}

export interface TokenScopesResponse {
  scopes: TokenScope[];
  definitions: TokenScopeDefinition[];
}

/** The one response that carries plaintext, once. Nothing reads it back. */
export interface IssuedTokenResponse {
  token: ApiTokenView;
  secret: string;
  shownOnce: boolean;
  notice: string;
}

/** One library row, as `GET /api/library` returns it. */
export interface LibraryRow {
  id: number;
  recordedAt: string;
  decidedAt: string | null;
  decisionId: number | null;
  origin: "import" | "adopted" | "organised";
  mediaType: MediaType;
  subjectKind: string;
  subjectId: string;
  subjectName: string;
  path: string;
  sizeBytes: number;
  placedHow: "link" | "copy" | "move" | "adopted";
  quality: DecisionQuality | null;
  components: Record<string, number> | null;
  revision: { version: number; proper: boolean } | null;
  updatedAt: string | null;
}

export interface LibraryPageInfo {
  /** The effective limit and offset, not the requested ones. */
  limit: number;
  offset: number;
  returned: number;
}

export interface LibraryListResponse {
  entries: LibraryRow[];
  page: LibraryPageInfo;
}

export interface LibraryStats {
  total: number;
  byMediaType: Record<MediaType, number>;
  byQuality: { label: string; count: number }[];
}

export interface LibraryStatsResponse {
  stats: LibraryStats;
}

export interface LibraryEntryResponse {
  entry: LibraryRow;
}

/** A catalog title's artwork. Local paths are served through the API, never direct. */
export interface ArtworkRef {
  kind: "local" | "embedded" | "provider" | "none";
  path?: string;
  provider?: string;
  id?: string;
  size?: string;
  mime?: string;
  width?: number;
  height?: number;
  source?: "local-nfo" | "embedded" | "tmdb" | "cover-art-archive" | "manual";
}

export type CatalogStatus = "owned" | "partial" | "wanted" | "missing" | "never";
export type CatalogTracking = "never" | "owned" | "future" | "all";
export type CatalogMetadataState =
  | "local"
  | "online"
  | "partial"
  | "stale"
  | "missing"
  | "review";

/** One title in the catalog, derived from placements, wanted items and policy. */
export interface CatalogTitleRow {
  catalogKey: string;
  mediaType: MediaType;
  subjectKind: string;
  subjectId: string;
  name: string;
  sortName: string | null;
  year: number | null;
  overview: string | null;
  status: CatalogStatus;
  tracking: CatalogTracking;
  favourite: boolean;
  priority: number;
  fileCount: number;
  totalBytes: number;
  qualityLabels: string[];
  wantedCount: number;
  poster: ArtworkRef | null;
  backdrop: ArtworkRef | null;
  metadataState: CatalogMetadataState;
  lastAddedAt: string | null;
}

export interface LibraryCatalogResponse {
  titles: CatalogTitleRow[];
  page: LibraryPageInfo;
  counts: {
    titles: number;
    owned: number;
    partial: number;
    wanted: number;
    missing: number;
    never: number;
  };
}

export interface LibraryCatalogDetailResponse {
  title: CatalogTitleRow;
  files: LibraryRow[];
  candidates: LibraryMetadataCandidateView[];
  musicEnrichment?: MusicEnrichmentSummaryView | null;
}

export type MetadataMatchState = "pending" | "accepted" | "rejected" | "never";

/**
 * One review-queue candidate. Named for the route that sends it: the CLI's
 * `MetadataCandidateView` is the *provider search* payload from
 * `/api/metadata/:provider/search`, which is a different shape. Two payloads
 * under one name is what made the wire-parity check compare them.
 */
export interface LibraryMetadataCandidateView {
  id: number;
  catalogKey: string;
  subjectName: string;
  mediaType: MediaType;
  provider: string;
  providerId: string;
  kind: string;
  name: string;
  originalTitle: string | null;
  overview: string | null;
  posterPath: string | null;
  year: number | null;
  score: number | null;
  source: "local" | "online" | "manual";
  state: MetadataMatchState;
  evidence: Record<string, unknown>;
  createdAt: string;
}

export interface LibraryReviewResponse {
  candidates: LibraryMetadataCandidateView[];
  page: LibraryPageInfo;
}

export interface LibraryReviewSearchResponse {
  candidate: LibraryMetadataCandidateView;
  dryRun: boolean;
  query: string;
  year: number | null;
  found: number;
  written: number;
  warnings: string[];
}

export interface MetadataRefreshActivityView {
  id: string;
  source: "request" | "job";
  startedAt: string;
  phase: "refresh" | "write";
  done: number;
  total: number;
  current: { catalogKey: string; mediaType: string; name: string } | null;
  outcome: { source: string | null; state: string | null } | null;
  counts: {
    local: number;
    online: number;
    review: number;
    missing: number;
    skipped: number;
    errors: number;
  };
  write: {
    scanned: number;
    written: number;
    skipped: number;
    refused: number;
    failed: number;
  } | null;
}

export interface LibraryMetadataSummaryResponse {
  counts: Record<CatalogMetadataState, number>;
  providers: { id: string; available: boolean; reason: string | null }[];
  missingArtwork: number;
  pendingCandidates: number;
  activeRefresh: MetadataRefreshActivityView | null;
}

export interface LibraryPolicyView {
  catalogKey: string;
  /** The identity the route sends, so a policy row can name its own title. */
  mediaType: string;
  subjectKind: string;
  subjectId: string;
  tracking: CatalogTracking;
  favourite: boolean;
  priority: number;
  origin: "manual" | "import-list" | "delete" | "migration";
  reason: string | null;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
}

export interface LibraryPolicyResponse {
  policy: LibraryPolicyView;
  before: LibraryPolicyView | null;
  dryRun?: boolean;
}

export type MetadataRefreshSource =
  | "local"
  | "online"
  | "review"
  | "missing"
  | "skipped"
  | "error";

export interface MetadataRefreshItem {
  catalogKey: string;
  mediaType: MediaType;
  name: string;
  source: MetadataRefreshSource;
  state: CatalogMetadataState;
  warnings: string[];
}

export interface MetadataRefreshWriteSummary {
  enabled: boolean;
  scanned: number;
  written: number;
  skipped: number;
  refused: number;
  failed: number;
  pages: number;
  complete: boolean;
  nextOffset: number | null;
}

export interface MetadataRefreshReport {
  dryRun: boolean;
  scanned: number;
  written: number;
  local: number;
  online: number;
  review: number;
  missing: number;
  skipped: number;
  errors: number;
  items: MetadataRefreshItem[];
  /** False when the sweep stopped early (the caller left). */
  complete: boolean;
  /** Where a follow-up run continues from; null when there is nothing left. */
  nextOffset: number | null;
  /** NFO/artwork writer outcome for the same run when the switch is on. */
  write?: MetadataRefreshWriteSummary | null;
}

export type LibraryBackfillAction = "would-create" | "created" | "exists" | "skipped";

export interface LibraryBackfillItem {
  catalogKey: string;
  mediaType: MediaType;
  subjectKind: string;
  subjectId: string;
  subjectName: string;
  action: LibraryBackfillAction;
  reason: string | null;
  wantedId: string | null;
}

export interface LibraryBackfillReport {
  runId: string | null;
  dryRun: boolean;
  scanned: number;
  matched: number;
  wouldCreate: number;
  created: number;
  skipped: number;
  complete: boolean;
  nextOffset: number | null;
  items: LibraryBackfillItem[];
}

export interface DecisionResponse {
  decision: Decision;
}

export type DownloadState =
  | "sent"
  | "queued"
  | "downloading"
  | "stalled"
  | "paused"
  | "finished"
  | "failed"
  | "vanished"
  | "cleaned";

export type SendIntentState = "pending" | "resolved" | "abandoned";

/** A grab as `/api/downloads/queue` returns it. */
export interface GrabView {
  id: string;
  releaseId: string;
  /** Release title when recorded or supplied by the caller; null on older rows. */
  title?: string | null;
  state: DownloadState;
  attempts: number;
  clientId: string | null;
  clientItemId: string | null;
  createdAt: string;
  lastSeenAt: string;
  ageMs: number;
  unseenForMs: number;
  endReason: string | null;
  /** Human sentence for endReason, from the server's shared description. */
  endReasonLabel?: string | null;
  /** What to check next for endReason, when there is a clear step. */
  endReasonHint?: string | null;
  decisionId: number | null;
}

/** One send attempt, oldest first; `current` marks the grab's last intent. */
export interface DownloadAttempt {
  intentId: string;
  clientId: string;
  state: SendIntentState;
  expectedId: string | null;
  createdAt: string;
  resolvedAt: string | null;
  waitedMs: number | null;
  current: boolean;
}

export interface HistoryGrabView extends GrabView {
  outcome: string;
  chain: DownloadAttempt[];
}

export interface DownloadsCounts {
  total: number;
  byState: Record<string, number>;
}

export interface DownloadsQueueResponse {
  grabs: GrabView[];
  counts: DownloadsCounts;
  generatedAt: string;
}

export interface DownloadsHistoryResponse {
  grabs: HistoryGrabView[];
  counts: DownloadsCounts;
  returned: number;
  generatedAt: string;
  note: string;
}

export interface DownloadDetailResponse {
  grab: GrabView;
  chain: DownloadAttempt[];
  attemptsRecorded: number;
  generatedAt: string;
}

/** One site row, as `GET /api/sites` returns it. */
export interface SiteRow {
  id: string;
  name: string;
  implementation: string;
  implementationLabel: string | null;
  enabled: boolean;
  archived: boolean;
  available: boolean;
  unavailableReason: string | null;
  protocol: string | null;
  privacy: string | null;
  catalogueId: string | null;
  requiresDefinition: boolean;
  suggestedDomains: string[];
  settings: Record<string, unknown>;
  hasSecrets: boolean;
  updatedAt: string;
  /** Present only for `?capabilities=true`; the list does not probe by default. */
  capabilitiesStatus?: IndexerCapabilitiesReport;
}

/** The capability snapshot the process holds, a stateless adapter's declaration, or `none`. */
export interface IndexerCapabilitiesReport {
  status: "fresh" | "stale" | "declared" | "none";
  capabilities: IndexerCapabilitiesView | null;
  /** Epoch ms of the last successful fetch; null for `declared` and `none`. */
  fetchedAt: number | null;
  lastError: string | null;
}

/** One canonical indexer category, derived from the core tree. */
export interface CategoryOptionView {
  id: number;
  name: string;
  label: string;
  parent: number | null;
  mediaType: MediaType | null;
}

export interface SitesResponse {
  sites: SiteRow[];
  count: number;
  /** The canonical category catalogue the Settings picker reads. */
  categories: CategoryOptionView[];
  /** The existing per-row probe; the list never fans out to a tracker. */
  probe: { method: string; path: string; note: string };
  search: { method: string; path: string };
}

/** The capabilities a caps document declares, projected onto our vocabulary. */
export interface IndexerCapabilitiesView {
  modes: Record<string, boolean>;
  parameters: string[];
  limits: { max: number; default: number };
  categories: number[];
  /** Whether the tracker can page: `offset` means a later page is reachable. */
  pagination?: "offset" | "none";
}

/** `POST /api/providers/:id/test`, narrowed to the indexer answer. */
export interface IndexerProbeResponse {
  result: {
    ok: boolean;
    providerId: string;
    kind: string | null;
    code?: string;
    message?: string;
    protocol?: string;
    privacy?: string;
    capabilities?: IndexerCapabilitiesView;
    elapsedMs?: number;
    retryAfterMs?: number | null;
  };
}

/** One indexer's receipt in `GET /api/search`; never a URL. */
export interface SearchOutcomeView {
  indexerId: string;
  indexerName: string;
  /** The 1-based search tier that dispatched this site. */
  tier: number;
  status: "ok" | "refused" | "timeout" | "failed";
  /** What the adapter answered with, before the merge cap. */
  releaseCount: number;
  /** How much of `releaseCount` the merge cap cut; null when nothing was cut. */
  droppedCount: number | null;
  durationMs: number;
  errorKind: string | null;
  error: string | null;
}

export interface SearchReleaseView {
  id: string;
  title: string;
  sizeBytes: number | null;
  publishedAt: string | null;
  categories: number[];
  indexerCategories: readonly string[];
  guid: string;
  protocol: string;
  seeders: number | null;
  peers: number | null;
  infoHash: string | null;
}

export type SearchTierStatus = "answered" | "empty" | "not-reached" | "deadline";

export type SearchSkipReason = "not-in-tiers" | "later-tier-not-reached" | "deadline-exceeded";

/** One tier's receipt in a routed search. */
export interface SearchTierResult {
  tier: number;
  status: SearchTierStatus;
  indexerIds: string[];
  candidateCount: number;
  answeredByTier: number | null;
}

/** One enabled site a media type's tier setting left out of a search. */
export interface SearchSkippedSite {
  indexerId: string;
  indexerName: string;
  reason: SearchSkipReason;
  setting: string | null;
  tier: number | null;
}

/** The tiering decision a typed search response carries. */
export interface SearchRoutingReport {
  mediaType: MediaType | null;
  setting: string | null;
  configured: boolean;
  tiers: SearchTierResult[];
  /** Configured ids that matched no enabled site. */
  unmatched: string[];
  skipped: SearchSkippedSite[];
}

export interface SearchResponse {
  candidates: {
    id: string;
    key: { tier: string; value: string };
    indexerCount: number;
    release: SearchReleaseView;
    origin: { indexerId: string };
    sources: {
      indexerId: string;
      indexerName: string;
      guid: string;
      seeders: number | null;
      sizeBytes: number | null;
      publishedAt: string | null;
    }[];
  }[];
  outcomes: SearchOutcomeView[];
  deadlineExceeded: boolean;
  counts: {
    indexers: number;
    answered: number;
    refused: number;
    failed: number;
    timedOut: number;
    candidates: number;
  };
  routing: SearchRoutingReport;
  unavailable?: { providerId: string; reason: string }[];
  note?: string;
}

/**
 * The Taste surface, as the routes shape it (`packages/server/src/taste.ts`).
 *
 * `genres` is the *derived* view — map entries first, then extras, minus
 * exclusions — not the stored map. A save still sends the map whole, which is
 * why the page keeps its own draft rather than round-tripping this array.
 */
export type TasteGenreOrigin = "default" | "extra";

export interface TasteGenreView {
  genre: string;
  weight: number;
  origin: TasteGenreOrigin;
}

/** One section of the server's genre catalogue; the id is a stable slug. */
export interface GenreCatalogueGroup {
  id: string;
  label: string;
  genres: string[];
}

/** One saved artist: the id plus the display facts stored with it. */
export interface TasteArtistEntry {
  role: "seed" | "blocked";
  mbid: string;
  /** Null only until a lookup has named the id. */
  name: string | null;
  disambiguation: string | null;
}

export interface TasteResponse {
  genres: TasteGenreView[];
  seedArtists: TasteArtistEntry[];
  blockedArtists: TasteArtistEntry[];
  extraGenres: string[];
  excludeGenres: string[];
  genreTopN: number;
  lookbackDays: number;
  catalogue: GenreCatalogueGroup[];
}

/**
 * One artist the lookup returned. `name` is null when an id could not be
 * resolved: a missing artist and a provider outage look different through
 * `missing` and `error`, and neither is a reason to invent a name.
 *
 * The identity fields exist to tell same-named hits apart. They are display
 * only; nothing in the page compares or filters on them.
 */
export interface TasteArtistView {
  mbid: string;
  name: string | null;
  sortName?: string | null;
  disambiguation?: string | null;
  type?: string | null;
  score?: number | null;
  missing?: boolean;
  error?: string;
  provider?: string;
  matchedAlias?: string | null;
  country?: string | null;
  area?: string | null;
  beginArea?: string | null;
  lifeSpan?: { begin: string | null; end: string | null; ended: boolean } | null;
  gender?: string | null;
  tags?: string[];
  genres?: string[];
  imageUrl?: string | null;
  profileUrl?: string | null;
}

export interface MusicRecommendation {
  subjectId: string;
  catalogKey: string;
  title: string;
  score: number | null;
  explanation?: string | null;
  coverId: string | null;
}

export interface MusicRecommendationFeed {
  runId: string | null;
  generatedAt: string | null;
  tasteChanged?: boolean | null;
  cards: MusicRecommendation[];
}

/** A missing metadata provider is a 200 with a reason, not a failed page. */
export interface TasteArtistsResponse {
  provider: string;
  artists: TasteArtistView[];
  unavailable?: string;
}

/** Best-effort portraits for the names one search returned. */
export interface TasteArtistImagesResponse {
  provider: string;
  images: { name: string; url: string }[];
}

export interface TasteArtistWriteResponse {
  added?: boolean;
  updated?: boolean;
  removed?: boolean;
  artist?: TasteArtistEntry;
  seed_artists: TasteArtistEntry[];
  blocked_artists: TasteArtistEntry[];
}

/** One media-server account whose favourites a sync may read. */
export interface MediaServerUser {
  id: string;
  name: string;
  isAdministrator?: boolean;
}

export interface IntegrationUsersResponse {
  users: MediaServerUser[];
}

export type TasteCandidateStatus = "pending" | "accepted" | "rejected" | "ignored";

export type TasteCandidateRelation =
  | "new"
  | "accepted"
  | "in-taste"
  | "blocked"
  | "rejected"
  | "ignored";

export interface TasteCandidateEvidence {
  userId: string;
  itemId: string;
  itemType: string;
  itemName: string;
  albumName: string | null;
  observedAt: string;
}

/** One subject the favourites point at, with the items that produced it. */
export interface TasteCandidate {
  id: number;
  source: string;
  instanceId: string;
  mediaType: "music" | "movie" | "tv";
  subjectKind: "artist" | "movie" | "series";
  provider: string;
  subjectId: string;
  catalogKey?: string | null;
  posterUrl?: string | null;
  /** The MusicBrainz artist id for a music candidate; null otherwise. */
  mbid: string | null;
  name: string | null;
  disambiguation: string | null;
  status: TasteCandidateStatus;
  relation: TasteCandidateRelation;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  evidence: TasteCandidateEvidence[];
}

export interface TasteInboxResponse {
  candidates: TasteCandidate[];
  counts: Record<string, number>;
  relations: Record<string, number>;
  mediaCounts: Record<string, number>;
  page?: { limit: number; offset: number; total: number; returned: number };
}

export interface TasteCandidateDecisionResponse {
  candidate: TasteCandidate;
  changed: boolean;
  counts: Record<string, number>;
}

export interface UnresolvedFavourite {
  itemId: string;
  itemType: string;
  itemName: string;
  mediaType: "music" | "movie" | "tv";
  artistName: string | null;
  reason: "missing-mbid" | "missing-provider-id" | "various-artists";
}

export interface FavouriteSyncResult {
  source: string;
  instanceId: string;
  userId: string;
  dryRun: boolean;
  considered: number;
  resolved: number;
  unresolved: UnresolvedFavourite[];
  candidates: number;
  pending: number;
  accepted: number;
  rejected: number;
  ignored: number;
  alreadySeed: number;
  alreadyBlocked: number;
  evidence: number;
}

export interface FavouriteSyncResponse {
  sync: FavouriteSyncResult;
}

/**
 * The metadata-provider surface, as `packages/server/src/metadata.ts` shapes it.
 *
 * `providers` holds the ids that are ready to answer. A provider the
 * configuration can name but not build is not dropped: it arrives in
 * `unavailable` with the variable to set, because an absent row reads as "this
 * build has no MusicBrainz support" when the truth is "nobody set a contact
 * address".
 */
export interface MetadataProvidersResponse {
  providers: string[];
  unavailable?: { providerId: string; reason: string }[];
}

/**
 * The kinds `/api/metadata/:provider/search` answers for. The music kinds are
 * MusicBrainz's and the screen kinds are TMDB's; the server refuses a kind the
 * routed provider does not hold, so this union is the wire vocabulary, not a
 * promise that every provider accepts every member.
 */
export type MetadataSubjectKind =
  | "artist"
  | "release-group"
  | "release"
  | "recording"
  | "work"
  | "movie"
  | "series";

export type MetadataDatePrecision = "year" | "month" | "day" | "unknown";

/** A date and how precisely it is known; "1973" is not 1973-01-01. */
export interface MetadataProviderDate {
  value: string;
  precision: MetadataDatePrecision;
}

/** One ranked hit; `score: null` means the provider did not score it, not zero. */
export interface MetadataCandidate {
  provider: string;
  providerId: string;
  kind: MetadataSubjectKind;
  name: string;
  sortName: string | null;
  disambiguation: string | null;
  /** The provider's own scale, 0..100, or null when it did not score the hit. */
  score: number | null;
  /** `score` normalised to 0..1 so providers are comparable without knowing their scale. */
  confidence: number | null;
  artist: string | null;
  date: MetadataProviderDate | null;
  primaryType: string | null;
  secondaryTypes: string[];
  /** The alias the hit matched through, when it did not match on its own name. */
  matchedAlias: string | null;
}

/** The body of `GET /api/metadata/:provider/search`; `title` and `artist` echo the query. */
export interface MetadataSearchResponse {
  provider: string;
  kind: MetadataSubjectKind;
  title?: string;
  artist?: string;
  candidates: MetadataCandidate[];
}

/** How far the notification dispatcher has delivered. */
export interface NotificationCursorView {
  lastEventId: number;
  updatedAt: string | null;
  ageMs: number | null;
  delivered: number;
  failed: number;
}

export interface NotificationFailureView {
  eventId: number;
  at: string;
  reason: string;
}

export interface NotificationsStatus {
  configured: boolean;
  /** The host only: the path and query may carry a token. */
  webhook: { configured: boolean; host: string | null };
  events: string[];
  cursor: NotificationCursorView;
  lastFailure: NotificationFailureView | null;
  pending: number;
}

export interface NotificationsStatusResponse {
  notifications: NotificationsStatus;
}

/** A refused webhook is `ok: false` with HTTP 200: the test itself succeeded. */
export interface NotificationTestResponse {
  ok: boolean;
  at: string;
  status?: number;
  reason?: string;
}

/** Why the definition validator refused a document; `field` is dotted. */
export interface DefinitionRefusalView {
  field: string;
  code: string;
  message: string;
}

/** One definition as `GET /api/definitions` publishes it: a row, not the document. */
export interface DefinitionSummary {
  id: string;
  name: string;
  protocol: string;
  privacy: string;
  modes: string[];
  /** Canonical category ids the definition answers. */
  categories: number[];
  file: string;
}

/** A stored file that no longer validates; the listing reports it, never drops it. */
export interface BrokenDefinition {
  file: string;
  errors: DefinitionRefusalView[];
}

export interface DefinitionsResponse {
  definitions: DefinitionSummary[];
  count: number;
  broken: BrokenDefinition[];
}

/**
 * `POST /api/definitions/:id/test`. `ok: false` is still HTTP 200: the probe
 * answered and the definition did not, and `kind`/`reason` say why.
 */
export interface DefinitionProbeResponse {
  id: string;
  ok: boolean;
  kind?: string;
  reason?: string;
}

/** `DELETE /api/definitions/:id`. */
export interface DefinitionRemoveResponse {
  removed: string;
}

/** The wire shapes of `POST /api/setup/import/arr`; mirrored in `cli/wire/arr-import.ts`. */
export type ArrImportKind = "sonarr" | "radarr" | "lidarr" | "prowlarr";

export type ArrImportIncludeKey = "roots" | "mediaTypes" | "clients" | "indexers";

export interface ArrImportRootPlanItem {
  key: string;
  mediaType: MediaType;
  from: string;
  to: string;
  exists: boolean;
  match: "exact" | "basename" | "none";
  current: string;
  action: "set" | "keep" | "conflict" | "skip";
}

export interface ArrImportMediaTypePlanItem {
  key: string;
  mediaType: MediaType;
  value: boolean;
  current: boolean;
  action: "set" | "keep";
}

export interface ArrImportClientPlanItem {
  key: string;
  providerId: string;
  name: string;
  implementation: string | null;
  from: string;
  settings: Record<string, unknown>;
  needs: string[];
  action: "create" | "create-disabled" | "already" | "skip";
  reason: string | null;
}

export interface ArrImportIndexerPlanItem {
  key: string;
  providerId: string;
  name: string;
  implementation: string | null;
  /** The shipped definition this row names, or null for a proxy/generic row. */
  definitionId: string | null;
  from: string;
  protocol: "torrent" | "usenet" | "unknown";
  privacy: "public" | "private" | "semi-private" | null;
  baseUrl: string;
  /** Empty settings mark a built-in adapter with no URL or document. */
  settings?: Record<string, unknown>;
  needs: string[];
  viaProwlarr: boolean;
  action: "create" | "create-disabled" | "already" | "skip";
  reason: string | null;
}

export interface ArrImportPathMappingPlanItem {
  clientKey: string;
  host: string;
  remotePath: string;
  localPath: string;
  localExists: boolean;
}

export interface ArrImportNeed {
  what: string;
  itemKey: string | null;
  field: string | null;
  kind: "secret" | "root";
}

export interface ArrImportSkipped {
  what: string;
  from: string;
  why: string;
}

export interface ArrImportWarning {
  code: string;
  message: string;
}

export interface ArrImportPlan {
  roots: ArrImportRootPlanItem[];
  mediaTypes: ArrImportMediaTypePlanItem[];
  clients: ArrImportClientPlanItem[];
  indexers: ArrImportIndexerPlanItem[];
  pathMappings: ArrImportPathMappingPlanItem[];
  needs: ArrImportNeed[];
  skipped: ArrImportSkipped[];
  warnings: ArrImportWarning[];
}

export interface ArrImportAppView {
  kind: ArrImportKind;
  appName: string;
  version: string;
  instanceName: string;
  address: string;
  apiRoot: string;
  keySource: "pasted" | "initialize";
}

export interface ArrImportApplyCounts {
  set: number;
  kept: number;
  created: number;
  already: number;
  skipped: number;
  failed: number;
}

export interface ArrImportApplyItem {
  key: string;
  name: string;
  result: "set" | "kept" | "created" | "already" | "skipped" | "failed";
  providerId: string | null;
  detail: string;
}

export interface ArrImportApplyOutcome {
  counts: ArrImportApplyCounts;
  items: ArrImportApplyItem[];
}

export interface ArrImportAnswer {
  dryRun: boolean;
  app: ArrImportAppView;
  plan: ArrImportPlan;
  result: ArrImportApplyOutcome | null;
}

/** Whether a media server also queries MusicBrainz, which shares our rate limit. */
export type MusicBrainzTenantVerdict = "uses" | "does-not-use" | "unknown";

export interface MusicBrainzTenant {
  verdict: MusicBrainzTenantVerdict;
  /** Plugin names that look like a MusicBrainz provider, when the server lists them. */
  plugins: string[];
  /** Libraries whose metadata fetchers name MusicBrainz. */
  libraries: string[];
  /** Why the verdict is `unknown`, in words a person can act on. */
  reason?: string;
}

export interface MusicBrainzTenantResponse {
  tenant: MusicBrainzTenant;
}

/** Scanning an existing library. Mirrors `packages/cli/src/wire/library.ts`. */

export type ScanState = "running" | "done" | "failed" | "cancelled";
export type ScanConfidence = "confirmed" | "possible" | "unmatched";
export type ScanAction = "adopt" | "none";

export interface LibraryScanRootView {
  path: string;
  mediaType: string;
  realPath: string | null;
  error: string | null;
}

export interface LibraryScanCountsView {
  total: number;
  byConfidence: Record<string, number>;
  byAction: Record<string, number>;
  byMediaType: Record<string, number>;
}

export interface LibraryScanView {
  id: string;
  state: ScanState;
  startedAt: string;
  finishedAt: string | null;
  roots: LibraryScanRootView[];
  mediaTypes: string[];
  fingerprint: boolean;
  warnings: string[];
  counts: LibraryScanCountsView;
  reason: string | null;
}

export interface ScanFileIdentityView {
  dev: number;
  ino: number;
  mtimeMs: number;
  sizeBytes: number;
}

export interface ScanSubjectView {
  kind: string;
  id: string;
  name: string;
}

export interface ScanAudioFactsView {
  lossless: boolean;
  bitrateKbps: number | null;
  bitDepth: number | null;
  sampleRate: number | null;
  durationMs: number | null;
  trackNumber: number | null;
  discNumber: number | null;
  discCount: number | null;
  trackCount: number | null;
}

export interface ScanTemplateValuesView {
  albumartist?: string;
  release?: string;
  disc?: number;
  track?: number;
  title?: string;
  year?: number;
  quality?: string;
  ext?: string;
  compilation?: boolean;
  multiDisc?: boolean;
}

export interface ScanFactsView {
  tags: Record<string, string>;
  audio: ScanAudioFactsView | null;
  quality: DecisionQuality | null;
  components: Record<string, number> | null;
  revision: { version: number; proper: boolean } | null;
  template: ScanTemplateValuesView;
}

export interface LibraryScanItemView {
  id: number;
  scanId: string;
  path: string;
  mediaType: string;
  sizeBytes: number;
  identity: ScanFileIdentityView;
  rung: number | null;
  confidence: ScanConfidence;
  subject: ScanSubjectView | null;
  action: ScanAction;
  reason: string;
  facts: ScanFactsView;
}

export interface LibraryScanListResponse {
  scans: LibraryScanView[];
  page: { limit: number; offset: number; returned: number; total: number };
}

export interface LibraryScanDetailResponse {
  scan: LibraryScanView;
  items: LibraryScanItemView[];
  page: { limit: number; offset: number; returned: number };
}

export interface LibraryScanStartResponse {
  scan: LibraryScanView;
}

/** The result of importing every matched row from an existing preview. */
export interface LibraryScanImportResponse {
  scanId: string;
  imported: number;
  alreadyOwned: number;
  refused: number;
  catalogKeys: number;
  refreshed: {
    scanned: number;
    written: number;
    local: number;
    online: number;
    review: number;
    missing: number;
    skipped: number;
    errors: number;
  };
}


/** The adoption result. Mirrors `packages/cli/src/wire/library.ts`. */

export type AdoptItemAction =
  | "adopted"
  | "would-adopt"
  | "already-adopted"
  | "already-owned"
  | "refused";

export type AdoptRefusal =
  | "scan-not-found"
  | "item-not-in-scan"
  | "not-adoptable"
  | "no-subject"
  | "changed-since-scan"
  | "outside-root";

export interface AdoptItemOutcomeView {
  itemId: number;
  path: string;
  mediaType: string;
  action: AdoptItemAction;
  entry: LibraryRow | null;
  proposed: {
    subjectKind: string;
    subjectId: string;
    subjectName: string;
    quality: DecisionQuality | null;
  } | null;
  code: AdoptRefusal | null;
  message: string | null;
}

export interface LibraryAdoptResponse {
  scanId: string;
  dryRun: boolean;
  items: AdoptItemOutcomeView[];
  counts: {
    adopted: number;
    wouldAdopt: number;
    alreadyOwned: number;
    refused: number;
  };
}

/** Organise and undo. Mirrors `packages/cli/src/wire/library.ts`. */

export type OrganiseStepKind = "hold" | "move" | "skip";
export type OrganiseStepOutcome = "planned" | "moved" | "held" | "skipped" | "failed";

export interface OrganiseStepView {
  itemId: number;
  kind: OrganiseStepKind;
  from: string;
  to: string;
  template: string;
  reason: string;
  outcome: OrganiseStepOutcome;
  mechanism: "link" | "copy" | null;
}

export interface OrganiseRefusalView {
  itemId: number | null;
  path: string;
  code: string;
  message: string;
}

export interface OrganiseBulkView {
  targets: number;
  targetLimit: number;
  largestShare: number;
  shareLimit: number;
  largestShareDirectory: string | null;
  overLimit: boolean;
  overShare: boolean;
  refused: boolean;
  overridden: boolean;
}

export interface OrganisePlanResponse {
  scanId: string;
  dryRun: boolean;
  steps: OrganiseStepView[];
  refusals: OrganiseRefusalView[];
  bulk: OrganiseBulkView | null;
  runId: string | null;
  counts: { moves: number; holds: number; skipped: number; refused: number };
  templates: string[];
}

export interface UndoStepView {
  moveId: number;
  from: string;
  to: string;
  reason: string;
  outcome: "planned" | "undone" | "failed";
}

export interface UndoPlanResponse {
  runId: string;
  dryRun: boolean;
  steps: UndoStepView[];
  refusals: OrganiseRefusalView[];
  counts: { undone: number; refused: number };
}

/** Tag repair. Mirrors `packages/cli/src/wire/library.ts`. */

export type TagRepairActionView = "write" | "skip" | "refuse";
export type TagRepairOutcomeView = "planned" | "written" | "skipped" | "refused" | "failed";

export interface TagChangeView {
  field: string;
  before: string | null;
  after: string;
}

export interface TagRepairItemView {
  itemId: number;
  path: string;
  format: string | null;
  action: TagRepairActionView;
  outcome: TagRepairOutcomeView;
  changes: TagChangeView[];
  backupPath: string | null;
  code: string | null;
  message: string | null;
}

export interface TagRepairResponse {
  runId: string;
  scanId: string;
  dryRun: boolean;
  writeTags: boolean;
  items: TagRepairItemView[];
  counts: {
    planned: number;
    written: number;
    skipped: number;
    refused: number;
    failed: number;
  };
}

/**
 * Encryption at rest. Mirrors `packages/server/src/security.ts` and the
 * keyring's own status. No field on any of these carries a key or a secret
 * value: a fingerprint identifies a key without being usable.
 */

export type EncryptionKeySource = "file" | "environment" | "memory";

/** One row the server could not read or has not sealed. */
export interface EncryptionRowView {
  scope: string;
  id: string;
  reason: string;
}

export interface EncryptionStatus {
  key: {
    source: EncryptionKeySource;
    fingerprint: string;
    keyFile: string | null;
    createdAt: string | null;
    archivedKeys: number;
    problem?: string | null;
  };
  coverage: {
    sealed: number;
    plaintext: number;
    unreadable: number;
    legacy: number;
  };
  trouble: EncryptionRowView[];
  /**
   * The server's own answer to "may this process rotate?". Absent on an older
   * payload, which is why the card also checks `key.source`.
   */
  rotation?: { allowed: boolean; reason: string | null };
}

export interface EncryptionVerify {
  fingerprint: string;
  coverage: {
    sealed: number;
    plaintext: number;
    unreadable: number;
    legacy: number;
  };
  plaintext: EncryptionRowView[];
  unreadable: EncryptionRowView[];
  checkedAt: string;
  rotation?: { allowed: boolean; reason: string | null };
}

export interface EncryptionRotate {
  dryRun: boolean;
  previousFingerprint: string;
  fingerprint: string;
  rewrapped: { provider: number; integration?: number; setting: number; intent?: number };
  retiredKeys: string[];
  unreadable: EncryptionRowView[];
}

export interface EncryptionAdopt {
  keyFile: string;
  fingerprint: string;
  variableStillWins: boolean;
}

/**
 * Recovery: tag-repair backups and upgrade holds. Mirrors
 * `packages/server/src/recovery.ts` and the core recovery service.
 */

export type RecoveryKind = "tag-repair" | "import-hold";

export interface RecoveryChange {
  field: string;
  before: string | null;
  after: string;
}

export interface RecoveryItem {
  id: string;
  kind: RecoveryKind;
  targetPath: string;
  backupPath: string;
  sizeBytes: number;
  createdAt: string;
  expiresAt: string | null;
  expired: boolean;
  restorable: boolean;
  reason: string | null;
  changes: RecoveryChange[];
}

export interface RecoveryAction {
  id: number;
  at: string;
  actor: string;
  action: "restore" | "prune";
  kind: RecoveryKind;
  itemId: string;
  fromPath: string | null;
  toPath: string | null;
  outcome: "restored" | "pruned" | "refused" | "failed";
  detail: string | null;
}

export interface RecoveryListResponse {
  items: RecoveryItem[];
  total: number;
  limit: number;
  offset: number;
  retentionDays: number;
  generatedAt: string;
  actions: RecoveryAction[];
}

export interface RecoveryRestoreResponse {
  id: string;
  kind: RecoveryKind;
  dryRun: boolean;
  fromPath: string;
  toPath: string;
  sizeBytes: number;
  replacesExisting: boolean;
  displacedTo: string | null;
  outcome: "planned" | "restored" | "refused";
  reason: string | null;
}

export interface RecoveryPruneEntry {
  id: string;
  kind: RecoveryKind;
  targetPath: string;
  backupPath: string;
  sizeBytes: number;
  createdAt: string;
  expiresAt: string | null;
  reason: "expired" | "retained" | "only-copy" | "disabled" | "refused";
  detail: string | null;
}

export interface RecoveryPruneResponse {
  dryRun: boolean;
  retentionDays: number;
  now: string;
  removed: RecoveryPruneEntry[];
  kept: RecoveryPruneEntry[];
  refused: RecoveryPruneEntry[];
  bytesFreed: number;
}

export type BackupLevelView = "overrides" | "configuration" | "full";

export interface BackupChangeSetView {
  added: string[];
  changed: string[];
  unchanged: string[];
  applied: string[];
}

export interface BackupImportReportView {
  dryRun: boolean;
  level: BackupLevelView;
  settings: BackupChangeSetView;
  providers: BackupChangeSetView;
  integrations: BackupChangeSetView;
  definitions: BackupChangeSetView;
  warnings: string[];
}

export interface BackupStateSummaryView {
  createdAt: string;
  schemaVersion: number;
  files: number;
  bytes: number;
  omitted: string[];
  environmentNotes: string[];
  notes: string[];
}

export interface BackupStateImportView {
  dryRun: boolean;
  level: "full";
  summary: BackupStateSummaryView;
  staged: boolean;
  restartRequired: boolean;
}

export interface EncryptedBackupDocumentView {
  format: string;
  version: number;
  exportedAt: string;
  kdf: {
    name: string;
    salt: string;
    N: number;
    r: number;
    p: number;
    keyLen: number;
  };
  cipher: {
    name: string;
    iv: string;
    tag: string;
  };
  ciphertext: string;
}

/** One episode from `GET /api/library/episodes`. */
export interface LibraryEpisodeView {
  subjectId: string;
  seriesKey: string;
  seriesName: string;
  seasonNumber: number | null;
  episodeNumber: number | null;
  absolute: number | null;
  absoluteRange: [number, number] | null;
  special: boolean;
  seasonPack: boolean;
  entryIds: number[];
  path: string;
  sizeBytes: number;
  qualityLabels: string[];
  recordedAt: string;
  monitored: boolean;
}

export interface LibraryEpisodesResponse {
  items: LibraryEpisodeView[];
  page: { limit: number; offset: number; returned: number; total: number };
}

/** NFO and artwork writing into the library. Mirrors `packages/core/src/library/metadata-write.ts`. */

export type MetadataWriteKindView =
  | "nfo"
  | "json"
  | "poster"
  | "backdrop"
  | "cover"
  | "logo"
  | "banner"
  | "landscape"
  | "clearart"
  | "discart"
  | "season-poster"
  | "actor";

export interface MetadataWriteItemView {
  catalogKey: string;
  mediaType: string;
  name: string;
  kind: MetadataWriteKindView;
  targetPath: string;
  action: "write" | "skip" | "refuse";
  outcome: "planned" | "written" | "skipped" | "refused" | "failed";
  code: string | null;
  message: string | null;
  bytes: number | null;
  backupPath: string | null;
  replacesExisting: boolean;
}

export interface MetadataWriteReportView {
  runId: string | null;
  dryRun: boolean;
  writeMetadata: boolean;
  includeArtwork: boolean;
  scanned: number;
  matched: number;
  planned: number;
  written: number;
  skipped: number;
  refused: number;
  failed: number;
  complete: boolean;
  nextOffset: number | null;
  items: MetadataWriteItemView[];
}

export interface MetadataWriteUndoStepView {
  writeId: number;
  catalogKey: string;
  kind: MetadataWriteKindView;
  targetPath: string;
  backupPath: string | null;
  outcome: "planned" | "undone" | "refused" | "failed";
  reason: string | null;
}

export interface MetadataWriteUndoResponse {
  runId: string;
  dryRun: boolean;
  steps: MetadataWriteUndoStepView[];
  counts: { undone: number; refused: number; failed: number };
}

/** Discover → New. Mirrors `packages/cli/src/wire/discover.ts`. */

export interface DiscoverGenreView {
  id: number;
  name: string;
}

export interface DiscoverTitleDetails {
  catalogKey: string;
  title: string;
  year: number | null;
  overview: string | null;
  genres: string[];
  runtimeMinutes: number | null;
  cast: { name: string; character: string | null }[];
  imdbId: string | null;
  ratings: { source: "TMDB" | "IMDb" | "Rotten Tomatoes" | "Metacritic"; value: number; scale: 10 | 100 }[];
  ratingsWarning: string | null;
}

export interface DiscoverCardView {
  id: string;
  mediaType: "movie" | "tv";
  subjectKind: "movie" | "series";
  provider: "tmdb";
  providerId: string;
  subjectId: string;
  catalogKey: string;
  title: string;
  originalTitle: string | null;
  year: number | null;
  date: string;
  overview: string | null;
  posterPath: string | null;
  backdropPath: string | null;
  genreIds: number[];
  genres: string[];
  popularity: number | null;
  voteAverage: number | null;
  voteCount: number | null;
  originalLanguage: string | null;
  state: "new" | "owned" | "wanted" | "dismissed";
  /** Present when state is "wanted": the latest search/grab state behind the badge. */
  wantedStatus?: DiscoverCardWantedStatus;
}

export interface DiscoverCardWantedStatus {
  phase: WantedStatusPhase;
  summary: string;
  lastSearchedAt: string | null;
}

export type WantedStatusPhase =
  | "not-searched"
  | "not-released"
  | "no-results"
  | "no-qualifying"
  | "search-error"
  | "grab-sent"
  | "queued"
  | "downloading"
  | "stalled"
  | "download-paused"
  | "download-failed"
  | "outside-match"
  | "import-pending"
  | "import-blocked"
  | "imported"
  | "paused";

export interface WantedStatusReason {
  gate: string;
  message: string;
  count: number;
}

export interface WantedAcquireStatus {
  phase: WantedStatusPhase;
  summary: string;
  detail: string | null;
  lastSearchedAt: string | null;
  considered: number;
  approved: number;
  rejected: number;
  deferred: number;
  reasons: WantedStatusReason[];
  decisionId: number | null;
  grabId: string | null;
  grabState: string | null;
  nextRetryAt: string | null;
}

export interface WantedAcquireCandidateGrabView {
  grabId: string;
  state: string;
  clientId: string | null;
  clientItemId?: string | null;
}

export interface WantedAcquireCandidatePreview {
  indexerId: string;
  indexerName: string | null;
  guid: string;
  infoHash: string | null;
  title: string;
  sizeBytes: number | null;
  seeders: number | null;
  quality: Record<string, unknown>;
  rating: DecisionQuality | null;
  outcome: "approved" | "rejected" | "deferred";
  gate: string | null;
  reason: string | null;
  grabbed: WantedAcquireCandidateGrabView | null;
  inClient: boolean;
}

export interface WantedAcquireItemReportView {
  wantedId: string;
  subjectId: string;
  subjectName: string;
  mediaType: string;
  outcome: "grabbed" | "preview" | "no_match" | "refused" | "error" | "skipped";
  reason: string | null;
  considered: number;
  approved: number;
  rejected: number;
  deferred: number;
  decisionId: number | null;
  grabId: string | null;
  release: string | null;
  selected: WantedAcquireCandidatePreview | null;
  candidates: WantedAcquireCandidatePreview[];
}

export interface WantedAcquireReportView {
  wired: boolean;
  reason?: string;
  runId: string;
  dryRun: boolean;
  items: WantedAcquireItemReportView[];
  totals: {
    processed: number;
    grabbed: number;
    previewed: number;
    noMatch: number;
    refused: number;
    errors: number;
    skipped: number;
  };
}

export interface WantedCandidateGrabResponse {
  dryRun: boolean;
  decisionId: number | null;
  overrideUsed: boolean;
  preview: {
    title: string;
    qualityLabel: string;
    approved: boolean;
    overrideRequired: boolean;
    gate: string | null;
    reason: string | null;
    grabbed: WantedAcquireCandidateGrabView | null;
    inClient: boolean;
  };
  grab: {
    id: string;
    state: string;
    clientId: string | null;
    clientItemId: string | null;
    endReason: string | null;
    endReasonLabel?: string | null;
    endReasonHint?: string | null;
    decisionId: number;
  } | null;
}

export interface DiscoverShelfView {
  id: string;
  label: string;
  description: string;
  cards: DiscoverCardView[];
  error: string | null;
  stale: boolean;
  page: number;
  totalPages: number;
  hasMore: boolean;
}

export interface DiscoverProviderView {
  available: boolean;
  reason: string | null;
}

/** One labelled choice in the region or language settings picker. */
export interface DiscoverLocaleOption {
  code: string;
  name: string;
}

/** `GET /api/discover/options`: the region and language vocabularies. */
export interface DiscoverOptionsResponse {
  regions: DiscoverLocaleOption[];
  languages: DiscoverLocaleOption[];
  source: "builtin" | "tmdb";
}

export interface DiscoverBrowseResponse {
  media: "movie" | "tv";
  shelves: DiscoverShelfView[];
  genres: DiscoverGenreView[];
  selectedGenre: number | null;
  region: string;
  language: string;
  tvWantDefault: "latest" | "all";
  generatedAt: string;
  provider: DiscoverProviderView;
}

export interface DiscoverSearchResponse {
  media: "movie" | "tv";
  query: string;
  selectedGenre: number | null;
  cards: DiscoverCardView[];
  page: number;
  totalPages: number;
  hasMore: boolean;
  generatedAt: string;
  provider: DiscoverProviderView;
}

export interface DiscoverShelfPageResponse {
  media: "movie" | "tv";
  shelfId: string;
  label: string;
  description: string;
  cards: DiscoverCardView[];
  error: string | null;
  stale: boolean;
  page: number;
  totalPages: number;
  hasMore: boolean;
  genres: DiscoverGenreView[];
  selectedGenre: number | null;
  region: string;
  language: string;
  generatedAt: string;
  provider: DiscoverProviderView;
}

export type DiscoverAvailabilityOutcome = "not-released" | "available" | "below-quality" | "none";

export interface DiscoverAvailabilityCandidateView {
  indexerId: string;
  indexerName: string | null;
  guid: string;
  infoHash: string | null;
  title: string;
  sizeBytes: number | null;
  seeders: number | null;
  quality: Record<string, unknown>;
  rating: DecisionQuality | null;
  outcome: "approved" | "rejected" | "deferred";
  gate: string | null;
  reason: string | null;
  grabbed: { grabId: string; state: string; clientId: string | null; clientItemId?: string | null } | null;
  inClient: boolean;
}

export interface DiscoverAvailabilityItemView {
  season: number | null;
  subjectId: string;
  subjectName: string;
  outcome: DiscoverAvailabilityOutcome;
  considered: number;
  approved: number;
  rejected: number;
  deferred: number;
  candidates: DiscoverAvailabilityCandidateView[];
  note: string | null;
}

export interface DiscoverAvailabilityResponse {
  media: "movie" | "tv";
  tmdbId: string;
  catalogKey: string;
  title: string;
  releaseDate: string | null;
  released: boolean;
  outcome: DiscoverAvailabilityOutcome;
  items: DiscoverAvailabilityItemView[];
  note: string | null;
  generatedAt: string;
}

export interface DiscoverFetchResponse extends WantedCandidateGrabResponse {
  wantedId: string;
  catalogKey: string;
}

export interface DiscoverPolicyView {
  catalogKey: string;
  mediaType: string;
  subjectKind: string;
  subjectId: string;
  tracking: string;
  favourite: boolean;
  priority: number;
  origin: string;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
  updatedBy: string | null;
}

export interface DiscoverMetadataView {
  catalogKey: string;
  mediaType: string;
  subjectKind: string;
  subjectId: string;
  name: string;
  sortName: string | null;
  year: number | null;
  overview: string | null;
  provider: string | null;
  providerId: string | null;
  poster: Record<string, unknown> | null;
  backdrop: Record<string, unknown> | null;
  state: string;
  updatedAt: string;
}

export interface DiscoverWantedItemView {
  id: string;
  domainId: string;
  mediaType: string;
  subjectKind: string;
  subjectId: string;
  subjectName: string;
  state: string;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
  runId: string | null;
}

export interface DiscoverWantResponse {
  media: "movie" | "tv";
  tmdbId: string;
  catalogKey: string;
  title: string;
  year: number | null;
  mode: "latest" | "all" | null;
  tracking: "future" | "all";
  seasons: number[];
  policy: DiscoverPolicyView;
  before: DiscoverPolicyView | null;
  metadata: DiscoverMetadataView;
  items: DiscoverWantedItemView[];
  created: number;
  createdIds: string[];
}

export interface DiscoverDismissResponse {
  media: "movie" | "tv";
  tmdbId: string;
  catalogKey: string;
  title: string;
  dismissed: true;
  policy: DiscoverPolicyView;
  before: DiscoverPolicyView | null;
}


/** The media-folder layout, plan and apply result (`server/download-folders.ts`). */
export type DownloadFolderMode = "categories" | "paths" | "manual";

export type DownloadFolderState =
  | "present"
  | "missing"
  | "no-folder"
  | "different-folder"
  | "routed"
  | "no-base"
  | "manual";

export type DownloadFolderClientAction =
  | "none"
  | "would-create"
  | "created"
  | "exists"
  | "would-repair"
  | "repaired"
  | "failed";

export type DownloadFolderLocalAction = "none" | "would-create" | "created" | "exists" | "failed";

export interface DownloadFolderPlanItem {
  mediaType: string;
  label: string;
  category: string;
  path: string | null;
  existingName: string | null;
  existingPath: string | null;
  state: DownloadFolderState;
  repairable: boolean;
  localPath: string | null;
  localExists: boolean | null;
}

export interface DownloadFolderPlanResponse {
  providerId: string;
  name: string;
  implementation: string;
  mode: DownloadFolderMode;
  basePath: string | null;
  baseSource: "configured" | "client" | "none";
  note: string;
  folders: DownloadFolderPlanItem[];
}

export interface DownloadFolderApplyItem extends DownloadFolderPlanItem {
  clientAction: DownloadFolderClientAction;
  clientDetail: string | null;
  localAction: DownloadFolderLocalAction;
  localDetail: string | null;
}

export interface DownloadFolderApplyResponse {
  providerId: string;
  name: string;
  implementation: string;
  mode: DownloadFolderMode;
  basePath: string | null;
  baseSource: "configured" | "client" | "none";
  note: string;
  dryRun: boolean;
  repair: boolean;
  folders: DownloadFolderApplyItem[];
  created: number;
  repaired: number;
  localCreated: number;
  failed: number;
  changed: boolean;
}

/** Media-server playlists kept in step with Freebootarr's music imports. */
export interface MediaPlaylistRowView {
  id: number;
  integrationId: string;
  kind: "new_this_month" | "discovery_month";
  period: string;
  name: string;
  remotePlaylistId: string | null;
  ownerUserId: string | null;
  itemCount: number;
  lastSyncedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MediaPlaylistCapabilitiesView {
  playlists: boolean;
}

export interface IntegrationPlaylistsResponse {
  integrationId: string;
  integrationName: string;
  playlistUserId: string | null;
  enabled: boolean;
  capabilities: MediaPlaylistCapabilitiesView;
  playlists: MediaPlaylistRowView[];
}

export interface MediaPlaylistSyncItemView {
  kind: "new_this_month" | "discovery_month";
  period: string;
  name: string;
  action: "create" | "update" | "delete" | "unchanged" | "skipped" | "error";
  remotePlaylistId: string | null;
  desiredCount: number;
  currentCount: number;
  addCount: number;
  removeCount: number;
  pendingAlbums: number;
  pendingFiles: number;
  message: string | null;
}

export interface MediaPlaylistIntegrationReportView {
  integrationId: string;
  integrationName: string;
  implementation: string;
  ownerUserId: string | null;
  ownerName: string | null;
  ownerSource: "setting" | "administrator" | "single-user" | "none";
  status: "synced" | "preview" | "skipped" | "error";
  message: string | null;
  playlists: MediaPlaylistSyncItemView[];
}

export interface MediaPlaylistsSyncTotals {
  integrations: number;
  created: number;
  updated: number;
  deleted: number;
  unchanged: number;
  pendingAlbums: number;
  pendingFiles: number;
  errors: number;
}

export interface MediaPlaylistsSyncReport {
  dryRun: boolean;
  enabled: boolean;
  runId: string;
  startedAt: string;
  finishedAt: string;
  integrations: MediaPlaylistIntegrationReportView[];
  totals: MediaPlaylistsSyncTotals;
}

/** Music enrichment queue and revert. Mirrors the music routes in `library-catalog.ts`. */

export type MusicEnrichmentStatusView =
  | "pending"
  | "running"
  | "review"
  | "done"
  | "failed"
  | "skipped";

export interface MusicEnrichmentCountsView {
  pending: number;
  running: number;
  review: number;
  done: number;
  failed: number;
  skipped: number;
}

export interface MusicEnrichmentSummaryView {
  status: MusicEnrichmentStatusView;
  releaseMbid: string | null;
  lastError: string | null;
  attempts: number;
  updatedAt: string;
  runId: string | null;
}

export interface MusicEnrichQueueRowView {
  catalogKey: string;
  subjectId: string;
  root: string;
  status: MusicEnrichmentStatusView;
  attempts: number;
  nextAttemptAt: string | null;
  releaseMbid: string | null;
  lastError: string | null;
  enqueuedAt: string;
  updatedAt: string;
  processedAt: string | null;
  runId: string | null;
  detail: Record<string, unknown> | null;
}

export interface MusicEnrichQueueResponse {
  rows: MusicEnrichQueueRowView[];
  counts: MusicEnrichmentCountsView;
  albums: number;
  untracked: number;
  writeTags: boolean;
  writeMetadata: boolean;
}

export interface MusicEnrichBackfillResponse {
  dryRun: boolean;
  runId: string | null;
  scanned: number;
  matched: number;
  eligible: number;
  wouldQueue: number;
  queued: number;
  keys: string[];
  complete: boolean;
  nextOffset: number | null;
}

export interface MusicEnrichRevertStepView {
  kind: string;
  catalogKey: string;
  path: string;
  backupPath: string | null;
  outcome: "planned" | "reverted" | "refused" | "failed";
  reason: string | null;
}

export interface MusicEnrichRevertCounts {
  planned: number;
  reverted: number;
  refused: number;
  failed: number;
}

export interface MusicEnrichRevertReport {
  catalogKey: string;
  runId: string;
  dryRun: boolean;
  steps: MusicEnrichRevertStepView[];
  counts: MusicEnrichRevertCounts;
}
