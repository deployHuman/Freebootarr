/**
 * The wanted / discovery contract.
 *
 * A domain is the abstraction, not a media type: `music.release`,
 * `movie.feature` and `tv.episode` differ in what a candidate is and in how it
 * becomes addressable, while the run order, the record and the gates are
 * shared. A candidate source is an injectable port so every test is offline;
 * ownership is an injectable oracle for the same reason.
 *
 * A wanted item is a separate thing from a discovery decision. A decision says
 * what one run concluded about one candidate; a wanted item says we are still
 * pursuing this subject. That is why a run can promote a survivor and why a
 * repeat run must not duplicate it.
 */

import type { MediaType } from "../domain.js";
import type { MediaPolicyContract, Validation } from "../engine/types.js";
import { EVENT_TYPE } from "../events/types.js";
import type { CatalogTracking } from "../library/catalog.js";

export const WANTED_STATES = ["wanted", "found", "grabbed", "imported", "ignored"] as const;
export type WantedState = (typeof WANTED_STATES)[number];


/** The wanted state names as values, so code never spells a strict state inline. */
export const WANTED_STATE = {
  wanted: "wanted",
  found: "found",
  grabbed: "grabbed",
  imported: "imported",
  ignored: "ignored",
} as const satisfies Readonly<Record<WantedState, WantedState>>;
const WANTED_STATE_SET: ReadonlySet<string> = new Set(WANTED_STATES);

export function isWantedState(value: unknown): value is WantedState {
  return typeof value === "string" && WANTED_STATE_SET.has(value);
}

/**
 * Which slice of the wanted store a list read asks for. `active` is the work
 * still in progress (wanted, found, grabbed); `history` is what is finished or
 * paused (imported, ignored). `all` keeps the historical unfiltered read.
 */
export const WANTED_SCOPES = ["all", "active", "history"] as const;
export type WantedScope = (typeof WANTED_SCOPES)[number];

export const WANTED_SCOPE = {
  all: "all",
  active: "active",
  history: "history",
} as const satisfies Readonly<Record<WantedScope, WantedScope>>;

const WANTED_SCOPE_SET: ReadonlySet<string> = new Set(WANTED_SCOPES);

export function isWantedScope(value: unknown): value is WantedScope {
  return typeof value === "string" && WANTED_SCOPE_SET.has(value);
}

/**
 * Transitions are deliberately few. `ignored` is reversible, because a manual
 * mistake must not need a delete; `imported` can return to `wanted` so an
 * upgrade is still a normal wanted item rather than a special state.
 */
export const WANTED_TRANSITIONS: Readonly<Record<WantedState, readonly WantedState[]>> = {
  wanted: [WANTED_STATE.found, WANTED_STATE.grabbed, WANTED_STATE.ignored],
  found: [WANTED_STATE.grabbed, WANTED_STATE.wanted, WANTED_STATE.ignored],
  grabbed: [
    WANTED_STATE.imported,
    WANTED_STATE.found,
    WANTED_STATE.wanted,
    WANTED_STATE.ignored,
  ],
  imported: [WANTED_STATE.wanted, WANTED_STATE.ignored],
  ignored: [WANTED_STATE.wanted],
};

export function canTransition(from: WantedState, to: WantedState): boolean {
  return WANTED_TRANSITIONS[from].includes(to);
}

export const WANTED_EVENT = Object.freeze({
  added: EVENT_TYPE.wantedAdded,
  stateChanged: EVENT_TYPE.wantedStateChanged,
  qualityChanged: EVENT_TYPE.wantedQualityChanged,
  removed: EVENT_TYPE.wantedRemoved,
  bulkApplied: EVENT_TYPE.wantedBulkApplied,
} as const);

/**
 * Per-item quality override. Absent means the media type's quality gate
 * (floor and ceiling) applies. `best` makes acquisition accept any recognised
 * rung and pick the highest-ranked release, even above a configured ceiling.
 */
export const WANTED_QUALITY_BEST = "best" as const;
/** Wire-only value meaning "no override": the media type's quality gate applies. */
export const WANTED_QUALITY_DEFAULT = "default" as const;
export const WANTED_QUALITIES = [WANTED_QUALITY_BEST] as const;
export type WantedQuality = (typeof WANTED_QUALITIES)[number];

const WANTED_QUALITY_SET: ReadonlySet<string> = new Set(WANTED_QUALITIES);

export function isWantedQuality(value: unknown): value is WantedQuality {
  return typeof value === "string" && WANTED_QUALITY_SET.has(value);
}

