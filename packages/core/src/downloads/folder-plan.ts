/**
 * Planning and provisioning the media folders a download client uses.
 *
 * The layout is ours (folders.ts); this module compares it with one client's
 * reality, then applies only the safe changes: create a missing category when
 * the client has folder-backed categories, create a local directory when the
 * client path maps into the download root, and repair a pathless category only
 * when the caller asks for it explicitly. An existing folder with a different
 * path is reported and left alone — a person chose that destination.
 */

import fs from "node:fs/promises";

import { DOWNLOAD_PROTOCOL, type DownloadProtocol, type MediaType } from "../domain.js";
import {
  assignDownloadFolders,
  localDownloadFolderPath,
  trimDownloadPath,
  type DownloadFolderAssignment,
  type DownloadFolderMode,
} from "./folders.js";
import type { ClientFolder, DownloadClient } from "../clients/types.js";
import { messageOf } from "../errors.js";

export interface DownloadFoldersInput {
  readonly providerId: string;
  readonly name: string;
  readonly implementation: string;
  readonly protocol: DownloadProtocol;
  readonly configuredBasePath: string | null;
  readonly pathMappings: readonly string[];
  readonly downloadRoot: string;
  readonly client?: DownloadClient | undefined;
  readonly mediaTypes?: readonly MediaType[] | undefined;
  readonly pathExists?: ((directory: string) => Promise<boolean>) | undefined;
  readonly makeDirectory?: ((directory: string) => Promise<void>) | undefined;
}

export interface DownloadFolderPlanItem extends DownloadFolderAssignment {
  /** Local directory this maps to, when the mappings and root agree. */
  readonly localPath: string | null;
  /** Whether that local directory exists; null when there is no local path. */
  readonly localExists: boolean | null;
}

export interface DownloadFolderPlan {
  readonly providerId: string;
  readonly name: string;
  readonly implementation: string;
  readonly mode: DownloadFolderMode;
  readonly basePath: string | null;
  readonly baseSource: "configured" | "client" | "none";
  readonly note: string;
  readonly folders: readonly DownloadFolderPlanItem[];
}

export type DownloadFolderClientAction =
  | "none"
  | "would-create"
  | "created"
  | "exists"
  | "would-repair"
  | "repaired"
  | "failed";

export type DownloadFolderLocalAction = "none" | "would-create" | "created" | "exists" | "failed";

export interface DownloadFolderApplyItem extends DownloadFolderPlanItem {
  readonly clientAction: DownloadFolderClientAction;
  readonly clientDetail: string | null;
  readonly localAction: DownloadFolderLocalAction;
  readonly localDetail: string | null;
}

export interface DownloadFolderApplyResult {
  readonly plan: DownloadFolderPlan;
  /** True unless the caller explicitly passed `dryRun: false`. */
  readonly dryRun: boolean;
  readonly repair: boolean;
  readonly folders: readonly DownloadFolderApplyItem[];
  readonly created: number;
  readonly repaired: number;
  readonly localCreated: number;
  readonly failed: number;
  readonly changed: boolean;
}

export interface DownloadFolderApplyOptions {
  /** Apply defaults to a preview, matching every file-changing operation. */
  readonly dryRun?: boolean | undefined;
  /** Explicitly give an existing pathless category its canonical folder. */
  readonly repair?: boolean | undefined;
}

export function downloadFolderModeFor(
  client: DownloadClient | undefined,
  protocol: DownloadProtocol,
): DownloadFolderMode {
  if (client?.folderPort !== undefined) return "categories";
  if (protocol === DOWNLOAD_PROTOCOL.usenet) return "manual";
  return "paths";
}

async function defaultPathExists(directory: string): Promise<boolean> {
  try {
    return (await fs.stat(directory)).isDirectory();
  } catch {
    return false;
  }
}

async function defaultMakeDirectory(directory: string): Promise<void> {
  await fs.mkdir(directory, { recursive: true });
}

function planNote(mode: DownloadFolderMode, basePath: string | null): string {
  if (mode === "manual") {
    return (
      "SABnzbd categories and their folders are configured inside SABnzbd. " +
      "Create movies, tv and music there; Freebootarr sends each decided grab to its category."
    );
  }
  const missingBase =
    basePath === null
      ? " No download root is known yet: set the client's download path in its provider settings. "
      : " ";
  if (mode === "categories") {
    return (
      `${missingBase}Categories on this client own their folder. Create missing folders here; ` +
      "an existing custom path is never overwritten."
    );
  }
  return (
    `${missingBase}This client has no folder-backed categories: each grab is sent to ` +
    "<download root>/<folder>. A local folder is created here only when the path maps inside import.download_root."
  );
}

