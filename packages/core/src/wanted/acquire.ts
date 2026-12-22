/**
 * The wanted -> search -> grab pass.
 *
 * `music-discovery` promotes releases to the wanted list; this module is the
 * missing link that searches the configured indexers for those wanted items,
 * records a decision for every candidate, picks the best approved release and
 * asks the guarded grab path to send it.
 *
 * The unit is one wanted item. A candidate that cannot prove it is the wanted
 * release (category, artist/title, known quality, seeders and the acquisition
 * ledger) is recorded as a rejected decision rather than silently dropped. A
 * dry run evaluates and reports without recording a decision, writing an
 * attempt or sending anything.
 *
 * The transport pieces are injected: the server supplies the tiered search
 * service and the guarded grab helper, while tests supply fakes. Core keeps
 * the matching, quality parsing, ledger and decision rules. Query building and
 * quality parsing live in `acquire-match.ts`, candidate evaluation and report
 * shaping in `acquire-evaluate.ts`, and the public shapes in `acquire-types.ts`;
 * this module keeps the run loop and re-exports the public names unchanged.
 */

import { randomUUID } from "node:crypto";

import { recordDecisions, type Decision } from "../decisions.js";
import type { MediaType } from "../domain.js";
import { DOWNLOAD_STATE } from "../downloads/types.js";
import { EVENT_TYPE } from "../events/types.js";
import { acquisitionEnabled } from "../media/index.js";
import { effectiveSettings } from "../settings.js";
import { loggerFor } from "../logs/root.js";
import { messageOf } from "../errors.js";
import {
  ACQUIRE_OUTCOME,
  type WantedAcquireDeps,
  type WantedAcquireItemReport,
  type WantedAcquireReport,
  type WantedAcquireSearchResult,
} from "./acquire-types.js";
import { WANTED_REASON, WANTED_STATE } from "./types.js";
import {
  candidatePreview,
  cooldownActive,
  evaluateCandidates,
  failedReport,
  journalAttempt,
  reportFromEvaluation,
  selectTargets,
  summarize,
  wantedAcquireFallbacksOf,
  wantedAcquireQueryOf,
  wantedAcquireSearchRequestOf,
  zeroTotals,
} from "./acquire-evaluate.js";

export type {
  MusicWantedQuery,
  ExtractedMusicQuality,
  MovieWantedQuery,
  ExtractedMovieQuality,
  TvWantedQuery,
  ExtractedTvQuality,
  TvReleaseFacts,
  WantedAcquireCandidateQuality,
} from "./acquire-match.js";
export {
  musicSearchQueryOf,
  musicReleaseMatches,
  extractMusicQuality,
  movieSearchQueryOf,
  movieReleaseYearOf,
  movieReleaseMatches,
  tvSearchQueryOf,
  tvReleaseMatches,
  tvQualityOf,
  tvReleaseFacts,
} from "./acquire-match.js";
export {
  candidatePreview,
  evaluateCandidates,
  wantedAcquireQueryOf,
  journalAttempt,
} from "./acquire-evaluate.js";
export type {
  WantedAcquireSearchResult,
  WantedAcquireGrabInput,
  WantedAcquireGrabResult,
  WantedAcquireDeps,
  WantedAcquireCandidateGrab,
  WantedAcquireCandidatePreview,
  WantedAcquireItemReport,
  WantedAcquireTotals,
  WantedAcquireReport,
} from "./acquire-types.js";

const ACQUISITION_MEDIA_TYPES: ReadonlySet<string> = new Set<MediaType>([
  "music",
  "movie",
  "tv",
]);

/**
 * Why an empty result is empty: every site answered with nothing, or some
 * refused/failed. Kept in the attempt detail so "searched and found nothing"
 * and "every site was down" are distinguishable without opening logs.
 */
