/**
 * Local-first metadata: what the files beside a media file already say.
 *
 * This reader is evidence, not a writer. It opens an NFO read-only and never
 * opens an image, so it cannot rewrite, copy or transcode anything the library
 * owns. Its output feeds the catalog merge, where a local fact wins over an
 * online provider and a conflict becomes a review candidate rather than an
 * overwrite.
 *
 * `LocalMetadataSource` also names `filename` and `embedded`, because the
 * catalog contract speaks them: the name grammar stays in `name-facts.ts` and
 * embedded tags stay in `tags.ts`. This module declares the vocabulary without
 * pretending to produce those two sources.
 *
 * A damaged NFO is a warning with the fields that could be read, never a thrown
 * failure: metadata is optional, and a title that still renders from the
 * filename is better than an empty card.
 */

import { constants, promises as fs, type Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

import { CONFIG } from "../config/index.js";
import { isMissing, messageOf } from "../errors.js";
import { isUnder } from "../fs/containment.js";
import { displaySafe } from "../text/names.js";
import { IMAGE_EXTENSIONS } from "./image-formats.js";
import { readEmbeddedTags, tagReaderSupports } from "./tags.js";

/**
 * The largest NFO this reader will load, mirroring the shared XML cap.
 *
 * A real NFO is a few kilobytes. The bound is a filesystem fact, not an
 * operator preference, so it does not take a `config/` setting: it exists so
 * that one absurd file (or a file that grows while it is read) cannot turn a
 * metadata refresh into an unbounded allocation.
 */
export const LOCAL_NFO_MAX_BYTES = 2 * 1024 * 1024;

export type LocalMetadataSource = "nfo" | "sidecar" | "filename" | "embedded";

export type LocalArtworkKind =
  | "poster"
  | "backdrop"
  | "banner"
  | "thumb"
  | "season-poster"
  | "logo"
  | "clearart"
  | "discart"
  | "landscape";

export interface LocalArtworkRef {
  kind: LocalArtworkKind;
  path: string;
  source: LocalMetadataSource;
  width?: number;
  height?: number;
}

export interface LocalProviderIds {
  tmdb?: string;
  tvdb?: string;
  imdb?: string;
}

export interface LocalScreenMetadata {
  kind: "movie" | "series" | "episode";
  title: string | null;
  originalTitle: string | null;
  year: number | null;
  overview: string | null;
  runtimeMinutes: number | null;
  genres: string[];
  providerIds: LocalProviderIds;
  season: number | null;
  episode: number | null;
  seriesTitle: string | null;
  aired: string | null;
  nfoPath: string | null;
  artwork: LocalArtworkRef[];
  sources: LocalMetadataSource[];
}

export interface LocalMusicMetadata {
  album: string | null;
  albumArtist: string | null;
  year: number | null;
  artwork: LocalArtworkRef[];
  sources: LocalMetadataSource[];
}

export interface LocalMetadataResult<T> {
  metadata: T;
  warnings: string[];
}

export interface LocalMetadataOptions {
  /** A library root the media path, NFO and every image must stay inside. */
  readonly root?: string;
}

/** The fields an NFO can carry, independent of the media kind that read it. */
export interface LocalNfoFacts {
  title: string | null;
  originalTitle: string | null;
  year: number | null;
  overview: string | null;
  runtimeMinutes: number | null;
  genres: string[];
  providerIds: LocalProviderIds;
  season: number | null;
  episode: number | null;
  seriesTitle: string | null;
  aired: string | null;
}

/** `O_NOFOLLOW` does not exist everywhere; zero is the honest fallback. */
const NOFOLLOW =
  typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
/** A FIFO swapped in after the lstat must not block the open. */
const NONBLOCK = typeof constants.O_NONBLOCK === "number" ? constants.O_NONBLOCK : 0;

const SEASON_POSTER = /^season(?:\d{1,3}|-specials)-poster\.(?:jpe?g|png|webp)$/;

const SEASON_BANNER = /^season\d{1,3}-banner\.(?:jpe?g|png|webp)$/;

const NAMED_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
});

