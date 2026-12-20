/**
 * The metadata-provider port.
 *
 * A provider is a source of facts about a subject, never the owner of its
 * identity: provider ids are aliases we store, because keying on them lets a
 * provider merge delete our history. The port therefore exposes one flat,
 * provider-agnostic view of an entity and keeps the raw payload beside it for
 * fields we have not modelled yet. It also separates "this id does not exist"
 * from "the provider could not answer" — a missing id is a recorded fact, an
 * outage is a reason to try again, and collapsing the two turns a provider
 * outage into a mass deletion.
 */

/**
 * The kinds the port can name. The music kinds are MusicBrainz's and the screen
 * kinds are TMDB's; no provider serves both, so a provider that is asked for a
 * kind it does not hold refuses with `ProviderError("unsupported")` rather than
 * answering "nothing found" — an empty answer would be stored as a fact.
 */
import { isRecord } from "../json.js";

export const SUBJECT_KINDS = [
  "artist",
  "release-group",
  "release",
  "recording",
  "work",
  "movie",
  "series",
] as const;
export type SubjectKind = (typeof SUBJECT_KINDS)[number];

export function isSubjectKind(value: unknown): value is SubjectKind {
  return typeof value === "string" && (SUBJECT_KINDS as readonly string[]).includes(value);
}

export interface ProviderSubject {
  /** The provider this id belongs to, e.g. "musicbrainz". */
  readonly provider: string;
  readonly providerId: string;
  readonly kind: SubjectKind;
}

export const DATE_PRECISIONS = ["year", "month", "day", "unknown"] as const;
export type DatePrecision = (typeof DATE_PRECISIONS)[number];

/**
 * Date uncertainty is a property of the date, not a scoring tolerance. A
 * year-only release must stay distinguishable from a day-precise one, or an
 * edition check silently treats "some time in 1973" as 9 November 1973.
 */
export interface ProviderDate {
  /** Canonical partial ISO date ("1973", "1973-11", "1973-11-09"), or "" when unknown. */
  readonly value: string;
  readonly precision: DatePrecision;
}

export const CREDIT_ROLES = [
  "album-artist",
  "release-artist",
  "recording-artist",
  "composer",
  "conductor",
  "ensemble",
  "performer",
] as const;
export type CreditRole = (typeof CREDIT_ROLES)[number];

export interface ProviderCredit {
  /** Null only when the provider credits a name it cannot identify. */
  readonly artistId: string | null;
  readonly name: string;
  readonly role: CreditRole;
  /** Zero-based position in the provider's credit list. */
  readonly order: number;
}

export interface ProviderLabel {
  readonly name: string | null;
  readonly catalogueNumber: string | null;
}

export interface ProviderMedia {
  readonly format: string | null;
  /** Discs of this format; a two-CD release is one entry with discCount 2. */
  readonly discCount: number;
  readonly trackCount: number;
}

export interface ProviderReleaseGroupRef {
  readonly id: string;
  readonly title: string;
  readonly primaryType: string | null;
  readonly secondaryTypes: readonly string[];
  readonly firstReleaseDate: ProviderDate;
}

export interface ProviderLifeSpan {
  readonly begin: string | null;
  readonly end: string | null;
  readonly ended: boolean;
}

export interface ProviderAlias {
  readonly name: string;
  readonly sortName: string | null;
  readonly locale: string | null;
  /** The provider's own alias classification, untouched. */
  readonly type: string | null;
  readonly primary: boolean;
  readonly begin: string | null;
  readonly end: string | null;
}

export interface SearchQuery {
  /** Artist name, matched against the entity's artist credit. */
  readonly artist?: string;
  /** The entity's own title: artist name, release title, recording title or work title. */
  readonly title?: string;
  /** Release-group title, for kinds whose provider indexes one. */
  readonly releaseGroup?: string;
  /** 1..100; the provider applies its own default when omitted. */
  readonly limit?: number;
}

