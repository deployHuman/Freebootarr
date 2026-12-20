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
