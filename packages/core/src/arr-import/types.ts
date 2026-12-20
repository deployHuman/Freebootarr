/**
 * The vocabulary an import from a running *arr app speaks.
 *
 * Everything that can differ between Sonarr, Radarr, Lidarr and Prowlarr is a
 * value in `sources.ts`; this file is only the shape of what is read, planned
 * and reported. It is deliberately wire-safe: the server serialises these
 * objects and the CLI mirrors them, so no field here may carry a secret.
 */

import type { DownloadProtocol, MediaType } from "../domain.js";
import type { IndexerPrivacy } from "../indexers/types.js";

/** The longest key an import accepts; an *arr key is 32 hex, a fork may differ. */
export const ARR_KEY_MAX_LENGTH = 256;

/** The four apps this build can read. The id is also the scan's app id. */
export const ARR_KINDS = ["sonarr", "radarr", "lidarr", "prowlarr"] as const;
export type ArrKind = (typeof ARR_KINDS)[number];

export function isArrKind(value: unknown): value is ArrKind {
  return typeof value === "string" && (ARR_KINDS as readonly string[]).includes(value);
}

/** Every resource one import may read. A kind declares which it answers. */
export const ARR_RESOURCE_NAMES = [
  "rootFolders",
  "downloadClients",
  "indexers",
  "remotePathMappings",
  "applications",
] as const;
export type ArrResourceName = (typeof ARR_RESOURCE_NAMES)[number];

/**
 * The API roots the family has shipped. Sonarr/Radarr answer v3; Lidarr and
 * Prowlarr answer v1, but a fork or a future build may differ, so the reader
 * probes rather than assuming a kind implies a version.
 */
export const ARR_API_ROOTS = ["/api/v3", "/api/v1"] as const;

/**
 * The mask an *arr API puts in a `PrivacyLevel.ApiKey` or
 * `PrivacyLevel.Password` field. It means "a value exists"; it is never the
 * value, and copying it would store a lie.
 */
export const ARR_FIELD_MASK = "********";

/** What a setting plan item will do. `conflict` means the current value differs. */
export const ARR_SETTING_ACTIONS = ["set", "keep", "conflict", "skip"] as const;
export type ArrSettingAction = (typeof ARR_SETTING_ACTIONS)[number];
export const ARR_SETTING_ACTION = {
  set: "set",
  keep: "keep",
  conflict: "conflict",
  skip: "skip",
} as const satisfies Readonly<Record<ArrSettingAction, ArrSettingAction>>;

/** What a provider plan item will do. */
export const ARR_PROVIDER_ACTIONS = [
  "create",
  "create-disabled",
  "already",
  "skip",
] as const;
export type ArrProviderAction = (typeof ARR_PROVIDER_ACTIONS)[number];
export const ARR_PROVIDER_ACTION = {
  create: "create",
  "create-disabled": "create-disabled",
  already: "already",
  skip: "skip",
} as const satisfies Readonly<Record<ArrProviderAction, ArrProviderAction>>;

/** The four checkboxes the preview and the request share. */
export const ARR_INCLUDE_KEYS = ["roots", "mediaTypes", "clients", "indexers"] as const;
export type ArrIncludeKey = (typeof ARR_INCLUDE_KEYS)[number];

/** What happened to one item during apply. */
export const ARR_APPLY_RESULTS = [
  "set",
  "kept",
  "created",
  "already",
  "skipped",
  "failed",
] as const;
export type ArrApplyResult = (typeof ARR_APPLY_RESULTS)[number];
export const ARR_APPLY_RESULT = {
  set: "set",
  kept: "kept",
  created: "created",
  already: "already",
  skipped: "skipped",
  failed: "failed",
} as const satisfies Readonly<Record<ArrApplyResult, ArrApplyResult>>;

/** Why an import could not start or could not be understood. */
export const ARR_ERROR_CODES = [
  "invalid-target",
  "unreachable",
  "key-refused",
  "key-required",
  "kind-mismatch",
  "protocol",
] as const;
export type ArrErrorCode = (typeof ARR_ERROR_CODES)[number];

