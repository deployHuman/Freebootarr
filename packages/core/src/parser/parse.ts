/**
 * The parser's assembly step.
 *
 * Grammars and their refusal rules live in `grammars.ts`; quality, languages
 * and the name-shape checks live in `quality.ts`. This module normalises and
 * tokenises once, runs the grammar ladder in priority order, and assembles a
 * result: the file/season/directory merge, the confidence and the public
 * `parseReleaseName` entry point.
 */

import type {
  Ambiguity,
  GrammarId,
  LanguageTag,
  ParseContext,
  ParseLevel,
  ParseResult,
  ParsedRelease,
  Quality,
  QualityField,
  RefusalReason,
} from "./types.js";
import { detectGroup } from "./group.js";
import {
  cleanTitle,
  leadingBracketEnd,
  matchAbsolute,
  matchAirDate,
  matchAnimeAbsolute,
  matchEpisodeSeason,
  matchGeneric,
  matchMultiPart,
  matchSeasonPack,
  pad,
  type GrammarInput,
  type GrammarMatch,
  type GrammarOutcome,
} from "./grammars.js";
import {
  detectLanguages,
  detectQuality,
  flagsFor,
  isObfuscated,
  isYenc,
  tailHasSpecialTag,
} from "./quality.js";
import {
  normaliseName,
  stripNumberLikeNonMarkers,
  tokenise,
  type NormalisedName,
  type Token,
} from "./tokens.js";

interface InternalSuccess {
  readonly ok: true;
  readonly release: ParsedRelease;
  readonly confidence: number;
  /** True when the season came from the mini-series season-1 assumption. */
  readonly seasonAssumed: boolean;
}

interface InternalFailure {
  readonly ok: false;
  readonly reason: RefusalReason;
  readonly detail: string;
}

type InternalResult = InternalSuccess | InternalFailure;

const BASE_CONFIDENCE: Readonly<Record<GrammarId, number>> = {
  "air-date": 0.9,
  "multi-part": 0.95,
  "episode-season": 0.95,
  "season-pack": 0.9,
  "anime-absolute": 0.85,
  generic: 0.7,
  absolute: 0.5,
};

function buildSuccess(params: {
  readonly normalisedAssumptions: readonly string[];
  readonly raw: string;
  readonly cleaned: string;
  readonly tokens: readonly Token[];
  readonly inputTitleFrom: number;
  readonly match: GrammarMatch;
}): InternalResult {
  const { match } = params;
  const title = cleanTitle(params.tokens, params.inputTitleFrom, match.markerFrom);
  if (title.length === 0) {
    return {
      ok: false,
      reason: "no-title",
      detail: "identity marker found but no title precedes it",
    };
  }

  const tailStart = params.tokens[match.markerTo]?.start ?? params.cleaned.length;
  let tail = params.cleaned.slice(tailStart).trim();
  tail = tail.replace(/^[\s\-~–—:|]+/, "").trim();

  const special = match.special || match.seasons.includes(0) || tailHasSpecialTag(tail);
  const flags = flagsFor(
    match.seasons,
    match.episodes,
    match.absolute,
    match.absoluteRange,
    match.airDate,
    match.part,
    special,
    match.split,
    match.miniSeries,
  );

  const quality = detectQuality(params.tokens);
  const group = detectGroup(params.tokens);
  const languages = detectLanguages(tail);

  const assumptions = [
    ...params.normalisedAssumptions,
    ...match.assumptions,
    ...(group?.source === "hyphen"
      ? ["hyphen group inferred from position; may be a false positive"]
      : []),
  ];

  let confidence = BASE_CONFIDENCE[match.grammar];
  if (match.ambiguous.length > 0) confidence -= 0.15;
  if (match.seasonAssumed) confidence -= 0.1;
  if (match.miniSeries) confidence -= 0.05;
  if (match.grammar === "generic" && match.match === "") confidence -= 0.2;
  if (match.grammar === "absolute") confidence -= 0.05;
  confidence = Math.max(0.05, Math.min(0.99, confidence));
  confidence = Math.round(confidence * 100) / 100;

  const release: ParsedRelease = {
    raw: params.raw,
    title,
    ...(match.year === undefined ? {} : { year: match.year }),
    seasons: match.seasons,
    episodes: match.episodes,
    ...(match.absolute === undefined ? {} : { absolute: match.absolute }),
    ...(match.absoluteRange === undefined ? {} : { absoluteRange: match.absoluteRange }),
    ...(match.airDate === undefined ? {} : { airDate: match.airDate }),
    ...(match.part === undefined ? {} : { part: match.part }),
    flags,
    ...(group === undefined ? {} : { group }),
    languages,
    quality,
    technicalTail: tail,
    ...(match.ambiguous.length === 0 ? {} : { ambiguous: match.ambiguous }),
    parse: {
      grammar: match.grammar,
      match: match.match,
      consumed: match.consumed,
      assumptions,
      level: "file",
    },
  };

  return {
    ok: true,
    release,
    confidence,
    seasonAssumed: match.seasonAssumed,
  };
}

