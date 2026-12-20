/**
 * Turning an outside match into an ordinary importable grab.
 *
 * A finished download that no approved grab accounts for is matched to a
 * wanted item by the import poll. Adopting it records the approved decision the
 * importer needs, links it to the grab that already exists (or creates one when
 * the download was added directly to the client), moves the wanted item to
 * `grabbed` and journals the attempt — so the next import step plans, unpacks
 * and places it exactly like any other approved grab.
 */

import { randomUUID } from "node:crypto";
import {
  ACTION,
  ACQUIRE_OUTCOME,
  DOWNLOAD_STATE,
  OUTCOME,
  WANTED_STATE,
  isDownloadedGrabState,
  journalAttempt,
  normaliseTorrentHash,
  recordDecisions,
  searchResultRef,
  type ClientItem,
  type GrabRecord,
  type GrabStore,
  type OutsideMatchHow,
  type WantedItem,
  type WantedStore,
} from "@freebootarr/core";

export interface AdoptOutsideMatchInput {
  readonly clientId: string;
  readonly item: ClientItem;
  readonly wanted: WantedItem;
  readonly matchedBy: OutsideMatchHow;
  readonly now: number;
  readonly store: GrabStore;
  readonly wantedStore: WantedStore;
  readonly actor: string;
}

export interface AdoptedOutsideMatch {
  readonly wantedId: string;
  readonly grabId: string;
  readonly decisionId: number;
}

function matchesItem(grab: GrabRecord, itemId: string, infoHash: string | null): boolean {
  if (grab.clientItemId === null) return false;
  if (grab.clientItemId.trim().toLowerCase() === itemId.trim().toLowerCase()) return true;
  const grabHash = normaliseTorrentHash(grab.clientItemId);
  return infoHash !== null && grabHash !== null && grabHash === infoHash;
}

export async function adoptOutsideMatch(
  input: AdoptOutsideMatchInput,
): Promise<AdoptedOutsideMatch> {
  const { clientId, item, wanted, matchedBy, now, store, wantedStore, actor } = input;
  const at = new Date(now).toISOString();
  const infoHash = normaliseTorrentHash(item.id);
  const grabs = await store.listGrabs();
  const existing =
    grabs
      .filter(
        (grab) =>
          grab.decisionId === null &&
          isDownloadedGrabState(grab.state) &&
          (grab.clientId === clientId || grab.clientId === "") &&
          matchesItem(grab, item.id, infoHash),
      )
      .sort((left, right) => right.createdAt - left.createdAt)[0] ?? null;

  const runId = `outside-${randomUUID()}`;
  const [decision] = recordDecisions([
    {
      at,
      mediaType: wanted.mediaType,
      subjectKind: wanted.subjectKind,
      subjectId: wanted.subjectId,
      subjectName: wanted.subjectName,
      action: ACTION.grab,
      outcome: OUTCOME.approved,
      reason: `outside match in ${clientId} (matched by ${matchedBy})`,
      runId,
      release: {
        indexerId: `outside:${clientId}`,
        guid: item.id,
        infoHash,
        sizeBytes: item.sizeBytes ?? null,
      },
    },
  ]);
  if (decision === undefined) throw new Error("the outside-match approval could not be recorded");

  const grab: GrabRecord = existing === null
    ? {
        id: `grab-${randomUUID()}`,
        releaseId: searchResultRef(`outside:${clientId}`, item.id),
        title: item.name,
        intentId: "",
        clientId,
        clientItemId: item.id,
        state: DOWNLOAD_STATE.finished,
        attempts: 0,
        lastSeenAt: now,
        createdAt: now,
        endReason: null,
        decisionId: decision.id,
      }
    : {
        ...existing,
        state: DOWNLOAD_STATE.finished,
        clientId,
        clientItemId: existing.clientItemId ?? item.id,
        title: existing.title ?? item.name,
        endReason: null,
        lastSeenAt: now,
        decisionId: decision.id,
      };
  await store.saveGrab(grab);

  const current = wantedStore.get(wanted.id) ?? wanted;
  if (current.state === WANTED_STATE.wanted || current.state === WANTED_STATE.found) {
    wantedStore.setState(
      current.id,
      WANTED_STATE.grabbed,
      "approved from a download already in the client (outside match)",
      actor,
    );
  }
  journalAttempt(wanted, at, runId, ACQUIRE_OUTCOME.grabbed, {
    decisionId: decision.id,
    grabId: grab.id,
    releaseIdentity: decision.release?.identity ?? null,
    detail: item.name,
  });
  return { wantedId: wanted.id, grabId: grab.id, decisionId: decision.id };
}