const CDATA_OPEN = "<![CDATA[";
const CDATA_CLOSE = "]]>";

type ContextResult =
  | { readonly ok: true; readonly context: ReadContext }
  | { readonly ok: false; readonly warnings: string[] };

interface ReadContext {
  /** The real root when the caller supplied one; null for a bare path. */
  readonly root: string | null;
  readonly warnings: string[];
}

interface DirectoryEntry {
  readonly name: string;
  readonly lower: string;
}

interface ArtworkRule {
  readonly name: string;
  readonly kind: LocalArtworkKind;
}

interface NfoRead {
  readonly path: string | null;
  readonly facts: LocalNfoFacts;
}

type Candidate = { readonly ok: true; readonly path: string } | { readonly ok: false; readonly warning: string | null };

type BoundedRead = { readonly ok: true; readonly text: string } | { readonly ok: false };

function warning(message: string): string {
  return `local metadata: ${message}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, reference: string) => {
    if (reference.startsWith("#x") || reference.startsWith("#X")) {
      const code = Number.parseInt(reference.slice(2), 16);
      return isCodePoint(code) ? String.fromCodePoint(code) : whole;
    }
    if (reference.startsWith("#")) {
      const code = Number.parseInt(reference.slice(1), 10);
      return isCodePoint(code) ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[reference.toLowerCase()] ?? whole;
  });
}

function isCodePoint(value: number): boolean {
  return Number.isInteger(value) && value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff);
}

/** Strip one wrapping CDATA section, or decode the entities of a plain value. */
function cleanValue(raw: string): string {
  const trimmed = raw.trim();
  if (
    trimmed.startsWith(CDATA_OPEN) &&
    trimmed.endsWith(CDATA_CLOSE) &&
    trimmed.length >= CDATA_OPEN.length + CDATA_CLOSE.length
  ) {
    return trimmed.slice(CDATA_OPEN.length, trimmed.length - CDATA_CLOSE.length);
  }
  return decodeEntities(trimmed);
}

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

function displayText(value: string | null): string | null {
  if (value === null) return null;
  const safe = displaySafe(value);
  return safe.length > 0 ? safe : null;
}

/** Overviews and dates may be paragraphs; collapse whitespace instead of replacing it. */
function plainText(value: string | null): string | null {
  if (value === null) return null;
  const safe = value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return safe.length > 0 ? safe : null;
}

function leadingInteger(value: string | null): number | null {
  if (value === null) return null;
  const match = /^(\d{1,9})/.exec(value.trim());
  if (match?.[1] === undefined) return null;
  const number = Number(match[1]);
  return Number.isInteger(number) ? number : null;
}

function boundedInteger(value: string | null, minimum: number, maximum: number): number | null {
  const number = leadingInteger(value);
  return number !== null && number >= minimum && number <= maximum ? number : null;
}

function parseYear(value: string | null): number | null {
  return boundedInteger(value, 1800, 2200);
}

function runtimeMinutes(value: string | null): number | null {
  const number = leadingInteger(value);
  return number !== null && number > 0 && number <= 10_080 ? number : null;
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

function emptyScreenMetadata(kind: LocalScreenMetadata["kind"]): LocalScreenMetadata {
  return {
    kind,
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
    nfoPath: null,
    artwork: [],
    sources: [],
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

async function createContext(options: LocalMetadataOptions | undefined): Promise<ContextResult> {
  const requested = options?.root;
  if (requested === undefined) {
    return { ok: true, context: { root: null, warnings: [] } };
  }
  const absolute = path.resolve(requested);
  try {
    const root = await fs.realpath(absolute);
    const stat = await fs.stat(root);
    if (!stat.isDirectory()) {
      return { ok: false, warnings: [warning(`root ${absolute} is not a directory`)] };
    }
    return { ok: true, context: { root, warnings: [] } };
  } catch (error) {
    return {
      ok: false,
      warnings: [warning(`root ${absolute} could not be resolved: ${messageOf(error)}`)],
    };
  }
}

async function realPath(file: string): Promise<string | null> {
  try {
    return await fs.realpath(file);
  } catch {
    return null;
  }
}

async function statOf(file: string): Promise<Stats | null> {
  try {
    return await fs.stat(file);
  } catch {
    return null;
  }
}

/**
 * A metadata or artwork candidate: a regular file inside the supplied root.
 *
 * Without a root a symlink is never followed, because the caller gave no
 * boundary to prove the target is inside. With a root the link may resolve,
 * but only to a regular file under that root.
 */
async function resolveCandidate(candidate: string, context: ReadContext): Promise<Candidate> {
  let stat: Stats;
  try {
    stat = await fs.lstat(candidate);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { ok: false, warning: null };
    return {
      ok: false,
      warning: warning(`${candidate} could not be inspected: ${messageOf(error)}`),
    };
  }

  if (stat.isSymbolicLink()) {
    if (context.root === null) {
      return { ok: false, warning: warning(`${candidate} is a symbolic link; not followed`) };
    }
    const real = await realPath(candidate);
    if (real === null) {
      return { ok: false, warning: warning(`${candidate} could not be resolved; skipped`) };
    }
    if (!isUnder(context.root, real)) {
      return { ok: false, warning: warning(`${candidate} resolves outside ${context.root}; skipped`) };
    }
    const target = await statOf(real);
    if (target === null || !target.isFile()) {
      return { ok: false, warning: warning(`${candidate} does not resolve to a regular file; skipped`) };
    }
    return { ok: true, path: real };
  }

  if (!stat.isFile()) {
    return { ok: false, warning: warning(`${candidate} is not a regular file; skipped`) };
  }

  if (context.root !== null) {
    const real = await realPath(candidate);
    if (real === null) {
      return { ok: false, warning: warning(`${candidate} could not be resolved; skipped`) };
    }
    if (!isUnder(context.root, real)) {
      return { ok: false, warning: warning(`${candidate} resolves outside ${context.root}; skipped`) };
    }
    return { ok: true, path: real };
  }

  return { ok: true, path: candidate };
}

async function resolveInputFile(file: string, context: ReadContext): Promise<string | null> {
  const absolute = path.resolve(file);
  if (context.root === null) return absolute;
  const real = await realPath(absolute);
  if (real === null) {
    context.warnings.push(warning(`${absolute} could not be resolved; refused`));
    return null;
  }
  if (!isUnder(context.root, real)) {
    context.warnings.push(warning(`${absolute} resolves outside ${context.root}; refused`));
    return null;
  }
  const stat = await statOf(real);
  if (stat === null || !stat.isFile()) {
    context.warnings.push(warning(`${absolute} is not a regular file; refused`));
    return null;
  }
  return real;
}

/** A directory is never followed through a symlink, for series discovery above all. */
async function resolveDirectory(dir: string, context: ReadContext): Promise<string | null> {
  const absolute = path.resolve(dir);
  let stat: Stats;
  try {
    stat = await fs.lstat(absolute);
  } catch (error) {
    context.warnings.push(warning(`${absolute} could not be read: ${messageOf(error)}`));
    return null;
  }
  if (stat.isSymbolicLink()) {
    context.warnings.push(warning(`${absolute} is a symbolic link; not followed`));
    return null;
  }
  if (!stat.isDirectory()) {
    context.warnings.push(warning(`${absolute} is not a directory`));
    return null;
  }
  if (context.root === null) return absolute;
  const real = await realPath(absolute);
  if (real === null) {
    context.warnings.push(warning(`${absolute} could not be resolved`));
    return null;
  }
  if (!isUnder(context.root, real)) {
    context.warnings.push(warning(`${absolute} resolves outside ${context.root}; refused`));
    return null;
  }
  return real;
}

async function listDirectory(dir: string, context: ReadContext): Promise<DirectoryEntry[] | null> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries
      .map((entry) => ({ name: entry.name, lower: entry.name.toLowerCase() }))
      .sort((left, right) => {
        if (left.lower !== right.lower) return left.lower < right.lower ? -1 : 1;
        return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
      });
  } catch (error) {
    context.warnings.push(warning(`${dir} could not be listed: ${messageOf(error)}`));
    return null;
  }
}

/** Every real spelling of a name, so `movie.NFO` is found on a case-sensitive disk. */
function namesMatching(entries: readonly DirectoryEntry[], name: string): string[] {
  const lower = name.toLowerCase();
  return entries.filter((entry) => entry.lower === lower).map((entry) => entry.name);
}

export interface BoundedTextFailure {
  readonly ok: false;
  readonly reason:
    | "missing"
    | "not-a-regular-file"
    | "over-cap"
    | "grew-past-cap"
    | "unreadable";
  /** The sentence a warning carries; the caller supplies its own prefix. */
  readonly message: string;
  readonly bytes?: number;
  readonly cap?: number;
}

export type BoundedTextResult = { readonly ok: true; readonly text: string } | BoundedTextFailure;

/**
 * One bounded text read, shared by the metadata reader and the NFO reader.
 *
 * `O_NOFOLLOW` and a descriptor `isFile()` keep a symlink or a FIFO from
 * turning "read the sidecar" into "follow a stranger" or "wait for ever". The
 * byte over-read catches a file that grew after its size was checked, and a
 * refusal carries a reason rather than a sentence only, so a caller can count
 * it without parsing the message.
 */
export async function readBoundedTextFile(
  file: string,
  maxBytes: number,
): Promise<BoundedTextResult> {
  // `lstat` before `open`: opening a FIFO waits for a writer that may never
  // come, so a non-regular file must be refused before the open, not after.
  const linked = await fs.lstat(file).then(
    (stat) => ({ ok: true as const, stat }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  if (!linked.ok) {
    return isMissing(linked.error)
      ? { ok: false, reason: "missing", message: `${file} does not exist` }
      : {
          ok: false,
          reason: "unreadable",
          message: `${file} could not be read: ${messageOf(linked.error)}`,
        };
  }
  if (!linked.stat.isFile()) {
    return {
      ok: false,
      reason: "not-a-regular-file",
      message: `${file} is not a regular file; not read`,
    };
  }
  let handle: FileHandle | undefined;
  try {
    handle = await fs.open(file, constants.O_RDONLY | NOFOLLOW | NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile()) {
      return {
        ok: false,
        reason: "not-a-regular-file",
        message: `${file} is not a regular file; not read`,
      };
    }
    if (stat.size > maxBytes) {
      return {
        ok: false,
        reason: "over-cap",
        message: `${file} is ${stat.size} bytes, over the ${maxBytes}-byte cap; not read`,
        bytes: stat.size,
        cap: maxBytes,
      };
    }
    // One byte past the size we just checked, not one byte past the cap: a
    // 2 MiB reservation per sidecar is 32 MiB across the scan's 16 readers even
    // when every sidecar is a few hundred bytes. Reading `stat.size + 1` still
    // proves the file did not grow.
    const buffer = Buffer.allocUnsafe(stat.size + 1);
    let total = 0;
    while (total < buffer.length) {
      const chunk = await handle.read(buffer, total, buffer.length - total, total);
      if (chunk.bytesRead === 0) break;
      total += chunk.bytesRead;
    }
    if (total > stat.size) {
      return {
        ok: false,
        reason: "grew-past-cap",
        message: `${file} grew while it was read; not parsed as half a document`,
        bytes: total,
        cap: maxBytes,
      };
    }
    return { ok: true, text: buffer.toString("utf8", 0, total) };
  } catch (error) {
    return {
      ok: false,
      reason: "unreadable",
      message: `${file} could not be read: ${messageOf(error)}`,
    };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function readBoundedText(
  file: string,
  maxBytes: number,
  context: ReadContext,
): Promise<BoundedRead> {
  const read = await readBoundedTextFile(file, maxBytes);
  if (!read.ok) {
    context.warnings.push(warning(read.message));
    return { ok: false };
  }
  return read;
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

function movieArtwork(stem: string): ArtworkRule[] {
  const rules: ArtworkRule[] = [
    { name: "poster", kind: "poster" },
    { name: "folder", kind: "poster" },
    { name: "fanart", kind: "backdrop" },
    { name: "backdrop", kind: "backdrop" },
    { name: "banner", kind: "banner" },
    { name: "clearlogo", kind: "logo" },
    { name: "logo", kind: "logo" },
    { name: "clearart", kind: "clearart" },
    { name: "discart", kind: "discart" },
    { name: "landscape", kind: "landscape" },
    { name: `${stem}-poster`, kind: "poster" },
    { name: `${stem}-fanart`, kind: "backdrop" },
    { name: `${stem}-clearlogo`, kind: "logo" },
    { name: `${stem}-logo`, kind: "logo" },
    { name: `${stem}-banner`, kind: "banner" },
    { name: `${stem}-clearart`, kind: "clearart" },
    { name: `${stem}-discart`, kind: "discart" },
    { name: `${stem}-landscape`, kind: "landscape" },
    { name: `${stem}-thumb`, kind: "thumb" },
  ];
  for (let index = 1; index <= 9; index += 1) {
    rules.push(
      { name: `${stem}-fanart${index}`, kind: "backdrop" },
      { name: `fanart${index}`, kind: "backdrop" },
      { name: `backdrop${index}`, kind: "backdrop" },
    );
  }
  return rules;
}

function seriesArtwork(): ArtworkRule[] {
  return [
    { name: "poster", kind: "poster" },
    { name: "folder", kind: "poster" },
    { name: "fanart", kind: "backdrop" },
    { name: "backdrop", kind: "backdrop" },
    { name: "banner", kind: "banner" },
    { name: "clearlogo", kind: "logo" },
    { name: "logo", kind: "logo" },
    { name: "clearart", kind: "clearart" },
    { name: "discart", kind: "discart" },
    { name: "landscape", kind: "landscape" },
    { name: "thumb", kind: "thumb" },
    ...Array.from({ length: 9 }, (_, index) => {
      const number = index + 1;
      return [
        { name: `fanart${number}`, kind: "backdrop" as const },
        { name: `backdrop${number}`, kind: "backdrop" as const },
      ];
    }).flat(),
  ];
}

function episodeArtwork(stem: string): ArtworkRule[] {
  return [{ name: `${stem}-thumb`, kind: "thumb" }];
}

function musicArtwork(): ArtworkRule[] {
  return [
    { name: "cover", kind: "poster" },
    { name: "folder", kind: "poster" },
    { name: "albumart", kind: "poster" },
    { name: "front", kind: "poster" },
  ];
}

async function collectArtwork(
  directory: string,
  entries: readonly DirectoryEntry[],
  rules: readonly ArtworkRule[],
  context: ReadContext,
  includeSeasonArt = false,
): Promise<LocalArtworkRef[]> {
  const artwork: LocalArtworkRef[] = [];
  const seen = new Set<string>();

  const add = async (name: string, kind: LocalArtworkKind): Promise<void> => {
    for (const extension of IMAGE_EXTENSIONS) {
      for (const actual of namesMatching(entries, `${name}.${extension}`)) {
        const candidate = path.join(directory, actual);
        const resolved = await resolveCandidate(candidate, context);
        if (!resolved.ok) {
          if (resolved.warning !== null) context.warnings.push(resolved.warning);
          continue;
        }
        if (seen.has(resolved.path)) continue;
        seen.add(resolved.path);
        artwork.push({ kind, path: resolved.path, source: "sidecar" });
      }
    }
  };

  for (const rule of rules) await add(rule.name, rule.kind);

  if (!includeSeasonArt) return artwork;
  for (const entry of entries) {
    if (SEASON_POSTER.test(entry.name)) {
      await add(entry.name.slice(0, entry.name.length - path.extname(entry.name).length), "season-poster");
    } else if (SEASON_BANNER.test(entry.name)) {
      await add(entry.name.slice(0, entry.name.length - path.extname(entry.name).length), "banner");
    }
  }

  return artwork;
}

function mergeScreenMetadata(
  kind: LocalScreenMetadata["kind"],
  nfo: NfoRead,
  artwork: LocalArtworkRef[],
): LocalScreenMetadata {
  const sources: LocalMetadataSource[] = [];
  if (nfo.path !== null) sources.push("nfo");
  if (artwork.length > 0) sources.push("sidecar");
  return {
    kind,
    title: nfo.facts.title,
    originalTitle: nfo.facts.originalTitle,
    year: nfo.facts.year,
    overview: nfo.facts.overview,
    runtimeMinutes: nfo.facts.runtimeMinutes,
    genres: nfo.facts.genres,
    providerIds: nfo.facts.providerIds,
    season: nfo.facts.season,
    episode: nfo.facts.episode,
    seriesTitle: nfo.facts.seriesTitle,
    aired: nfo.facts.aired,
    nfoPath: nfo.path,
    artwork,
    sources,
  };
}

export async function readMovieLocalMetadata(
  file: string,
  options?: LocalMetadataOptions,
): Promise<LocalMetadataResult<LocalScreenMetadata>> {
  const created = await createContext(options);
  if (!created.ok) return { metadata: emptyScreenMetadata("movie"), warnings: created.warnings };
  const { context } = created;

  const input = await resolveInputFile(file, context);
  if (input === null) return { metadata: emptyScreenMetadata("movie"), warnings: context.warnings };
  const directory = await resolveDirectory(path.dirname(input), context);
  if (directory === null) return { metadata: emptyScreenMetadata("movie"), warnings: context.warnings };
  const entries = await listDirectory(directory, context);
  if (entries === null) return { metadata: emptyScreenMetadata("movie"), warnings: context.warnings };

  const stem = path.basename(input, path.extname(input));
  const nfo = await readNfoFrom(directory, entries, [`${stem}.nfo`, "movie.nfo"], context);
  const artwork = await collectArtwork(directory, entries, movieArtwork(stem), context);
  return { metadata: mergeScreenMetadata("movie", nfo, artwork), warnings: context.warnings };
}

export async function readEpisodeLocalMetadata(
  file: string,
  options?: LocalMetadataOptions,
): Promise<LocalMetadataResult<LocalScreenMetadata>> {
  const created = await createContext(options);
  if (!created.ok) return { metadata: emptyScreenMetadata("episode"), warnings: created.warnings };
  const { context } = created;

  const input = await resolveInputFile(file, context);
  if (input === null) return { metadata: emptyScreenMetadata("episode"), warnings: context.warnings };
  const directory = await resolveDirectory(path.dirname(input), context);
  if (directory === null) return { metadata: emptyScreenMetadata("episode"), warnings: context.warnings };
  const entries = await listDirectory(directory, context);
  if (entries === null) return { metadata: emptyScreenMetadata("episode"), warnings: context.warnings };

  const stem = path.basename(input, path.extname(input));
  const nfo = await readNfoFrom(directory, entries, [`${stem}.nfo`], context);
  // Only this episode's thumb: the series poster is not an episode image.
  const artwork = await collectArtwork(directory, entries, episodeArtwork(stem), context);
  return { metadata: mergeScreenMetadata("episode", nfo, artwork), warnings: context.warnings };
}

export async function readSeriesLocalMetadata(
  seriesDir: string,
  options?: LocalMetadataOptions,
): Promise<LocalMetadataResult<LocalScreenMetadata>> {
  const created = await createContext(options);
  if (!created.ok) return { metadata: emptyScreenMetadata("series"), warnings: created.warnings };
  const { context } = created;

  const directory = await resolveDirectory(seriesDir, context);
  if (directory === null) return { metadata: emptyScreenMetadata("series"), warnings: context.warnings };
  const entries = await listDirectory(directory, context);
  if (entries === null) return { metadata: emptyScreenMetadata("series"), warnings: context.warnings };

  const nfo = await readNfoFrom(directory, entries, ["tvshow.nfo"], context);
  const artwork = await collectArtwork(directory, entries, seriesArtwork(), context, true);
  return { metadata: mergeScreenMetadata("series", nfo, artwork), warnings: context.warnings };
}

/**
 * Music has no NFO convention: the album facts live in the tracks' own tags.
 *
 * The first readable track speaks for the album, which is the same assumption
 * every other album-level answer makes (`ALBUM` and `ALBUMARTIST` are album
 * tags that each track repeats). Reading it here rather than in the caller is
 * what lets a music title reach `local` at all: without a title and a year the
 * state can only ever be `partial`, so every album was re-read on every refresh
 * and none of them was ever finished.
 */
function yearOfTag(value: string | undefined): number | null {
  if (value === undefined) return null;
  const match = /^(\d{4})/.exec(value.trim());
  if (match?.[1] === undefined) return null;
  const year = Number(match[1]);
  const spec = CONFIG.library.subjectYear;
  const floor = spec.min ?? 0;
  const ceiling = spec.max ?? 9_999;
  return Number.isInteger(year) && year >= floor && year <= ceiling ? year : null;
}

async function albumTagsOf(
  directory: string,
  entries: readonly DirectoryEntry[],
): Promise<{ readonly album: string | null; readonly albumArtist: string | null; readonly year: number | null }> {
  const tracks = entries
    .filter((entry) => tagReaderSupports(entry.name))
    // A handful is enough: the first readable track speaks for the album, and a
    // folder of unreadable files should not cost the whole directory.
    .slice(0, CONFIG.library.albumTracksRead.default);
  for (const track of tracks.sort((left, right) => (left.name < right.name ? -1 : 1))) {
    const file = path.join(directory, track.name);
    const size = await fs.stat(file).then((stat) => stat.size, () => null);
    if (size === null) continue;
    const tags = await readEmbeddedTags(file, size);
    if (tags === null) continue;
    const fields = tags.fields;
    const album = fields.ALBUM?.trim() ?? "";
    if (album.length === 0) continue;
    return {
      album,
      albumArtist: fields.ALBUMARTIST?.trim() ?? fields.ARTIST?.trim() ?? null,
      year: yearOfTag(fields.DATE ?? fields.YEAR ?? fields.ORIGINALDATE),
    };
  }
  return { album: null, albumArtist: null, year: null };
}
export async function readMusicLocalMetadata(
  albumDir: string,
  options?: LocalMetadataOptions,
): Promise<LocalMetadataResult<LocalMusicMetadata>> {
  const created = await createContext(options);
  if (!created.ok) {
    return {
      metadata: { album: null, albumArtist: null, year: null, artwork: [], sources: [] },
      warnings: created.warnings,
    };
  }
  const { context } = created;

  const directory = await resolveDirectory(albumDir, context);
  if (directory === null) {
    return {
      metadata: { album: null, albumArtist: null, year: null, artwork: [], sources: [] },
      warnings: context.warnings,
    };
  }
  const entries = await listDirectory(directory, context);
  if (entries === null) {
    return {
      metadata: { album: null, albumArtist: null, year: null, artwork: [], sources: [] },
      warnings: context.warnings,
    };
  }

  const artwork = await collectArtwork(directory, entries, musicArtwork(), context);
  const tags = await albumTagsOf(directory, entries);
  const sources: LocalMetadataSource[] = [];
  if (artwork.length > 0) sources.push("sidecar");
  if (tags.album !== null) sources.push("embedded");
  return {
    metadata: {
      album: tags.album,
      albumArtist: tags.albumArtist,
      year: tags.year,
      artwork,
      sources,
    },
    warnings: context.warnings,
  };
}