async function resolveBase(
  input: DownloadFoldersInput,
  mode: DownloadFolderMode,
): Promise<{ basePath: string | null; baseSource: "configured" | "client" | "none" }> {
  if (mode === "manual") return { basePath: null, baseSource: "none" };
  const configured = trimDownloadPath(input.configuredBasePath);
  if (configured.length > 0) return { basePath: configured, baseSource: "configured" };
  if (input.client?.defaultDownloadPath !== undefined) {
    const reported = trimDownloadPath(await input.client.defaultDownloadPath());
    if (reported.length > 0) return { basePath: reported, baseSource: "client" };
  }
  return { basePath: null, baseSource: "none" };
}

export async function planDownloadFolders(input: DownloadFoldersInput): Promise<DownloadFolderPlan> {
  const mode = downloadFolderModeFor(input.client, input.protocol);
  const base = await resolveBase(input, mode);

  let existing: readonly ClientFolder[] = [];
  if (mode === "categories" && input.client?.folderPort !== undefined) {
    existing = await input.client.folderPort.listFolders();
  }

  const assignments = assignDownloadFolders({
    basePath: base.basePath,
    existing,
    mode,
    ...(input.mediaTypes === undefined ? {} : { mediaTypes: input.mediaTypes }),
  });
  const exists = input.pathExists ?? defaultPathExists;
  const folders: DownloadFolderPlanItem[] = [];
  for (const item of assignments) {
    const localPath = localDownloadFolderPath({
      clientPath: item.path,
      pathMappings: input.pathMappings,
      downloadRoot: input.downloadRoot,
    });
    folders.push({
      ...item,
      localPath,
      localExists: localPath === null ? null : await exists(localPath),
    });
  }

  return {
    providerId: input.providerId,
    name: input.name,
    implementation: input.implementation,
    mode,
    basePath: base.basePath,
    baseSource: base.baseSource,
    note: planNote(mode, base.basePath),
    folders,
  };
}

export async function applyDownloadFolders(
  input: DownloadFoldersInput,
  options: DownloadFolderApplyOptions = {},
): Promise<DownloadFolderApplyResult> {
  const plan = await planDownloadFolders(input);
  const dryRun = options.dryRun !== false;
  const repair = options.repair === true;
  const makeDirectory = input.makeDirectory ?? defaultMakeDirectory;
  const port = input.client?.folderPort;

  const folders: DownloadFolderApplyItem[] = [];
  let created = 0;
  let repaired = 0;
  let localCreated = 0;
  let failed = 0;

  for (const item of plan.folders) {
    let clientAction: DownloadFolderClientAction = "none";
    let clientDetail: string | null = null;
    let localAction: DownloadFolderLocalAction = "none";
    let localDetail: string | null = null;
    let itemFailed = false;

    if (plan.mode === "categories" && port !== undefined) {
      if (item.state === "missing" && item.path !== null) {
        if (dryRun) {
          clientAction = "would-create";
        } else {
          try {
            const made = await port.createFolder(item.category, item.path);
            clientAction = made ? "created" : "exists";
            if (made) created += 1;
          } catch (error) {
            clientAction = "failed";
            clientDetail = messageOf(error);
            itemFailed = true;
          }
        }
      } else if (
        item.state === "no-folder" &&
        repair &&
        item.repairable &&
        item.existingName !== null &&
        item.path !== null
      ) {
        if (dryRun) {
          clientAction = "would-repair";
        } else {
          try {
            await port.updateFolder(item.existingName, item.path);
            clientAction = "repaired";
            repaired += 1;
          } catch (error) {
            clientAction = "failed";
            clientDetail = messageOf(error);
            itemFailed = true;
          }
        }
      }
    }

    if (item.localPath !== null) {
      if (item.localExists === true) {
        localAction = "exists";
      } else if (dryRun) {
        localAction = "would-create";
      } else {
        try {
          await makeDirectory(item.localPath);
          localAction = "created";
          localCreated += 1;
        } catch (error) {
          localAction = "failed";
          localDetail = messageOf(error);
          itemFailed = true;
        }
      }
    }

    if (itemFailed) failed += 1;
    folders.push({
      ...item,
      clientAction,
      clientDetail,
      localAction,
      localDetail,
    });
  }

  return {
    plan,
    dryRun,
    repair,
    folders,
    created,
    repaired,
    localCreated,
    failed,
    changed: created + repaired + localCreated > 0,
  };
}
