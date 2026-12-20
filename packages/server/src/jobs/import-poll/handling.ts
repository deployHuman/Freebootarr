/**
 * Per-grab import handling for the import-poll job: the existing-row arms
 * (resume, interrupted placement, committed cleanup), the dry-run plan and
 * the apply that places, records and commits through `runImport`.
 */

import path from "node:path";
import {
  ClientError,
  EVENT_TYPE,
  DOWNLOAD_PROTOCOL,
  DOWNLOAD_STATE,
  GRAB_END_REASON,
  IMPORT_REFUSED_EVENT,
  IMPORT_SOURCE,
  IMPORT_STATE,
  type SqlImportStore,
  getDecision,
  isWithinRoot,
  messageOf,
  resumePlacedImport,
  seedingGoalMet,
  type ClientItem,
  type DownloadClient,
  type GrabRecord,
  type ImportCandidate,
  type ImportRequest,
  type JobContext,
} from "@freebootarr/core";
import type { AcquisitionDeps } from "../../acquisition.js";
import { importLibraryRoot, runImport } from "../../import-service.js";
import { IMPORT_NAMING_FALLBACK_EVENT, resolveImportTargets } from "../../import-naming.js";
import { importFilesOf } from "./selection.js";
import { settleImported } from "./settlement.js";
import type {
  ImportPollFailureView,
  ImportPollPlanView,
  ImportPollSettings,
} from "./types.js";

/**
 * A `placing` import older than this was interrupted between its intent and its
 * placement record. It is failed rather than resumed: bytes may already be in
 * the library under names the plan cannot prove, and a second placement is a
 * person's decision, not a tick's.
 */
const PLACING_GRACE_MS = 10 * 60_000;

/** The newest import row per grab, as `latestForGrabs` returns it. */
export type LatestImportRow = Awaited<
  ReturnType<SqlImportStore["latestForGrabs"]>
> extends ReadonlyMap<string, infer Row>
  ? Row
  : never;

/** The tick's mutable summary, accumulated by each processed grab. */
export interface ImportPollRunSummary {
  wired: true;
  candidates: number;
  imported: number;
  refused: number;
  skipped: number;
}

export interface ImportPollRunState {
  readonly deps: AcquisitionDeps;
  readonly importStore: SqlImportStore;
  readonly clients: ReadonlyMap<string, DownloadClient>;
  readonly settings: ImportPollSettings;
  readonly downloadRoot: string;
  readonly resolvedDownloadRoot: string;
  readonly summary: ImportPollRunSummary;
  readonly plans: ImportPollPlanView[];
  readonly errors: ImportPollFailureView[];
  readonly warnings: string[];
}

export async function markCleaned(
  store: AcquisitionDeps["store"],
  grab: GrabRecord,
  context: JobContext,
): Promise<void> {
  const current = await store.getGrab(grab.id);
  if (current === null || current.state === DOWNLOAD_STATE.cleaned) return;
  await store.saveGrab({
    ...current,
    state: DOWNLOAD_STATE.cleaned,
    endReason: GRAB_END_REASON.imported,
    lastSeenAt: context.now,
  });
}

export async function cleanupImportedGrab(input: {
  readonly store: AcquisitionDeps["store"];
  readonly settings: ImportPollSettings;
  readonly resolvedDownloadRoot: string;
  readonly grab: GrabRecord;
  readonly client: DownloadClient;
  readonly item: ClientItem;
  readonly placedPaths: readonly string[];
  readonly context: JobContext;
  readonly warnings: string[];
}): Promise<"waiting" | "done"> {
  const {
    store,
    settings,
    resolvedDownloadRoot,
    grab,
    client,
    item,
    placedPaths,
    context,
    warnings: localWarnings,
  } = input;
  const mark = (): Promise<void> => markCleaned(store, grab, context);
  if (!settings.downloads.delete_files_after_import) {
    await mark();
    return "done";
  }
  if (
    placedPaths.length === 0 ||
    placedPaths.some((placed) => isWithinRoot(resolvedDownloadRoot, path.resolve(placed)))
  ) {
    const message = `keeping download files for grab ${grab.id}: a placed path is inside the download root`;
    localWarnings.push(message);
    context.log.warn(message);
    context.emit(EVENT_TYPE.importCleanupSkipped, {
      grabId: grab.id,
      clientId: client.id,
      reason: "placed-path-in-download-root",
    });
    await mark();
    return "done";
  }
  if (
    client.protocol === DOWNLOAD_PROTOCOL.torrent &&
    !seedingGoalMet(item.ratio, settings.downloads.seed_goal_ratio)
  ) {
    context.emit(EVENT_TYPE.importCleanupWaiting, {
      grabId: grab.id,
      clientId: client.id,
      ratio: item.ratio,
      goal: settings.downloads.seed_goal_ratio,
    });
    return "waiting";
  }
  try {
    await client.remove(item.id, { deleteFiles: true });
    context.emit(EVENT_TYPE.importFilesDeleted, {
      grabId: grab.id,
      clientId: client.id,
      itemId: item.id,
    });
    await mark();
    return "done";
  } catch (error) {
    const kind = ClientError.is(error) ? error.kind : "error";
    const message = `could not delete files for grab ${grab.id}: ${messageOf(error)}`;
    localWarnings.push(message);
    context.log.warn(message);
    context.emit(EVENT_TYPE.importCleanupRefused, {
      grabId: grab.id,
      clientId: client.id,
      itemId: item.id,
      kind,
      message: messageOf(error),
    });
    if (kind === "unsupported" || kind === "rejected" || kind === "no-category") {
      await mark();
      return "done";
    }
    return "waiting";
  }
}

