/**
 * The refresh walk: plan each subject, gather local evidence, fall back to the
 * provider, merge and write the record, and assemble the report. A single
 * provider refusal is terminal for the sweep, not a per-title warning.
 */

import { ProviderError } from "../../metadata/types.js";
import {
  cleanName,
  existingFacts,
  providerFromIds,
  providerFromSubjectId,
} from "../metadata-refresh-facts.js";
import { defaultLocalReaders, readLocal } from "./local.js";
import {
  lookupCoverArt,
  lookupFanart,
  readOnline,
  resolveScreenDetails,
} from "./provider.js";
import {
  buildSubjectRecord,
  mergeArtworkState,
  mergeProviderFields,
} from "./record.js";
import {
  countRefreshOutcome,
  createRefreshCounts,
  doneProgress,
  refreshItemOf,
  refreshReportOf,
  refreshSourceOf,
  startProgress,
} from "./report.js";
import { planSubjectRefresh } from "./subjects.js";
import type {
  MetadataRefreshDeps,
  MetadataRefreshItem,
  MetadataRefreshLocalReaders,
  MetadataRefreshOptions,
  MetadataRefreshReport,
  MetadataRefreshSource,
} from "./types.js";
import {
  recordRefreshAliases,
  recordReviewCandidates,
  writeRefreshRecord,
} from "./write.js";
import { messageOf } from "../../errors.js";

export async function refreshMetadata(
  deps: MetadataRefreshDeps,
  options: MetadataRefreshOptions,
): Promise<MetadataRefreshReport> {
  const readers: MetadataRefreshLocalReaders = deps.local ?? defaultLocalReaders();
  const subjects = deps.subjects(options.limit);
  const total = subjects.length;
  const items: MetadataRefreshItem[] = [];
  const counts = createRefreshCounts();
  const includeEpisodesForTv = options.includeEpisodes === true;

  for (const subject of subjects) {
    if (options.signal?.aborted === true) {
      // A partial answer, not a failure: what is written is written, and the
      // caller decides what to record. The counts below describe the work done.
      break;
    }
    const existing = deps.existing(subject.catalogKey);
    const plan = planSubjectRefresh(subject, existing, options, includeEpisodesForTv);
    if (plan.skip) {
      counts.skipped += 1;
      const skippedName = plan.existing.name || subject.name;
      items.push(
        refreshItemOf({
          subject,
          name: skippedName,
          source: "skipped",
          state: plan.existing.state,
          warnings: [],
        }),
      );
      options.onProgress?.(
        doneProgress({
          processed: items.length,
          total,
          subject,
          name: skippedName,
          source: "skipped",
          state: plan.existing.state,
          warnings: [],
        }),
      );
      continue;
    }

    options.onProgress?.(
      startProgress({
        processed: items.length,
        total,
        subject,
        name: subject.name,
      }),
    );
    try {
      const onlineAllowed = options.online !== false;
      const at = deps.now();
      const local = await readLocal(subject, readers);
      const previous = existingFacts(plan.existing);
      const fallback = cleanName(subject.name);
      const localProvider =
        providerFromIds(local.providerIds) ?? providerFromSubjectId(subject.subjectId);
      const title =
        local.title ??
        previous.name ??
        fallback.title ??
        subject.name;
      const year = local.year ?? previous.year ?? fallback.year;
      const online = onlineAllowed
        ? await readOnline(subject, title, year, localProvider, deps, options.matchFloor)
        : { details: null, candidates: [], review: false, warnings: [] };
      const details = online.details;
      const fanart = await lookupFanart(deps, local, details, onlineAllowed);
      const merged = mergeProviderFields({
        subject,
        local,
        details,
        previous,
        fallback,
        localProvider,
      });
      const coverArt = await lookupCoverArt(deps, subject, local, onlineAllowed);
      const artworkState = mergeArtworkState({
        local,
        details,
        coverArt,
        review: online.review,
        previous,
      });
      const screen = await resolveScreenDetails(
        deps,
        subject,
        details,
        includeEpisodesForTv,
        plan.wantedSeasons,
        options.force === true,
      );
      const record = buildSubjectRecord({
        subject,
        existing: plan.existing,
        local,
        details,
        screenDetails: screen.details,
        fanartArt: fanart.artwork,
        coverArt,
        merged,
        artworkState,
        at,
      });

      if (!options.dryRun) {
        writeRefreshRecord(deps, record);
        counts.written += 1;
        recordRefreshAliases(deps, {
          subject,
          local,
          chosenProvider: merged.chosenProvider,
          details,
          screenDetails: screen.details,
        });
        recordReviewCandidates(deps, {
          subject,
          online,
          local,
          title,
          year,
          at,
        });
      }

      const source: MetadataRefreshSource = refreshSourceOf(
        online.review,
        artworkState.state,
      );
      countRefreshOutcome(counts, source);

      const warnings = [
        ...local.warnings,
        ...online.warnings,
        ...fanart.warnings,
        ...screen.warnings,
      ];
      items.push(
        refreshItemOf({
          subject,
          name: merged.name,
          source,
          state: artworkState.state,
          warnings,
        }),
      );
      options.onProgress?.(
        doneProgress({
          processed: items.length,
          total,
          subject,
          name: merged.name,
          source,
          state: artworkState.state,
          warnings,
        }),
      );
    } catch (error) {
      if (ProviderError.is(error) && error.kind === "auth") throw error;
      counts.errors += 1;
      const warnings = [messageOf(error)];
      items.push(
        refreshItemOf({
          subject,
          name: subject.name,
          source: "error",
          state: "missing",
          warnings,
        }),
      );
      options.onProgress?.(
        doneProgress({
          processed: items.length,
          total,
          subject,
          name: subject.name,
          source: "error",
          state: "missing",
          warnings,
        }),
      );
    }
  }

  return refreshReportOf({
    dryRun: options.dryRun,
    items,
    counts,
  });
}