function isBareSeasonFolder(cleaned: string): boolean {
  const value = cleaned.trim();
  if (/^S\d{1,3}$/i.test(value)) return true;
  if (/^(?:season|saison|sezon|stagione|temporada|säsong|sasong|seizoen|kausi|sæson|sesong)\s*\d{1,3}$/i.test(value)) {
    return true;
  }
  if (/^(?:specials?|extras?)$/i.test(value)) return true;
  if (/^\d{1,3}$/.test(value)) return true;
  return false;
}

/**
 * A file-name fragment read as if it were the title.
 *
 * `source` is already normalised and already inside the cap, so it is not run
 * through `normaliseName` a second time: the synthetic prefix is a device to
 * make the grammar read a bare name as a title, and charging its six characters
 * against the cap refused fragments the name itself had room for.
 */
function parseFragment(source: string, now?: Date): InternalResult {
  const raw = `Title ${source}`;
  return parseNormalised(
    { raw, cleaned: raw, extension: "", assumptions: [], truncatedTo: null },
    now,
  );
}

function parseSingle(raw: string, now?: Date): InternalResult {
  if (raw.trim().length === 0) {
    return { ok: false, reason: "empty", detail: "release name is empty" };
  }
  if (isYenc(raw)) {
    return { ok: false, reason: "yenc", detail: "yEnc or usenet segment junk, not a release name" };
  }

  const normalised = normaliseName(raw);
  if (normalised.truncatedTo !== null) {
    // Refused, not truncated: the prefix of an over-long title is a different
    // title, and it would become the fingerprint two indexers merge on.
    return {
      ok: false,
      reason: "too-long",
      detail: `name is longer than ${normalised.truncatedTo} characters, which is not a release name`,
    };
  }
  return parseNormalised(normalised, now);
}

/** The grammar walk over an already-normalised name. */
function parseNormalised(normalised: NormalisedName, now?: Date): InternalResult {
  const cleaned = normalised.cleaned;
  const raw = normalised.raw;

  if (cleaned.length === 0) {
    return { ok: false, reason: "empty", detail: "name is only an extension or separators" };
  }
  if (isObfuscated(cleaned)) {
    return {
      ok: false,
      reason: "obfuscated",
      detail: "name looks hashed or random rather than like a release title",
    };
  }
  if (isBareSeasonFolder(cleaned)) {
    return {
      ok: false,
      reason: "season-folder",
      detail: "bare season folder or specials folder, not a release name",
    };
  }

  const tokens = tokenise(cleaned);
  const active = stripNumberLikeNonMarkers(tokens);
  const input: GrammarInput = {
    tokens,
    active,
    titleFrom: leadingBracketEnd(tokens),
    now,
  };

  // Specificity order, and an explicit coordinate outranks a date: a library
  // file is routinely named `Show - S01E02 - Title [2010-01-01]`, where the
  // date is when it aired and the S/E is which episode it is. Reading the date
  // first left the coordinates inside the title.
  const grammars: readonly ((value: GrammarInput) => GrammarOutcome)[] = [
    matchMultiPart,
    matchEpisodeSeason,
    matchAirDate,
    matchSeasonPack,
    matchAnimeAbsolute,
    matchGeneric,
    matchAbsolute,
  ];

  for (const grammar of grammars) {
    const outcome = grammar(input);
    if (outcome.kind === "refuse") {
      return { ok: false, reason: outcome.reason, detail: outcome.detail };
    }
    if (outcome.kind === "match") {
      return buildSuccess({
        normalisedAssumptions: normalised.assumptions,
        raw,
        cleaned,
        tokens,
        inputTitleFrom: input.titleFrom,
        match: outcome.match,
      });
    }
  }

  return {
    ok: false,
    reason: "no-grammar",
    detail: "no grammar matched: no date, season, episode, year or technical evidence",
  };
}

function basenameOf(directory: string): string {
  const parts = directory.split(/[\\/]+/).filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? "";
}

