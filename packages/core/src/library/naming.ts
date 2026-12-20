/**
 * Title/year parsing and the naming derivation shared by the library and the
 * automatic import.
 *
 * A name carries its year in more than one shape, and every caller has its own
 * acceptance rule: a TV release title keeps a trailing year in the title, a
 * wanted movie subject states `Title (Year)` or a bare year, and an import
 * decision's subject titles drive the same naming templates the organiser
 * uses. Keeping the grammar and the per-media derivation here stops the
 * server from re-deriving facts, ratings and template values that core owns.
 */

import path from "node:path";

import type { Decision } from "../decisions.js";
import type { ImportCandidate } from "../import/types.js";
import { selectSubjectMetadataByKey } from "../persist/metadata/writes.js";
import type { Settings } from "../settings/specs.js";
import { displaySafe } from "../text/names.js";
import { catalogKeyOf } from "./catalog.js";
import { tvSeriesTitleFromSubjectName } from "./episodes.js";
import {
  movieNameFacts,
  musicFolderFacts,
  tvNameFacts,
  type MovieNameFacts,
} from "./name-facts.js";
import {
  movieTemplateValues,
  musicTemplateValues,
  rateMovie,
  rateMusic,
  rateTv,
  tvTemplateValues,
  type AdoptionRating,
  type AdoptionRater,
} from "./rating.js";
import type { ScanTemplateValues } from "./scan-types.js";
import { readEmbeddedTags } from "./tags.js";
import { renderTemplate, templateFor } from "./template.js";

export interface TrailingYearSplit {
  /** The title before the trailing year; unchanged when there is none. */
  readonly title: string;
  /** The trailing year, or null when the text does not end in one. */
  readonly year: number | null;
}

/**
 * Split the `19xx`/`20xx` year a TV release name leaves in its parsed title
 * (`Show 2024`) from the title itself. An absent year leaves the text alone.
 */
export function splitTrailingYear(text: string): TrailingYearSplit {
  const titleYear = /\s+((?:19|20)\d{2})$/.exec(text);
  if (titleYear === null) return { title: text, year: null };
  return {
    title: text.slice(0, titleYear.index).trim(),
    year: Number(titleYear[1]),
  };
}

export interface MovieTitleYearRules {
  /** Also accept a bare trailing year (`Title 2024`) after the parenthesised form. */
  readonly allowBareYear: boolean;
  /** Accept `Title(2024)` without whitespace before the year. */
  readonly allowAttachedYear: boolean;
  readonly minYear: number;
  readonly maxYear: number;
}

export interface MovieTitleYearMatch {
  readonly title: string;
  /** The stated year when within bounds; null when the shape matched outside them. */
  readonly year: number | null;
}

/**
 * Match a movie subject's trailing year marker without choosing a fallback:
 * null means the name has no accepted shape, while a matched marker outside
 * the caller's year bounds or with an empty title comes back with those facts
 * visible so the caller can keep its own rule.
 */
export function parseMovieTitleYear(
  name: string,
  rules: MovieTitleYearRules,
): MovieTitleYearMatch | null {
  const parenthesised = rules.allowAttachedYear
    ? /^(.*?)\s*\((\d{4})\)\s*$/.exec(name)
    : /^(.*\S)\s+\((\d{4})\)$/.exec(name);
  const match =
    parenthesised ??
    (rules.allowBareYear ? /^(.*?)\s+(\d{4})\s*$/.exec(name) : null);
  if (match === null) return null;
  const title = (match[1] ?? "").trim();
  const year = Number(match[2]);
  return {
    title,
    year:
      Number.isInteger(year) && year >= rules.minYear && year <= rules.maxYear
        ? year
        : null,
  };
}

const MOVIE_SUBJECT_YEAR_RULES: MovieTitleYearRules = {
  allowBareYear: false,
  allowAttachedYear: false,
  minYear: 0,
  maxYear: 9999,
};

/**
 * A wanted item's subject name carries its year and coordinates for display
 * (`The Man with the Bag (2026)`); the naming templates take those from their
 * own tokens, so the title token must be the bare title or `{title} ({year})`
 * renders the year twice.
 */
function movieFactsFor(subjectTitle: string, parsed: MovieNameFacts): MovieNameFacts {
  if (subjectTitle.length === 0) return parsed;
  const match = parseMovieTitleYear(subjectTitle, MOVIE_SUBJECT_YEAR_RULES);
  if (match === null || match.year === null) return { ...parsed, title: subjectTitle };
  return {
    ...parsed,
    title: match.title.length > 0 ? match.title : subjectTitle,
    year: parsed.year ?? match.year,
  };
}

function qualityRating(derived: AdoptionRating, decision: Decision): AdoptionRating {
  if (derived.quality !== null) return derived;
  return { quality: decision.quality, components: decision.components };
}

