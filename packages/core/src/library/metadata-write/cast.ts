/**
 * Cast headshot target resolution in the shared `.actors` folder.
 *
 * Names are plain actor names, so two different people with the same name — or
 * an actor whose photo changed — can meet at one target. An existing file with
 * the same bytes is reused; a different image gets a TMDb id suffix instead of
 * overwriting a headshot another title's NFO still points at.
 *
 * Only "same bytes" and "exists" are needed here. A file whose size differs
 * from the candidate's bounded length is different without being read, so a
 * huge or sparse file in `.actors` never becomes an allocation.
 */

import { promises as fs } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

import { CONFIG } from "../../config/index.js";
import { SAFE_READ_FLAGS } from "../../fs/lstat.js";
import { mapBounded } from "../../concurrency.js";
import type { MediaType } from "../../domain.js";
import { mediaCastImages } from "../../media/index.js";
import type { SubjectMetadataRecord } from "../catalog.js";
import type { ScreenCastMember } from "../../metadata/screen.js";
import type { ScreenCastImages, Settings } from "../../settings.js";
import { castThumbUrl, mediaServerPath, planCastImages, type CastImagePlan } from "../metadata-nfo.js";
import { planWrite, skip } from "./target.js";
import {
  METADATA_WRITE_ACTION,
  type MetadataWriteCachedArtwork,
  type PlannedOp,
  type ResolvedRoot,
  type SubjectPlanInput,
} from "./types.js";

type ExistingMatch = "missing" | "same" | "different";

function isMissingError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

async function existingMatch(file: string, bytes: Uint8Array): Promise<ExistingMatch> {
  let handle: FileHandle | undefined;
  try {
    handle = await fs.open(file, SAFE_READ_FLAGS);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== bytes.byteLength) return "different";
    // The candidate is already bounded by the fetched artwork cap, so reading
    // at most this many bytes into the same-sized buffer cannot grow the
    // allocation even if the file on disk is replaced after the stat.
    const existing = Buffer.allocUnsafe(bytes.byteLength);
    let offset = 0;
    while (offset < bytes.byteLength) {
      const chunk = await handle.read(existing, offset, bytes.byteLength - offset, offset);
      if (chunk.bytesRead === 0) return "different";
      offset += chunk.bytesRead;
    }
    const probe = Buffer.allocUnsafe(1);
    const extra = await handle.read(probe, 0, 1, offset);
    if (extra.bytesRead > 0) return "different";
    return existing.equals(bytes) ? "same" : "different";
  } catch (error) {
    return handle === undefined && isMissingError(error) ? "missing" : "different";
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function existingRegularFile(file: string): Promise<boolean> {
  try {
    const stat = await fs.stat(file);
    return stat.isFile();
  } catch {
    return false;
  }
}

function suffixedActorFileName(baseFileName: string, tag: string): string {
  const extension = path.extname(baseFileName);
  const stem = baseFileName.slice(0, baseFileName.length - extension.length);
  return `${stem} (${tag})${extension}`;
}

async function disambiguatedActorFileName(
  actorDirectory: string,
  entry: CastImagePlan,
  bytes: Uint8Array,
): Promise<string> {
  if (entry.member.id !== null) {
    return suffixedActorFileName(entry.baseFileName, entry.member.id);
  }
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = suffixedActorFileName(entry.baseFileName, String(suffix));
    const match = await existingMatch(path.join(actorDirectory, candidate), bytes);
    if (match === "missing" || match === "same") return candidate;
  }
  return suffixedActorFileName(entry.baseFileName, String(Date.now()));
}

