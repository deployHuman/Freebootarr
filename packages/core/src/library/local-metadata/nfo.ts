/**
 * NFO parsing and the NFO read pipeline.
 *
 * The parser is pure so it can be proved without a filesystem; reading an NFO
 * goes through the path resolver and the bounded text read, and a damaged
 * document becomes a warning with the fields that could be read.
 */

import path from "node:path";

import { readBoundedText } from "./bounded-read.js";
import { namesMatching, resolveCandidate } from "./paths.js";
import {
  boundedInteger,
  cleanValue,
  displayText,
  escapeRegExp,
  parseYear,
  plainText,
  runtimeMinutes,
  warning,
} from "./text.js";
import type {
  DirectoryEntry,
  LocalNfoFacts,
  LocalProviderIds,
  NfoRead,
  ReadContext,
} from "./types.js";

/**
 * The largest NFO this reader will load, mirroring the shared XML cap.
 *
 * A real NFO is a few kilobytes. The bound is a filesystem fact, not an
 * operator preference, so it does not take a `config/` setting: it exists so
 * that one absurd file (or a file that grows while it is read) cannot turn a
 * metadata refresh into an unbounded allocation.
 */
export const LOCAL_NFO_MAX_BYTES = 2 * 1024 * 1024;

function fieldMatches(text: string, name: string): string[] {
  const pattern = new RegExp(`<${escapeRegExp(name)}(?:\\s[^>]*)?>([\\s\\S]*?)</${escapeRegExp(name)}\\s*>`, "gi");
  const values: string[] = [];
  for (const match of text.matchAll(pattern)) {
    const raw = match[1];
    if (raw === undefined) continue;
    const value = cleanValue(raw).trim();
    if (value.length > 0) values.push(value);
  }
  return values;
}

function firstField(text: string, ...names: readonly string[]): string | null {
  for (const name of names) {
    const value = fieldMatches(text, name)[0];
    if (value !== undefined) return value;
  }
  return null;
}

function uniqueId(text: string, type: string): string | null {
  const pattern = new RegExp(
    `<uniqueid\\b[^>]*\\btype\\s*=\\s*["']${escapeRegExp(type)}["'][^>]*>([\\s\\S]*?)</uniqueid\\s*>`,
    "i",
  );
  const match = pattern.exec(text);
  if (match?.[1] === undefined) return null;
  const value = cleanValue(match[1]).trim();
  return value.length > 0 ? value : null;
}

/** The first element the document opens must echo a closing tag; a heuristic, not a parser. */
function hasClosedRootElement(text: string): boolean {
  const body = text.replace(/<\?[\s\S]*?\?>/g, "").replace(/<!--[\s\S]*?-->/g, "");
  const first = /<([A-Za-z_][\w.:-]*)(?:\s[^>]*)?>/.exec(body);
  const name = first?.[1];
  if (name === undefined) return false;
  return new RegExp(`</${escapeRegExp(name)}\\s*>`, "i").test(body);
}

/**
 * Provider ids are identity, so a malformed one is ignored rather than passed
 * on: `<tmdbid>unknown</tmdbid>` must not become a confirmed subject.
 */
function providerId(
  value: string | null,
  provider: "tmdb" | "tvdb" | "imdb",
  warnings: string[],
): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  const accepted = provider === "imdb" ? /^(?:tt)?\d{5,10}$/i.test(trimmed) : /^\d{1,12}$/.test(trimmed);
  if (!accepted) {
    warnings.push(`provider id ${JSON.stringify(trimmed)} is not a ${provider} id; ignored`);
    return null;
  }
  return trimmed;
}

function emptyNfoFacts(): LocalNfoFacts {
  return {
    title: null,
    originalTitle: null,
    year: null,
    overview: null,
    runtimeMinutes: null,
    genres: [],
    providerIds: {},
    season: null,
    episode: null,
    seriesTitle: null,
    aired: null,
  };
}

function parseNfoDocument(text: string): { facts: LocalNfoFacts; warnings: string[] } {
  const warnings: string[] = [];
  const body = text.replace(/^\uFEFF/, "").trim();
  if (body.length === 0) {
    return { facts: emptyNfoFacts(), warnings: ["the file is empty"] };
  }
  if (!hasClosedRootElement(body)) {
    warnings.push("not well-formed XML; partial facts kept");
  }

  const providerIds: LocalProviderIds = {};
  const tmdb = providerId(uniqueId(body, "tmdb") ?? firstField(body, "tmdbid"), "tmdb", warnings);
  if (tmdb !== null) providerIds.tmdb = tmdb;
  const tvdb = providerId(uniqueId(body, "tvdb") ?? firstField(body, "tvdbid"), "tvdb", warnings);
  if (tvdb !== null) providerIds.tvdb = tvdb;
  const imdb = providerId(uniqueId(body, "imdb") ?? firstField(body, "imdbid"), "imdb", warnings);
  if (imdb !== null) providerIds.imdb = imdb;

  const genres: string[] = [];
  const seenGenres = new Set<string>();
  for (const raw of fieldMatches(body, "genre")) {
    const genre = displayText(raw);
    if (genre === null) continue;
    const key = genre.toLowerCase();
    if (seenGenres.has(key)) continue;
    seenGenres.add(key);
    genres.push(genre);
  }

  const premiered = firstField(body, "premiered");
  return {
    facts: {
      title: displayText(firstField(body, "title")),
      originalTitle: displayText(firstField(body, "originaltitle")),
      year: parseYear(firstField(body, "year") ?? premiered ?? firstField(body, "aired")),
      overview: plainText(firstField(body, "plot", "outline", "overview")),
      runtimeMinutes: runtimeMinutes(firstField(body, "runtime")),
      genres,
      providerIds,
      season: boundedInteger(firstField(body, "season"), 0, 1_000),
      episode: boundedInteger(firstField(body, "episode"), 0, 100_000),
      seriesTitle: displayText(firstField(body, "showtitle")),
      aired: plainText(firstField(body, "aired", "premiered")),
    },
    warnings,
  };
}

/**
 * Parse one NFO document. Exported so the parser can be proved without a
 * filesystem; `read*LocalMetadata` is the safety boundary around it.
 */
export function parseNfo(text: string): LocalNfoFacts {
  return parseNfoDocument(text).facts;
}

async function readNfoFrom(
  directory: string,
  entries: readonly DirectoryEntry[],
  names: readonly string[],
  context: ReadContext,
): Promise<NfoRead> {
  for (const name of names) {
    for (const actual of namesMatching(entries, name)) {
      const candidate = path.join(directory, actual);
      const resolved = await resolveCandidate(candidate, context);
      if (!resolved.ok) {
        if (resolved.warning !== null) context.warnings.push(resolved.warning);
        continue;
      }
      const read = await readBoundedText(resolved.path, LOCAL_NFO_MAX_BYTES, context);
      if (!read.ok) continue;
      const document = parseNfoDocument(read.text);
      for (const message of document.warnings) {
        context.warnings.push(warning(`${resolved.path}: ${message}`));
      }
      return { path: resolved.path, facts: document.facts };
    }
  }
  return { path: null, facts: emptyNfoFacts() };
}

export { readNfoFrom };
