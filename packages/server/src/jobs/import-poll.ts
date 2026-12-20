/**
 * The import-poll job handler: a finished grab with a linked decision becomes
 * a placed, recorded, committed import.
 */

import path from "node:path";
import {
  ClientError,
  CLIENT_STATE,
  DOWNLOAD_STATE,
  GRAB_END_REASON,
  IMPORT_OUTSIDE_MATCH_EVENT,
  IMPORT_REFUSED_EVENT,
  fetchSubtitles,
  isDownloadedGrabState,
  isOutsideMatchWanted,
  isVideoPath,
  normaliseTorrentHash,
  releaseNameMatchesWanted,
  selectDecisionReleaseHashes,
  syncOutsideMatches,
  type OutsideMatchInput,
  SqlImportStore,
  catalogKeyOf,
  effectiveSettings,
  enqueueMusicEnrichment,
  getDecision,
  heldRetentionDays,
  isWithinRoot,
  libraryRoots,
  messageOf,
  recordMusicDiscoveryAddition,
  resumePlacedImport,
  seedingGoalMet,
  sweepHeldCopies,
  type ClientItem,
  type DownloadClient,
  type GrabRecord,
  type OutsideMatchHow,
  type ImportCandidate,
  type ImportRequest,
  type JobContext,
  type JobHandler,
} from "@freebootarr/core";
import { downloadClients, type AcquisitionDeps } from "../acquisition.js";
import { importLibraryRoot, runImport } from "../import-service.js";
import { adoptOutsideMatch } from "../outside-adopt.js";
import { IMPORT_NAMING_FALLBACK_EVENT, resolveImportTargets } from "../import-naming.js";
import { enrichScreenSubject, refreshMusicSubject } from "../screen-metadata.js";
import { subtitleProviderSource } from "../subtitles-deps.js";
import { defaultWantedStore } from "../wanted.js";

/** One grab's dry-run plan, reduced to the two counts a tick summary can hold. */
export interface ImportPollPlanView {
  readonly grabId: string;
  readonly steps: number;
  readonly refusals: number;
}

/** A grab whose import could not be completed, and why. */
export interface ImportPollFailureView {
  readonly grabId: string;
  readonly reason: string;
}

/** What one tick's `.held` sweep did; counts, because a silent delete is the bug. */
export interface ImportPollHeldSweepView {
  readonly removed: number;
  readonly kept: number;
  readonly refused: number;
  readonly warnings: number;
}

export interface ImportPollSummary {
  readonly wired: boolean;
  readonly reason?: string;
  /** Finished grabs that carry both a decision and a client item. */
  readonly candidates?: number;
  readonly imported: number;
  readonly refused: number;
  readonly skipped?: number;
  /** Present in dry-run mode only: what each candidate would place. */
  readonly plans?: readonly ImportPollPlanView[];
  readonly errors?: readonly ImportPollFailureView[];
  /** What the run's `.held` sweep did; absent when the sweep could not run. */
  readonly heldSweep?: ImportPollHeldSweepView;
  /** Finished client downloads matching a wanted item without an approved grab. */
  readonly outsideMatches?: number;
  /** Non-fatal failures, including a sweep failure; they never fail the tick. */
  readonly warnings?: readonly string[];
}

/**
 * A `placing` import older than this was interrupted between its intent and its
 * placement record. It is failed rather than resumed: bytes may already be in
 * the library under names the plan cannot prove, and a second placement is a
 * person's decision, not a tick's.
 */
const PLACING_GRACE_MS = 10 * 60_000;

/**
 * The retention window as the settings store resolves it.
 *
 * The value is a config-owned leaf, so `effectiveSettings()` already carries it
 * and `configDefaults()` supplies the default. The fallback is the code default
 * from `config/`, never a second number typed here: a settings row that is
 * absent is not a reason to invent a window.
 */


/**
 * The plan's candidates from what the client reports.
 *
 * A file-list name is relative to the downloader's save path. Keep that
 * namespace until import-service can map it; joining against the server's
 * root first could pick up an unrelated same-named file. Old clients that
 * report no save path keep the shared-mount fallback.
 */