/**
 * Where a wanted item came from. Discovery items are admissions from the
 * scheduled music-discovery (and other discovery) runs; backfill items come
 * from `runLibraryBackfill`; manual covers a person adding or wanting a subject
 * through the dashboard, CLI or a compatibility API. Playlists use this to tell
 * automatic-discovery imports from everything else.
 */
export const WANTED_ORIGINS = ["discovery", "backfill", "tracking", "manual"] as const;
export type WantedOrigin = (typeof WANTED_ORIGINS)[number];

const WANTED_ORIGIN_SET: ReadonlySet<string> = new Set(WANTED_ORIGINS);

export function isWantedOrigin(value: unknown): value is WantedOrigin {
  return typeof value === "string" && WANTED_ORIGIN_SET.has(value);
}

/**
 * Why a wanted item last entered or changed state. The stored `reason` stays
 * the human sentence; this is the stable code the wire and the dashboard map
 * to labels without parsing prose.
 */
export const WANTED_REASONS = [
  "discover",
  "backfill",
  "forward-tracking",
  "missing-season",
  "missing-episode",
  "imported-by-grab",
  "grabbed-by",
  "grab-failed",
  "grab-vanished",
  "manual",
] as const;
export type WantedReason = (typeof WANTED_REASONS)[number];

export const WANTED_REASON = {
  discover: "discover",
  backfill: "backfill",
  "forward-tracking": "forward-tracking",
  "missing-season": "missing-season",
  "missing-episode": "missing-episode",
  "imported-by-grab": "imported-by-grab",
  "grabbed-by": "grabbed-by",
  "grab-failed": "grab-failed",
  "grab-vanished": "grab-vanished",
  manual: "manual",
} as const satisfies Readonly<Record<WantedReason, WantedReason>>;

const WANTED_REASON_SET: ReadonlySet<string> = new Set(WANTED_REASONS);

export function isWantedReason(value: unknown): value is WantedReason {
  return typeof value === "string" && WANTED_REASON_SET.has(value);
}

const LEGACY_WANTED_REASON_EXACT: Readonly<Record<string, WantedReason>> = {
  "wanted from Discover": WANTED_REASON.discover,
  backfill: WANTED_REASON.backfill,
  "forward tracking": WANTED_REASON["forward-tracking"],
  "missing season": WANTED_REASON["missing-season"],
  "missing episode": WANTED_REASON["missing-episode"],
};

const LEGACY_WANTED_REASON_PREFIXES: readonly (readonly [string, WantedReason])[] = [
  ["imported by grab", WANTED_REASON["imported-by-grab"]],
  ["grabbed by", WANTED_REASON["grabbed-by"]],
  ["grab failed", WANTED_REASON["grab-failed"]],
  ["grab vanished", WANTED_REASON["grab-vanished"]],
];

/** Recover the stable code for an item stored before `reasonCode` existed. */
export function wantedReasonCodeOf(reason: string | null): WantedReason | null {
  const text = reason?.trim() ?? "";
  if (text === "") return null;
  const exact = LEGACY_WANTED_REASON_EXACT[text];
  if (exact !== undefined) return exact;
  for (const [prefix, code] of LEGACY_WANTED_REASON_PREFIXES) {
    if (text.startsWith(prefix)) return code;
  }
  return null;
}

/**
 * The person's taste, resolved once per run.
 *
 * `preferredGenres` is the *active* map: weighted entries and extras at 1.0,
 * with exclusions already removed, in the order the settings resolve them. A
 * consumer therefore never re-applies the exclusion rule or guesses an extra's
 * weight, and the run agrees with the Taste page because both read
 * `activeGenres`. Seed artists travel with the run so a source can query them;
 * they carry no policy meaning — a seed widens the candidate net and never
 * bypasses the floor or a validator.
 */
export interface DiscoveryTaste {
  readonly preferredGenres: Readonly<Record<string, number>>;
  readonly extraGenres: readonly string[];
  readonly excludeGenres: readonly string[];
  readonly seedArtists: readonly string[];
  readonly blockedArtists: readonly string[];
  readonly genreTopN: number;
}

/** What a source is allowed to rely on, and what it must honour. */
export interface DiscoveryContext {
  /** Per-source bound; a source may return fewer, never more usefully more. */
  readonly limit: number;
  /** The run's single clock reading, so every candidate is scored against one instant. */
  readonly now: string;
  /** The taste the run is applying; a seed-aware source may query these ids. */
  readonly taste: DiscoveryTaste;
  readonly signal?: AbortSignal;
}

export interface CandidateSource<TCandidate> {
  readonly id: string;
  readonly label: string;
  fetch(context: DiscoveryContext): Promise<readonly TCandidate[]>;
}

