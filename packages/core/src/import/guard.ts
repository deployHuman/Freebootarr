/**
 * The safety rules a placement must pass, and the request-wide file-set
 * judgement.
 *
 * Names come from a download client and are untrusted. Each path component is
 * judged by `isSafePathSegment` — the one component rule — after the name is
 * split on both separators, and containment is decided on resolved paths as
 * well as strings, because a check on the string alone is defeated by
 * `ln -s /etc downloads/etc`.
 *
 * Nothing in this module writes: every function stats, lists or reads bytes.
 */

import { promises as fs, type Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

import { CONFIG } from "../config/index.js";
import { mapBounded } from "../concurrency.js";
import type { Decision } from "../decisions.js";
import { isUnder } from "../fs/containment.js";
import { parseTvSubjectId, tvSeriesTitleFromSubjectName } from "../library/episodes.js";
import { parseMovieTitleYear, splitTrailingYear } from "../library/naming.js";
import { parseReleaseName } from "../parser/index.js";
import { foldKey, isSafePathSegment, type PathSegmentRefusal } from "../text/names.js";
import type {
  ImportCandidate,
  ImportRefusal,
  ImportRefusalReport,
  ImportRequest,
  ImportSubjectExpectation,
} from "./types.js";

export const MEDIA_EXTENSIONS = [
  ".mkv",
  ".mp4",
  ".avi",
  ".ts",
  ".m4v",
  ".mov",
  ".flac",
  ".mp3",
  ".m4a",
  ".ogg",
  ".opus",
  ".wav",
] as const;

/**
 * The media a *sample or trailer* can be compared against.
 *
 * The size arm of the sample guard asks "is this file a short clip beside the
 * feature?", which is a video question. An album's tracks legitimately vary
 * several-fold — a real one here has a 26 MB closing track beside 5-6 MB songs
 * — so applying the ratio to audio refused four tracks of a correctly packed
 * album. Audio keeps the name arm only.
 */
export const VIDEO_EXTENSIONS = [".mkv", ".mp4", ".avi", ".ts", ".m4v", ".mov"] as const;

export const SIDECAR_EXTENSIONS = [".srt", ".sub", ".nfo", ".jpg", ".png"] as const;

export const SIDECARS: ReadonlySet<string> = new Set(SIDECAR_EXTENSIONS);
export const ALLOWED: ReadonlySet<string> = new Set<string>([...MEDIA_EXTENSIONS, ...SIDECAR_EXTENSIONS]);

/**
 * True when the path names an audio or video file rather than a side file.
 *
 * A subject's recorded entries are the media file *and* every screenshot, NFO
 * and subtitle that travelled with it, so "the first file of this movie" is
 * only the movie when the side files are passed over first.
 */
export function isMediaPath(file: string): boolean {
  return MEDIA.has(path.extname(file).toLowerCase());
}

/** True only for a video file: sidecars, images and NFOs never need subtitles. */
export function isVideoPath(file: string): boolean {
  return VIDEO.has(path.extname(file).toLowerCase());
}

const ABSOLUTE_NAME = /^[\\/]/;
const VOLUME_PREFIX = /^[A-Za-z]:[\\/]/;

/** True when `candidate` is `root` itself or sits under it, segment-wise. */
export function isWithinRoot(root: string, candidate: string): boolean {
  return isUnder(root, candidate);
}

/** Same inode means the two names are one file. `ino: 0` is "unknown", never equal. */
export function isSameInode(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.ino !== 0;
}

/**
 * Compare every byte, in chunks so a large file does not have to fit in memory.
 * "Same size" alone is not evidence; only a full read is.
 */
export async function sameContent(a: string, b: string): Promise<boolean> {
  const [left, right] = await Promise.all([fs.stat(a), fs.stat(b)]);
  if (!left.isFile() || !right.isFile() || left.size !== right.size) return false;

  const leftHandle = await fs.open(a, "r");
  let rightHandle: FileHandle | null = null;
  try {
    rightHandle = await fs.open(b, "r");
    const chunk = 64 * 1024;
    const leftBuffer = Buffer.alloc(chunk);
    const rightBuffer = Buffer.alloc(chunk);
    let offset = 0;
    for (;;) {
      const [leftRead, rightRead] = await Promise.all([
        leftHandle.read(leftBuffer, 0, chunk, offset),
        rightHandle.read(rightBuffer, 0, chunk, offset),
      ]);
      if (leftRead.bytesRead !== rightRead.bytesRead) return false;
      if (leftRead.bytesRead === 0) return true;
      if (
        !leftBuffer
          .subarray(0, leftRead.bytesRead)
          .equals(rightBuffer.subarray(0, rightRead.bytesRead))
      ) {
        return false;
      }
      offset += leftRead.bytesRead;
    }
  } finally {
    await leftHandle.close().catch(() => undefined);
    if (rightHandle !== null) await rightHandle.close().catch(() => undefined);
  }
}

/**
 * Content comparison can fail — a permission error, or the target disappearing
 * between the two stats. That is a fact about one file, so it must not reject
 * the whole batch and lose every other refusal.
 */
export async function safeSameContent(a: string, b: string): Promise<boolean> {
  try {
    return await sameContent(a, b);
  } catch {
    return false;
  }
}

/** Free bytes on the filesystem holding `directory`, or null when unknowable. */
export async function freeBytesAt(directory: string): Promise<number | null> {
  try {
    const stats = await fs.statfs(directory);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    // A check that cannot run must not block an import; placement re-checks anyway.
    return null;
  }
}

type NameProblem = { code: ImportRefusal; message: string } | null;

/**
 * The shared rule's arms in this module's vocabulary. `traversal` exists in
 * both and keeps the planner's spelling; `not-text` is unreachable because
 * every caller passes a segment split from a string.
 */
const SEGMENT_REFUSALS: Readonly<Record<Exclude<PathSegmentRefusal, "not-text">, ImportRefusal>> = {
  empty: "segment-empty",
  separator: "segment-separator",
  control: "segment-control",
  forbidden: "segment-forbidden",
  traversal: "traversal",
  trailing: "segment-trailing",
  reserved: "segment-reserved",
  "too-long": "segment-too-long",
};

/**
 * The one path-component rule, applied per segment.
 *
 * Splitting happens here rather than inside the rule because a name is written
 * on the client's platform and may legitimately be separated either way; a
 * separator inside one component is still refused by the rule if it ever
 * reaches it.
 */
function segmentProblem(
  name: string,
  segment: string,
  what: string,
): NameProblem {
  const check = isSafePathSegment(segment);
  if (check.ok) return null;
  if (check.reason === "not-text") {
    // A segment is always a string here; keep the mapping total.
    return { code: "traversal", message: `${what} "${name}" has a segment that is not text` };
  }
  return {
    code: SEGMENT_REFUSALS[check.reason],
    message: `${what} "${name}": ${check.detail}`,
  };
}

export function checkReportedName(name: string): NameProblem {
  if (name.length === 0) {
    return { code: "segment-empty", message: "the reported name is empty" };
  }
  if (path.isAbsolute(name) || ABSOLUTE_NAME.test(name) || VOLUME_PREFIX.test(name)) {
    return {
      code: "absolute-name",
      message: `"${name}" is absolute; import needs a name relative to the download root`,
    };
  }
  // Both separators: a name is written on the client's platform, not ours.
  // The rule is applied per component, never to the whole name, because every
  // separator inside a component would otherwise mask the real problem.
  for (const segment of name.split(/[\\/]/)) {
    const problem = segmentProblem(name, segment, "the reported name");
    if (problem !== null) return problem;
  }
  return null;
}

export function checkTargetName(target: string): NameProblem {
  if (target.length === 0) {
    return { code: "segment-empty", message: "targetPath returned an empty name" };
  }
  if (path.isAbsolute(target) || ABSOLUTE_NAME.test(target) || VOLUME_PREFIX.test(target)) {
    return {
      code: "absolute-name",
      message: `targetPath returned the absolute name "${target}"; it must be relative to the library root`,
    };
  }
  for (const segment of target.split(/[\\/]/)) {
    const problem = segmentProblem(target, segment, "targetPath returned");
    if (problem !== null) return problem;
  }
  return null;
}

export function refusal(
  candidate: ImportCandidate,
  code: ImportRefusal,
  message: string,
): { readonly refusal: ImportRefusalReport } {
  return { refusal: { path: candidate.sourcePath, code, message } };
}

const MEDIA: ReadonlySet<string> = new Set(MEDIA_EXTENSIONS);
const VIDEO: ReadonlySet<string> = new Set(VIDEO_EXTENSIONS);

/** Words that name a sample or a trailer rather than the feature. */
const SAMPLE_TOKENS: ReadonlySet<string> = new Set(["sample", "trailer", "preview", "proof"]);

/**
 * The size below which a comparison proves nothing.
 *
 * The sample arm needs a sibling big enough that "a quarter of it" is a real
 * sample and not two tiny files; the set-size arm needs a stated release big
 * enough that "90 % of it" says something about a feature. One MiB is not an
 * operator setting — it is the floor below which the evidence is meaningless,
 * so it stays here rather than in config.
 */
const SIZE_EVIDENCE_FLOOR_BYTES = 1024 * 1024;

/** `Movie.sample.1080p` → `sample`; a token inside a word (`samples`) is not one. */
function sampleTokenOf(relativeName: string): string | null {
  const stem = path.parse(path.basename(relativeName)).name;
  const words = stem.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 0);
  for (const word of words) {
    const folded = word.toLowerCase();
    if (SAMPLE_TOKENS.has(folded)) return folded;
  }
  return null;
}

