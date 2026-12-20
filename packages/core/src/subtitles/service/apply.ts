/**
 * Single-target/language attempt: resolve an existing sidecar, search and rank
 * providers, refuse unsafe or unsupported writes, then apply atomically and
 * journal/emit the outcome.
 */

import { promises as fs } from "node:fs";
import path from "node:path";

import { CONFIG } from "../../config/index.js";
import { OPERATION_OUTCOME } from "../../domain.js";
import { messageOf } from "../../errors.js";
import { appendEvent } from "../../events/stream.js";
import { lstatOrNullQuiet } from "../../fs/lstat.js";
import { isWithinRoot } from "../../import/guard.js";
import {
  finishSubtitleWrite,
  insertSubtitleWrite,
} from "../../persist/subtitles.js";
import type { Settings } from "../../settings/specs.js";
import { isExistingSubtitleFor, sidecarFlags, sidecarPathFor } from "../naming.js";
import type { SubtitleCandidate, SubtitleProvider } from "../types.js";
import { backupTarget, writeFileAtomic } from "./fs.js";
import { pickSubtitleFile, sha256Hex, validateSubtitleBytes } from "./payload.js";
import {
  buildRequest,
  enrichRequestFile,
  searchAllProviders,
} from "./providers.js";
import {
  SUBTITLE_WRITTEN_EVENT,
  type SubtitleFetchItem,
  type SubtitleFetchOptions,
  type SubtitleServiceOptions,
  type SubtitleTarget,
} from "./types.js";

export interface SubtitleAttemptState {
  downloads: number;
}

export interface SubtitleAttemptContext {
  readonly options: SubtitleFetchOptions;
  readonly settings: Settings;
  readonly service: SubtitleServiceOptions;
  readonly providers: readonly SubtitleProvider[];
  readonly dryRun: boolean;
  readonly writeEnabled: boolean;
  readonly maxDownloads: number;
  readonly state: SubtitleAttemptState;
  readonly now: () => string;
  readonly journaledId: string | null;
  readonly record: (item: SubtitleFetchItem) => void;
  readonly recordWritten: (item: SubtitleFetchItem) => void;
  readonly recordSkipped: () => void;
}

/** The sidecar already beside a media file for a language, or null. */
export async function existingSidecarFor(mediaPath: string, language: string): Promise<string | null> {
  let directory: string[] = [];
  try {
    directory = await fs.readdir(path.dirname(mediaPath));
  } catch {
    directory = [];
  }
  return isExistingSubtitleFor(directory, mediaPath, language);
}

function sidecarFlagsOf(candidate: SubtitleCandidate): { forced: boolean; hearingImpaired: boolean } {
  return { forced: candidate.forced, hearingImpaired: candidate.hearingImpaired };
}