export interface OwnershipOracle<TCandidate> {
  owned(candidate: TCandidate): Promise<boolean>;
}

/** The subject policy facts the discovery engine reads. */
export interface SubjectPolicyView {
  readonly tracking: CatalogTracking;
  readonly favourite: boolean;
  readonly priority: number;
}

/**
 * The durable subject policy, resolved by the composition that owns the store.
 * Absent or null means no policy row exists for the subject.
 */
export interface SubjectPolicyOracle {
  forSubject(subject: {
    readonly mediaType: MediaType;
    readonly subjectKind: string;
    readonly subjectId: string;
  }): SubjectPolicyView | null | Promise<SubjectPolicyView | null>;
}

export interface SubjectIdentity {
  readonly subjectId: string;
  readonly subjectName: string;
}

/**
 * `fields` is the addressability check; `missing` adds requirements that are
 * not one field (TV's "season + episodes, or absolute"). The engine turns a
 * missing requirement into a `name_plausibility` rejection, the same gate the
 * prior music engine used for a name that could not be taken seriously.
 */
export interface WantedRequirement<TCandidate> {
  readonly fields: readonly string[];
  missing?(candidate: TCandidate): readonly string[];
}

export interface DiscoveryPolicyContext {
  readonly now: string;
  readonly lookbackDays: number;
  /** Resolved once by the engine, so every scorer and validator sees one taste. */
  readonly taste: DiscoveryTaste;
}

export interface WantedDomain<TCandidate> {
  /** A domain id, not a media type: `music.release`, `movie.feature`, `tv.episode`. */
  readonly id: string;
  readonly mediaType: MediaType;
  readonly subjectKind: string;
  readonly label: string;
  readonly description: string;
  /** What one wanted item represents: a release, an episode, a film. */
  readonly unit: string;
  readonly sources: readonly CandidateSource<TCandidate>[];
  readonly ownership?: OwnershipOracle<TCandidate>;
  /** May an approved survivor become a wanted item? */
  promoteWhen(candidate: TCandidate, validation: Validation): boolean;
  readonly require: WantedRequirement<TCandidate>;
  /** How a candidate becomes a provider-agnostic subject id and display name. */
  identify(candidate: TCandidate): SubjectIdentity;
  /** Dedupe key; defaults to the identified subject id. */
  key?(candidate: TCandidate): string;
  /** A fresh policy per run, so a time-based scorer sees the run's instant. */
  createPolicy(context: DiscoveryPolicyContext): MediaPolicyContract<TCandidate>;
  /** Explain the positive evidence recorded for a published candidate, not why a download started. */
  explain?(candidate: TCandidate, taste: DiscoveryTaste, contributions: Readonly<Record<string, number>>): string | null;
}

export interface WantedItem {
  readonly id: string;
  readonly domainId: string;
  readonly mediaType: MediaType;
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly state: WantedState;
  readonly reason: string | null;
  /** Stable reason code; absent on old stored rows that only carried `reason`. */
  readonly reasonCode?: WantedReason | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly runId: string | null;
  /** Where this item came from: scheduled discovery, library backfill, tracking or a person. */
  readonly origin: WantedOrigin;
  /** Absent means the media type's quality gate; `best` overrides floor and ceiling. */
  readonly quality?: WantedQuality;
  /** Provider release date ("YYYY-MM-DD" or a shorter partial); pauses searching while future. */
  readonly releaseDate?: string | null;
  /**
   * The provider's original-language title when `subjectName` is a localized
   * display title. Release names usually keep the original title, so it is the
   * fallback indexer query when the display title finds no approved release.
   */
  readonly originalTitle?: string | null;
}

export interface WantedItemInput {
  readonly domainId: string;
  readonly mediaType: MediaType;
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly state?: WantedState;
  readonly reason?: string | null;
  readonly reasonCode?: WantedReason | null;
  readonly runId?: string | null;
  /** Defaults from `runId`: null is manual, `backfill-…` is backfill, else discovery. */
  readonly origin?: WantedOrigin;
  readonly quality?: WantedQuality;
  /** Provider release date; a future value pauses scheduled searches. */
  readonly releaseDate?: string | null;
  /** The provider's original-language title when `subjectName` is localized. */
  readonly originalTitle?: string | null;
  /** Test seam; defaults to the store clock. */
  readonly at?: string;
}

export interface WantedFilter {
  readonly domainId?: string | undefined;
  readonly mediaType?: MediaType | undefined;
  readonly state?: WantedState | undefined;
  readonly scope?: WantedScope | undefined;
  readonly catalogKey?: string | undefined;
}