interface OrdinalMark {
  readonly ordinal: number;
  readonly total: number | null;
  /** The rest of the stem, folded: `Movie CD1` and `Movie CD2` share one key. */
  readonly key: string;
}

const ORDINAL_WORD = "(?:cd|disc|disk|part)";
const ORDINAL_TAIL = `[\\s._\\-]*${ORDINAL_WORD}[\\s._\\-]*(\\d{1,2})(?:[\\s._\\-]*(?:of)[\\s._\\-]*(\\d{1,2}))?`;
/** `CD1`, `Disc 2`, `cd1of2`, `[Part 3]` — at the start of the stem only. */
const LEADING_ORDINAL = new RegExp(
  `^[\\s._\\-\\[(]*${ORDINAL_WORD}[\\s._\\-]*(\\d{1,2})(?:[\\s._\\-]*(?:of)[\\s._\\-]*(\\d{1,2}))?[\\s._\\-\\])]*(?=$|[\\s._\\-\\[(])`,
  "i",
);
/** `-part1`, `Disc 2`, `[Part 3]`, `CD1` — at the end of the stem only. */
const TRAILING_ORDINAL = new RegExp(
  `(?:^|[\\s._\\-\\[(])${ORDINAL_TAIL}[\\s._\\-\\)\\]]*$`,
  "i",
);