function extractSeasonFromFolder(name: string): number | undefined {
  const normalised = normaliseName(name);
  // A folder over the cap is one this file could not read, and the prefix of an
  // unreadable name is a different name. Searching it for `S07` is how a blob of
  // junk becomes the season a whole import is filed under.
  if (normalised.truncatedTo !== null) return undefined;
  const cleaned = normalised.cleaned;
  if (cleaned.length === 0) return undefined;

  const single = /^S(\d{1,2})$/i.exec(cleaned);
  if (single) return Number(single[1]);

  const word = /^(?:season|saison|sezon|stagione|temporada|säsong|sasong|seizoen|kausi|sæson|sesong)\s*(\d{1,2})$/i.exec(
    cleaned,
  );
  if (word) return Number(word[1]);

  const anywhere = /(?:^|[\s._-])S(\d{1,2})(?:$|[\s._-])/i.exec(cleaned);
  if (anywhere) return Number(anywhere[1]);

  const wordAnywhere =
    /(?:^|\s)(?:season|saison|sezon|stagione|temporada|säsong|seizoen|kausi|sæson|sesong)\s*(\d{1,2})(?:$|\s)/i.exec(
      cleaned,
    );
  if (wordAnywhere) return Number(wordAnywhere[1]);

  return undefined;
}

function relabelField<T>(
  field: QualityField<T> | undefined,
  origin: "directory" | "seasonFolder",
): QualityField<T> | undefined {
  if (field === undefined) return undefined;
  return {
    value: field.value,
    provenance: { origin, evidence: field.provenance.evidence },
  };
}

function mergeQuality(primary: Quality, secondary: Quality): Quality {
  return {
    source: primary.source ?? relabelField(secondary.source, "directory"),
    resolution: primary.resolution ?? relabelField(secondary.resolution, "directory"),
    revision: primary.revision ?? relabelField(secondary.revision, "directory"),
  };
}

function applySeasonFolder(
  success: InternalSuccess,
  season: number,
  level: ParseLevel,
): InternalSuccess {
  const release = success.release;
  const episodes = release.episodes;
  const flags = flagsFor(
    [season],
    episodes,
    release.absolute,
    release.absoluteRange,
    release.airDate,
    release.part,
    release.flags.special,
    release.flags.split,
    false,
  );

  return {
    ...success,
    release: {
      ...release,
      seasons: [season],
      flags,
      parse: {
        ...release.parse,
        level,
        assumptions: [
          ...release.parse.assumptions,
          "season folder supplied the season because the file name did not state one",
        ],
      },
    },
    seasonAssumed: false,
  };
}

function mergeWithDirectory(
  directory: InternalSuccess,
  file: InternalSuccess,
  level: ParseLevel,
): InternalSuccess {
  const base = directory.release;
  const extra = file.release;

  const seasons = base.seasons.length > 0 ? base.seasons : extra.seasons;
  const episodes = extra.episodes.length > 0 ? extra.episodes : base.episodes;
  const absolute = extra.absolute ?? base.absolute;
  const absoluteRange = extra.absoluteRange ?? base.absoluteRange;
  const airDate = base.airDate ?? extra.airDate;
  const part = extra.part ?? base.part;
  const year = extra.year ?? base.year;
  const group = extra.group ?? base.group;
  const quality = mergeQuality(extra.quality, base.quality);

  const languageMap = new Map<string, LanguageTag>();
  for (const language of [...base.languages, ...extra.languages]) {
    if (!languageMap.has(language.code)) languageMap.set(language.code, language);
  }

  const special = base.flags.special || extra.flags.special;
  const split = base.flags.split || extra.flags.split;
  const miniSeries = base.seasons.length === 0 && extra.flags.miniSeries;
  const flags = flagsFor(
    seasons,
    episodes,
    absolute,
    absoluteRange,
    airDate,
    part,
    special,
    split,
    miniSeries,
  );

  const ambiguous: Ambiguity[] = [...(base.ambiguous ?? []), ...(extra.ambiguous ?? [])];
  if (
    base.seasons.length > 0 &&
    extra.seasons.length > 0 &&
    !file.seasonAssumed &&
    base.seasons.join(",") !== extra.seasons.join(",")
  ) {
    ambiguous.push({
      field: "seasons",
      detail: "file name and directory state different seasons",
      readings: [
        `file: ${extra.seasons.map((value) => `S${pad(value)}`).join(", ")}`,
        `directory: ${base.seasons.map((value) => `S${pad(value)}`).join(", ")}`,
      ],
    });
  }

  const grammar = file.release.parse.grammar;
  const match = [base.parse.match, extra.parse.match].filter((value) => value.length > 0).join(" ");

  return {
    ok: true,
    confidence: Math.round(Math.min(directory.confidence, file.confidence) * 0.95 * 100) / 100,
    seasonAssumed: seasons.length === 0 && file.seasonAssumed,
    release: {
      ...extra,
      title: base.title,
      ...(year === undefined ? {} : { year }),
      seasons,
      episodes,
      ...(absolute === undefined ? {} : { absolute }),
      ...(absoluteRange === undefined ? {} : { absoluteRange }),
      ...(airDate === undefined ? {} : { airDate }),
      ...(part === undefined ? {} : { part }),
      flags,
      ...(group === undefined ? {} : { group }),
      languages: [...languageMap.values()],
      quality,
      technicalTail: extra.technicalTail.length > 0 ? extra.technicalTail : base.technicalTail,
      ...(ambiguous.length === 0 ? {} : { ambiguous }),
      parse: {
        grammar,
        match,
        consumed: [...base.parse.consumed, ...extra.parse.consumed],
        assumptions: [
          ...base.parse.assumptions,
          ...extra.parse.assumptions,
          "path context merged file name with its directory",
        ],
        level,
      },
    },
  };
}

