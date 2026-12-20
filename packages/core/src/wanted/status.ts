/**
 * A one-glance answer to "what happened to this wanted item?".
 *
 * The acquisition job journals one attempt per search and the decision engine
 * records one row per candidate it judged. The wanted card used to show only
 * `wanted` or `grabbed`, so the only way to learn that a quality floor rejected
 * every release was to read the logs. This module folds the latest attempt,
 * that run's decisions and the grab record into one deterministic status the
 * API, CLI and dashboard share.
 */

import type { DecisionReason } from "../decisions.js";
import { GATE, OUTCOME } from "../domain.js";
import { describeGrabEndReason } from "../downloads/end-reason.js";
import { DOWNLOAD_STATE, isDownloadedGrabState, type DownloadState } from "../downloads/types.js";
import { ACQUIRE_OUTCOME } from "./acquire-types.js";
import { WANTED_STATE, type WantedItem } from "./types.js";
import { wantedReleaseIsFuture, wantedReleaseLabel } from "./release.js";

export const WANTED_STATUS_PHASES = [
  "not-searched",
  "not-released",
  "no-results",
  "no-qualifying",
  "search-error",
  "grab-sent",
  "queued",
  "downloading",
  "stalled",
  "download-paused",
  "download-failed",
  "outside-match",
  "import-pending",
  "import-blocked",
  "imported",
  "paused",
] as const;
export type WantedStatusPhase = (typeof WANTED_STATUS_PHASES)[number];

/** The status phase names as values, so code never spells a strict phase inline. */
export const WANTED_STATUS_PHASE = {
  "not-searched": "not-searched",
  "not-released": "not-released",
  "no-results": "no-results",
  "no-qualifying": "no-qualifying",
  "search-error": "search-error",
  "grab-sent": "grab-sent",
  queued: "queued",
  downloading: "downloading",
  stalled: "stalled",
  "download-paused": "download-paused",
  "download-failed": "download-failed",
  "outside-match": "outside-match",
  "import-pending": "import-pending",
  "import-blocked": "import-blocked",
  imported: "imported",
  paused: "paused",
} as const satisfies Readonly<Record<WantedStatusPhase, WantedStatusPhase>>;

export const WANTED_STATUS_PHASE_LABELS: Readonly<Record<WantedStatusPhase, string>> = {
  "not-searched": "not searched yet",
  "not-released": "not released yet",
  "no-results": "no results",
  "no-qualifying": "no qualifying release",
  "search-error": "search failed",
  "grab-sent": "grab sent",
  queued: "queued",
  downloading: "downloading",
  stalled: "stalled",
  "download-paused": "download paused",
  "download-failed": "download failed",
  "outside-match": "outside match",
  "import-pending": "waiting to import",
  "import-blocked": "import blocked",
  imported: "imported",
  paused: "paused",
};

export interface WantedStatusReason {
  readonly gate: string;
  readonly message: string;
  readonly count: number;
}

export interface WantedAcquireStatus {
  readonly phase: WantedStatusPhase;
  /** Short human sentence for a card, table row or tooltip. */
  readonly summary: string;
  /** Additional explanation for a drawer; null when the summary is enough. */
  readonly detail: string | null;
  readonly lastSearchedAt: string | null;
  readonly considered: number;
  readonly approved: number;
  readonly rejected: number;
  readonly deferred: number;
  readonly reasons: readonly WantedStatusReason[];
  readonly decisionId: number | null;
  readonly grabId: string | null;
  readonly grabState: DownloadState | null;
  readonly nextRetryAt: string | null;
}

export interface WantedStatusAttempt {
  readonly outcome: string;
  readonly at: string;
  readonly runId: string | null;
  readonly decisionId: number | null;
  readonly grabId: string | null;
  readonly detail: string | null;
}

export interface WantedStatusDecision {
  readonly outcome: string;
  readonly gate: string | null;
  readonly reasonsJson: string | null;
}