/**
 * A stated disc/part ordinal, read only from a leading or trailing token group.
 *
 * `Part 1` in the middle of a title is not an ordinal, and a false positive
 * refuses a real import, so the middle of the stem is never inspected. The
 * consequence is a deliberate false negative: `Movie.CD1.1080p` is not treated
 * as a part, because the ordinal is not a leading or trailing group.
 */
function ordinalOf(relativeName: string): OrdinalMark | null {
  const stem = path.parse(path.basename(relativeName)).name;
  const leading = LEADING_ORDINAL.exec(stem);
  if (leading !== null) {
    return {
      ordinal: Number(leading[1]),
      total: leading[2] === undefined ? null : Number(leading[2]),
      key: foldKey(stem.slice(leading[0].length)),
    };
  }
  const trailing = TRAILING_ORDINAL.exec(stem);
  if (trailing !== null) {
    return {
      ordinal: Number(trailing[1]),
      total: trailing[2] === undefined ? null : Number(trailing[2]),
      key: foldKey(stem.slice(0, trailing.index)),
    };
  }
  return null;
}

/** What one candidate contributes to the request-wide file-set judgement. */
export interface FileSetFacts {
  readonly media: boolean;
  /** Video, which is the only medium where "a short clip beside the feature" means something. */
  readonly video: boolean;
  /** The size on disk, when it could be read at all. */
  readonly sizeBytes: number | null;
  /** The logical target directory, when the name resolves to one. */
  readonly directory: string | null;
  /** The largest other media file in the same target directory, when it is a plausible feature. */
  readonly largerFeature: { readonly name: string; readonly sizeBytes: number } | null;
  /**
   * True when another media file in the same target directory is of comparable
   * size — the smaller of the two is above `sampleSizeRatio` of the larger.
   * A name that says "sample" is only evidence of a sample when it does not
   * stand beside peers: an album track called "Proof" is a song, and the
   * smaller file in a set of equals is not a leftover.
   */
  readonly comparableSibling: boolean;
  /** True unless this file states an ordinal and no sibling states another one. */
  readonly setHasSibling: boolean;
  readonly ordinal: OrdinalMark | null;
}

