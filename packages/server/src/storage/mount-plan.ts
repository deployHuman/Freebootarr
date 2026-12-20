/**
 * Mount-plan request validation and response framing: the generator's input is
 * assembled from the saved device, the named share, the query and the
 * documented defaults; its answer is either the JSON plan or one file download.
 */

import { isIP } from "node:net";
import type { IncomingMessage, ServerResponse } from "node:http";

import {
  MOUNT_ACCESS_MODES,
  MOUNT_ENVIRONMENTS,
  MOUNT_STYLES,
  type MountPlan,
  type MountPlanFile,
  type MountPlanInput,
  type StorageDeviceRecord,
  type StorageShare,
} from "@freebootarr/core";
import {
  CACHE_CONTROL_NO_STORE,
  HEADER_CACHE_CONTROL,
  HEADER_CONTENT_LENGTH,
  HEADER_CONTENT_TYPE,
  HttpError,
  booleanParam,
  queryValue,
} from "../http.js";
import type { SetupState } from "../setup.js";
import { shareNameMatches } from "./device-view.js";



/** The auth kinds a plan may be asked for; an NFS share is fixed to `nfs`. */
const AUTH_KINDS = ["guest", "account", "nfs"] as const;
const MOUNT_PROTOCOLS = ["smb", "nfs"] as const;

function slug(value: string): string {
  const leaf = value.split(/[\\/]/).filter((part) => part.length > 0).pop() ?? value;
  const slugged = leaf
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slugged.length > 0 ? slugged : "media";
}

function enumParam<T extends string>(
  url: URL,
  name: string,
  allowed: readonly T[],
): T | undefined {
  const raw = queryValue(url, name);
  if (raw === undefined) return undefined;
  const match = allowed.find((value) => value === raw);
  if (match === undefined) {
    throw new HttpError(400, `${name} must be one of ${allowed.join(", ")}`, { field: name });
  }
  return match;
}

/** A query number with the same bound the generator checks, refused at the edge. */
function integerQuery(url: URL, name: string): number | undefined {
  const raw = queryValue(url, name);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 65535) {
    throw new HttpError(400, `${name} must be an integer between 0 and 65535`, { field: name });
  }
  return value;
}

/** The style a plan starts from when the request names only the environment. */
function defaultStyle(environment: (typeof MOUNT_ENVIRONMENTS)[number]): (typeof MOUNT_STYLES)[number] {
  if (environment === "proxmox-lxc") return "lxc-bind";
  if (environment === "nas-host") return "host-mount";
  // Docker Desktop offers only the Compose volume in the generator; guessing a
  // bind there would be a style the environment refuses.
  return "compose-volume";
}

export function namedShare(device: StorageDeviceRecord, name: string, url: URL): StorageShare {
  const protocol = enumParam(url, "protocol", MOUNT_PROTOCOLS);
  const matching = device.shares.filter((entry) =>
    protocol === undefined ? entry.name === name : shareNameMatches({ protocol, name }, entry),
  );
  if (matching.length > 1 && protocol === undefined) {
    throw new HttpError(400, "More than one protocol lists this name; choose SMB or NFS.", { field: "protocol" });
  }
  const share = matching[0];
  if (share !== undefined) return share;
  if (booleanParam(url, "manual") === true) {
    if (protocol === undefined) {
      throw new HttpError(400, "Choose SMB or NFS for a manually entered share.", { field: "protocol" });
    }
    return { protocol, name, access: "unknown" };
  }
  throw new HttpError(404, `storage device ${device.id} listed no share named ${name}`, { share: name });
}

/**
 * The generator's input, assembled from the saved device, the named share, the
 * query and the documented defaults. The environment is never inferred: it is
 * a question the operator answers, so a missing one is a 400.
 */
