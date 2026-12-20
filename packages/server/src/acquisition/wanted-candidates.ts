import { randomUUID } from "node:crypto";
import {
  ACQUIRE_OUTCOME,
  GATE,
  OUTCOME,
  WANTED_STATE,
  candidatePreview,
  evaluateCandidates,
  isDownloadedGrabState,
  journalAttempt,
  messageOf,
  normaliseTorrentHash,
  recordDecisions,
  wantedAcquireQueryOf,
  type GrabRecord,
  type Indexer,
  type Release,
  type SearchCandidate,
  type Settings,
  type WantedAcquireCandidateGrab,
  type WantedAcquireCandidatePreview,
  type WantedItem,
  type WantedStore,
} from "@freebootarr/core";
import { HttpError } from "../http.js";
import { searchResultRef } from "../search-deps.js";
import { resolveGrabCandidate, type CandidateGrabRef } from "./candidate.js";
import { downloadClients } from "./clients.js";
import { assertGrabDeliverable } from "./deliverable.js";
import type { AcquisitionDeps } from "./deps.js";
import { describedGrabEnd } from "./grab-view.js";
import { grabCandidate } from "./grab-request.js";

/** The ledger refusals a person may not override: re-grabbing a known release buys nothing. */
const MANUAL_OVERRIDE_BLOCKED_GATES: ReadonlySet<string> = new Set([
  GATE.alreadyImported,
  GATE.blocklisted,
]);

function searchCandidateOf(indexer: Indexer, release: Release): SearchCandidate {
  const id = `${indexer.id}:${release.guid}`;
  return {
    id,
    key: { tier: "guid", value: id },
    release,
    origin: { indexerId: indexer.id, release },
    sources: [
      {
        indexerId: indexer.id,
        indexerName: indexer.name,
        guid: release.guid,
        seeders: release.seeders,
        sizeBytes: release.sizeBytes,
        publishedAt: release.publishedAt,
      },
    ],
    indexerCount: 1,
  };
}

export interface WantedCandidateGrabInput {
  readonly wanted: WantedItem;
  readonly candidate: CandidateGrabRef;
  /** Grab even when the evaluation rejects the candidate (quality, year, …). */
  readonly override: boolean;
  readonly dryRun: boolean;
  readonly now: string;
  readonly actor: string;
  readonly settings: Settings;
  readonly wantedStore: WantedStore;
}

export interface WantedCandidateGrabPreview {
  readonly title: string;
  readonly qualityLabel: string;
  readonly approved: boolean;
  readonly overrideRequired: boolean;
  readonly gate: string | null;
  readonly reason: string | null;
  readonly reasonCode: string | null;
  readonly reasonSource: string | null;
  readonly grabbed: WantedAcquireCandidateGrab | null;
  readonly inClient: boolean;
}

async function liveGrabsByRelease(
  deps: AcquisitionDeps,
): Promise<Map<string, WantedAcquireCandidateGrab>> {
  let grabs: readonly GrabRecord[];
  try {
    grabs = await deps.store.listGrabs();
  } catch (error) {
    deps.logger?.debug("the grab store could not be read for candidate availability", {
      reason: messageOf(error),
    });
    return new Map();
  }
  const newest = new Map<string, { grab: GrabRecord; createdAt: number }>();
  for (const grab of grabs) {
    // `cleaned` is imported and removed from the client, so re-grabbing it
    // would only duplicate a title.
    if (!isDownloadedGrabState(grab.state)) continue;
    const previous = newest.get(grab.releaseId);
    if (previous === undefined || grab.createdAt >= previous.createdAt) {
      newest.set(grab.releaseId, { grab, createdAt: grab.createdAt });
    }
  }
  return new Map(
    [...newest.entries()].map(([releaseId, { grab }]) => [
      releaseId,
      {
        grabId: grab.id,
        state: grab.state,
        clientId: grab.clientId.length === 0 ? null : grab.clientId,
        clientItemId: grab.clientItemId,
      },
    ]),
  );
}