/**
 * The request-wide facts the per-file checks need: how large each media file
 * is, which target directory it resolves to, and whether its stated part has a
 * sibling. Read-only: one stat per candidate and the caller's own `targetPath`,
 * never a write.
 */
export async function fileSetFacts(
  request: ImportRequest,
  libraryRoot: string,
): Promise<readonly FileSetFacts[]> {
  const measured = await mapBounded(
    request.files,
    CONFIG.library.readConcurrency.default,
    async (candidate) => {
      const extension = path.extname(candidate.relativeName).toLowerCase();
      const media = MEDIA.has(extension);
      const video = VIDEO.has(extension);
      let sizeBytes: number | null = null;
      try {
        // The size on disk is authoritative; the client's claim is not.
        const stat = await fs.stat(candidate.sourcePath);
        if (stat.isFile()) sizeBytes = stat.size;
      } catch {
        sizeBytes = null;
      }
      let directory: string | null = null;
      if (media) {
        try {
          const targetName = request.targetPath(candidate.relativeName);
          if (checkTargetName(targetName) === null) {
            directory = path.dirname(path.resolve(libraryRoot, targetName));
          }
        } catch {
          directory = null;
        }
      }
      return {
        candidate,
        media,
        video,
        sizeBytes,
        directory,
        ordinal: media ? ordinalOf(candidate.relativeName) : null,
      };
    },
  );

  const ratio = CONFIG.import.sampleSizeRatio.default;
  return measured.map((entry, index) => {
    let largerFeature: FileSetFacts["largerFeature"] = null;
    if (entry.video && entry.sizeBytes !== null && entry.directory !== null) {
      let largest: { name: string; sizeBytes: number } | null = null;
      for (const [otherIndex, other] of measured.entries()) {
        if (otherIndex === index) continue;
        if (!other.video || other.sizeBytes === null || other.directory === null) continue;
        if (other.directory !== entry.directory) continue;
        if (other.sizeBytes <= entry.sizeBytes) continue;
        if (other.sizeBytes < SIZE_EVIDENCE_FLOOR_BYTES) continue;
        if (largest === null || other.sizeBytes > largest.sizeBytes) {
          largest = { name: other.candidate.relativeName, sizeBytes: other.sizeBytes };
        }
      }
      if (
        largest !== null &&
        entry.sizeBytes <= largest.sizeBytes * ratio
      ) {
        largerFeature = largest;
      }
    }

    let comparableSibling = false;
    if (entry.media && entry.sizeBytes !== null && entry.directory !== null) {
      comparableSibling = measured.some((other, otherIndex) => {
        if (otherIndex === index) return false;
        if (!other.media || other.sizeBytes === null || other.directory === null) return false;
        if (other.directory !== entry.directory) return false;
        const smaller = Math.min(entry.sizeBytes as number, other.sizeBytes);
        const larger = Math.max(entry.sizeBytes as number, other.sizeBytes);
        return larger > 0 && smaller > larger * ratio;
      });
    }

    let setHasSibling = true;
    if (entry.ordinal !== null) {
      setHasSibling = measured.some(
        (other, otherIndex) =>
          otherIndex !== index &&
          other.ordinal !== null &&
          other.ordinal.key === entry.ordinal?.key &&
          other.ordinal.ordinal !== entry.ordinal?.ordinal,
      );
    }

    return {
      media: entry.media,
      video: entry.video,
      sizeBytes: entry.sizeBytes,
      directory: entry.directory,
      largerFeature,
      comparableSibling,
      setHasSibling,
      ordinal: entry.ordinal,
    };
  });
}

/**
 * The parsed name against the subject the decision approved.
 *
 * A parse that failed is not evidence, so it is never a mismatch. A parse below
 * the configured confidence is not trusted enough to refuse either. When it is
 * trusted, the folded titles must agree (`The Matrix` is inside
 * `The Matrix (1999)`) and the years, when both are stated, must be within one.
 */