export function planInput(
  device: StorageDeviceRecord,
  share: StorageShare,
  url: URL,
  runtime: { readonly container: boolean; readonly dockerDesktop: boolean },
  configured?: ReturnType<SetupState["roots"]>,
): MountPlanInput {
  const environment = enumParam(url, "environment", MOUNT_ENVIRONMENTS);
  if (environment === undefined) {
    throw new HttpError(400, "environment is required; it is asked, never guessed", {
      field: "environment",
    });
  }
  // The generator speaks SMB and NFS; a WebDAV share has no mount it could
  // write, and calling it SMB would be a plan for a different protocol.
  if (share.protocol === "webdav") {
    throw new HttpError(
      400,
      "a WebDAV share is not a mount the plan can generate; use an SMB or NFS share",
      { field: "share" },
    );
  }
  const protocol = share.protocol === "nfs" ? "nfs" : "smb";
  const containerPath =
    queryValue(url, "containerPath") ?? `/media/${slug(share.name)}`;
  const hostPath = queryValue(url, "hostPath");
  const lxcId = queryValue(url, "lxcId");
  // The wizard asks these; the route defaults them only when the answer is
  // absent. A CIFS uid decides what the container sees, so a silent process
  // default would override a person's answer.
  const uid = integerQuery(url, "uid") ?? (typeof process.getuid === "function" ? process.getuid() : 1000);
  const gid = integerQuery(url, "gid") ?? (typeof process.getgid === "function" ? process.getgid() : 1000);
  const username = queryValue(url, "username");
  const domain = queryValue(url, "domain");
  const existing = booleanParam(url, "existing");
  const mode = enumParam(url, "mode", MOUNT_ACCESS_MODES);
  const authKind = enumParam(url, "auth", AUTH_KINDS) ??
    (protocol === "nfs" ? "nfs" : username !== undefined ? "account" : "guest");
  const style = enumParam(url, "style", MOUNT_STYLES) ??
    ((existing === true || authKind === "account") && (environment === "linux" || environment === "proxmox-vm")
      ? "host-mount"
      : defaultStyle(environment));
  const auth: MountPlanInput["auth"] =
    authKind === "account"
      ? {
          kind: "account",
          username: username ?? "",
          ...(domain === undefined ? {} : { domain }),
        }
      : authKind === "nfs"
        ? { kind: "nfs" }
        : { kind: "guest" };

  return {
    share: {
      protocol,
      name: share.name,
      ...(share.path === undefined ? {} : { path: share.path }),
    },
    host: device.host,
    environment,
    style,
    containerPath,
    ...(hostPath === undefined ? {} : { hostPath }),
    ...(existing === undefined ? {} : { existing }),
    ...(mode === undefined ? {} : { mode }),
    auth,
    ...(share.readOnly === true ? { readOnly: true } : {}),
    ids: { uid, gid, fileMode: "0770", dirMode: "0770" },
    smb: { vers: "3.1.1", addressKind: isIP(device.host) === 4 ? "ip" : "name" },
    platform: { autofs: true, idleTimeout: "10min", mountTimeout: "30s" },
    compose: {
      service: "api",
      baseFile: "compose.yaml",
      volumeName: `freebootarr-${slug(share.name)}`,
    },
    ...(lxcId === undefined
      ? {}
      : { lxc: { id: lxcId, unprivileged: queryValue(url, "lxcUnprivileged") !== "0" } }),
    ...(protocol === "nfs" ? { nfs: { vers: "3" } } : {}),
    ...(configured === undefined ? {} : {
      configuredRoots: [configured.downloadRoot, configured.libraryRoot, ...Object.values(configured.mediaRoots ?? {})]
        .map((root) => root.trim()).filter((root) => root.startsWith("/")),
    }),
    runtime,
  };
}

function isYaml(file: MountPlanFile): boolean {
  return file.name.endsWith(".yaml") || file.name.endsWith(".yml") || file.language === "yaml";
}

function sendMountPlanFile(response: ServerResponse, file: MountPlanFile): void {
  const payload = file.content;
  const filename = file.name.replace(/["\\\r\n]/g, "");
  response.writeHead(200, {
    [HEADER_CONTENT_TYPE]: isYaml(file) ? "text/yaml; charset=utf-8" : "text/plain; charset=utf-8",
    [HEADER_CONTENT_LENGTH]: Buffer.byteLength(payload),
    "content-disposition": `attachment; filename="${filename}"`,
    [HEADER_CACHE_CONTROL]: CACHE_CONTROL_NO_STORE,
  });
  response.end(payload);
}

export function downloadOf(
  request: IncomingMessage,
  url: URL,
  plan: MountPlan,
  response: ServerResponse,
): boolean {
  const download = queryValue(url, "download");
  const accept = typeof request.headers.accept === "string" ? request.headers.accept : "";
  if (download === undefined && !accept.includes("text/yaml")) return false;

  const file =
    download === undefined
      ? plan.files.find((candidate) => isYaml(candidate))
      : plan.files.find((candidate) => candidate.name === download);
  if (file === undefined) {
    throw new HttpError(
      404,
      download === undefined
        ? "the plan produced no YAML file to download"
        : `the plan has no file named ${download}`,
      download === undefined ? undefined : { file: download },
    );
  }
  sendMountPlanFile(response, file);
  return true;
}