export interface WantedStatusGrab {
  readonly state: DownloadState;
  readonly decisionId: number | null;
  readonly endReason: string | null;
}

/** A finished client download with no approved grab that matches this item. */
export interface WantedStatusOutsideMatch {
  readonly clientId: string;
  readonly itemName: string;
}

export interface WantedAcquireStatusInput {
  readonly item: WantedItem;
  readonly attempt: WantedStatusAttempt | null;
  readonly decisions: readonly WantedStatusDecision[];
  readonly grab: WantedStatusGrab | null;
  /**
   * A live grab for the same release other than `grab`, when the attempted one
   * failed or vanished. A duplicate refusal is evidence that an older grab is
   * still in the client, not that the item has no download.
   */
  readonly existingGrab?: WantedStatusGrab | null;
  /**
   * A finished client download that matches this item but has no approved
   * grab, recorded by the import poll's outside-downloads scan.
   */
  readonly outsideMatch?: WantedStatusOutsideMatch | null;
  readonly now: string;
  readonly retryAfterHours: number;
  readonly mediaEnabled?: boolean;
  readonly acquireEnabled?: boolean;
}

function parseReasons(json: string | null): DecisionReason[] {
  if (json === null || json.trim() === "") return [];
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    const reasons: DecisionReason[] = [];
    for (const entry of parsed) {
      if (typeof entry !== "object" || entry === null) continue;
      const raw = entry as Record<string, unknown>;
      if (typeof raw.code !== "string" || typeof raw.message !== "string") continue;
      reasons.push({
        code: raw.code as DecisionReason["code"],
        severity: raw.severity === "defer" ? "defer" : "reject",
        message: raw.message,
      });
    }
    return reasons;
  } catch {
    return [];
  }
}

function summarizeDecisions(decisions: readonly WantedStatusDecision[]): {
  readonly approved: number;
  readonly rejected: number;
  readonly deferred: number;
  readonly reasons: readonly WantedStatusReason[];
} {
  let approved = 0;
  let rejected = 0;
  let deferred = 0;
  const buckets = new Map<string, { gate: string; message: string; count: number }>();
  for (const decision of decisions) {
    if (decision.outcome === OUTCOME.approved) approved += 1;
    else if (decision.outcome === OUTCOME.deferred) deferred += 1;
    else if (decision.outcome === OUTCOME.rejected) rejected += 1;
    for (const reason of parseReasons(decision.reasonsJson)) {
      const key = `${reason.code}\u0000${reason.message}`;
      const existing = buckets.get(key);
      if (existing !== undefined) existing.count += 1;
      else buckets.set(key, { gate: reason.code, message: reason.message, count: 1 });
    }
  }
  const reasons = [...buckets.values()]
    .sort(
      (left, right) =>
        right.count - left.count ||
        left.gate.localeCompare(right.gate) ||
        left.message.localeCompare(right.message),
    )
    .slice(0, 6);
  return { approved, rejected, deferred, reasons };
}

function retryAt(attempt: WantedStatusAttempt | null, now: string, hours: number): string | null {
  if (attempt === null || hours <= 0) return null;
  if (
    attempt.outcome !== ACQUIRE_OUTCOME.noMatch &&
    attempt.outcome !== ACQUIRE_OUTCOME.error &&
    attempt.outcome !== ACQUIRE_OUTCOME.refused
  ) {
    return null;
  }
  const attemptMs = Date.parse(attempt.at);
  const nowMs = Date.parse(now);
  if (!Number.isFinite(attemptMs) || !Number.isFinite(nowMs)) return null;
  const retryMs = attemptMs + hours * 3_600_000;
  return retryMs > nowMs ? new Date(retryMs).toISOString() : null;
}

function statusFromOutsideMatch(
  match: WantedStatusOutsideMatch,
): { readonly phase: typeof WANTED_STATUS_PHASE["outside-match"]; readonly summary: string; readonly detail: string } {
  return {
    phase: WANTED_STATUS_PHASE["outside-match"],
    summary: "Downloaded outside Freebootarr — needs manual import.",
    detail: `Matches "${match.itemName}" in ${match.clientId}. Import it manually, or remove it from the client and grab again.`,
  };
}