/** The transport seam a test uses; the same shape the shared client accepts. */
export type ArrFetch = (input: string, init?: RequestInit) => Promise<Response>;

/** The status, version and instance name an app reports about itself. */
export interface ArrStatus {
  readonly appName: string;
  readonly version: string;
  readonly instanceName: string;
}

export interface ArrRootFolder {
  readonly id: number;
  readonly path: string;
  readonly accessible: boolean;
}

/**
 * A provider resource's `fields` collapsed to a name → value map. Values keep
 * whatever JSON shape the app sent; the planner reads only the names it knows.
 */
export type ArrFields = Readonly<Record<string, unknown>>;

export interface ArrDownloadClient {
  readonly id: number;
  readonly name: string;
  readonly implementation: string;
  readonly implementationName: string;
  readonly enabled: boolean;
  readonly protocol: DownloadProtocol | "unknown";
  readonly fields: ArrFields;
}

export interface ArrIndexer {
  readonly id: number;
  readonly name: string;
  readonly implementation: string;
  readonly implementationName: string;
  readonly definitionName: string | null;
  readonly enabled: boolean;
  readonly protocol: DownloadProtocol | "unknown";
  readonly privacy: IndexerPrivacy | null;
  readonly fields: ArrFields;
}

export interface ArrRemotePathMapping {
  readonly id: number;
  readonly host: string;
  readonly remotePath: string;
  readonly localPath: string;
}

/** One app Prowlarr is configured to fill. The key is never returned by Prowlarr. */
export interface ArrApplication {
  readonly id: number;
  readonly name: string;
  readonly implementation: string;
}

/** What one read produced, before any decision about what to write. */
export interface ArrSnapshot {
  readonly kind: ArrKind;
  /** The origin the app was read at, without credentials, query or hash. */
  readonly baseUrl: string;
  /** The API root that answered, including any URL base (e.g. `/sonarr/api/v3`). */
  readonly apiRoot: string;
  readonly status: ArrStatus;
  readonly rootFolders: readonly ArrRootFolder[];
  readonly downloadClients: readonly ArrDownloadClient[];
  readonly indexers: readonly ArrIndexer[];
  readonly remotePathMappings: readonly ArrRemotePathMapping[];
  readonly applications: readonly ArrApplication[];
  /** Resources that hit a cap, so the preview can say "the first N were read". */
  readonly truncated: readonly ArrResourceName[];
  /** Non-fatal facts worth showing beside the plan. */
  readonly notes: readonly string[];
}

/** One path this process can write, passed into the pure planner. */
export interface ArrFsCandidate {
  readonly path: string;
  readonly writable: boolean;
}

