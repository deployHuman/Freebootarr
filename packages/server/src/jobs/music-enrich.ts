/**
 * The music-enrich job handler: claims queued albums and runs the resolve,
 * match, tag and sidecar pipeline according to the operator's switches.
 */

import { randomUUID } from "node:crypto";
import {
  CONFIG,
  MUSIC_ENRICH_STATUS,
  MUSIC_ENRICHMENT_STATUS,
  claimMusicEnrichment,
  effectiveSettings,
  emptyMusicEnrichCounts,
  enrichMusicAlbum,
  finishMusicEnrichment,
  isRetryableProviderError,
  musicEnrichDetail,
  musicEnrichProviderFromMetadata,
  providerOutageOf,
  releaseMusicEnrichmentClaim,
  selectDueMusicEnrichment,
  type JobContext,
  type JobHandler,
  type Logger,
  type MusicEnrichProvider,
  type MusicEnrichResult,
  type ProviderBlockReason,
  type Settings,
} from "@freebootarr/core";
import { convertMusicArtwork } from "../library-catalog.js";
import { musicBrainzEnrichSource } from "../music-enrich-provider.js";
import { refreshMusicSubject } from "../screen-metadata.js";

const MUSIC_ENRICH_SETTLED_EVENT = "music.enrich.settled";

export interface MusicEnrichHandlerOptions {
  readonly provider?: MusicEnrichProvider;
  readonly settings?: Settings;
  readonly now?: () => string;
  readonly logger?: Logger;
  readonly limit?: number;
  readonly actor?: string;
}

export interface MusicEnrichItemSummary {
  readonly catalogKey: string;
  readonly status: MusicEnrichResult["status"];
  readonly reason: string | null;
  readonly releaseMbid: string | null;
  readonly counts: MusicEnrichResult["counts"];
  /** Present when a transient provider failure was rescheduled instead of settled. */
  readonly retryAt?: string;
}

export interface MusicEnrichSummary {
  readonly wired: boolean;
  readonly reason?: string;
  readonly claimed: number;
  readonly done: number;
  readonly review: number;
  readonly skipped: number;
  readonly failed: number;
  readonly retrying: number;
  readonly items: readonly MusicEnrichItemSummary[];
}

function defaultMusicEnrichProvider(): { readonly provider: MusicEnrichProvider } | { readonly reason: string } {
  const resolved = musicBrainzEnrichSource();
  if ("reason" in resolved) return resolved;
  return {
    provider: musicEnrichProviderFromMetadata(resolved.provider, { convertImage: convertMusicArtwork }),
  };
}

/**
 * The scheduled music enrichment pass: claims queued albums and runs the
 * resolve, match, tag and sidecar pipeline according to the operator's
 * switches. Each album settles to done, review, skipped or failed with its
 * detail in the queue row so the dashboard and CLI can explain the outcome.
 */