/** A bulk operation names explicit ids or the domain, media and state scope. */
export type WantedBulkSelection =
  | { readonly ids: readonly string[] }
  | { readonly filter: WantedFilter };

export const WANTED_BULK_ACTION = {
  state: "state",
  delete: "delete",
} as const;
export type WantedBulkAction = (typeof WANTED_BULK_ACTION)[keyof typeof WANTED_BULK_ACTION];

export interface WantedBulkRefusal {
  readonly id: string;
  readonly code: "not-found" | "invalid-transition" | "wanted-cap";
  readonly message: string;
}

export interface WantedBulkReport {
  readonly dryRun: boolean;
  readonly action: WantedBulkAction;
  readonly state: WantedState | null;
  /** Selection size: unique ids, or all items matching the filter. */
  readonly matched: number;
  readonly changed: number;
  readonly unchanged: number;
  readonly refused: number;
  /** Ids that changed (or would change in a dry run). */
  readonly changedIds: readonly string[];
  readonly refusals: readonly WantedBulkRefusal[];
}

/**
 * One changed item carried by the single `wanted.bulk.applied` event. The
 * bulk event names what changed instead of emitting one event per item.
 */
export interface WantedBulkEventItem {
  readonly id: string;
  readonly subjectName: string;
  readonly subjectId: string;
  readonly domainId: string;
  readonly mediaType: MediaType;
  readonly fromState: WantedState | null;
  readonly toState: WantedState | null;
}

export interface WantedOutcomeCounts {
  considered: number;
  published: number;
  belowFloor: number;
  rejected: number;
  deferred: number;
  promoted: number;
}

export interface WantedSourceReport extends WantedOutcomeCounts {
  readonly id: string;
  readonly label: string;
  readonly runId: string;
  readonly byGate: Record<string, number>;
  readonly byReason: Record<string, number>;
  readonly durationMs: number;
  readonly error: string | null;
}

export interface WantedRunError {
  readonly source: string;
  readonly message: string;
}

export interface DiscoveryRunReport extends WantedOutcomeCounts {
  readonly runId: string;
  readonly domainId: string;
  readonly mediaType: MediaType;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly durationMs: number;
  readonly floor: number;
  readonly weights: Record<string, number>;
  readonly byGate: Record<string, number>;
  readonly byReason: Record<string, number>;
  readonly sources: readonly WantedSourceReport[];
  readonly errors: readonly WantedRunError[];
  /** Eligible survivors held back by a wanted per-run, daily or total cap. */
  readonly held: number;
  /** Why nothing ran, in our words; null on a normal run. */
  readonly note: string | null;
}

export interface RunDiscoveryOptions {
  /** Source ids; omitted means every configured source. */
  readonly sources?: readonly string[];
  readonly limitPerSource?: number;
  readonly floor?: number;
  readonly weights?: Record<string, number>;
  /** Pins the effective settings read; defaults to the process settings at run time. */
  readonly settings?: import("../settings.js").Settings;
  readonly now?: string;
  readonly promote?: boolean;
  /** Retain up to this many eligible music recommendations from the run. */
  readonly musicRecommendationLimit?: number;
  readonly runId?: string;
  /** Attribution for wanted-item audit events; decided by the caller, never a request field. */
  readonly actor?: string;
  /** Required when `promote` is true; the run writes wanted items through it. */
  readonly store?: import("./store.js").WantedStore;
  /** Optional durable subject policy; defaults to no policy. */
  readonly policyFor?: SubjectPolicyOracle;
  /**
   * Exact subject ids to keep, for a caller running one movie or one subject.
   * Absent means no filter. A candidate whose identified subject is not listed
   * is left out before evaluation and records no decision.
   */
  readonly subjectIds?: readonly string[];
  /** Subject-id prefixes to keep, for a series' episode subjects (`tvdb:1:`). */
  readonly subjectPrefixes?: readonly string[];
  /** Aborts source fetches and stops between sources when the caller times out. */
  readonly signal?: AbortSignal;
}

export function fieldPresent(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

export function missingRequirements<TCandidate>(
  requirement: WantedRequirement<TCandidate>,
  candidate: TCandidate,
): string[] {
  const missing: string[] = [];
  const record = candidate as unknown as Record<string, unknown>;
  for (const field of requirement.fields) {
    if (!fieldPresent(record[field])) missing.push(field);
  }
  if (requirement.missing !== undefined) missing.push(...requirement.missing(candidate));
  return [...new Set(missing)];
}
