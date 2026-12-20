/**
 * First-run checks, root verification, the storage hints, the network scan and
 * the client-path proposals.
 */

import type { MediaType } from "./common.js";

/** `GET /api/setup`: the first-run checks, derived from existing state. */
export type SetupCheckId = "roots" | "provider" | "site" | "library";

export interface SetupCheckView {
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

/** The site rows behind the built-in search service, counted by `GET /api/setup`. */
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
  checks: SetupCheckView[];
  /** Every blocking check is ok; `library` never blocks. */
  ready: boolean;
  /** The first failing blocking check, or null when ready. */
  /**
   * The check that blocks first. `indexer` was renamed to `site` in the server
   * and this copy kept the old word, so an exhaustive `switch` on it fell
   * through on the value the server actually sends.
   */
  next: "roots" | "provider" | "site" | null;
  /** Read-only counts of the configured site rows; never a probe. */
  search: SetupSearchSummary;
}

/** One directory this server can reach; `setup roots` and the wizard's pickers. */
export interface SetupRootsResponse {
  roots: {
    path: string;
    /** A mount target other than `/`: a volume or a bind mount. */
    mount: boolean;
    /** Inside the container's writable layer, so a rebuild loses it. */
    ephemeral: boolean;
    writable: boolean;
    /** One level of child directories, so a leaf can be picked. */
    children: string[];
  }[];
}

/** The setting a suggestion is for; `download` is a root, not a library. */
export type StoragePurpose = MediaType | "download";

/** The share a mount came from, as the mount's source names it. */
export interface ShareSource {
  protocol: "smb" | "nfs";
  host: string;
  name: string;
}

/**
 * One mounted share the server believes is a library, sent by
 * `GET /api/setup/storage/suggestions`.
 *
 * `reason` is the server's own sentence: "why this row" is part of the answer,
 * so the CLI prints it rather than deriving a second opinion.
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

/** `GET /api/setup/storage/suggestions`: the mounts that look like libraries. */
export interface SetupStorageResponse {
  suggestions: StorageRootSuggestion[];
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

/** The roots preflight: which candidates work and which cannot hardlink. */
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
  /** Older servers omit mount warnings. They never change `ok`. */
  warnings?: SetupRootWarning[];
}

/** A share a device listed, as the scan reports it. */
export interface SetupScanShare {
  protocol: "smb" | "nfs" | "webdav";
  name: string;
  path?: string;
  comment?: string;
  access: "anonymous" | "restricted" | "unknown";
  readOnly?: boolean;
}

/**
 * One storage device the scan's optional pass named. `vendor` stays a plain
 * string because the catalogue grows a row at a time; the label is what a person
 * reads.
 */
export interface SetupScanStorageCandidate {
  host: string;
  name?: string;
  vendor: string;
  label: string;
  product?: string;
  /** The SMB server's stable identity, when the negotiate answered with one. */
  serverGuid?: string;
  confidence: "confirmed" | "possible";
  protocols: ("smb" | "nfs" | "webdav")[];
  shares: SetupScanShare[];
  evidence: { seen: string; strength: "confirm" | "hint" }[];
}

/**
 * What a scan with `persist` recorded. `refusals` is bounded: it explains a gap
 * in the count, it is not a transcription of every store error.
 */
export interface SetupScanRecorded {
  saved: number;
  names: string[];
  refusals?: string[];
}

/** The scan report: what was touched, and what answered. */
export interface SetupScanResponse {
  /** The networks the sweep read; older servers omit it. */
  targets?: string[];
  hosts: string[];
  ports: number[];
  candidates: {
    host: string;
    port: number;
    app: string;
    label: string;
    kind: "media-server" | "download-client" | "manager";
    evidence: { app: string; seen: string; strength: "confirm" | "hint" }[];
    confidence: "confirmed" | "possible";
  }[];
  /**
   * Ports that answered while no probe could name them. A router or a printer
   * lands here instead of becoming three guesses in `candidates`.
   */
  answers: { host: string; port: number; status?: number; server?: string }[];
  probes: number;
  durationMs: number;
  /** Which port-state backend ran: `connect` or `naabu`. Older servers omit it. */
  backend?: string;
  /**
   * The storage devices the optional pass named. Absent when the scan did not
   * ask for it — `probes` above stays app-only either way.
   */
  storage?: SetupScanStorageCandidate[];
  /** The probes the storage pass sent; present under the same condition. */
  storageProbes?: number;
  /**
   * What the scan recorded, present only when the request set `persist`. The
   * names are the rows' names, so a caller can print them without a second read.
   */
  recorded?: SetupScanRecorded;
  liveHosts?: string[];
  /** Hosts that answered nothing on any port the sweep checks. */
  silentHosts?: string[];
  requested?: number;
  reported?: number;
  unknownPorts?: number;
  attempted?: number;
  notReported?: number;
  thorough?: boolean;
  phases?: { portsMs: number; identifyMs: number };
  /** Why nothing was found, when nothing was. Null when something identified. */
  hint: string | null;
}

/**
 * `POST /api/setup/client-paths`: a download client's save paths and the
 * `settings.pathMappings` entry that would join them to `import.download_root`.
 *
 * `reported` is already collapsed to a covering set, so a client with a hundred
 * finished downloads under one folder yields one proposal. A path already
 * inside the root needs no entry and is listed under `alreadyLocal`; a path
 * that cannot become a mapping is under `refused`. The answer carries paths
 * only — never a credential.
 */
export interface SetupClientPathsResponse {
  providerId: string;
  downloadRoot: string;
  reported: string[];
  proposals: {
    clientPath: string;
    /** `<client path>=<local path>`, as `settings.pathMappings` holds it. */
    mapping: string;
    resolved: string;
  }[];
  alreadyLocal: string[];
  refused: {
    clientPath: string;
    reason: "malformed" | "no-match" | "escapes-root";
    detail: string;
  }[];
  /** What to do when nothing was proposed, or null when there is a proposal. */
  hint: string | null;
}

/** One entry in the folder picker's listing, as `GET /api/setup/folders` sends it. */
export interface SetupFolderEntry {
  name: string;
  path: string;
  mount: boolean;
  ephemeral: boolean;
  writable: boolean;
  source?: string;
  fstype?: string;
  share?: { protocol: "smb" | "nfs"; host: string; name: string };
}

export interface SetupFolderListing {
  path: string;
  parent: string | null;
  origins: boolean;
  entries: SetupFolderEntry[];
  total: number;
  truncated: boolean;
  unreadable: string | null;
}

export interface SetupFoldersResponse {
  listing: SetupFolderListing;
}