function importFilesOf(item: ClientItem, downloadRoot: string): ImportCandidate[] {
  if (item.files.length > 0) {
    const savePath = item.savePath?.trim();
    return item.files.map((file) => ({
      relativeName: file.name,
      sourcePath: savePath
        ? `${savePath.replace(/\/+$/, "")}/${file.name}`
        : path.resolve(downloadRoot, file.name),
      sizeBytes: file.sizeBytes,
    }));
  }
  if (item.contentPath !== null && item.contentPath.length > 0) {
    return [
      {
        relativeName: path.posix.isAbsolute(item.contentPath)
          ? path.posix.basename(item.contentPath)
          : path.win32.basename(item.contentPath),
        sourcePath: item.contentPath,
        sizeBytes: 0,
      },
    ];
  }
  return [];
}

/**
 * The import poll: a finished grab with a linked decision becomes a placed,
 * recorded, committed import.
 *
 * This is where the pipeline used to stop. The grab manager advances a download
 * to `finished` and nothing reacted; now this tick plans the client's reported
 * files through the same composition the HTTP route uses — `runImport`, whose
 * recorder writes the intent before any byte moves, places, records the library
 * row under the grab's decision and commits. A refusal is an import row with its
 * reason code and an `import.refused` event, never a silent skip.
 *
 * The import row is the idempotency key: a grab with a row is skipped, whatever
 * its state, so a second tick cannot place a file twice. A `placing` row
 * older than the grace is failed and left for a person. A verified `placed`
 * row can finish recording without writing a file; unverified placements
 * and terminal refusals are never replayed
 * (Radarr/Radarr#11466, #9358; merged #11649).
 *
 * A committed import ends the grab with `cleaned`. With
 * `downloads.delete_files_after_import` on, the client is asked to delete its
 * copy only when the placed files are outside the download root and a torrent
 * has reached `downloads.seed_goal_ratio`; a client that cannot delete records
 * the refusal instead of pretending the files are gone.
 *
 * One bad grab never fails the tick: each is caught, the failure is in the
 * summary, and where an import row exists it is failed with the same reason.
 */
