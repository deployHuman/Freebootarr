import type { MediaType } from "./decisions-events";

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