export interface ProviderCandidate {
  readonly provider: string;
  readonly providerId: string;
  readonly kind: SubjectKind;
  readonly name: string;
  readonly sortName: string | null;
  readonly disambiguation: string | null;
  /** The provider's own score, 0..100, or null when it did not score the hit. */
  readonly score: number | null;
  /** `score` normalised to 0..1, so callers can compare providers without knowing their scale. */
  readonly confidence: number | null;
  /** Display text of the artist credit, when the entity has one. */
  readonly artist: string | null;
  readonly date: ProviderDate | null;
  readonly primaryType: string | null;
  readonly secondaryTypes: readonly string[];
  /**
   * The alias that matched the search term, when the hit was found through an
   * alias rather than the canonical name. Null otherwise: a candidate that
   * matched on its own name needs no explanation for why it is here.
   */
  readonly matchedAlias: string | null;
  /**
   * Artist identity facts a picker needs to tell two same-named hits apart.
   * They are display, never matching: a provider that does not serve artists
   * answers null/empty, and a caller must not read "unknown" as "absent".
   */
  readonly country: string | null;
  readonly area: string | null;
  /** Where a person or group was formed, when the provider distinguishes it. */
  readonly beginArea: string | null;
  readonly lifeSpan: ProviderLifeSpan | null;
  readonly gender: string | null;
  /** The provider's top tags, already ranked and capped by the adapter. */
  readonly tags: readonly string[];
}

export interface ProviderEntityBase {
  readonly provider: string;
  /** The provider's id. Store it as an alias; never use it as our primary key. */
  readonly id: string;
  readonly kind: SubjectKind;
  readonly name: string;
  readonly sortName: string | null;
  readonly disambiguation: string | null;
  readonly providerIds: Readonly<Record<string, string>>;
  /** ISO 8601 instant at which the provider supplied this payload. */
  readonly fetchedAt: string;
  readonly score: number | null;
  readonly confidence: number | null;
  /** The untouched provider payload, so an unmodelled field is not lost. */
  readonly raw: unknown;
}

export interface ArtistEntity extends ProviderEntityBase {
  readonly kind: "artist";
  readonly aliases: readonly ProviderAlias[];
  readonly type: string | null;
  readonly country: string | null;
  readonly area: string | null;
  readonly beginArea: string | null;
  readonly gender: string | null;
  readonly lifeSpan: ProviderLifeSpan | null;
  readonly tags: readonly string[];
  readonly genres?: readonly string[];
  readonly imageUrl?: string | null;
}

export interface ReleaseGroupEntity extends ProviderEntityBase {
  readonly kind: "release-group";
  readonly title: string;
  readonly primaryType: string | null;
  readonly secondaryTypes: readonly string[];
  readonly firstReleaseDate: ProviderDate;
  readonly credits: readonly ProviderCredit[];
}

export interface ReleaseEntity extends ProviderEntityBase {
  readonly kind: "release";
  readonly title: string;
  readonly date: ProviderDate;
  readonly country: string | null;
  readonly status: string | null;
  readonly barcode: string | null;
  readonly labels: readonly ProviderLabel[];
  readonly media: readonly ProviderMedia[];
  readonly releaseGroup: ProviderReleaseGroupRef | null;
  readonly credits: readonly ProviderCredit[];
}

export interface RecordingEntity extends ProviderEntityBase {
  readonly kind: "recording";
  readonly title: string;
  readonly lengthMs: number | null;
  readonly credits: readonly ProviderCredit[];
}

export interface WorkEntity extends ProviderEntityBase {
  readonly kind: "work";
  readonly title: string;
  readonly type: string | null;
  readonly language: string | null;
  readonly credits: readonly ProviderCredit[];
}

export interface MovieEntity extends ProviderEntityBase {
  readonly kind: "movie";
  readonly title: string;
  readonly date: ProviderDate;
  /** The provider's own type word ("movie"), kept because it is not our vocabulary. */
  readonly primaryType: string | null;
  /**
   * Empty: a film cast is not the music credit model this port carries, and a
   * credit with a guessed role is worse than one that is still in `raw`.
   */
  readonly credits: readonly ProviderCredit[];
}

export interface SeriesEntity extends ProviderEntityBase {
  readonly kind: "series";
  readonly title: string;
  /** The first air date; a show has no single release date. */
  readonly date: ProviderDate;
  /** The provider's own type word ("tv"), kept because it is not our vocabulary. */
  readonly primaryType: string | null;
  readonly credits: readonly ProviderCredit[];
}

export type ProviderEntity =
  | ArtistEntity
  | ReleaseGroupEntity
  | ReleaseEntity
  | RecordingEntity
  | WorkEntity
  | MovieEntity
  | SeriesEntity;