/**
 * Handle one finished grab with an approved decision. Every outcome is
 * recorded in `state` — imported, refused, skipped or an error — and one bad
 * grab never fails the tick.
 */
export async function processGrab(
  state: ImportPollRunState,
  grab: GrabRecord,
  existing: LatestImportRow | undefined,
  context: JobContext,
): Promise<void> {
  const {
    deps,
    importStore,
    clients,
    settings,
    downloadRoot,
    resolvedDownloadRoot,
    summary,
    plans,
    errors,
    warnings,
  } = state;
  const settleCleanup = (
    client: DownloadClient,
    item: ClientItem,
    placedPaths: readonly string[],
  ) =>
    cleanupImportedGrab({
      store: deps.store,
      settings,
      resolvedDownloadRoot,
      grab,
      client,
      item,
      placedPaths,
      context,
      warnings,
    });

  // The filter guarantees both, but the compiler cannot carry that through.
  const itemId = grab.clientItemId;
  const decisionId = grab.decisionId;
  if (itemId === null || decisionId === null) return;

  if (existing !== undefined) {
    if (existing.state === IMPORT_STATE.placed && settings.import.mode === "apply") {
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
          await markCleaned(deps.store, grab, context);
          return;
        }
        if (resumed.status === "unverified") errors.push({ grabId: grab.id, reason: resumed.reason });
      } catch (error) {
        errors.push({ grabId: grab.id, reason: `could not finish recording the import: ${messageOf(error)}` });
      }
    }
    if (existing.state === IMPORT_STATE.placing && context.now - existing.updatedAt > PLACING_GRACE_MS) {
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
    if (existing.state === IMPORT_STATE.committed && settings.import.mode === "apply") {
      if (!settings.downloads.delete_files_after_import) {
        // A tick interrupted between the commit and the cleanup leaves the
        // grab `finished`; without this arm it would stay in the active
        // queue for ever. The import already placed the files, so there is
        // nothing to take.
        await markCleaned(deps.store, grab, context);
      } else {
        const client = grab.clientId.length === 0 ? undefined : clients.get(grab.clientId);
        if (client !== undefined) {
          try {
            const item = await client.get(itemId);
            if (item !== null) {
              const files = await importStore.getFiles(existing.id);
              await settleCleanup(
                client,
                item,
                files.map((file) => file.targetPath),
              );
            }
          } catch (error) {
            errors.push({ grabId: grab.id, reason: messageOf(error) });
          }
        }
      }
    }
    summary.skipped += 1;
    return;
  }

  const client = grab.clientId.length === 0 ? undefined : clients.get(grab.clientId);
  if (client === undefined) {
    // The grab was sent by a client that is no longer configured; the
    // download is still the client's, so there is nothing to read.
    summary.skipped += 1;
    return;
  }
  const libraryRoot = importLibraryRoot(decisionId, settings);
  if (libraryRoot.length === 0) {
    errors.push({ grabId: grab.id, reason: "no library root is configured for this import" });
    return;
  }

  try {
    const item = await client.get(itemId);
    if (item === null) {
      summary.skipped += 1;
      return;
    }

    const files = importFilesOf(item, downloadRoot);
    if (files.length === 0) {
      summary.skipped += 1;
      return;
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
        source: IMPORT_SOURCE.grab,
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
      return;
    }

    // The same composition the manual route uses. The grab id and the
    // source are the only things this caller adds; the intent row, the
    // placement record, the library rows and the commit are written by
    // `recordImport` for both entry points.
    const outcome = await runImport({
      request,
      decisionId,
      grabId: grab.id,
      source: IMPORT_SOURCE.grab,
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
      await settleCleanup(
        client,
        item,
        outcome.placed.map((placement) => placement.path),
      );
    } else if (outcome.importState === IMPORT_STATE.refused) {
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