export function parseReleaseName(name: string, context: ParseContext = {}): ParseResult {
  const file = parseSingle(name, context.now);
  const directoryName = context.directory === undefined ? "" : basenameOf(context.directory);
  const folderSeason =
    context.seasonFolder ??
    (directoryName.length > 0 ? extractSeasonFromFolder(directoryName) : undefined);

  if (file.ok) {
    let success = file;

    if (
      folderSeason !== undefined &&
      success.release.episodes.length > 0 &&
      success.release.absolute === undefined &&
      success.release.absoluteRange === undefined &&
      (success.seasonAssumed || success.release.seasons.length === 0)
    ) {
      success = applySeasonFolder(success, folderSeason, "seasonFolder");
    }

    const result: ParseResult = {
      ok: true,
      release: success.release,
      confidence: success.confidence,
    };
    return result;
  }

  if (directoryName.length === 0) return file;

  const directory = parseSingle(directoryName, context.now);
  // A fragment is only ever a title when it is the whole title. An over-cap
  // name is refused elsewhere, so reading its prefix here would be the one path
  // that turns "I cannot read this" back into a confident wrong answer. The
  // synthetic prefix is not part of the name and is not charged against the cap.
  const fragmentName = normaliseName(name);
  const fragmentSource = fragmentName.truncatedTo === null ? fragmentName.cleaned : "";
  const fragment =
    fragmentSource.length > 0 ? parseFragment(fragmentSource, context.now) : null;

  if (directory.ok && fragment !== null && fragment.ok) {
    let merged = mergeWithDirectory(directory, fragment, "directory+file");

    if (
      folderSeason !== undefined &&
      merged.release.episodes.length > 0 &&
      merged.release.absolute === undefined &&
      merged.release.absoluteRange === undefined &&
      (merged.seasonAssumed || merged.release.seasons.length === 0)
    ) {
      merged = applySeasonFolder(merged, folderSeason, "seasonFolder");
    }

    return {
      ok: true,
      release: merged.release,
      confidence: merged.confidence,
    };
  }

  if (directory.ok) {
    const release = directory.release;
    const result: ParseResult = {
      ok: true,
      release: {
        ...release,
        parse: {
          ...release.parse,
          level: "directory",
          assumptions: [
            ...release.parse.assumptions,
            "file name carried no usable identity; directory used alone",
          ],
        },
      },
      confidence: Math.round(directory.confidence * 0.9 * 100) / 100,
    };
    return result;
  }

  if (fragment !== null && fragment.ok) {
    const plainName = normaliseName(directoryName);
    if (plainName.truncatedTo !== null) {
      // Not the file's problem: the directory is unreadable, and saying
      // `no-grammar` about it would describe the wrong input.
      return {
        ok: false,
        reason: "too-long",
        detail: `folder name is longer than ${plainName.truncatedTo} characters, which is not a release name`,
      };
    }
    const plainDirectory = plainName.cleaned;
    const plainTitle =
      plainDirectory.length === 0 ||
      isBareSeasonFolder(plainDirectory) ||
      isObfuscated(plainDirectory)
        ? undefined
        : plainDirectory;
    if (plainTitle === undefined) return file;

    const release = fragment.release;
    const seasons = folderSeason === undefined ? release.seasons : [folderSeason];
    const flags = flagsFor(
      seasons,
      release.episodes,
      release.absolute,
      release.absoluteRange,
      release.airDate,
      release.part,
      release.flags.special,
      release.flags.split,
      folderSeason === undefined ? release.flags.miniSeries : false,
    );

    const result: ParseResult = {
      ok: true,
      release: {
        ...release,
        title: plainTitle,
        seasons,
        flags,
        parse: {
          ...release.parse,
          level: "directory+file",
          assumptions: [
            ...release.parse.assumptions,
            "directory name supplied the title for a marker-only file name",
          ],
        },
      },
      confidence: Math.round(fragment.confidence * 0.85 * 100) / 100,
    };
    return result;
  }

  return file;
}