type GrabPhase =
  | "grab-sent"
  | "queued"
  | "downloading"
  | "stalled"
  | "download-paused"
  | "download-failed"
  | "import-pending"
  | "import-blocked";

function statusFromGrab(
  grab: WantedStatusGrab,
  release: string | null,
  fromExisting: boolean,
): { readonly phase: GrabPhase; readonly summary: string; readonly detail: string | null } {
  switch (grab.state) {
    case DOWNLOAD_STATE.sent:
    case DOWNLOAD_STATE.queued:
      return {
        phase: WANTED_STATUS_PHASE.queued,
        summary: "Grab sent — waiting for the download client.",
        detail: release,
      };
    case DOWNLOAD_STATE.downloading:
      return { phase: WANTED_STATUS_PHASE.downloading, summary: "Downloading.", detail: release };
    case DOWNLOAD_STATE.stalled:
      return {
        phase: WANTED_STATUS_PHASE.stalled,
        summary: "Download stalled.",
        detail: grab.endReason ?? release,
      };
    case DOWNLOAD_STATE.paused:
      return {
        phase: WANTED_STATUS_PHASE["download-paused"],
        summary: "Download paused.",
        detail: grab.endReason ?? release,
      };
    case DOWNLOAD_STATE.failed:
    case DOWNLOAD_STATE.vanished: {
      const described = describeGrabEndReason(grab.endReason);
      return {
        phase: WANTED_STATUS_PHASE["download-failed"],
        summary: described === null
          ? `Download ${grab.state}: no reason recorded.`
          : `Download ${grab.state}: ${described.label}`,
        detail: described?.hint ?? release,
      };
    }
    case DOWNLOAD_STATE.finished:
      if (grab.decisionId === null) {
        return fromExisting
          ? {
              phase: WANTED_STATUS_PHASE["import-blocked"],
              summary: "Already downloaded — needs manual import.",
              detail:
                "A later grab was refused because the client already holds this release. Import it manually, or remove it from the client and grab again.",
            }
          : {
              phase: WANTED_STATUS_PHASE["import-blocked"],
              summary: "Download finished — no approved decision to import.",
              detail:
                "Grab the release from Find release to record an approval, or import it manually.",
            };
      }
      return { phase: WANTED_STATUS_PHASE["import-pending"], summary: "Download finished — waiting to import.", detail: release };
    case DOWNLOAD_STATE.cleaned:
      return { phase: WANTED_STATUS_PHASE["import-pending"], summary: "Download finished.", detail: release };
  }
}

/**
 * Derive the status from already-read facts. Keeping this pure is what lets the
 * status be tested without a database and keeps the read path free of hidden
 * queries.
 */