function searchOutcomeNote(result: WantedAcquireSearchResult): string | null {
  const outcomes = result.outcomes ?? [];
  if (outcomes.length === 0) return null;
  const count = (status: string) => outcomes.filter((outcome) => outcome.status === status).length;
  const parts = [`${count("ok")} site${count("ok") === 1 ? "" : "s"} answered`];
  for (const [status, label] of [
    ["refused", "refused"],
    ["failed", "failed"],
    ["timeout", "timed out"],
  ] as const) {
    const n = count(status);
    if (n > 0) parts.push(`${n} ${label}`);
  }
  if (result.deadlineExceeded === true) parts.push("deadline exceeded");
  return parts.join(", ");
}

/**
 * Run one acquisition pass. Every per-item failure is contained in its report;
 * only an aborted signal or an invalid caller option rejects the run.
 */
export async function runWantedAcquire(deps: WantedAcquireDeps): Promise<WantedAcquireReport> {
  const settings = deps.settings ?? effectiveSettings();
  const now = deps.now;
  if (Number.isNaN(Date.parse(now))) throw new TypeError(`now is not a valid date: ${now}`);
  const runId = deps.runId ?? randomUUID();
  const dryRun = deps.dryRun === true;
  const actor = deps.actor ?? "job:wanted-acquire";
  const logger = deps.logger ?? loggerFor("wanted.acquire");
  const targets = selectTargets(deps, settings);
  const maxItems = settings.acquisition.auto.max_items_per_run;
  const maxGrabs = settings.acquisition.auto.max_grabs_per_run;
  const reports: WantedAcquireItemReport[] = [];
  let grabs = 0;
  let searched = 0;

  if (targets.length === 0) {
    return { wired: true, runId, dryRun, items: [], totals: zeroTotals() };
  }

  for (const wanted of targets) {
    if (deps.signal?.aborted) throw new Error("wanted acquisition aborted");
    if (wanted.state !== WANTED_STATE.wanted) {
      reports.push(
        failedReport(wanted, ACQUIRE_OUTCOME.skipped, `wanted item is ${wanted.state}, not wanted`),
      );
      continue;
    }
    if (!acquisitionEnabled(wanted.mediaType, settings)) {
      reports.push(
        failedReport(wanted, ACQUIRE_OUTCOME.skipped, `acquisition is off for ${wanted.mediaType}`),
      );
      continue;
    }
    if (!ACQUISITION_MEDIA_TYPES.has(wanted.mediaType)) {
      reports.push(
        failedReport(
          wanted,
          ACQUIRE_OUTCOME.skipped,
          `no acquisition adapter is wired for ${wanted.mediaType} yet`,
        ),
      );
      continue;
    }
    if (!dryRun && cooldownActive(wanted.id, settings, now, deps.force === true)) {
      reports.push(
        failedReport(
          wanted,
          ACQUIRE_OUTCOME.skipped,
          "waiting for the retry cooldown after the last attempt",
        ),
      );
      continue;
    }
    if (deps.hasActiveGrab !== undefined && (await deps.hasActiveGrab(wanted))) {
      reports.push(
        failedReport(wanted, ACQUIRE_OUTCOME.skipped, "a grab for this wanted item is already active"),
      );
      continue;
    }
    if (!dryRun && grabs >= maxGrabs) {
      reports.push(failedReport(wanted, ACQUIRE_OUTCOME.skipped, "per-run grab limit reached"));
      continue;
    }

    const query = wantedAcquireQueryOf(wanted);
    if (query === null) {
      const report = failedReport(
        wanted,
        ACQUIRE_OUTCOME.error,
        `the wanted subject name cannot be turned into a ${wanted.mediaType} query`,
      );
      if (!dryRun) {
        journalAttempt(wanted, now, runId, ACQUIRE_OUTCOME.error, { detail: report.reason });
      }
      reports.push(report);
      continue;
    }
    if (searched >= maxItems) {
      reports.push(failedReport(wanted, ACQUIRE_OUTCOME.skipped, "per-run item limit reached"));
      continue;
    }
    searched += 1;

    let searchResult: WantedAcquireSearchResult;
    try {
      searchResult = await deps.search(wantedAcquireSearchRequestOf(query, settings), {
        ...(deps.signal === undefined ? {} : { signal: deps.signal }),
      });
    } catch (error) {
      if (deps.signal?.aborted) throw new Error("wanted acquisition aborted");
      const reason = `search failed: ${messageOf(error)}`;
      logger.warn("wanted acquisition search failed", { wantedId: wanted.id, reason });
      if (!dryRun) {
        journalAttempt(wanted, now, runId, ACQUIRE_OUTCOME.error, { detail: reason });
      }
      reports.push(failedReport(wanted, ACQUIRE_OUTCOME.error, reason));
      continue;
    }
    if (deps.signal?.aborted) throw new Error("wanted acquisition aborted");

    let evaluation = evaluateCandidates(
      wanted,
      query,
      searchResult.candidates,
      settings,
      now,
      runId,
    );
    let searchEvidence = searchResult;
    if (evaluation.ranked.length === 0) {
      for (const fallback of wantedAcquireFallbacksOf(query, settings)) {
        try {
          const fallbackResult = await deps.search(fallback.request, {
            ...(deps.signal === undefined ? {} : { signal: deps.signal }),
          });
          if (deps.signal?.aborted) throw new Error("wanted acquisition aborted");
          const fallbackEvaluation = evaluateCandidates(
            wanted,
            fallback.query,
            fallbackResult.candidates,
            settings,
            now,
            runId,
          );
          // Keep the fallback's answer even when nothing was approved: its
          // rejections are the evidence for why the item is still wanted.
          if (fallbackEvaluation.candidates.length > 0) {
            evaluation = fallbackEvaluation;
            searchEvidence = fallbackResult;
          }
        } catch {
          if (deps.signal?.aborted) throw new Error("wanted acquisition aborted");
          // A failed fallback keeps the previous evaluation's no-match answer.
        }
        if (evaluation.ranked.length > 0) break;
      }
    }
    const winner = evaluation.ranked[0] ?? null;

    if (dryRun) {
      const preview = winner === null ? null : candidatePreview(winner);
      reports.push(
        reportFromEvaluation(
          wanted,
          evaluation,
          ACQUIRE_OUTCOME.preview,
          winner === null
            ? evaluation.candidates.length === 0
              ? "no search results"
              : "no approved candidate"
            : `would grab ${winner.candidate.origin.release.title}`,
          { selected: preview },
        ),
      );
      continue;
    }

    let decisionRows: Decision[] = [];
    if (evaluation.candidates.length > 0) {
      try {
        decisionRows = recordDecisions(evaluation.candidates.map((entry) => entry.decision));
      } catch (error) {
        const reason = `could not record decisions: ${messageOf(error)}`;
        logger.warn("wanted acquisition decision record failed", { wantedId: wanted.id, reason });
        journalAttempt(wanted, now, runId, ACQUIRE_OUTCOME.error, { detail: reason });
        reports.push(failedReport(wanted, ACQUIRE_OUTCOME.error, reason));
        continue;
      }
    }

    if (winner === null) {
      const siteNote = searchOutcomeNote(searchEvidence);
      const reason =
        evaluation.candidates.length === 0
          ? `the search returned no candidates${siteNote === null ? "" : ` (${siteNote})`}`
          : `no candidate was approved (${evaluation.candidates.length} evaluated)`;
      journalAttempt(wanted, now, runId, ACQUIRE_OUTCOME.noMatch, { detail: reason });
      logger.info("wanted acquisition found no approved release", {
        wantedId: wanted.id,
        candidateCount: evaluation.candidates.length,
      });
      reports.push(reportFromEvaluation(wanted, evaluation, ACQUIRE_OUTCOME.noMatch, reason));
      continue;
    }

    const winnerIndex = evaluation.candidates.findIndex(
      (entry) => entry.candidate.id === winner.candidate.id,
    );
    const winnerDecision = winnerIndex === -1 ? undefined : decisionRows[winnerIndex];
    if (winnerDecision === undefined) {
      const reason = "the approved candidate did not produce a decision row";
      journalAttempt(wanted, now, runId, ACQUIRE_OUTCOME.error, { detail: reason });
      reports.push(failedReport(wanted, ACQUIRE_OUTCOME.error, reason));
      continue;
    }
    if (deps.grab === undefined) {
      const reason = "no grab transport is wired for this run";
      journalAttempt(wanted, now, runId, ACQUIRE_OUTCOME.error, {
        decisionId: winnerDecision.id,
        detail: reason,
      });
      reports.push(
        reportFromEvaluation(wanted, evaluation, ACQUIRE_OUTCOME.error, reason, {
          decisionId: winnerDecision.id,
          selected: candidatePreview(winner),
        }),
      );
      continue;
    }

    const selectedPreview = candidatePreview(winner);
    const releaseIdentity = winnerDecision.release?.identity ?? null;
    try {
      const grabbed = await deps.grab({
        wanted,
        candidate: winner.candidate,
        decision: winnerDecision,
        runId,
      });
      const success = [DOWNLOAD_STATE.sent, DOWNLOAD_STATE.queued, DOWNLOAD_STATE.downloading].some(
        (state) => state === grabbed.state,
      );
      if (!success) {
        const reason = `the client did not accept the grab (state ${grabbed.state})`;
        journalAttempt(wanted, now, runId, ACQUIRE_OUTCOME.refused, {
          decisionId: winnerDecision.id,
          grabId: grabbed.grabId,
          releaseIdentity,
          detail: reason,
        });
        logger.warn("wanted acquisition grab was refused", {
          wantedId: wanted.id,
          grabId: grabbed.grabId,
          state: grabbed.state,
        });
        reports.push(
          reportFromEvaluation(wanted, evaluation, ACQUIRE_OUTCOME.refused, reason, {
            decisionId: winnerDecision.id,
            grabId: grabbed.grabId,
            release: selectedPreview.title,
            selected: selectedPreview,
          }),
        );
        continue;
      }

      grabs += 1;
      try {
        const current = deps.store.get(wanted.id);
        if (current !== null && current.state === WANTED_STATE.wanted) {
          deps.store.setState(
            wanted.id,
            WANTED_STATE.grabbed,
            `grabbed by ${actor}`,
            actor,
            WANTED_REASON["grabbed-by"],
          );
        }
      } catch (error) {
        logger.warn("wanted item state could not move to grabbed after send", {
          wantedId: wanted.id,
          reason: messageOf(error),
        });
      }
      journalAttempt(wanted, now, runId, ACQUIRE_OUTCOME.grabbed, {
        decisionId: winnerDecision.id,
        grabId: grabbed.grabId,
        releaseIdentity,
        detail: selectedPreview.title,
      });
      logger.info("wanted acquisition grabbed a release", {
        wantedId: wanted.id,
        subjectId: wanted.subjectId,
        decisionId: winnerDecision.id,
        grabId: grabbed.grabId,
        release: selectedPreview.title,
      });
      deps.emit?.(EVENT_TYPE.wantedAcquireGrabbed, {
        wantedId: wanted.id,
        subjectId: wanted.subjectId,
        decisionId: winnerDecision.id,
        grabId: grabbed.grabId,
        release: selectedPreview.title,
      });
      reports.push(
        reportFromEvaluation(wanted, evaluation, ACQUIRE_OUTCOME.grabbed, "grab sent", {
          decisionId: winnerDecision.id,
          grabId: grabbed.grabId,
          release: selectedPreview.title,
          selected: selectedPreview,
        }),
      );
    } catch (error) {
      const reason = `grab failed: ${messageOf(error)}`;
      journalAttempt(wanted, now, runId, ACQUIRE_OUTCOME.error, {
        decisionId: winnerDecision.id,
        releaseIdentity,
        detail: reason,
      });
      logger.warn("wanted acquisition grab failed", {
        wantedId: wanted.id,
        decisionId: winnerDecision.id,
        reason,
      });
      deps.emit?.(EVENT_TYPE.wantedAcquireFailed, {
        wantedId: wanted.id,
        subjectId: wanted.subjectId,
        decisionId: winnerDecision.id,
        reason,
      });
      reports.push(
        reportFromEvaluation(wanted, evaluation, ACQUIRE_OUTCOME.error, reason, {
          decisionId: winnerDecision.id,
          selected: selectedPreview,
        }),
      );
    }
  }

  return { wired: true, runId, dryRun, items: reports, totals: summarize(reports) };
}
