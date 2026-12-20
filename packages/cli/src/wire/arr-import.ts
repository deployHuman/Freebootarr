/**
 * The wire shapes of `POST /api/setup/import/arr`.
 *
 * No field here is a secret: the answer may name a masked field or a need, but
 * the key and the client passwords stay on the server. The UI mirrors these
 * declarations field for field.
 */

import type { MediaType } from "./common.js";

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
  /** The shipped definition a direct row names; null for a proxy or URL row. */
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