export function createMusicEnrichHandler(
  options: MusicEnrichHandlerOptions = {},
): JobHandler {
  return async (context: JobContext): Promise<MusicEnrichSummary> => {
    const settings = options.settings ?? effectiveSettings();
    const now = options.now?.() ?? new Date(context.now).toISOString();
    const actor = options.actor ?? "job:music-enrich";
    const logger = options.logger ?? context.log;
    let provider = options.provider;
    if (provider === undefined) {
      const resolved = defaultMusicEnrichProvider();
      if ("reason" in resolved) {
        return { wired: false, reason: resolved.reason, claimed: 0, done: 0, review: 0, skipped: 0, failed: 0, retrying: 0, items: [] };
      }
      provider = resolved.provider;
    }
    const configuredLimit = settings.library.metadata_write_limit;
    const unsetLimit = CONFIG.library.enrichBatchLimit.default;
    const maxLimit = CONFIG.library.enrichBatchLimitMax.default;
    const limit =
      options.limit ??
      Math.max(1, Math.min(configuredLimit > 0 ? configuredLimit : unsetLimit, maxLimit));
    const maxAttempts = CONFIG.library.enrichMaxAttempts.default;
    const retryBaseMs = CONFIG.library.enrichRetryBaseMs.default;
    const retryMaxMs = CONFIG.library.enrichRetryMaxMs.default;
    const retryAtFor = (attempts: number, at: string): string | null => {
      if (attempts >= maxAttempts) return null;
      const nowMs = Date.parse(at);
      if (!Number.isFinite(nowMs)) return null;
      const delay = Math.min(retryMaxMs, retryBaseMs * 2 ** Math.max(0, attempts - 1));
      return new Date(nowMs + delay).toISOString();
    };
    // A provider outage is not charged to the album, so its retry uses the
    // first backoff step and does not consume an attempt.
    const busyRetryAt = (at: string): string | null => {
      const nowMs = Date.parse(at);
      if (!Number.isFinite(nowMs)) return null;
      return new Date(nowMs + retryBaseMs).toISOString();
    };
    const rows = selectDueMusicEnrichment(now, limit);
    const items: MusicEnrichItemSummary[] = [];
    let done = 0;
    let review = 0;
    let skipped = 0;
    let failed = 0;
    let retrying = 0;
    let claimed = 0;

    /**
     * Hand a claimed row back when the provider refused the transport.
     *
     * The album keeps its attempt count and is due again after one base
     * backoff step; the summary and event carry the refusal so the run history
     * says the provider was busy rather than that the album failed.
     */
    const handBackOnOutage = (
      catalogKey: string,
      runId: string,
      _outage: ProviderBlockReason,
      detail: {
        readonly reason: string | null;
        readonly releaseMbid: string | null;
        readonly counts: MusicEnrichItemSummary["counts"];
        readonly full: Record<string, unknown>;
      },
    ): MusicEnrichItemSummary => {
      const retryAt = busyRetryAt(now);
      releaseMusicEnrichmentClaim({
        catalogKey,
        runId,
        at: now,
        releaseMbid: detail.releaseMbid,
        lastError: detail.reason ?? "the provider was unavailable",
        nextAttemptAt: retryAt,
        detail: detail.full,
      });
      retrying += 1;
      const item: MusicEnrichItemSummary = {
        catalogKey,
        status: MUSIC_ENRICH_STATUS.failed,
        reason: detail.reason,
        releaseMbid: detail.releaseMbid,
        counts: detail.counts,
        ...(retryAt === null ? {} : { retryAt }),
      };
      items.push(item);
      context.emit(MUSIC_ENRICH_SETTLED_EVENT, {
        catalogKey,
        status: item.status,
        releaseMbid: item.releaseMbid,
        reason: item.reason,
        counts: item.counts,
        ...(retryAt === null ? {} : { retryAt }),
      });
      return item;
    };

    for (const row of rows) {
      if (context.signal.aborted) throw new Error("music enrichment aborted before the next album");
      const runId = randomUUID();
      const claimedRow = claimMusicEnrichment(row.catalog_key, runId, now);
      if (claimedRow === null) continue;
      claimed += 1;
      let result: MusicEnrichResult;
      try {
        result = await enrichMusicAlbum({
          catalogKey: row.catalog_key,
          root: row.root,
          settings,
          provider,
          dryRun: false,
          runId,
          actor,
          at: now,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const outage = providerOutageOf(error);
        if (outage !== null) {
          const item = handBackOnOutage(row.catalog_key, runId, outage, {
            reason: message,
            releaseMbid: row.release_mbid,
            counts: emptyMusicEnrichCounts(),
            full: { reason: message },
          });
          if (outage === "throttled") {
            // The provider named its wait and the queue has already deferred
            // by it, so one refusal says nothing about the next album.
            logger.warn("music enrichment moved on after the provider asked to wait", {
              catalogKey: row.catalog_key,
              reason: message,
              retryAt: item.retryAt ?? null,
            });
            continue;
          }
          // A degradation or a block is our own long pause: every further
          // request would wait on the queue, so this pass stops here.
          logger.warn("music enrichment stopped for this run after a provider outage", {
            catalogKey: row.catalog_key,
            reason: message,
            fault: outage,
            retryAt: item.retryAt ?? null,
          });
          break;
        }
        const retryAt = isRetryableProviderError(error)
          ? retryAtFor(claimedRow.attempts, now)
          : null;
        finishMusicEnrichment({
          catalogKey: row.catalog_key,
          status: retryAt === null ? MUSIC_ENRICHMENT_STATUS.failed : MUSIC_ENRICHMENT_STATUS.pending,
          at: now,
          lastError: message,
          nextAttemptAt: retryAt,
          detail: { reason: message },
          processed: retryAt === null,
        });
        if (retryAt === null) failed += 1;
        else retrying += 1;
        items.push({
          catalogKey: row.catalog_key,
          status: MUSIC_ENRICH_STATUS.failed,
          reason: message,
          releaseMbid: row.release_mbid,
          counts: emptyMusicEnrichCounts(),
          ...(retryAt === null ? {} : { retryAt }),
        });
        if (retryAt === null) {
          logger.error("music enrichment failed unexpectedly", {
            catalogKey: row.catalog_key,
            reason: message,
          });
        } else {
          logger.warn("music enrichment will retry after a provider failure", {
            catalogKey: row.catalog_key,
            reason: message,
            attempt: claimedRow.attempts,
            retryAt,
          });
        }
        continue;
      }

      const dbStatus =
        result.status === MUSIC_ENRICH_STATUS.done
          ? MUSIC_ENRICHMENT_STATUS.done
          : result.status === MUSIC_ENRICH_STATUS.review
            ? MUSIC_ENRICHMENT_STATUS.review
            : result.status === MUSIC_ENRICH_STATUS.skipped
              ? MUSIC_ENRICHMENT_STATUS.skipped
              : MUSIC_ENRICHMENT_STATUS.failed;
      const providerFailure =
        dbStatus === MUSIC_ENRICHMENT_STATUS.failed && result.retryable === true;
      const outage = providerFailure ? result.outage ?? null : null;
      if (outage !== null) {
        const item = handBackOnOutage(row.catalog_key, runId, outage, {
          reason: result.reason,
          releaseMbid: result.releaseMbid,
          counts: result.counts,
          full: musicEnrichDetail(result),
        });
        if (outage === "throttled") {
          logger.warn("music enrichment moved on after the provider asked to wait", {
            catalogKey: row.catalog_key,
            reason: result.reason,
            retryAt: item.retryAt ?? null,
          });
          continue;
        }
        logger.warn("music enrichment stopped for this run after a provider outage", {
          catalogKey: row.catalog_key,
          reason: result.reason,
          fault: outage,
          retryAt: item.retryAt ?? null,
        });
        break;
      }
      const retryAt = providerFailure ? retryAtFor(claimedRow.attempts, now) : null;
      finishMusicEnrichment({
        catalogKey: row.catalog_key,
        status: retryAt === null ? dbStatus : MUSIC_ENRICHMENT_STATUS.pending,
        at: now,
        releaseMbid: result.releaseMbid,
        lastError: dbStatus === MUSIC_ENRICHMENT_STATUS.done ? null : result.reason,
        nextAttemptAt: retryAt,
        detail: musicEnrichDetail(result),
        processed: retryAt === null,
      });
      if (retryAt !== null) retrying += 1;
      else if (dbStatus === MUSIC_ENRICHMENT_STATUS.done) {
        done += 1;
        // Enrichment may have written the cover sidecar and rewritten the
        // album tags; the catalog poster and title must follow without waiting
        // for the nightly metadata sweep.
        try {
          await refreshMusicSubject(row.catalog_key, { now: () => now });
        } catch (error) {
          logger.warn("the enriched album's catalog metadata could not be refreshed", {
            catalogKey: row.catalog_key,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
      } else if (dbStatus === MUSIC_ENRICHMENT_STATUS.review) review += 1;
      else if (dbStatus === MUSIC_ENRICHMENT_STATUS.skipped) skipped += 1;
      else failed += 1;
      items.push({
        catalogKey: row.catalog_key,
        status: result.status,
        reason: result.reason,
        releaseMbid: result.releaseMbid,
        counts: result.counts,
        ...(retryAt === null ? {} : { retryAt }),
      });
      if (retryAt === null) {
        logger.info("music enrichment album settled", {
          catalogKey: row.catalog_key,
          status: result.status,
          releaseMbid: result.releaseMbid,
          tagsWritten: result.counts.tagsWritten,
          artifactsWritten: result.counts.artifactsWritten,
          reason: result.reason,
        });
      } else {
        logger.warn("music enrichment will retry after a provider failure", {
          catalogKey: row.catalog_key,
          reason: result.reason,
          attempt: claimedRow.attempts,
          retryAt,
        });
      }
      context.emit(MUSIC_ENRICH_SETTLED_EVENT, {
        catalogKey: row.catalog_key,
        status: result.status,
        releaseMbid: result.releaseMbid,
        reason: result.reason,
        counts: result.counts,
        ...(retryAt === null ? {} : { retryAt }),
      });
    }

    return { wired: true, claimed, done, review, skipped, failed, retrying, items };
  };
}

