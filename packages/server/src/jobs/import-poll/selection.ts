/**
 * Polling and selection for the import-poll job: which finished grabs are
 * candidates, what the client reports as their files, and which finished
 * outside downloads match an active wanted item.
 */

import path from "node:path";
import {
  CLIENT_STATE,
  DOWNLOAD_STATE,
  IMPORT_OUTSIDE_MATCH_EVENT,
  isDownloadedGrabState,
  isOutsideMatchWanted,
  messageOf,
  normaliseTorrentHash,
  releaseNameMatchesWanted,
  selectDecisionReleaseHashes,
  syncOutsideMatches,
  type ClientItem,
  type DownloadClient,
  type GrabRecord,
  type ImportCandidate,
  type JobContext,
  type OutsideMatchHow,
  type OutsideMatchInput,
} from "@freebootarr/core";
import type { AcquisitionDeps } from "../../acquisition.js";
import { adoptOutsideMatch } from "../../outside-adopt.js";
import { defaultWantedStore } from "../../wanted.js";

/**
 * The plan's candidates from what the client reports.
 *
 * A file-list name is relative to the downloader's save path. Keep that
 * namespace until import-service can map it; joining against the server's
 * root first could pick up an unrelated same-named file. Old clients that
 * report no save path keep the shared-mount fallback.
 */
export function importFilesOf(item: ClientItem, downloadRoot: string): ImportCandidate[] {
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
 * Finished downloads with no approved grab are matched to active wanted
 * items (by a recorded release hash, otherwise by the parsed release name).
 * Matching them adopts each match: an approved decision is recorded, the
 * existing unapproved grab is linked (or one is created), and the wanted
 * item moves to grabbed — so this tick's import loop can place it.
 *
 * Returns the number of active outside matches, or `null` when no client is
 * configured to scan. A scan failure is a warning, never a failed tick.
 */
export async function scanOutsideMatches(
  clients: ReadonlyMap<string, DownloadClient>,
  store: AcquisitionDeps["store"],
  context: JobContext,
  warnings: string[],
): Promise<number | null> {
  let outsideMatches: number | null = null;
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
      for (const grab of await store.listGrabs()) {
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
            store,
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
  return outsideMatches;
}

/**
 * The poll acts on finished grabs only, and `listActive` excludes the
 * terminal rows that can never finish any more. The history stays in the
 * store; this tick does not read it.
 */
export async function selectFinishedGrabs(store: AcquisitionDeps["store"]): Promise<GrabRecord[]> {
  const active = store.listActive === undefined
    ? await store.listGrabs()
    : await store.listActive();
  return active.filter(
    (grab) =>
      grab.state === DOWNLOAD_STATE.finished &&
      grab.decisionId !== null &&
      grab.clientItemId !== null,
  );
}
