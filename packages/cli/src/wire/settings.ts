/** Settings leaves, their stored overrides and the change history. */

import type { MediaType } from "./common.js";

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

export interface SettingDescription {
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

export interface SettingsResponse {
  settings: SettingDescription[];
  values: Record<string, unknown>;
  defaults: Record<string, unknown>;
  leafKeys: string[];
  actor: string;
  /** The media types whose switch is on; absent on an older server means all. */
  enabledMediaTypes?: MediaType[];
}

export interface SettingsChangedResponse {
  changed: string[];
  settings: SettingDescription[];
}

export interface SettingResetResponse {
  reset: boolean;
  key: string;
  settings: SettingDescription[];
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

export interface SettingsHistoryResponse {
  changes: SettingsChange[];
}

/** The portable document `GET /api/settings/export` returns. */
export interface SettingsDocumentView {
  format: string;
  version: number;
  exportedAt: string;
  settings: Record<string, unknown>;
}

/** What `POST /api/settings/apply` reports, dry run or applied. */
export interface SettingsApplyView {
  dryRun: boolean;
  added: string[];
  changed: string[];
  unchanged: string[];
  applied: string[];
}
