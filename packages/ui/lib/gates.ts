/**
 * Dashboard-side mirror of the core acquisition gates and their reason
 * sources. The UI cannot import core, so the names live here once and the
 * release lists label a verdict from stable fields instead of prose.
 */

export const ACQUIRE_REASON = {
  qualityUnknown: "quality_unknown",
  qualityNotAllowed: "quality_not_allowed",
  releaseRejected: "release_rejected",
  seedersBelowMin: "seeders_below_min",
  alreadyImported: "already_imported",
  alreadyGrabbed: "already_grabbed",
  blocklisted: "blocklisted",
  attemptsExhausted: "attempts_exhausted",
} as const;
export type AcquireReason = (typeof ACQUIRE_REASON)[keyof typeof ACQUIRE_REASON];

export const ACQUIRE_REASON_SOURCE = {
  qualityProfile: "media.quality-profile",
  qualityCeiling: "media.quality-ceiling",
  category: "wanted.acquire.category",
  match: "wanted.acquire.match",
  year: "wanted.acquire.year",
  seeders: "wanted.acquire.seeders",
  ledgerAlreadyImported: "wanted.acquire.ledger.already-imported",
  ledgerAlreadyGrabbed: "wanted.acquire.ledger.already-grabbed",
  ledgerAttemptsExhausted: "wanted.acquire.ledger.attempts-exhausted",
} as const;
export type AcquireReasonSource =
  (typeof ACQUIRE_REASON_SOURCE)[keyof typeof ACQUIRE_REASON_SOURCE];

export const ACQUIRE_REASON_LABEL = {
  [ACQUIRE_REASON.qualityUnknown]: "Quality unknown",
  [ACQUIRE_REASON.qualityNotAllowed]: "Quality not allowed",
  [ACQUIRE_REASON.releaseRejected]: "Release rejected",
  [ACQUIRE_REASON.seedersBelowMin]: "Too few seeders",
  [ACQUIRE_REASON.alreadyImported]: "Already imported",
  [ACQUIRE_REASON.alreadyGrabbed]: "Already grabbed",
  [ACQUIRE_REASON.blocklisted]: "Blocklisted",
  [ACQUIRE_REASON.attemptsExhausted]: "Failed attempts exhausted",
} as const satisfies Readonly<Record<AcquireReason, string>>;

export const ACQUIRE_SOURCE_LABEL = {
  [ACQUIRE_REASON_SOURCE.qualityProfile]: "Below quality floor",
  [ACQUIRE_REASON_SOURCE.qualityCeiling]: "Above quality ceiling",
  [ACQUIRE_REASON_SOURCE.category]: "Wrong category",
  [ACQUIRE_REASON_SOURCE.match]: "Title mismatch",
  [ACQUIRE_REASON_SOURCE.year]: "Wrong year",
  [ACQUIRE_REASON_SOURCE.seeders]: "Too few seeders",
  [ACQUIRE_REASON_SOURCE.ledgerAlreadyImported]: "Already imported",
  [ACQUIRE_REASON_SOURCE.ledgerAlreadyGrabbed]: "Already grabbed",
  [ACQUIRE_REASON_SOURCE.ledgerAttemptsExhausted]: "Failed attempts exhausted",
} as const satisfies Readonly<Record<AcquireReasonSource, string>>;

export interface CandidateVerdict {
  readonly gate: string | null;
  readonly reasonCode?: string | null;
  readonly reasonSource?: string | null;
}

function labelFrom<T extends string>(
  labels: Readonly<Record<T, string>>,
  value: string | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  if (!Object.prototype.hasOwnProperty.call(labels, value)) return null;
  return (labels as Readonly<Record<string, string>>)[value] ?? null;
}

/** A short human verdict from the stable gate, code and source fields. */
export function rejectionLabel(candidate: CandidateVerdict): string {
  const bySource = labelFrom(ACQUIRE_SOURCE_LABEL, candidate.reasonSource);
  if (bySource !== null) return bySource;
  const byCode = labelFrom(ACQUIRE_REASON_LABEL, candidate.reasonCode);
  if (byCode !== null) return byCode;
  const byGate = labelFrom(ACQUIRE_REASON_LABEL, candidate.gate);
  if (byGate !== null) return byGate;
  const gate = candidate.gate ?? "";
  if (gate === "") return "Rejected";
  const words = gate.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