function subjectMismatch(
  candidate: ImportCandidate,
  subject: ImportRequest["subject"],
): ImportRefusalReport | null {
  if (subject === undefined) return null;
  const directory = path.dirname(candidate.relativeName);
  const parsed = parseReleaseName(
    path.basename(candidate.relativeName),
    directory === "." ? {} : { directory },
  );
  if (!parsed.ok) return null;
  if (parsed.confidence < CONFIG.import.titleMatchConfidence.default) return null;
  // A generic parse that consumed no identity marker is the parser's fallback:
  // it guessed a title from the whole name, and a guess is not evidence of a
  // different release. The confidence floor alone does not exclude it — the
  // parser scores that fallback at exactly the default floor.
  if (parsed.release.parse.match.length === 0 && parsed.release.parse.consumed.length === 0) {
    return null;
  }

  const parsedTitle = parsed.release.title;
  // A TV release name (`Show.2024.S01E01`) leaves the year inside the parsed
  // title, while a film's year is its own field; compare the title without a
  // trailing year so the same series still agrees with its decision.
  const titleYear = splitTrailingYear(parsedTitle);
  const parsedTitleCore = titleYear.title;
  const parsedYear = parsed.release.year ?? titleYear.year ?? undefined;
  const parsedKey = foldKey(parsedTitleCore);
  const subjectKey = foldKey(subject.title);
  const titleAgrees =
    parsedKey.length > 0 && (parsedKey === subjectKey || subjectKey.includes(parsedKey));
  const yearDisagrees =
    parsedYear !== undefined &&
    subject.year !== undefined &&
    Math.abs(parsedYear - subject.year) > 1;

  const parsedSeasons = parsed.release.seasons;
  const parsedEpisodes = parsed.release.episodes;
  const parsedAbsolute = parsed.release.absolute;
  let coordinateMismatch = false;
  let coordinateDetail = "";
  if (subject.absolute !== undefined) {
    if (parsedAbsolute !== undefined && parsedAbsolute !== subject.absolute) {
      coordinateMismatch = true;
      coordinateDetail = `absolute ${parsedAbsolute}, expected ${subject.absolute}`;
    }
  } else if (subject.season !== undefined) {
    if (parsedSeasons.length > 0 && !parsedSeasons.includes(subject.season)) {
      coordinateMismatch = true;
      coordinateDetail = `season ${parsedSeasons.join(",")}, expected ${subject.season}`;
    } else {
      const expectedEpisodes = subject.episodes ?? [];
      if (
        expectedEpisodes.length > 0 &&
        parsedEpisodes.length > 0 &&
        !expectedEpisodes.some((episode) => parsedEpisodes.includes(episode))
      ) {
        coordinateMismatch = true;
        coordinateDetail =
          `episodes ${parsedEpisodes.join(",")}, expected ${expectedEpisodes.join(",")}`;
      }
    }
  }
  if (titleAgrees && !yearDisagrees && !coordinateMismatch) return null;

  const described =
    `"${parsedTitle}"${parsedYear === undefined ? "" : ` (${parsedYear})`}` +
    (coordinateDetail.length === 0 ? "" : ` (${coordinateDetail})`);
  const expected = `"${subject.title}"${subject.year === undefined ? "" : ` (${subject.year})`}`;
  return {
    path: candidate.sourcePath,
    code: "subject-mismatch",
    message:
      `"${candidate.relativeName}" parsed as ${described} with confidence ${parsed.confidence}, ` +
      `which is not the approved subject ${expected}`,
  };
}

/**
 * The subject one decision approved, in the terms a file name is compared
 * against — or null when the decision is about more than one file.
 *
 * A movie decision names the film. A TV decision names an episode, not the
 * file, so it produces nothing; the one exception is a movie-shaped TV
 * decision (`subjectKind: "movie"`), which is still one file. Music never
 * produces an expectation here: an album's name is not a track's name, and a
 * comparison between them would refuse every real album.
 */
