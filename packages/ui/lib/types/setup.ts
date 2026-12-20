import type { Overview } from "./decisions-events";
import type { MetadataCacheStats } from "./metadata";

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
