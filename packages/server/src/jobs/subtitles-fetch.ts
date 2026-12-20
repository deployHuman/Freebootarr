/**
 * The scheduled subtitle fetch: backfills missing sidecars for imported films
 * and TV episodes through the same core service the HTTP route and the
 * post-import hook use.
 */

import {
  CONFIG,
  OPERATION_OUTCOME,
  fetchSubtitles,
  type JobContext,
  type JobHandler,
} from "@freebootarr/core";
import { subtitleProviderSource } from "../subtitles-deps.js";

export interface SubtitleFetchJobSummary {
  readonly wired: boolean;
  readonly reason?: string;
  readonly scanned: number;
  readonly planned: number;
  readonly written: number;
  readonly skipped: number;
  readonly refused: number;
  readonly failed: number;
  readonly providers: readonly string[];
}

export function createSubtitlesFetchHandler(): JobHandler {
  return async (context: JobContext): Promise<SubtitleFetchJobSummary> => {
    const source = subtitleProviderSource();
    if (source.providers.size === 0) {
      const reason = source.unavailable[0]?.reason ?? "no subtitle provider is configured";
      return {
        wired: false,
        reason,
        scanned: 0,
        planned: 0,
        written: 0,
        skipped: 0,
        refused: 0,
        failed: 0,
        providers: [],
      };
    }
    const report = await fetchSubtitles(
      {
        actor: "job:subtitles-fetch",
        dryRun: false,
        limit: CONFIG.subtitles.maxPerRun.default,
        maxDownloads: CONFIG.subtitles.maxPerRun.default,
      },
      {
        providers: source.providers,
        unavailable: source.unavailable,
        providerOrder: source.providerOrder,
        now: () => new Date(context.now).toISOString(),
      },
    );
    for (const item of report.items) {
      if (item.outcome === OPERATION_OUTCOME.failed) {
        context.log.warn("a subtitle fetch failed", {
          mediaPath: item.mediaPath,
          language: item.language,
          code: item.code,
          reason: item.reason,
        });
      }
    }
    return {
      wired: report.enabled,
      ...(report.reason === null ? {} : { reason: report.reason }),
      scanned: report.scanned,
      planned: report.planned,
      written: report.written,
      skipped: report.skipped,
      refused: report.refused,
      failed: report.failed,
      providers: report.providers,
    };
  };
}