export function subjectExpectationOf(decision: Decision): ImportSubjectExpectation | null {
  const singleFile =
    decision.mediaType === "movie" ||
    (decision.mediaType === "tv" && decision.subjectKind === "movie") ||
    (decision.mediaType === "tv" && decision.subjectKind === "episode");
  if (!singleFile) return null;

  const stated = decision.subjectName.trim();
  if (stated.length === 0) return null;
  const withYear = parseMovieTitleYear(stated, {
    allowBareYear: false,
    allowAttachedYear: true,
    minYear: 0,
    maxYear: 9999,
  });
  const title = (withYear === null ? stated : withYear.title).trim();
  if (title.length === 0) return null;
  const year = withYear === null ? undefined : withYear.year ?? undefined;

  const tv = decision.mediaType === "tv" ? parseTvSubjectId(decision.subjectId) : null;
  // A series title is what an episode comparison needs; `tvIdentify` appends
  // the coordinates to the name ("Show S01E02"), so the shared helper strips
  // that suffix while keeping the full string as the fallback.
  const episodeTitle = tv === null ? title : tvSeriesTitleFromSubjectName(title) || title;

  const sizeBytes = decision.release?.sizeBytes ?? undefined;
  return {
    title: episodeTitle,
    ...(year === undefined ? {} : { year }),
    ...(tv?.seasonNumber !== null && tv?.seasonNumber !== undefined
      ? { season: tv.seasonNumber }
      : {}),
    ...(tv !== null && tv.seasonNumber !== null
      ? { episodes: [...tv.episodes] }
      : {}),
    ...(tv?.seasonPack === true ? { seasonPack: true } : {}),
    ...(tv?.absolute !== null && tv?.absolute !== undefined
      ? { absolute: tv.absolute }
      : {}),
    ...(sizeBytes === undefined || sizeBytes === null || sizeBytes <= 0 ? {} : { sizeBytes }),
  };
}

/** The three file-set refusals, in the order they are decided. */
export function fileSetRefusal(
  candidate: ImportCandidate,
  facts: FileSetFacts,
  subject: ImportRequest["subject"],
): ImportRefusalReport | null {
  if (!facts.media) return null;

  // A name alone is not enough when the file has peers of its own size: a track
  // called "Proof" is a song, and refusing it would lose one file from an album
  // that imported correctly. Standing alone, or beside a larger feature, the
  // word is evidence.
  const token = sampleTokenOf(candidate.relativeName);
  if (token !== null && !facts.comparableSibling) {
    return {
      path: candidate.sourcePath,
      code: "sample-file",
      message: `"${candidate.relativeName}" says "${token}" in its name and stands beside no file of its size; a sample or trailer is not the feature to import`,
    };
  }
  if (facts.video && facts.largerFeature !== null && facts.sizeBytes !== null) {
    return {
      path: candidate.sourcePath,
      code: "sample-file",
      message:
        `"${candidate.relativeName}" is ${facts.sizeBytes} bytes, at most ` +
        `${CONFIG.import.sampleSizeRatio.default} of the feature ` +
        `"${facts.largerFeature.name}" (${facts.largerFeature.sizeBytes} bytes) in the same target directory`,
    };
  }

  if (facts.ordinal !== null && !facts.setHasSibling) {
    const total = facts.ordinal.total === null ? "" : ` of ${facts.ordinal.total}`;
    return {
      path: candidate.sourcePath,
      code: "set-incomplete",
      message:
        `"${candidate.relativeName}" states part ${facts.ordinal.ordinal}${total}, and no other file ` +
        `in this request is a different part of "${facts.ordinal.key}"; the set is incomplete`,
    };
  }
  // A season pack or a multi-episode decision names several files under one
  // release size; comparing each episode file on its own would refuse the pack.
  const coversSeveralFiles =
    subject !== undefined &&
    subject.season !== undefined &&
    subject.absolute === undefined &&
    (subject.seasonPack === true ||
      subject.episodes === undefined ||
      subject.episodes.length !== 1);
  if (
    !coversSeveralFiles &&
    subject?.sizeBytes !== undefined &&
    subject.sizeBytes >= SIZE_EVIDENCE_FLOOR_BYTES &&
    facts.sizeBytes !== null &&
    facts.sizeBytes < subject.sizeBytes * CONFIG.import.setSizeTolerance.default
  ) {
    return {
      path: candidate.sourcePath,
      code: "set-incomplete",
      message:
        `"${candidate.relativeName}" is ${facts.sizeBytes} bytes, under ` +
        `${CONFIG.import.setSizeTolerance.default} of the ${subject.sizeBytes} bytes the approved ` +
        "release stated; the set is incomplete",
    };
  }

  return subjectMismatch(candidate, subject);
}


export interface ProtectedPath {
  readonly literal: string;
  readonly real: string;
}