/**
 * The info hashes the configured download clients already hold.
 *
 * A person may have added a torrent to the client directly; matching by hash
 * recognises that work instead of offering a duplicate grab. Failures are
 * ignored because a client that is down must not hide the rest of the list.
 */
async function clientTorrentHashes(deps: AcquisitionDeps): Promise<ReadonlySet<string>> {
  const clients =
    deps.clients === undefined
      ? downloadClients(deps.service, deps.logger).clients
      : deps.clients;
  const hashes = new Set<string>();
  for (const client of clients) {
    try {
      for (const item of await client.list()) {
        const hash = normaliseTorrentHash(item.id);
        if (hash !== null) hashes.add(hash);
      }
    } catch (error) {
      deps.logger?.debug("download client could not be listed for candidate availability", {
        clientId: client.id,
        reason: messageOf(error),
      });
    }
  }
  return hashes;
}

/**
 * Mark candidates that are already grabbed or already present in a download
 * client. Used by both the dry-run preview and the single-candidate grab.
 */
export async function annotateWantedCandidates(
  deps: AcquisitionDeps,
  candidates: readonly WantedAcquireCandidatePreview[],
): Promise<WantedAcquireCandidatePreview[]> {
  if (candidates.length === 0) return [];
  const [grabs, hashes] = await Promise.all([
    liveGrabsByRelease(deps),
    clientTorrentHashes(deps),
  ]);
  return candidates.map((candidate) => {
    const grabbed = grabs.get(searchResultRef(candidate.indexerId, candidate.guid)) ?? null;
    const grabbedHash = grabbed?.clientItemId == null ? null : normaliseTorrentHash(grabbed.clientItemId);
    return {
      ...candidate,
      grabbed,
      inClient:
        (candidate.infoHash !== null && hashes.has(candidate.infoHash)) ||
        (grabbedHash !== null && hashes.has(grabbedHash)),
    };
  });
}

export interface WantedCandidateGrabOutcome {
  readonly dryRun: boolean;
  readonly decisionId: number | null;
  readonly overrideUsed: boolean;
  readonly preview: WantedCandidateGrabPreview;
  readonly grab: {
    readonly id: string;
    readonly state: string;
    readonly clientId: string | null;
    readonly clientItemId: string | null;
    readonly endReason: string | null;
    readonly decisionId: number;
  } | null;
}

/**
 * Search a chosen result for one wanted item and grab it through the guarded
 * path, writing the approval decision the importer needs.
 *
 * The same evaluation the automatic pass uses decides whether the candidate
 * qualifies. A rejection is a refusal unless the caller asked to override it;
 * an override is recorded as an approved decision with its reason, so the
 * download imports and the audit trail says why the gate was bypassed. Ledger
 * refusals (already imported, blocklisted) cannot be overridden.
 */