export function wantedAcquireStatusOf(input: WantedAcquireStatusInput): WantedAcquireStatus {
  const { item, attempt, decisions, grab, now, retryAfterHours } = input;
  const outsideMatch = input.outsideMatch ?? null;
  const existingGrab = input.existingGrab ?? null;
  const triedFailed = grab === null || !isDownloadedGrabState(grab.state);
  const useExisting =
    existingGrab !== null && isDownloadedGrabState(existingGrab.state) && triedFailed;
  const effectiveGrab = useExisting ? existingGrab : grab;
  const counts = summarizeDecisions(decisions);
  const nextRetryAt = retryAt(attempt, now, retryAfterHours);
  const base = {
    lastSearchedAt: attempt?.at ?? null,
    considered: decisions.length,
    approved: counts.approved,
    rejected: counts.rejected,
    deferred: counts.deferred,
    reasons: counts.reasons,
    decisionId: attempt?.decisionId ?? null,
    grabId: attempt?.grabId ?? null,
    grabState: effectiveGrab?.state ?? null,
    nextRetryAt,
  } as const;

  if (item.state === WANTED_STATE.imported) {
    return { ...base, phase: WANTED_STATUS_PHASE.imported, summary: "Imported into your library.", detail: null };
  }
  if (item.state === WANTED_STATE.ignored) {
    return {
      ...base,
      phase: WANTED_STATUS_PHASE.paused,
      summary: "Paused — not being searched or downloaded.",
      detail: null,
    };
  }
  if (input.mediaEnabled === false) {
    return {
      ...base,
      phase: WANTED_STATUS_PHASE.paused,
      summary: `${item.mediaType} is disabled; nothing will search for this item.`,
      detail: null,
      nextRetryAt: null,
    };
  }
  if (input.acquireEnabled === false) {
    return {
      ...base,
      phase: WANTED_STATUS_PHASE.paused,
      summary: "Auto-download is off; this item is saved for later.",
      detail: null,
      nextRetryAt: null,
    };
  }

  if (item.state === WANTED_STATE.grabbed || attempt?.outcome === ACQUIRE_OUTCOME.grabbed) {
    const release = attempt?.detail ?? null;
    if (effectiveGrab === null) {
      if (outsideMatch !== null) return { ...base, ...statusFromOutsideMatch(outsideMatch) };
      return {
        ...base,
        phase: WANTED_STATUS_PHASE["grab-sent"],
        summary: "Grab sent — waiting for the download client to report back.",
        detail: release,
      };
    }
    const derived = statusFromGrab(effectiveGrab, release, useExisting);
    if (derived.phase === WANTED_STATUS_PHASE["download-failed"] && outsideMatch !== null) {
      return { ...base, ...statusFromOutsideMatch(outsideMatch) };
    }
    return { ...base, ...derived };
  }

  if (outsideMatch !== null) return { ...base, ...statusFromOutsideMatch(outsideMatch) };
  if (item.releaseDate !== null && item.releaseDate !== undefined && wantedReleaseIsFuture(item.releaseDate, now)) {
    return {
      ...base,
      phase: WANTED_STATUS_PHASE["not-released"],
      summary: `Not released yet — expected ${wantedReleaseLabel(item.releaseDate)}.`,
      detail: null,
      nextRetryAt: null,
    };
  }
  if (attempt === null) {
    return {
      ...base,
      phase: WANTED_STATUS_PHASE["not-searched"],
      summary: "Not searched yet — the next acquisition run will look for a release.",
      detail: null,
      nextRetryAt: null,
    };
  }
  if (attempt.outcome === ACQUIRE_OUTCOME.error) {
    return {
      ...base,
      phase: WANTED_STATUS_PHASE["search-error"],
      summary: "Last search failed.",
      detail: attempt.detail,
    };
  }
  if (attempt.outcome === ACQUIRE_OUTCOME.refused) {
    if (effectiveGrab !== null && isDownloadedGrabState(effectiveGrab.state)) {
      return { ...base, ...statusFromGrab(effectiveGrab, attempt.detail, useExisting) };
    }
    if (outsideMatch !== null) return { ...base, ...statusFromOutsideMatch(outsideMatch) };
    return {
      ...base,
      phase: WANTED_STATUS_PHASE["download-failed"],
      summary: "The download client refused the grab.",
      detail: attempt.detail,
    };
  }
  if (attempt.outcome === ACQUIRE_OUTCOME.skipped) {
    return {
      ...base,
      phase: WANTED_STATUS_PHASE["not-searched"],
      summary: "Not searched.",
      detail: attempt.detail,
      nextRetryAt: null,
    };
  }
  if (decisions.length === 0) {
    return {
      ...base,
      phase: WANTED_STATUS_PHASE["no-results"],
      summary: "Searched — no releases were found on your sites.",
      detail: attempt.detail,
    };
  }
  const qualityGate = counts.reasons.some(
    (reason) => reason.gate === GATE.qualityNotAllowed || reason.gate === GATE.qualityUnknown,
  );
  const plural = decisions.length === 1 ? "" : "s";
  return {
    ...base,
    phase: WANTED_STATUS_PHASE["no-qualifying"],
    summary: qualityGate
      ? `Searched — ${decisions.length} release${plural} found, but none met your quality settings.`
      : `Searched — ${decisions.length} release${plural} found, but none qualified.`,
    detail: attempt.detail,
  };
}

