/**
 * Data shapes for release-name parsing.
 *
 * Every field is evidence from the string, never a default. "Absent" means the
 * name did not say, which is why quality fields and the year are optional and
 * the season/episode lists may be empty. Resolving a release against a library
 * is a later stage; confusing a parser default with a stated fact is how a
 * remake gets matched to the wrong subject.
 *
 * Revision never participates in identity. A PROPER or REPACK has a corrected
 * payload but describes the same release, so two names differing only in
 * revision must not become two subjects.
 */

import { RELEASE_RESOLUTIONS, type ReleaseResolution } from "../domain.js";

export const GRAMMAR_IDS = [
  "air-date",
  "multi-part",
  "episode-season",
  "season-pack",
  "anime-absolute",
  "generic",
  "absolute",
] as const;
export type GrammarId = (typeof GRAMMAR_IDS)[number];

export const REFUSAL_REASONS = [
  "empty",
  "obfuscated",
  "yenc",
  "season-folder",
  "no-title",
  "no-grammar",
  "descending-range",
  "invalid-date",
  "invalid-absolute",
  "too-long",
] as const;
export type RefusalReason = (typeof REFUSAL_REASONS)[number];

/** Which level of a path the fields came from, per the file/season/directory ladder. */
export const PARSE_LEVELS = ["file", "seasonFolder", "directory+file", "directory"] as const;
export type ParseLevel = (typeof PARSE_LEVELS)[number];

/** Mirrors the engine's TV vocabulary so a parsed value can be placed on its ladder. */
export const QUALITY_SOURCES = ["sdtv", "dvd", "web", "hdtv", "bluray", "remux"] as const;
export type QualitySource = (typeof QUALITY_SOURCES)[number];

export const QUALITY_RESOLUTIONS = RELEASE_RESOLUTIONS;
export type QualityResolution = ReleaseResolution;

export const REVISION_KINDS = ["proper", "repack", "rerip", "real"] as const;
export type RevisionKind = (typeof REVISION_KINDS)[number];

export interface Revision {
  /** A bare proper/repack/rerip implies 2: it supersedes the first attempt. */
  readonly version: number;
  readonly kinds: readonly RevisionKind[];
  /** REAL is counted, not flagged: REAL.REAL is a third attempt, not a boolean. */
  readonly realCount: number;
}

export interface Provenance {
  readonly origin: "name" | "directory" | "seasonFolder";
  /** The exact spelling that produced the value. */
  readonly evidence: string;
}

export interface QualityField<T> {
  readonly value: T;
  readonly provenance: Provenance;
}

export interface Quality {
  readonly source?: QualityField<QualitySource> | undefined;
  readonly resolution?: QualityField<QualityResolution> | undefined;
  readonly revision?: QualityField<Revision> | undefined;
}

export interface ReleaseGroup {
  readonly name: string;
  readonly source: "bracket" | "hyphen";
  /**
   * Bracket groups are stated by the release. Hyphen groups are inferred from
   * position and can be false positives (a hyphenated title), so they are
   * always low confidence rather than pretending to certainty.
   */
  readonly confidence: "high" | "low";
}

export interface LanguageTag {
  /** Canonical ISO 639-1 code where one exists. */
  readonly code: string;
  readonly evidence: string;
}

export interface AirDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

export type AmbiguityField = "airDate" | "seasons" | "episode" | "absolute" | "year";

export interface Ambiguity {
  readonly field: AmbiguityField;
  readonly detail: string;
  /** Named competing readings; the primary fields hold the first one. */
  readonly readings: readonly string[];
}

export interface ReleaseFlags {
  readonly seasonPack: boolean;
  readonly multiSeason: boolean;
  readonly partialSeason: boolean;
  readonly special: boolean;
  readonly split: boolean;
  readonly miniSeries: boolean;
}

export interface ParseEvidence {
  /** The grammar whose match produced the identity fields. */
  readonly grammar: GrammarId;
  /** The exact marker spelling the grammar consumed, e.g. "S01E02". */
  readonly match: string;
  /** Token spellings used to establish identity, including a leading bracket group. */
  readonly consumed: readonly string[];
  /** Guesses that a caller must be able to explain later. */
  readonly assumptions: readonly string[];
  readonly level: ParseLevel;
}

export interface ParsedRelease {
  readonly raw: string;
  readonly title: string;
  /** Release/title year, kept apart from the title so reboots survive resolution. */
  readonly year?: number;
  readonly seasons: readonly number[];
  readonly episodes: readonly number[];
  /** Absolute numbering; a decimal is a split special, not a rounding problem. */
  readonly absolute?: number;
  /** Absolute batch span when the name states a range instead of one number. */
  readonly absoluteRange?: readonly [number, number];
  readonly airDate?: AirDate;
  /** Partial-season (Part/Vol) ordinal, when stated. */
  readonly part?: number;
  readonly flags: ReleaseFlags;
  readonly group?: ReleaseGroup;
  readonly languages: readonly LanguageTag[];
  readonly quality: Quality;
  /** Everything after the last identity marker; languages are read only from here. */
  readonly technicalTail: string;
  readonly ambiguous?: readonly Ambiguity[];
  readonly parse: ParseEvidence;
}

export interface ParseSuccess {
  readonly ok: true;
  readonly release: ParsedRelease;
  /** 0..1, derived from grammar precision and the assumptions that were needed. */
  readonly confidence: number;
}

export interface ParseFailure {
  readonly ok: false;
  readonly reason: RefusalReason;
  readonly detail: string;
}

export type ParseResult = ParseSuccess | ParseFailure;

export interface ParseContext {
  /** Season implied by the containing folder; used only when the name states none. */
  readonly seasonFolder?: number;
  /** Folder name (or path whose last segment is the folder), used as title context. */
  readonly directory?: string;
  /**
   * Injected reference time for the daily future-date guard. Without it the
   * parser never reads the clock, so results are reproducible offline.
   */
  readonly now?: Date;
}