export const PROVIDER_ERROR_KINDS = [
  "missing",
  "unavailable",
  "rate-limited",
  "invalid-response",
  "auth",
  "unsupported",
] as const;

/**
 * Why a provider refused, in the words a person can act on.
 *
 * `rate-limited` and `unavailable` are transport facts: the first says the answer
 * was a 429 or a 503, the second that nothing came back. Neither says *whose
 * fault it is*, and the difference decides what an operator does — wait, slow
 * down, or stop and look. So the refusal carries a cause of its own:
 *
 * - `throttled` — we asked too often and were told how long to wait;
 * - `degraded` — the provider is unwell and did not say for how long;
 * - `blocked` — the address was refused outright; retrying makes it worse.
 */
export const PROVIDER_FAULT_CAUSES = ["throttled", "degraded", "blocked"] as const;
export type ProviderFaultCause = (typeof PROVIDER_FAULT_CAUSES)[number];
export type ProviderErrorKind = (typeof PROVIDER_ERROR_KINDS)[number];

export interface ProviderErrorOptions {
  cause?: unknown;
  retryAfterMs?: number | null;
  status?: number | null;
  /** Whose fault the refusal was; absent when it was not a block at all. */
  fault?: ProviderFaultCause | null;
  /** When the provider will be tried again, when a pause was recorded. */
  pausedUntil?: string | null;
}

/**
 * What a provider's cheapest authenticated call answered.
 *
 * A probe is a fact about the credential now, not a lookup: `status` is the
 * provider's own HTTP status when it answered, and `reason` is a sentence a
 * person can act on. Neither field ever carries the credential — the provider
 * that builds the reason owns that rule.
 */
export interface ProviderProbeResult {
  readonly status: number | null;
  readonly reason: string | null;
}

/**
 * `missing` is a fact to record; `unsupported` is a permanent answer from this
 * provider (ask another one, never retry this one); every other kind is a
 * reason to retry later. A caller that treats them alike either erases valid
 * aliases or fails forever.
 */
export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly retryAfterMs: number | null;
  readonly status: number | null;
  /** `throttled`, `degraded` or `blocked`; null when it was not a block. */
  readonly fault: ProviderFaultCause | null;
  /** The recorded pause this refusal caused, so a caller can report it. */
  readonly pausedUntil: string | null;

  constructor(kind: ProviderErrorKind, message: string, options: ProviderErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "ProviderError";
    this.kind = kind;
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.status = options.status ?? null;
    this.fault = options.fault ?? null;
    this.pausedUntil = options.pausedUntil ?? null;
  }

  static is(error: unknown): error is ProviderError {
    return error instanceof ProviderError;
  }
}

/** A provider answered a shape it promised not to; the call cannot be trusted. */
export function invalidResponse(message: string): ProviderError {
  return new ProviderError("invalid-response", message);
}

/** A nested value that must be a JSON object, or the provider answered nonsense. */
export function requireRecordField(payload: unknown, what: string): Record<string, unknown> {
  if (!isRecord(payload)) throw invalidResponse(`${what} must be a JSON object`);
  return payload;
}

/** A non-empty string field; the presence check is literal, not trimmed. */
export function requiredStringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.length === 0) {
    throw invalidResponse(`${key} must be a non-empty string`);
  }
  return value;
}

/** An optional string field: absent or empty is `null`, a non-string is refused. */
export function optionalStringField(
  record: Record<string, unknown>,
  key: string,
): string | null {
  const value = record[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw invalidResponse(`${key} must be a string`);
  return value.length === 0 ? null : value;
}

/**
 * The one predicate for "a provider refusal worth retrying later": missing and
 * unsupported are final answers, every other ProviderError may succeed on a
 * later attempt. Shared by enrichment and the job runner so they agree.
 */
export function isRetryableProviderError(error: unknown): boolean {
  return ProviderError.is(error) && error.kind !== "missing" && error.kind !== "unsupported";
}

export interface MetadataProvider {
  readonly id: string;
  lookup(subject: ProviderSubject, includes?: readonly string[]): Promise<ProviderEntity>;
  search(kind: SubjectKind, query: SearchQuery): Promise<readonly ProviderCandidate[]>;
  aliases(kind: SubjectKind, providerId: string): Promise<readonly ProviderAlias[]>;
}