const PHASE_PRIORITY: readonly WantedStatusPhase[] = [
  WANTED_STATUS_PHASE["download-failed"],
  WANTED_STATUS_PHASE["outside-match"],
  WANTED_STATUS_PHASE.stalled,
  WANTED_STATUS_PHASE["download-paused"],
  WANTED_STATUS_PHASE["import-blocked"],
  WANTED_STATUS_PHASE["import-pending"],
  WANTED_STATUS_PHASE.downloading,
  WANTED_STATUS_PHASE.queued,
  WANTED_STATUS_PHASE["grab-sent"],
  WANTED_STATUS_PHASE["no-qualifying"],
  WANTED_STATUS_PHASE["no-results"],
  WANTED_STATUS_PHASE["search-error"],
  WANTED_STATUS_PHASE["not-released"],
  WANTED_STATUS_PHASE["not-searched"],
  WANTED_STATUS_PHASE.paused,
  WANTED_STATUS_PHASE.imported,
];

/**
 * One status for a title that holds several wanted entries (TV seasons).
 *
 * The most actionable phase names the group while the summary counts each
 * phase, so a show with one stalled season and two waiting cannot hide either
 * fact behind a single badge.
 */
export function combineWantedStatuses(
  statuses: readonly WantedAcquireStatus[],
): WantedAcquireStatus | null {
  if (statuses.length === 0) return null;
  const first = statuses[0];
  if (first === undefined || statuses.length === 1) return first ?? null;

  const counts = new Map<WantedStatusPhase, number>();
  for (const status of statuses) counts.set(status.phase, (counts.get(status.phase) ?? 0) + 1);
  const ordered = [...counts.entries()].sort(
    (left, right) => PHASE_PRIORITY.indexOf(left[0]) - PHASE_PRIORITY.indexOf(right[0]),
  );
  const topPhase = ordered[0]?.[0] ?? first.phase;
  const dominant = statuses.find((status) => status.phase === topPhase) ?? first;

  const reasonBuckets = new Map<string, WantedStatusReason>();
  for (const status of statuses) {
    for (const reason of status.reasons) {
      const key = `${reason.gate}\u0000${reason.message}`;
      const existing = reasonBuckets.get(key);
      if (existing !== undefined) {
        reasonBuckets.set(key, { ...existing, count: existing.count + reason.count });
      } else {
        reasonBuckets.set(key, reason);
      }
    }
  }
  const reasons = [...reasonBuckets.values()]
    .sort((left, right) => right.count - left.count || left.gate.localeCompare(right.gate))
    .slice(0, 6);
  const latestSearch = statuses
    .map((status) => status.lastSearchedAt)
    .filter((at): at is string => at !== null)
    .sort()
    .at(-1) ?? null;
  const retry = statuses
    .map((status) => status.nextRetryAt)
    .filter((at): at is string => at !== null)
    .sort()
    .at(0) ?? null;

  return {
    ...dominant,
    summary: `${statuses.length} wanted entries: ${ordered
      .map(([phase, count]) => `${count} ${WANTED_STATUS_PHASE_LABELS[phase]}`)
      .join(", ")}.`,
    detail: null,
    reasons,
    lastSearchedAt: latestSearch,
    nextRetryAt: retry,
    considered: statuses.reduce((total, status) => total + status.considered, 0),
    approved: statuses.reduce((total, status) => total + status.approved, 0),
    rejected: statuses.reduce((total, status) => total + status.rejected, 0),
    deferred: statuses.reduce((total, status) => total + status.deferred, 0),
  };
}
