/**
 * Subtitle fetch run: resolve settings, targets and providers, journal the run
 * and fold each target/language attempt into the report.
 */

import { randomUUID } from "node:crypto";

import { CONFIG } from "../../config/index.js";
import { OPERATION_OUTCOME } from "../../domain.js";
import { appendEvent } from "../../events/stream.js";
import {
  finishSubtitleRun,
  insertSubtitleRun,
  insertSubtitleWrite,
} from "../../persist/subtitles.js";
import { effectiveSettings } from "../../settings.js";
import { attemptSubtitleTarget, existingSidecarFor, type SubtitleAttemptState } from "./apply.js";
import { orderedProviders, selectedLanguages } from "./providers.js";
import { collectSubtitleTargets } from "./targets.js";
import type { SubtitleTarget } from "./types.js";
import {
  SUBTITLE_REFUSED_EVENT,
  SUBTITLE_WRITTEN_EVENT,
  type SubtitleFetchItem,
  type SubtitleFetchOptions,
  type SubtitleFetchReport,
  type SubtitleServiceOptions,
} from "./types.js";
import { SUBTITLE_RUN_STATE } from "../types.js";

export async function fetchSubtitles(
  options: SubtitleFetchOptions,
  service: SubtitleServiceOptions,
): Promise<SubtitleFetchReport> {
  const settings = (service.readSettings ?? effectiveSettings)();
  const now = service.now ?? (() => new Date().toISOString());
  const dryRun = options.dryRun !== false;
  const writeEnabled = settings.subtitles.write === true;
  const providers = orderedProviders(service, settings);
  const languages = selectedLanguages(options, settings);
  const allTargets = collectSubtitleTargets(
    {
      ...(options.catalogKeys === undefined ? {} : { catalogKeys: options.catalogKeys }),
      ...(options.mediaPaths === undefined ? {} : { mediaPaths: options.mediaPaths }),
      ...(options.mediaType === undefined ? {} : { mediaType: options.mediaType }),
    },
    settings,
  );
  const unavailable = [...(service.unavailable ?? [])];
  const baseReport = {
    dryRun,
    enabled: settings.subtitles.enabled,
    writeEnabled,
    scanned: allTargets.length,
    providers: providers.map((provider) => provider.id),
    unavailable,
    languages,
  };
  const emptyReport = (reason: string): SubtitleFetchReport => ({
    ...baseReport,
    runId: null,
    planned: 0,
    written: 0,
    skipped: 0,
    refused: 0,
    failed: 0,
    items: [],
    reason,
  });
  if (!settings.subtitles.enabled) return emptyReport("subtitles.enabled is off");
  if (providers.length === 0) return emptyReport("no subtitle provider is configured");

  const startedAt = now();
  const runId = randomUUID();
  const journaled = dryRun ? null : insertSubtitleRun({
    id: runId,
    actor: options.actor,
    dryRun: false,
    startedAt,
    summary: { state: SUBTITLE_RUN_STATE.running },
  });
  const items: SubtitleFetchItem[] = [];
  const maxDownloads = Math.max(0, Math.trunc(options.maxDownloads ?? CONFIG.subtitles.maxPerRun.default));
  const state: SubtitleAttemptState = { downloads: 0 };
  let planned = 0;
  let written = 0;
  let skipped = 0;
  let refused = 0;
  let failed = 0;

  // Already-present sidecars are not work. Skip them before the limit applies,
  // or a fixed page of finished files would fill every run and the backfill
  // would never reach the files that still need a subtitle.
  const targetLimit = options.limit === undefined ? undefined : Math.max(1, Math.trunc(options.limit));
  let actionableOffset = Math.max(0, Math.trunc(options.offset ?? 0));
  const targets: SubtitleTarget[] = [];
  let examined = 0;
  for (const target of allTargets) {
    if (targetLimit !== undefined && targets.length >= targetLimit) break;
    examined += 1;
    const sidecars = await Promise.all(
      languages.map((language) => existingSidecarFor(target.mediaPath, language)),
    );
    if (sidecars.every((sidecar) => sidecar !== null)) {
      skipped += languages.length;
      continue;
    }
    if (actionableOffset > 0) {
      actionableOffset -= 1;
      continue;
    }
    targets.push(target);
  }

  const record = (item: SubtitleFetchItem): void => {
    items.push(item);
    if (item.outcome === OPERATION_OUTCOME.planned) planned += 1;
    else if (item.outcome === OPERATION_OUTCOME.written) written += 1;
    else if (item.outcome === OPERATION_OUTCOME.refused) refused += 1;
    else failed += 1;
    if (journaled !== null && item.outcome !== OPERATION_OUTCOME.planned) {
      insertSubtitleWrite({
        runId: journaled.id,
        catalogKey: item.catalogKey,
        mediaType: item.mediaType,
        mediaPath: item.mediaPath,
        language: item.language,
        flags: "",
        provider: item.provider,
        providerFileId: item.providerFileId,
        targetPath: item.targetPath,
        backupPath: item.backupPath,
        sha256: null,
        bytes: item.bytes,
        outcome: item.outcome,
        code: item.code,
        reason: item.reason,
        at: now(),
      });
      if (
        item.outcome === OPERATION_OUTCOME.written ||
        item.outcome === OPERATION_OUTCOME.refused
      ) {
        appendEvent({
          type:
            item.outcome === OPERATION_OUTCOME.written
              ? SUBTITLE_WRITTEN_EVENT
              : SUBTITLE_REFUSED_EVENT,
          actor: options.actor,
          at: now(),
          mediaType: item.mediaType,
          subjectKind: item.mediaType === "movie" ? "movie" : "series",
          subjectId: item.catalogKey,
          runId: journaled.id,
          payload: {
            mediaPath: item.mediaPath,
            language: item.language,
            provider: item.provider,
            targetPath: item.targetPath,
            code: item.code,
            reason: item.reason,
            backupPath: item.backupPath,
          },
        });
      }
    }
  };

  const recordWritten = (item: SubtitleFetchItem): void => {
    items.push(item);
    written += 1;
  };

  const recordSkipped = (): void => {
    skipped += 1;
  };

  for (const target of targets) {
    for (const language of languages) {
      await attemptSubtitleTarget(target, language, {
        options,
        settings,
        service,
        providers,
        dryRun,
        writeEnabled,
        maxDownloads,
        state,
        now,
        journaledId: journaled?.id ?? null,
        record,
        recordWritten,
        recordSkipped,
      });
    }
  }

  const summary = {
    scanned: examined,
    planned,
    written,
    skipped,
    refused,
    failed,
  };
  if (journaled !== null) {
    finishSubtitleRun({ id: journaled.id, finishedAt: now(), summary });
  }
  return {
    ...baseReport,
    scanned: examined,
    runId: journaled?.id ?? null,
    planned,
    written,
    skipped,
    refused,
    failed,
    items,
    reason: items.length === 0 ? "no subtitle targets needed a lookup" : null,
  };
}