export async function grabWantedCandidate(
  deps: AcquisitionDeps,
  input: WantedCandidateGrabInput,
): Promise<WantedCandidateGrabOutcome> {
  const resolved = await resolveGrabCandidate(deps, input.candidate);
  const query = wantedAcquireQueryOf(input.wanted);
  if (query === null) {
    throw new HttpError(
      400,
      `the wanted subject name cannot be turned into a ${input.wanted.mediaType} query`,
      { wantedId: input.wanted.id },
    );
  }
  const runId = randomUUID();
  const evaluation = evaluateCandidates(
    input.wanted,
    query,
    [searchCandidateOf(resolved.indexer, resolved.release)],
    input.settings,
    input.now,
    runId,
  );
  const evaluated = evaluation.candidates[0];
  if (evaluated === undefined) {
    throw new HttpError(500, "the candidate could not be evaluated");
  }
  const approvedByRules = evaluated.validation.outcome === OUTCOME.approved;
  const overrideRequired = !approvedByRules;
  const gate = evaluated.validation.gate;
  const firstReason = evaluated.validation.reasons[0] ?? null;
  const reason = firstReason?.message ?? (gate === null ? null : `rejected by ${gate}`);
  const [annotated] = await annotateWantedCandidates(deps, [candidatePreview(evaluated)]);
  const preview: WantedCandidateGrabPreview = {
    title: resolved.release.title,
    qualityLabel: evaluated.rating.label,
    approved: approvedByRules,
    overrideRequired,
    gate,
    reason,
    reasonCode: firstReason?.code ?? null,
    reasonSource: firstReason?.source ?? null,
    grabbed: annotated?.grabbed ?? null,
    inClient: annotated?.inClient ?? false,
  };

  if (preview.grabbed !== null || preview.inClient) {
    if (input.dryRun) {
      return { dryRun: true, decisionId: null, overrideUsed: false, preview, grab: null };
    }
    throw new HttpError(
      409,
      preview.grabbed !== null
        ? `this release was already grabbed (${preview.grabbed.state})`
        : "this release is already in your download client",
      {
        code: "already-grabbed",
        grabId: preview.grabbed?.grabId ?? null,
        state: preview.grabbed?.state ?? null,
        inClient: preview.inClient,
      },
    );
  }

  if (overrideRequired && gate !== null && MANUAL_OVERRIDE_BLOCKED_GATES.has(gate)) {
    if (input.dryRun) {
      return { dryRun: true, decisionId: null, overrideUsed: false, preview, grab: null };
    }
    throw new HttpError(
      422,
      reason ?? `candidate is blocked by ${gate}`,
      { code: "candidate-blocked", gate, reason, candidate: preview },
    );
  }
  if (overrideRequired && !input.override) {
    if (input.dryRun) {
      return { dryRun: true, decisionId: null, overrideUsed: false, preview, grab: null };
    }
    throw new HttpError(
      422,
      `candidate was rejected: ${reason ?? gate ?? "not approved"}`,
      { code: "candidate-rejected", gate, reason, overrideRequired: true, candidate: preview },
    );
  }
  const overrideUsed = overrideRequired && input.override;
  if (input.dryRun) {
    return { dryRun: true, decisionId: null, overrideUsed, preview, grab: null };
  }

  assertGrabDeliverable(deps, resolved.release.protocol);
  const decisionInput = approvedByRules
    ? evaluated.decision
    : {
        ...evaluated.decision,
        outcome: OUTCOME.approved,
        gate: null,
        reasons: [],
        reason: "manual override",
      };
  const [decision] = recordDecisions([decisionInput]);
  if (decision === undefined) throw new Error("the approval decision could not be recorded");

  const grab = await grabCandidate(deps, {
    indexer: resolved.indexer,
    release: resolved.release,
    decisionId: decision.id,
  });
  try {
    journalAttempt(input.wanted, input.now, runId, ACQUIRE_OUTCOME.grabbed, {
      decisionId: decision.id,
      grabId: grab.id,
      releaseIdentity: decision.release?.identity ?? null,
      detail: resolved.release.title,
    });
  } catch (error) {
    deps.logger?.warn("the manual grab attempt could not be journaled", {
      wantedId: input.wanted.id,
      grabId: grab.id,
      reason: messageOf(error),
    });
  }
  try {
    const current = input.wantedStore.get(input.wanted.id);
    if (current !== null && (current.state === WANTED_STATE.wanted || current.state === WANTED_STATE.found)) {
      input.wantedStore.setState(current.id, WANTED_STATE.grabbed, "grabbed manually", input.actor);
    }
  } catch (error) {
    deps.logger?.warn("the wanted item could not move to grabbed after a manual send", {
      wantedId: input.wanted.id,
      grabId: grab.id,
      reason: messageOf(error),
    });
  }
  return {
    dryRun: false,
    decisionId: decision.id,
    overrideUsed,
    preview,
    grab: {
      id: grab.id,
      state: grab.state,
      clientId: grab.clientId.length === 0 ? null : grab.clientId,
      clientItemId: grab.clientItemId,
      ...describedGrabEnd(grab),
      decisionId: decision.id,
    },
  };
}