export async function attemptSubtitleTarget(
  target: SubtitleTarget,
  language: string,
  ctx: SubtitleAttemptContext,
): Promise<void> {
  const {
    options,
    settings,
    service,
    providers,
    dryRun,
    writeEnabled,
    maxDownloads,
    state,
    now,
    journaledId,
    record,
    recordWritten,
    recordSkipped,
  } = ctx;
  const targetPath = sidecarPathFor(target.mediaPath, language);
  const baseItem = {
    catalogKey: target.catalogKey,
    mediaType: target.mediaType,
    mediaPath: target.mediaPath,
    language,
    targetPath,
    provider: null,
    providerFileId: null,
    score: null,
    reasons: [],
    releaseName: null,
    backupPath: null,
    bytes: null,
    remaining: null,
  } as const;

  const existing = await existingSidecarFor(target.mediaPath, language);
  if (existing !== null) {
    recordSkipped();
    return;
  }

  const request = await enrichRequestFile(buildRequest(target, language, settings), target.mediaPath);
  const found = await searchAllProviders(providers, request);
  if (found.candidates.length === 0) {
    record({
      ...baseItem,
      outcome: OPERATION_OUTCOME.refused,
      code: found.errors.length > 0 && found.errors.length === providers.length ? "provider-error" : "no-candidates",
      reason: found.errors.length > 0 ? found.errors.join("; ") : `no subtitle found for ${language}`,
    });
    return;
  }
  const top = found.candidates[0];
  if (top === undefined) return;
  const chosenFields = {
    provider: top.provider,
    providerFileId: top.providerFileId,
    score: top.score,
    reasons: top.reasons,
    releaseName: top.releaseName,
  } as const;
  if (top.score < CONFIG.subtitles.minScore.default) {
    record({
      ...baseItem,
      ...chosenFields,
      outcome: OPERATION_OUTCOME.refused,
      code: "below-threshold",
      reason: `best candidate score ${top.score} is below ${CONFIG.subtitles.minScore.default}`,
    });
    return;
  }
  const chosenTargetPath = sidecarPathFor(target.mediaPath, language, sidecarFlagsOf(top));
  if (dryRun) {
    record({
      ...baseItem,
      targetPath: chosenTargetPath,
      ...chosenFields,
      outcome: OPERATION_OUTCOME.planned,
      code: null,
      reason: null,
    });
    return;
  }
  if (!writeEnabled) {
    record({
      ...baseItem,
      targetPath: chosenTargetPath,
      ...chosenFields,
      outcome: OPERATION_OUTCOME.refused,
      code: "write-disabled",
      reason: "subtitles.write is off; preview or enable it first",
    });
    return;
  }
  if (state.downloads >= maxDownloads) {
    record({
      ...baseItem,
      targetPath: chosenTargetPath,
      ...chosenFields,
      outcome: OPERATION_OUTCOME.refused,
      code: "download-limit",
      reason: `the run already downloaded ${state.downloads} subtitle(s), the configured cap`,
    });
    return;
  }

  const root = target.libraryRoot.trim();
  if (root.length > 0 && !isWithinRoot(root, chosenTargetPath)) {
    record({
      ...baseItem,
      targetPath: chosenTargetPath,
      ...chosenFields,
      outcome: OPERATION_OUTCOME.refused,
      code: "unsafe-path",
      reason: "the sidecar path is outside the library root",
    });
    return;
  }

  const provider = service.providers.get(top.provider);
  if (provider === undefined) {
    record({
      ...baseItem,
      targetPath: chosenTargetPath,
      ...chosenFields,
      outcome: OPERATION_OUTCOME.failed,
      code: "provider-missing",
      reason: `provider ${top.provider} disappeared after the search`,
    });
    return;
  }
  try {
    const download = await provider.download(top);
    state.downloads += 1;
    const file = pickSubtitleFile(download);
    if (file === null || (file.format !== "srt" && !file.name.toLowerCase().endsWith(".srt"))) {
      record({
        ...baseItem,
        targetPath: chosenTargetPath,
        provider: top.provider,
        providerFileId: top.providerFileId,
        score: top.score,
        reasons: top.reasons,
        releaseName: top.releaseName,
        outcome: OPERATION_OUTCOME.refused,
        code: "unsupported-format",
        reason: "the download did not contain an SRT file",
        remaining: download.remaining,
      });
      return;
    }
    const validated = validateSubtitleBytes(file.bytes, file.name, CONFIG.subtitles.maxBytes.default);
    if (!validated.ok) {
      record({
        ...baseItem,
        targetPath: chosenTargetPath,
        provider: top.provider,
        providerFileId: top.providerFileId,
        score: top.score,
        reasons: top.reasons,
        releaseName: top.releaseName,
        outcome: OPERATION_OUTCOME.refused,
        code: "invalid-payload",
        reason: validated.reason,
        remaining: download.remaining,
      });
      return;
    }
    const bytes = new TextEncoder().encode(validated.text);
    const hash = await sha256Hex(bytes);
    let backupPath: string | null = null;
    const existingTarget = await lstatOrNullQuiet(chosenTargetPath);
    if (existingTarget !== null) {
      if (root.length === 0) {
        record({
          ...baseItem,
          targetPath: chosenTargetPath,
          provider: top.provider,
          providerFileId: top.providerFileId,
          score: top.score,
          reasons: top.reasons,
          releaseName: top.releaseName,
          outcome: OPERATION_OUTCOME.refused,
          code: "backup-failed",
          reason: "an existing sidecar cannot be backed up without a library root",
        });
        return;
      }
      backupPath = await backupTarget(root, chosenTargetPath, existingTarget.mtimeMs, existingTarget.size);
    }
    const writeRow = journaledId === null ? null : insertSubtitleWrite({
      runId: journaledId,
      catalogKey: target.catalogKey,
      mediaType: target.mediaType,
      mediaPath: target.mediaPath,
      language,
      flags: sidecarFlags(sidecarFlagsOf(top)),
      provider: top.provider,
      providerFileId: top.providerFileId,
      targetPath: chosenTargetPath,
      backupPath,
      sha256: hash,
      bytes: bytes.byteLength,
      outcome: OPERATION_OUTCOME.planned,
      code: null,
      reason: null,
      at: now(),
    });
    await writeFileAtomic(chosenTargetPath, bytes);
    if (writeRow !== null) {
      finishSubtitleWrite({
        id: writeRow.id,
        outcome: OPERATION_OUTCOME.written,
        code: null,
        reason: null,
      });
    }
    const writtenItem: SubtitleFetchItem = {
      ...baseItem,
      targetPath: chosenTargetPath,
      ...chosenFields,
      backupPath,
      bytes: bytes.byteLength,
      remaining: download.remaining,
      outcome: OPERATION_OUTCOME.written,
      code: null,
      reason: null,
    };
    recordWritten(writtenItem);
    if (journaledId !== null) {
      appendEvent({
        type: SUBTITLE_WRITTEN_EVENT,
        actor: options.actor,
        at: now(),
        mediaType: target.mediaType,
        subjectKind: target.mediaType === "movie" ? "movie" : "series",
        subjectId: target.catalogKey,
        runId: journaledId,
        payload: {
          mediaPath: target.mediaPath,
          language,
          provider: top.provider,
          targetPath: chosenTargetPath,
          backupPath,
          bytes: bytes.byteLength,
        },
      });
    }
  } catch (error) {
    record({
      ...baseItem,
      targetPath: chosenTargetPath,
      ...chosenFields,
      outcome: OPERATION_OUTCOME.failed,
      code: "download-failed",
      reason: messageOf(error),
    });
  }
}
