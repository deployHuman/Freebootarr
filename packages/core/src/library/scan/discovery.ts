import { promises as fs } from "node:fs";
import path from "node:path";

import { enabledMediaTypes, libraryRootFor } from "../../media/index.js";
import { isMediaType, MEDIA_TYPES, type MediaType } from "../../domain.js";
import { effectiveSettings } from "../../settings.js";
import type { Settings } from "../../settings/specs.js";
import type {
  LibraryScanRequest,
  ScanRoot,
  ScanRootInput,
} from "../scan-types.js";
import type { LibraryScanDeps } from "./deps.js";
import { LibraryScanRequestError } from "./errors.js";
import { messageOf } from "../../errors.js";

export interface RootGroup {
  readonly realPath: string;
  readonly mediaTypes: readonly MediaType[];
}

export interface PreparedScan {
  readonly roots: readonly ScanRoot[];
  readonly groups: readonly RootGroup[];
  readonly mediaTypes: readonly MediaType[];
  readonly fingerprint: boolean;
  readonly warnings: readonly string[];
}

function typesOf(root: ScanRoot): MediaType {
  return root.mediaType;
}

async function statRoot(root: ScanRootInput): Promise<ScanRoot> {
  if (!isMediaType(root.mediaType)) {
    throw new LibraryScanRequestError(
      `root media type must be one of ${MEDIA_TYPES.join(", ")}`,
    );
  }
  if (typeof root.path !== "string" || !path.isAbsolute(root.path)) {
    throw new LibraryScanRequestError("a scan root must be an absolute path");
  }
  const resolved = path.resolve(root.path);
  try {
    const real = await fs.realpath(resolved);
    const stat = await fs.stat(real);
    if (!stat.isDirectory()) {
      return { path: resolved, mediaType: root.mediaType, realPath: null, error: "not a directory" };
    }
    return { path: resolved, mediaType: root.mediaType, realPath: real, error: null };
  } catch (error) {
    return {
      path: resolved,
      mediaType: root.mediaType,
      realPath: null,
      error: messageOf(error),
    };
  }
}

function requestedTypes(request: LibraryScanRequest, settings: Settings): readonly MediaType[] {
  if (request.mediaTypes !== undefined) {
    const rawMediaTypes: unknown = request.mediaTypes;
    if (!Array.isArray(rawMediaTypes) || rawMediaTypes.length === 0) {
      throw new LibraryScanRequestError("mediaTypes must be a non-empty array when supplied");
    }
    const enabled = new Set(enabledMediaTypes(settings));
    for (const type of request.mediaTypes) {
      if (!isMediaType(type)) {
        throw new LibraryScanRequestError(`media type must be one of ${MEDIA_TYPES.join(", ")}`);
      }
      if (!enabled.has(type)) {
        throw new LibraryScanRequestError(`media type ${type} is disabled in settings`);
      }
    }
    return [...new Set(request.mediaTypes)];
  }
  return enabledMediaTypes(settings);
}

export async function prepare(
  request: LibraryScanRequest,
  deps: LibraryScanDeps,
): Promise<PreparedScan> {
  const settings = deps.settings ?? effectiveSettings();
  const types = requestedTypes(request, settings);

  let roots: ScanRoot[];
  if (request.roots !== undefined) {
    if (!Array.isArray(request.roots) || request.roots.length === 0) {
      throw new LibraryScanRequestError("roots must be a non-empty array when supplied");
    }
    roots = await Promise.all(request.roots.map(statRoot));
  } else {
    roots = await Promise.all(
      types.map(async (mediaType) => {
        const configured = libraryRootFor(mediaType, settings);
        if (configured.trim().length === 0) {
          return {
            path: "",
            mediaType,
            realPath: null,
            error: `no library root is configured for ${mediaType}`,
          } satisfies ScanRoot;
        }
        return statRoot({ path: configured, mediaType });
      }),
    );
  }

  const byReal = new Map<string, MediaType[]>();
  for (const root of roots) {
    if (root.realPath === null) continue;
    const existing = byReal.get(root.realPath);
    if (existing === undefined) byReal.set(root.realPath, [root.mediaType]);
    else if (!existing.includes(root.mediaType)) existing.push(root.mediaType);
  }

  const warnings: string[] = [];
  for (const [realPath, shared] of byReal) {
    if (shared.length > 1) {
      warnings.push(`root-shared-between-media-types: ${realPath} (${shared.join(", ")})`);
    }
  }

  const fingerprintSetting = request.fingerprint ?? settings.library.fingerprint;
  const fingerprintWanted = fingerprintSetting && types.includes("music");
  let fingerprint = false;
  if (fingerprintWanted) {
    if (deps.fingerprint === undefined) {
      warnings.push("fingerprint-unavailable: no fingerprint provider is configured");
    } else {
      const available = await deps.fingerprint.available();
      if (available.ok) fingerprint = true;
      else warnings.push(`fingerprint-unavailable: ${available.reason}`);
    }
  }

  return {
    roots,
    groups: [...byReal.entries()].map(([realPath, mediaTypes]) => ({ realPath, mediaTypes })),
    mediaTypes: [...new Set(roots.map(typesOf))],
    fingerprint,
    warnings,
  };
}