function movieImportValues(
  decision: Decision,
  subjectTitle: string,
  displayName: string,
  sizeBytes: number,
  rater: AdoptionRater,
): ScanTemplateValues | null {
  const facts = movieFactsFor(subjectTitle, movieNameFacts(displayName));
  if (facts.title.length === 0) return null;
  const rating = qualityRating(rateMovie(facts, Math.max(sizeBytes, 0), rater), decision);
  return movieTemplateValues(facts, rating, displayName);
}

function tvImportValues(
  decision: Decision,
  subjectTitle: string,
  subjectYear: number | null,
  displayName: string,
  sizeBytes: number,
  rater: AdoptionRater,
): ScanTemplateValues | null {
  // `tvIdentify` names a wanted item `Show S01` / `Show S01E02`; the folder
  // template wants the series title alone.
  const seriesTitle = tvSeriesTitleFromSubjectName(subjectTitle);
  const parsed = tvNameFacts(
    displayName,
    seriesTitle.length > 0
      ? seriesTitle
      : displaySafe(path.basename(path.dirname(displayName))),
  );
  const facts = {
    ...parsed,
    seriesTitle: seriesTitle.length > 0 ? seriesTitle : parsed.seriesTitle,
  };
  if (facts.seriesTitle.length === 0 || (facts.season === null && facts.absolute === null)) {
    return null;
  }
  const rating = qualityRating(rateTv(facts, Math.max(sizeBytes, 0), rater), decision);
  return tvTemplateValues(facts, rating, displayName, subjectYear);
}

async function musicImportValues(
  decision: Decision,
  displayName: string,
  file: ImportCandidate,
  root: string,
  rater: AdoptionRater,
): Promise<ScanTemplateValues> {
  const size = Math.max(file.sizeBytes, 0);
  const embedded = await readEmbeddedTags(file.sourcePath, size).catch(() => null);
  const tags = embedded?.fields ?? {};
  const folder = musicFolderFacts(file.sourcePath, root, tags);
  const rating = qualityRating(
    rateMusic(embedded?.audio ?? null, folder.title, size, rater),
    decision,
  );
  return musicTemplateValues(tags, folder, rating, displayName);
}

export interface ImportNamingTarget {
  /** The relative target path, or the reported name when naming fell back. */
  readonly target: string;
  /** The template problem behind a fallback that the operator should hear about. */
  readonly warning: string | null;
}

function renderImportTarget(
  settings: Settings,
  decision: Decision,
  values: ScanTemplateValues,
  fallback: string,
): ImportNamingTarget {
  const template = templateFor(settings, decision.mediaType, values);
  const rendered = renderTemplate(template, values);
  if (rendered.ok) return { target: rendered.relativePath, warning: null };
  // A missing value is a routine fallback (a release without a year, music
  // without tags). A template the renderer rejects is a configuration problem
  // the operator should hear about.
  if (rendered.error.code !== "missing-value") {
    return {
      target: fallback,
      warning: `naming fell back to "${fallback}": ${rendered.error.message}`,
    };
  }
  return { target: fallback, warning: null };
}

export interface ImportNamingPlanOptions {
  readonly decision: Decision;
  readonly settings: Settings;
  /** The download root the candidates were reported under. */
  readonly root: string;
  readonly rater: AdoptionRater;
}

export interface ImportNamingPlan {
  readonly targetFor: (file: ImportCandidate) => Promise<ImportNamingTarget>;
}

/**
 * The per-media naming derivation for one approved automatic import.
 *
 * The subject title and cached TV year are read once for the whole plan, and
 * each candidate's facts, rating, template values, rendered target and fallback
 * warning come from this one place rather than from a server-side copy.
 */
export function importNamingPlan(options: ImportNamingPlanOptions): ImportNamingPlan {
  const { decision, settings, root, rater } = options;
  const subjectTitle = displaySafe(decision.subjectName);
  // A TV release name rarely states its year in a token the parser consumes,
  // while Discover already cached it; the folder template's `[ ({year})]` gets
  // the cached year, and an absent cache leaves the folder year-less.
  const subjectYear =
    decision.mediaType === "tv"
      ? (selectSubjectMetadataByKey(
          catalogKeyOf(decision.mediaType, decision.subjectKind, decision.subjectId),
        )?.year ?? null)
      : null;

  return {
    async targetFor(file: ImportCandidate): Promise<ImportNamingTarget> {
      const displayName = file.reportedRelativeName ?? file.relativeName;
      const fallback = displayName;
      let values: ScanTemplateValues | null;
      if (decision.mediaType === "movie") {
        values = movieImportValues(decision, subjectTitle, displayName, file.sizeBytes, rater);
      } else if (decision.mediaType === "tv") {
        values = tvImportValues(
          decision,
          subjectTitle,
          subjectYear,
          displayName,
          file.sizeBytes,
          rater,
        );
      } else {
        values = await musicImportValues(decision, displayName, file, root, rater);
      }
      if (values === null) return { target: fallback, warning: null };
      return renderImportTarget(settings, decision, values, fallback);
    },
  };
}