export function createImportPollHandler(deps: AcquisitionDeps): JobHandler {
  // One store for the handler's life. A second instance per tick would still
  // work against SQLite, but the idempotency rule is easier to trust when the
  // reader is the writer.
  const importStore = new SqlImportStore();

  const settleImported = async (
    decisionId: number,
    grabId: string,
    root: string,
    at: string,
    context: JobContext,
    placedPaths: readonly string[] = [],
  ): Promise<void> => {
    const decision = getDecision(decisionId);
    if (decision === null || decision.action !== "grab") return;
    const store = defaultWantedStore();
    let wantedId: string | null = null;
    let discoveryWanted: { readonly wantedId: string; readonly runId: string | null } | null = null;
    for (const item of store.listWhere(
      (entry) =>
        entry.mediaType === decision.mediaType &&
        entry.subjectKind === decision.subjectKind &&
        entry.subjectId === decision.subjectId &&
        entry.state === "grabbed",
    )) {
      if (item.origin === "discovery") {
        discoveryWanted ??= { wantedId: item.id, runId: item.runId };
      }
      try {
        store.setState(item.id, "imported", `imported by grab ${grabId}`, "job:import-poll");
        wantedId ??= item.id;
      } catch (error) {
        context.log.warn("a wanted item could not be marked imported", {
          wantedId: item.id,
          reason: messageOf(error),
        });
      }
    }
    if (decision.mediaType === "music") {
      const catalogKey = catalogKeyOf(decision.mediaType, decision.subjectKind, decision.subjectId);
      if (discoveryWanted !== null) {
        try {
          recordMusicDiscoveryAddition({
            decisionId,
            wantedId: discoveryWanted.wantedId,
            subjectId: decision.subjectId,
            discoveryRunId: discoveryWanted.runId,
            importedAt: at,
          });
        } catch (error) {
          context.log.warn("the discovery provenance of an imported album could not be recorded", {
            subjectId: decision.subjectId,
            wantedId: discoveryWanted.wantedId,
            reason: messageOf(error),
          });
        }
      }
      try {
        enqueueMusicEnrichment({
          catalogKey,
          subjectId: decision.subjectId,
          root,
          decisionId,
          wantedId,
          at,
        });
      } catch (error) {
        context.log.warn("the imported album could not be queued for music enrichment", {
          subjectId: decision.subjectId,
          reason: messageOf(error),
        });
      }
      // The tile's cover and tags come from the metadata cache, not from the
      // media server's view of the folder. Read the album's sidecar or
      // embedded art now instead of waiting for the nightly sweep.
      try {
        const refreshed = await refreshMusicSubject(catalogKey, { now: () => at });
        if (refreshed !== null) {
          context.log.info("music metadata refreshed after import", {
            catalogKey,
            refreshed: refreshed.written,
          });
        }
      } catch (error) {
        context.log.warn("music metadata refresh after import failed", {
          catalogKey,
          reason: messageOf(error),
        });
      }
    }
    if (decision.mediaType === "movie" || decision.mediaType === "tv") {
      try {
        const catalogKey = catalogKeyOf(decision.mediaType, decision.subjectKind, decision.subjectId);
        const enriched = await enrichScreenSubject(catalogKey, {
          actor: "job:import-poll",
          now: () => at,
        });
        if (enriched !== null) {
          context.log.info("screen metadata refreshed after import", {
            catalogKey,
            refreshed: enriched.refreshed.written,
            written: enriched.written?.written ?? 0,
            refused: enriched.written?.refused ?? 0,
          });
        }
      } catch (error) {
        context.log.warn("screen metadata enrichment after import failed", {
          subjectId: decision.subjectId,
          reason: messageOf(error),
        });
      }
      // Subtitle lookup follows the metadata refresh: ids are available now and
      // a provider error is a warning on the tick, never an import failure.
      const subtitlePaths = placedPaths.filter(isVideoPath);
      if (subtitlePaths.length > 0) {
        const subtitleSettings = effectiveSettings();
        if (
          subtitleSettings.subtitles.enabled &&
          subtitleSettings.subtitles.auto_fetch &&
          subtitleSettings.subtitles.write
        ) {
          const source = subtitleProviderSource();
          if (source.providers.size > 0) {
            try {
              const report = await fetchSubtitles(
                {
                  actor: "job:import-poll",
                  dryRun: false,
                  catalogKeys: [catalogKeyOf(decision.mediaType, decision.subjectKind, decision.subjectId)],
                  mediaPaths: subtitlePaths,
                  limit: subtitlePaths.length,
                },
                {
                  providers: source.providers,
                  unavailable: source.unavailable,
                  providerOrder: source.providerOrder,
                },
              );
              if (report.written > 0 || report.failed > 0 || report.refused > 0) {
                context.log.info("subtitle lookup after import", {
                  catalogKey: catalogKeyOf(decision.mediaType, decision.subjectKind, decision.subjectId),
                  written: report.written,
                  refused: report.refused,
                  failed: report.failed,
                  skipped: report.skipped,
                });
              }
            } catch (error) {
              context.log.warn("subtitle lookup after import failed", {
                subjectId: decision.subjectId,
                reason: messageOf(error),
              });
            }
          }
        }
      }
    }
  };

  return async (context: JobContext): Promise<ImportPollSummary> => {
    const settings = effectiveSettings();
    const downloadRoot = settings.import.download_root.trim();
    const destinations = [...new Set(Object.values(libraryRoots(settings)).filter(Boolean))];
    if (downloadRoot.length === 0 || destinations.length === 0) {
      // Not an error: an operator who has not named the roots has not asked for
      // an automated import, and a failed run every minute would be noise.
      return {
        wired: false,
        reason: "import roots are not configured",
        imported: 0,
        refused: 0,
      };
    }

    const resolved =
      deps.clients === undefined
        ? downloadClients(deps.service, deps.logger).clients
        : deps.clients;
    const clients = new Map<string, DownloadClient>(
      resolved.map((client): [string, DownloadClient] => [client.id, client]),
    );

    const plans: ImportPollPlanView[] = [];
    const errors: ImportPollFailureView[] = [];
    const warnings: string[] = [];
    const resolvedDownloadRoot = path.resolve(downloadRoot);

    // Finished downloads with no approved grab are matched to active wanted
    // items (by a recorded release hash, otherwise by the parsed release name).
    // Matching them adopts each match: an approved decision is recorded, the
    // existing unapproved grab is linked (or one is created), and the wanted
    // item moves to grabbed — so this tick's import loop below can place it.
    let outsideMatches: number | null = null;
    if (settings.import.match_outside_downloads) {
      try {
        const wantedItems = defaultWantedStore().listWhere((item) => isOutsideMatchWanted(item));
        const clientIds = [...clients.keys()];
        if (clientIds.length > 0 && wantedItems.length === 0) {
          syncOutsideMatches(clientIds, [], context.now);
          outsideMatches = 0;
        } else if (clientIds.length > 0) {
          const hashesBySubject = selectDecisionReleaseHashes(
            wantedItems.map((wanted) => wanted.subjectId),
          );
          const coveredIds = new Set<string>();
          const coveredHashes = new Set<string>();
          for (const grab of await deps.store.listGrabs()) {
            if (grab.decisionId === null || !isDownloadedGrabState(grab.state)) continue;
            if (grab.clientItemId === null) continue;
            coveredIds.add(grab.clientItemId.trim().toLowerCase());
            const hash = normaliseTorrentHash(grab.clientItemId);
            if (hash !== null) coveredHashes.add(hash);
          }
          const scanned: string[] = [];
          const found: OutsideMatchInput[] = [];
          const itemsByKey = new Map<string, ClientItem>();
          for (const [clientId, client] of clients) {
            let items: readonly ClientItem[];
            try {
              items = await client.list();
            } catch (error) {
              const message = `outside-downloads scan could not list client ${clientId}: ${messageOf(error)}`;
              warnings.push(message);
              context.log.warn(message);
              continue;
            }
            scanned.push(clientId);
            for (const item of items) {
              if (item.state !== CLIENT_STATE.finished) continue;
              const hash = normaliseTorrentHash(item.id);
              if (
                coveredIds.has(item.id.trim().toLowerCase()) ||
                (hash !== null && coveredHashes.has(hash))
              ) {
                continue;
              }
              for (const wanted of wantedItems) {
                const byHash =
                  hash !== null && (hashesBySubject.get(wanted.subjectId)?.has(hash) ?? false);
                if (!byHash && !releaseNameMatchesWanted(wanted, item.name)) continue;
                const matchedBy: OutsideMatchHow = byHash ? "hash" : "name";
                found.push({
                  clientId,
                  itemId: item.id,
                  itemName: item.name,
                  wantedId: wanted.id,
                  mediaType: wanted.mediaType,
                  subjectId: wanted.subjectId,
                  matchedBy,
                });
                itemsByKey.set(`${clientId}\u0000${item.id}`, item);
              }
            }
          }
          const wantedById = new Map(wantedItems.map((wanted) => [wanted.id, wanted]));
          const adopted = new Map<string, { readonly decisionId: number; readonly grabId: string }>();
          for (const match of found) {
            const wanted = wantedById.get(match.wantedId);
            const item = itemsByKey.get(`${match.clientId}\u0000${match.itemId}`);
            if (wanted === undefined || item === undefined) continue;
            try {
              const result = await adoptOutsideMatch({
                clientId: match.clientId,
                item,
                wanted,
                matchedBy: match.matchedBy,
                now: context.now,
                store: deps.store,
                wantedStore: defaultWantedStore(),
                actor: "job:import-poll",
              });
              adopted.set(`${match.clientId}\u0000${match.itemId}\u0000${match.wantedId}`, {
                decisionId: result.decisionId,
                grabId: result.grabId,
              });
              context.log.info("outside match approved for import", {
                clientId: match.clientId,
                itemId: match.itemId,
                wantedId: match.wantedId,
                grabId: result.grabId,
                decisionId: result.decisionId,
                matchedBy: match.matchedBy,
              });
            } catch (error) {
              const message = `outside match "${match.itemName}" could not be approved: ${messageOf(error)}`;
              warnings.push(message);
              context.log.warn(message);
            }
          }
          const synced = syncOutsideMatches(scanned, found, context.now);
          for (const match of synced.added) {
            const approval = adopted.get(
              `${match.clientId}\u0000${match.itemId}\u0000${match.wantedId}`,
            );
            context.emit(IMPORT_OUTSIDE_MATCH_EVENT, {
              clientId: match.clientId,
              itemId: match.itemId,
              itemName: match.itemName,
              wantedId: match.wantedId,
              subjectId: match.subjectId,
              mediaType: match.mediaType,
              matchedBy: match.matchedBy,
              ...(approval === undefined
                ? {}
                : { decisionId: approval.decisionId, grabId: approval.grabId }),
            });
          }
          outsideMatches = synced.active.length;
        }
      } catch (error) {
        const message = `the outside-downloads scan failed: ${messageOf(error)}`;
        warnings.push(message);
        context.log.warn(message);
      }
    }

    // The poll acts on finished grabs only, and `listActive` excludes the
    // terminal rows that can never finish any more. The history stays in the
    // store; this tick does not read it.
    const active = deps.store.listActive === undefined
      ? await deps.store.listGrabs()
      : await deps.store.listActive();
    const grabs = active.filter(
      (grab) =>
        grab.state === DOWNLOAD_STATE.finished &&
        grab.decisionId !== null &&
        grab.clientItemId !== null,
    );

    // One bounded query for the only question the poll asks: has this grab an
    // import already? `listImports` parsed every plan ever recorded to answer it.
    const byGrab = await importStore.latestForGrabs(grabs.map((grab) => grab.id));

    const summary = {
      wired: true,
      candidates: grabs.length,
      imported: 0,
      refused: 0,
      skipped: 0,
    };
    const markCleaned = async (grab: GrabRecord): Promise<void> => {
      const current = await deps.store.getGrab(grab.id);
      if (current === null || current.state === DOWNLOAD_STATE.cleaned) return;
      await deps.store.saveGrab({
        ...current,
        state: DOWNLOAD_STATE.cleaned,
        endReason: GRAB_END_REASON.imported,
        lastSeenAt: context.now,
      });
    };

    const cleanupImportedGrab = async (input: {
      readonly grab: GrabRecord;
      readonly client: DownloadClient;
      readonly item: ClientItem;
      readonly placedPaths: readonly string[];
      readonly context: JobContext;
      readonly warnings: string[];
    }): Promise<"waiting" | "done"> => {
      const { grab, client, item, placedPaths, warnings: localWarnings } = input;
      if (!settings.downloads.delete_files_after_import) {
        await markCleaned(grab);
        return "done";
      }
      if (
        placedPaths.length === 0 ||
        placedPaths.some((placed) => isWithinRoot(resolvedDownloadRoot, path.resolve(placed)))
      ) {
        const message = `keeping download files for grab ${grab.id}: a placed path is inside the download root`;
        localWarnings.push(message);
        context.log.warn(message);
        context.emit("import.cleanup_skipped", {
          grabId: grab.id,
          clientId: client.id,
          reason: "placed-path-in-download-root",
        });
        await markCleaned(grab);
        return "done";
      }
      if (
        client.protocol === "torrent" &&
        !seedingGoalMet(item.ratio, settings.downloads.seed_goal_ratio)
      ) {
        context.emit("import.cleanup_waiting", {
          grabId: grab.id,
          clientId: client.id,
          ratio: item.ratio,
          goal: settings.downloads.seed_goal_ratio,
        });
        return "waiting";
      }
      try {
        await client.remove(item.id, { deleteFiles: true });
        context.emit("import.files_deleted", {
          grabId: grab.id,
          clientId: client.id,
          itemId: item.id,
        });
        await markCleaned(grab);
        return "done";
      } catch (error) {
        const kind = ClientError.is(error) ? error.kind : "error";
        const message = `could not delete files for grab ${grab.id}: ${messageOf(error)}`;
        localWarnings.push(message);
        context.log.warn(message);
        context.emit("import.cleanup_refused", {
          grabId: grab.id,
          clientId: client.id,
          itemId: item.id,
          kind,
          message: messageOf(error),
        });
        if (kind === "unsupported" || kind === "rejected" || kind === "no-category") {
          await markCleaned(grab);
          return "done";
        }
        return "waiting";
      }
    };

    for (const grab of grabs) {
      if (context.signal.aborted) throw new Error("import poll aborted before the next grab");

      // The filter guarantees both, but the compiler cannot carry that through.
      const itemId = grab.clientItemId;
      const decisionId = grab.decisionId;
      if (itemId === null || decisionId === null) continue;

      const existing = byGrab.get(grab.id);
      if (existing !== undefined) {
        if (existing.state === "placed" && settings.import.mode === "apply") {
          try {
            const resumed = await resumePlacedImport(importStore, existing.id);
            if (resumed.status === "committed") {
              summary.imported += 1;
              await settleImported(
                decisionId,
                grab.id,
                importLibraryRoot(decisionId, settings),
                new Date(context.now).toISOString(),
                context,
              );
              const current = await deps.store.getGrab(grab.id);
              if (current !== null && current.state !== DOWNLOAD_STATE.cleaned) {
                await deps.store.saveGrab({
                  ...current,
                  state: DOWNLOAD_STATE.cleaned,
                  endReason: GRAB_END_REASON.imported,
                  lastSeenAt: context.now,
                });
              }
              continue;
            }
            if (resumed.status === "unverified") errors.push({ grabId: grab.id, reason: resumed.reason });
          } catch (error) {
            errors.push({ grabId: grab.id, reason: `could not finish recording the import: ${messageOf(error)}` });
          }
        }
        if (existing.state === "placing" && context.now - existing.updatedAt > PLACING_GRACE_MS) {
          try {
            await importStore.fail(existing.id, "interrupted before placement was recorded", {
              code: "interrupted",
            });
          } catch (error) {
            errors.push({
              grabId: grab.id,
              reason: `the interrupted import could not be failed: ${messageOf(error)}`,
            });
          }
        }
        if (existing.state === "committed" && settings.import.mode === "apply") {
          if (!settings.downloads.delete_files_after_import) {
            // A tick interrupted between the commit and the cleanup leaves the
            // grab `finished`; without this arm it would stay in the active
            // queue for ever. The import already placed the files, so there is
            // nothing to take.
            await markCleaned(grab);
          } else {
            const client = grab.clientId.length === 0 ? undefined : clients.get(grab.clientId);
            if (client !== undefined) {
              try {
                const item = await client.get(itemId);
                if (item !== null) {
                  const files = await importStore.getFiles(existing.id);
                  await cleanupImportedGrab({
                    grab,
                    client,
                    item,
                    placedPaths: files.map((file) => file.targetPath),
                    context,
                    warnings,
                  });
                }
              } catch (error) {
                errors.push({ grabId: grab.id, reason: messageOf(error) });
              }
            }
          }
        }
        summary.skipped += 1;
        continue;
      }

      const client = grab.clientId.length === 0 ? undefined : clients.get(grab.clientId);
      if (client === undefined) {
        // The grab was sent by a client that is no longer configured; the
        // download is still the client's, so there is nothing to read.
        summary.skipped += 1;
        continue;
      }
      const libraryRoot = importLibraryRoot(decisionId, settings);
      if (libraryRoot.length === 0) {
        errors.push({ grabId: grab.id, reason: "no library root is configured for this import" });
        continue;
      }

      try {
        const item = await client.get(itemId);
        if (item === null) {
          summary.skipped += 1;
          continue;
        }

        const files = importFilesOf(item, downloadRoot);
        if (files.length === 0) {
          summary.skipped += 1;
          continue;
        }

        const decision = getDecision(decisionId);
        // Naming runs inside the import service, after client path mappings and
        // unpacking have turned each candidate into a local file: reading tags
        // from the client's reported path (e.g. /mnt/truenas/...) found nothing
        // and fell back to the torrent's folder name.
        const resolveTargets = decision === null
          ? undefined
          : async (mappedFiles: readonly ImportCandidate[]) => {
              const naming = await resolveImportTargets({
                decision,
                settings,
                root: downloadRoot,
                files: mappedFiles,
              });
              for (const warning of naming.warnings) {
                const message = `grab ${grab.id}: ${warning}`;
                warnings.push(message);
                context.log.warn(message);
                context.emit(IMPORT_NAMING_FALLBACK_EVENT, { grabId: grab.id, message: warning });
              }
              return { targetFor: naming.targetFor };
            };

        const request: ImportRequest = {
          downloadRoot,
          libraryRoot,
          files,
          ...((item.files.length === 0 || item.savePath?.trim())
            ? { clientId: client.id }
            : {}),
          targetPath: (relativeName) => relativeName,
          mode: settings.import.mode,
          allowMove: settings.import.allow_move,
          allowSymlinkSource: settings.import.allow_symlink_source,
        };

        if (settings.import.mode !== "apply") {
          // The decision is passed in the dry run too: it is what lets the plan
          // show a replacement (hold + finalize) instead of a bare
          // `target-exists`. A dry run that hides the upgrade is a plan that
          // disagrees with the apply it previews.
          const outcome = await runImport({
            request,
            decisionId,
            source: "grab",
            providers: deps.service,
            settings,
            ...(resolveTargets === undefined ? {} : { resolveTargets }),
          });
          plans.push({
            grabId: grab.id,
            steps: outcome.planned.steps.length,
            refusals: outcome.refused.length,
          });
          // A dry run is not a placement: no import row, no library row.
          if (outcome.planned.steps.length === 0) summary.refused += 1;
          continue;
        }

        // The same composition the manual route uses. The grab id and the
        // source are the only things this caller adds; the intent row, the
        // placement record, the library rows and the commit are written by
        // `recordImport` for both entry points.
        const outcome = await runImport({
          request,
          decisionId,
          grabId: grab.id,
          source: "grab",
          store: importStore,
          providers: deps.service,
          settings,
          ...(resolveTargets === undefined ? {} : { resolveTargets }),
        });

        for (const refusal of outcome.refused) {
          context.emit(IMPORT_REFUSED_EVENT, {
            grabId: grab.id,
            importId: outcome.importId,
            path: refusal.path,
            code: refusal.code,
            message: refusal.message,
          });
        }

        if (outcome.failure === null) {
          summary.imported += 1;
          await settleImported(
            decisionId,
            grab.id,
            libraryRoot,
            new Date(context.now).toISOString(),
            context,
            outcome.placed.map((placement) => placement.path),
          );
          await cleanupImportedGrab({
            grab,
            client,
            item,
            placedPaths: outcome.placed.map((placement) => placement.path),
            context,
            warnings,
          });
        } else if (outcome.importState === "refused") {
          // A terminal refusal. The row keeps the code (`target-exists`,
          // `incomplete`, …), and the skip above sees the row next tick, so a
          // destination that already exists cannot be re-planned forever
          // (Radarr/Radarr#11466, #9358; merged #11649).
          summary.refused += 1;
        } else {
          errors.push({ grabId: grab.id, reason: outcome.failure.reason });
        }
      } catch (error) {
        // The row records its own settlement; a throw here means something
        // failed before the row existed, or outside the recorder's reach.
        errors.push({ grabId: grab.id, reason: messageOf(error) });
      }
    }

    // The sweep runs after the attempt, whatever its outcome: an upgrade that
    // just held a copy and a tick that placed nothing both leave the tree
    // needing the same pruning. A failure here is a warning, never a failed
    // import: the import already committed, and losing that record because a
    // cleanup could not stat a directory would be the worse trade.
    let heldSweep: ImportPollHeldSweepView | undefined;
    for (const destination of destinations) {
      try {
        const swept = await sweepHeldCopies(destination, {
          apply: settings.import.mode === "apply",
          retentionDays: heldRetentionDays(settings),
          now: () => context.now,
        });
        const counts = {
          removed: swept.removed.length,
          kept: swept.kept.length,
          refused: swept.refused.length,
          warnings: swept.warnings.length,
        };
        heldSweep = {
          removed: (heldSweep?.removed ?? 0) + counts.removed,
          kept: (heldSweep?.kept ?? 0) + counts.kept,
          refused: (heldSweep?.refused ?? 0) + counts.refused,
          warnings: (heldSweep?.warnings ?? 0) + counts.warnings,
        };
        warnings.push(...swept.warnings);
        if (counts.removed > 0 || counts.refused > 0 || counts.warnings > 0) {
          context.log.info("held copies swept", { ...counts });
          context.emit("import.held_sweep", { ...counts });
        }
        for (const entry of swept.refused) {
          context.log.warn("a held copy was refused by the sweep", {
            path: entry.path,
            target: entry.target,
            detail: entry.detail ?? "unknown",
          });
        }
      } catch (error) {
        const message = `the held-copy sweep failed: ${messageOf(error)}`;
        warnings.push(message);
        context.log.warn(message);
      }
    }

    return {
      ...summary,
      ...(plans.length === 0 ? {} : { plans }),
      ...(errors.length === 0 ? {} : { errors }),
      ...(heldSweep === undefined ? {} : { heldSweep }),
      ...(outsideMatches === null ? {} : { outsideMatches }),
      ...(warnings.length === 0 ? {} : { warnings }),
    };
  };
}