/** What the preview asked the person to provide, keyed by plan item. */
export interface ArrImportChoices {
  readonly include: Readonly<Record<ArrIncludeKey, boolean>>;
  /** Setting key → absolute path the person confirmed. */
  readonly rootChoices: Readonly<Record<string, string>>;
  /**
   * Plan item key → secret field → value. Used only by the apply; the preview
   * never echoes it. A required secret absent here keeps the item skipped.
   */
  readonly secrets: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export interface ArrRootPlanItem {
  readonly key: string;
  readonly mediaType: MediaType;
  readonly from: string;
  /** Empty when no candidate matches and the person must pick one. */
  readonly to: string;
  readonly exists: boolean;
  readonly match: "exact" | "basename" | "none";
  readonly current: string;
  readonly action: ArrSettingAction;
}

export interface ArrMediaTypePlanItem {
  readonly key: string;
  readonly mediaType: MediaType;
  readonly value: boolean;
  readonly current: boolean;
  readonly action: "set" | "keep";
}

export interface ArrClientPlanItem {
  readonly key: string;
  readonly providerId: string;
  readonly name: string;
  /** Our implementation id, or null when the source has no adapter here. */
  readonly implementation: string | null;
  /** The source's implementation name, so a skip can name what it was. */
  readonly from: string;
  readonly settings: Readonly<Record<string, unknown>>;
  /** Secret fields the person must supply, in the target's own names. */
  readonly needs: readonly string[];
  readonly action: ArrProviderAction;
  /** Why this item is skipped, or null. Never contains a value. */
  readonly reason: string | null;
}

export interface ArrIndexerPlanItem {
  readonly key: string;
  readonly providerId: string;
  readonly name: string;
  readonly implementation: string | null;
  /**
   * The shipped definition this row names, when the import matched one. Null
   * for a Prowlarr proxy row and for a generic Torznab/Newznab endpoint.
   */
  readonly definitionId: string | null;
  readonly from: string;
  readonly protocol: DownloadProtocol | "unknown";
  readonly privacy: IndexerPrivacy | null;
  readonly baseUrl: string;
  /**
   * Explicit row settings for a built-in adapter that has neither a shipped
   * definition nor a URL. Absent for a definition or proxy row, whose settings
   * are computed from the document or the Prowlarr URL.
   */
  readonly settings?: Readonly<Record<string, unknown>>;
  readonly needs: readonly string[];
  /** True when the row points at Prowlarr's own feed, not a tracker endpoint. */
  readonly viaProwlarr: boolean;
  readonly action: ArrProviderAction;
  readonly reason: string | null;
}

/**
 * A source path mapping this preview can show but must not write: the app's
 * `localPath` is the app's own view, not this server's. The person confirms a
 * mapping through the existing client-path flow.
 */
export interface ArrPathMappingPlanItem {
  readonly clientKey: string;
  readonly host: string;
  readonly remotePath: string;
  readonly localPath: string;
  readonly localExists: boolean;
}

export interface ArrNeed {
  readonly what: string;
  /** The plan item the value belongs to; null for a root with no suggestion. */
  readonly itemKey: string | null;
  readonly field: string | null;
  readonly kind: "secret" | "root";
}

export interface ArrSkipped {
  readonly what: string;
  readonly from: string;
  readonly why: string;
}

export interface ArrWarning {
  readonly code: string;
  readonly message: string;
}

/** The whole preview: what would be written, and everything that would not. */
export interface ArrPlan {
  readonly roots: readonly ArrRootPlanItem[];
  readonly mediaTypes: readonly ArrMediaTypePlanItem[];
  readonly clients: readonly ArrClientPlanItem[];
  readonly indexers: readonly ArrIndexerPlanItem[];
  readonly pathMappings: readonly ArrPathMappingPlanItem[];
  readonly needs: readonly ArrNeed[];
  readonly skipped: readonly ArrSkipped[];
  readonly warnings: readonly ArrWarning[];
}

/** The app identity a preview reports. It never carries the key. */
export interface ArrAppView {
  readonly kind: ArrKind;
  readonly appName: string;
  readonly version: string;
  readonly instanceName: string;
  readonly address: string;
  readonly apiRoot: string;
  readonly keySource: "pasted" | "initialize";
}

export interface ArrApplyCounts {
  readonly set: number;
  readonly kept: number;
  readonly created: number;
  readonly already: number;
  readonly skipped: number;
  readonly failed: number;
}

export interface ArrApplyItem {
  readonly key: string;
  readonly name: string;
  readonly result: ArrApplyResult;
  readonly providerId: string | null;
  readonly detail: string;
}

export interface ArrApplyOutcome {
  readonly counts: ArrApplyCounts;
  readonly items: readonly ArrApplyItem[];
}

/** One answer, whether the request was a preview or an apply. */
export interface ArrImportAnswer {
  readonly dryRun: boolean;
  readonly app: ArrAppView;
  readonly plan: ArrPlan;
  /** Null on a preview. */
  readonly result: ArrApplyOutcome | null;
}

/** A typed refusal from the reader. The server maps the code to a status. */
export class ArrImportError extends Error {
  readonly code: ArrErrorCode;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(
    code: ArrErrorCode,
    message: string,
    details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = "ArrImportError";
    this.code = code;
    this.details = Object.freeze({ ...details });
  }

  static is(error: unknown): error is ArrImportError {
    return error instanceof ArrImportError;
  }
}
