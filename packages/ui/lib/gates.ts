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

/** Discovery gates answer "why did this release not make the preview?". */
export const DISCOVERY_GATE = {
  alreadyOwned: "already_owned",
  releaseType: "release_type",
  datePrecision: "date_precision",
  namePlausibility: "name_plausibility",
  identity: "identity",
  genreRelevance: "genre_relevance",
  blockedSubject: "blocked_subject",
  noTags: "no_tags",
  sourceCap: "source_cap",
  superseded: "superseded",
} as const;
export type DiscoveryGate = (typeof DISCOVERY_GATE)[keyof typeof DISCOVERY_GATE];

export const DISCOVERY_GATE_LABEL = {
  [DISCOVERY_GATE.alreadyOwned]: "Already owned",
  [DISCOVERY_GATE.releaseType]: "Wrong release type",
  [DISCOVERY_GATE.datePrecision]: "Bad release date",
  [DISCOVERY_GATE.namePlausibility]: "Implausible name",
  [DISCOVERY_GATE.identity]: "Unidentified",
  [DISCOVERY_GATE.genreRelevance]: "Genre mismatch",
  [DISCOVERY_GATE.blockedSubject]: "Blocked artist",
  [DISCOVERY_GATE.noTags]: "No genre tags",
  [DISCOVERY_GATE.sourceCap]: "Source cap",
  [DISCOVERY_GATE.superseded]: "Superseded",
} as const satisfies Readonly<Record<DiscoveryGate, string>>;

/** Human label for a discovery gate; a null gate is a below-floor decision. */
export function discoveryGateLabel(gate: string | null): string {
  if (gate === null || gate === "") return "Below score floor";
  if (Object.prototype.hasOwnProperty.call(DISCOVERY_GATE_LABEL, gate)) {
    return (DISCOVERY_GATE_LABEL as Readonly<Record<string, string>>)[gate] ?? gate;
  }
  const words = gate.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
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