export async function resolveCastTargets(
  castPlan: readonly CastImagePlan[],
  thumbnails: readonly (MetadataWriteCachedArtwork | null)[],
  actorDirectory: string,
): Promise<Map<ScreenCastMember, string>> {
  const targets = new Map<ScreenCastMember, string>();
  for (const [index, entry] of castPlan.entries()) {
    const artwork = thumbnails[index] ?? null;
    let fileName = entry.fileName;
    if (fileName === entry.baseFileName) {
      const basePath = path.join(actorDirectory, fileName);
      if (artwork !== null) {
        if ((await existingMatch(basePath, artwork.bytes)) === "different") {
          fileName = await disambiguatedActorFileName(
            actorDirectory,
            entry,
            artwork.bytes,
          );
        }
      } else if (entry.member.id !== null && (await existingRegularFile(basePath))) {
        const candidate = suffixedActorFileName(entry.baseFileName, entry.member.id);
        if (await existingRegularFile(path.join(actorDirectory, candidate))) {
          fileName = candidate;
        }
      }
    }
    targets.set(entry.member, path.join(actorDirectory, fileName));
  }
  return targets;
}

export interface CastContext {
  readonly mode: ScreenCastImages;
  readonly plan: readonly CastImagePlan[];
  readonly thumbnails: readonly (MetadataWriteCachedArtwork | null)[];
  readonly targets: Map<ScreenCastMember, string>;
}

export async function prepareCast(
  input: SubjectPlanInput,
  metadata: SubjectMetadataRecord,
  mediaSettings: Settings,
  actorDirectory: string,
): Promise<CastContext> {
  const configuredCast = mediaCastImages(input.group.mediaType, mediaSettings);
  // An artwork-disabled write writes no image files, so a local NFO keeps
  // pointing at the provider URL rather than a file the run did not create.
  const mode: ScreenCastImages =
    configuredCast === "local" && !input.includeArtwork ? "remote" : configuredCast;
  // One shared folder at the library root: the same actor appears in many
  // titles, so storing the headshot once keeps it reused instead of copied.
  const plan = mode === "local" ? planCastImages(metadata) : [];
  const thumbnails =
    mode === "local" && plan.length > 0
      ? await mapBounded(
          plan,
          CONFIG.artwork.fetchConcurrency.default,
          async (entry) => {
            try {
              return await input.readArtwork(entry.ref);
            } catch {
              return null;
            }
          },
        )
      : [];
  const targets =
    mode === "local"
      ? await resolveCastTargets(plan, thumbnails, actorDirectory)
      : new Map<ScreenCastMember, string>();
  return { mode, plan, thumbnails, targets };
}

export function actorThumbFor(
  cast: CastContext,
  rootReal: string,
  castImagesPath: string,
): (member: ScreenCastMember) => string | null {
  if (cast.mode === "local") {
    return (member: ScreenCastMember): string | null => {
      const targetPath = cast.targets.get(member);
      if (targetPath === undefined) return null;
      return mediaServerPath(rootReal, targetPath, castImagesPath);
    };
  }
  if (cast.mode === "remote") return castThumbUrl;
  return (): string | null => null;
}

export interface CastOpInput {
  readonly catalogKey: string;
  readonly mediaType: MediaType;
  readonly name: string;
  readonly root: ResolvedRoot;
  readonly dryRun: boolean;
  readonly metadataMode: "overwrite" | "fill-missing";
}

export async function planCastOps(
  input: CastOpInput,
  cast: CastContext,
  ops: PlannedOp[],
): Promise<void> {
  for (const [index, entry] of cast.plan.entries()) {
    const targetPath = cast.targets.get(entry.member);
    if (targetPath === undefined) continue;
    const slotBase = {
      catalogKey: input.catalogKey,
      mediaType: input.mediaType,
      name: input.name,
      kind: "actor" as const,
      targetPath,
      root: input.root.real,
    };
    const artwork = cast.thumbnails[index] ?? null;
    if (artwork === null) {
      // A preview reads the cache only; the apply fetches the missing
      // headshot, so a preview lists it as planned without bytes.
      ops.push(
        input.dryRun
          ? {
              ...slotBase,
              action: METADATA_WRITE_ACTION.write,
              code: null,
              message: null,
              bytes: null,
              sha256: null,
              before: null,
              replacesExisting: false,
            }
          : skip(
              slotBase,
              "artwork-not-cached",
              `the headshot for ${entry.member.name} could not be read or fetched`,
            ),
      );
      continue;
    }
    ops.push(await planWrite(slotBase, input.root, artwork.bytes, targetPath, input.metadataMode));
  }
}
