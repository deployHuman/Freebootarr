/**
 * Normalisation and tokenisation.
 *
 * The parser's most important ordering rule lives here: technical tokens are
 * classified and removed *before* any grammar looks for numbers. A resolution,
 * codec, bit depth or audio layout contains digits, and those digits must never
 * be eligible to become a season or episode. Keeping classification in one
 * place is what makes "1920x1080" impossible to read as episode 1080.
 *
 * Normalisation keeps dots that are decimal/codec dots (5.1, H.264, 2019.12.05)
 * and turns separators elsewhere into spaces. It never discards the original
 * spelling; callers get `raw` plus `cleaned`.
 */

import { CONFIG } from "../config/index.js";

export type BracketKind = "none" | "square" | "round";

export interface Token {
  /** Content with bracket characters removed. */
  readonly text: string;
  /** Exact spelling, including brackets. */
  readonly raw: string;
  readonly bracket: BracketKind;
  readonly start: number;
  readonly end: number;
  readonly index: number;
}

export interface NormalisedName {
  readonly raw: string;
  readonly cleaned: string;
  readonly extension?: string | undefined;
  readonly assumptions: readonly string[];
  /**
   * The cap this name exceeded, or null. A caller that parses must refuse on it:
   * the cleaned name is the prefix, and a prefix is a different name.
   */
  readonly truncatedTo: number | null;
}

export type TechnicalKind =
  | "resolution"
  | "dimensions"
  | "codec"
  | "bit-depth"
  | "audio"
  | "source"
  | "hdr";

const MEDIA_EXTENSIONS = new Set([
  "mkv",
  "mp4",
  "m4v",
  "avi",
  "mov",
  "wmv",
  "mpg",
  "mpeg",
  "m2ts",
  "ts",
  "iso",
  "img",
  "vob",
  "webm",
  "zip",
  "rar",
  "7z",
  "torrent",
  "nzb",
  "srt",
  "sub",
  "ass",
  "vtt",
]);

const BRACKET_MAP: Readonly<Record<string, string>> = {
  "\u3010": "[",
  "\u3011": "]",
  "\u3014": "[",
  "\u3015": "]",
  "\uFF3B": "[",
  "\uFF3D": "]",
  "\uFF5B": "{",
  "\uFF5D": "}",
  "\u300A": "<",
  "\u300B": ">",
  "\u3008": "<",
  "\u3009": ">",
  "\u3016": "[",
  "\u3017": "]",
};

/** Site tags are data in the reference design; only the unambiguous shapes are stripped here. */
/**
 * One whitespace test, not one per character.
 *
 * `tokenise` walks a title a character at a time and used a regex literal for
 * the test, which evaluates to a *new* `RegExp` object at every iteration. On a
 * search that parses thousands of titles that showed up as half the process's
 * CPU with the event loop blocked — the service looked hung, and was simply
 * allocating.
 */
const WHITESPACE = /\s/;

function isWhitespace(char: string): boolean {
  return WHITESPACE.test(char);
}

const SITE_TLDS =
  "com|net|org|info|biz|me|tv|cc|to|in|io|xyz|ws|se|nu|su|la|fm|am|ag|sc|st|pm|re|is|nz|ph|it|de|fr|uk|ru|es|nl|pl|br|eu|mx|li|gd|tf|vg|pe|ve|lt";

function stripExtension(input: string): { text: string; extension?: string } {
  const match = /\.([a-z0-9]{1,5})$/i.exec(input);
  if (!match) return { text: input };
  const extension = match[1]?.toLowerCase();
  if (extension === undefined || !MEDIA_EXTENSIONS.has(extension)) return { text: input };
  return { text: input.slice(0, match.index), extension };
}

function unifyBrackets(input: string): string {
  let output = "";
  for (const char of input) output += BRACKET_MAP[char] ?? char;
  return output;
}

function precedingUpperRun(input: string, dotIndex: number): string {
  let index = dotIndex - 1;
  let run = "";
  while (index >= 0) {
    const char = input[index];
    if (char === undefined || !/[A-Za-z]/.test(char)) break;
    run = char + run;
    index -= 1;
  }
  return run;
}

/** The coordinate an episode name puts immediately before its release year. */
const EPISODE_MARKER_BEFORE_DOT = /(?:S\d{1,2}E\d{1,3}|\d{1,2}x\d{1,3}|E\d{1,3})$/i;

function isDecimalDot(input: string, dotIndex: number): boolean {
  const before = input[dotIndex - 1];
  const after = input[dotIndex + 1];
  if (before === undefined || after === undefined) return false;

  let end = dotIndex + 1;
  while (end < input.length) {
    const char = input[end];
    if (char === undefined || !/\d/.test(char)) break;
    end += 1;
  }
  const digitsAfter = input.slice(dotIndex + 1, end);
  if (digitsAfter.length === 0 || digitsAfter.length > 4) return false;
  const next = input[end];
  if (next !== undefined && /[\p{L}\p{N}]/u.test(next)) return false;

  if (/\d/.test(before)) {
    // `Show.S01E01.2024` is an episode marker followed by a release year, not
    // the number `01.2024`. The dot is a separator, so the year reaches the
    // grammar as its own token and the title keeps its words.
    if (EPISODE_MARKER_BEFORE_DOT.test(input.slice(Math.max(0, dotIndex - 12), dotIndex))) {
      return false;
    }
    // Two four-digit years separated by a dot are a title year and a release
    // year ("1917.2019"), not a decimal.
    let start = dotIndex - 1;
    while (start >= 0) {
      const char = input[start];
      if (char === undefined || !/\d/.test(char)) break;
      start -= 1;
    }
    const digitsBefore = input.slice(start + 1, dotIndex);
    if (digitsBefore.length === 4 && digitsAfter.length === 4) {
      const left = Number(digitsBefore);
      const right = Number(digitsAfter);
      if (
        left >= 1888 &&
        left <= 2099 &&
        right >= 1888 &&
        right <= 2099
      ) {
        return false;
      }
    }
    return true;
  }
  if (/[A-Z]/.test(before)) {
    const run = precedingUpperRun(input, dotIndex);
    return run.length > 0 && run.length <= 3;
  }
  return false;
}

function collapseDots(input: string): string {
  let output = "";
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (char === undefined) break;
    output += char === "." && !isDecimalDot(input, index) ? " " : char;
  }
  return output;
}

/**
 * Built once. Each of these embeds a fifty-way TLD alternation, and they were
 * being constructed per title inside a search loop; the strings never depend on
 * the input, so neither should the objects.
 */
const LEADING_SITE_TAG = new RegExp(
  `^\\[\\s*(?:https?:\\/\\/)?(?:www\\.)?[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.(?:${SITE_TLDS})\\s*\\]\\s*`,
  "i",
);
const LEADING_SITE_PREFIX = new RegExp(
  `^(?:https?:\\/\\/)?(?:www\\.)?[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.(?:${SITE_TLDS})\\s*[-:]\\s*`,
  "i",
);
const TRAILING_SITE_SUFFIX = new RegExp(
  `(?:^|[\\s-])(?:www\\.)?(?:[a-z0-9]+\\.)+(?:${SITE_TLDS})\\s*$`,
  "i",
);

function stripSiteTags(input: string, assumptions: string[]): string {
  let output = input;

  // Most titles carry no site tag at all. A title with no dot and no leading
  // bracket cannot match any of these, so skip the engine entirely rather than
  // asking it to fail on every row of a page.
  if (!input.includes(".") && !input.startsWith("[")) return output;

  // One replace each, not `test` then `replace`: the second call repeated the
  // whole match, which on a page of titles is the difference between one pass
  // and two.
  const withoutTag = output.replace(LEADING_SITE_TAG, "");
  if (withoutTag !== output) {
    output = withoutTag;
    assumptions.push("leading site tag removed");
  }

  const withoutPrefix = output.replace(LEADING_SITE_PREFIX, "");
  if (withoutPrefix !== output) {
    output = withoutPrefix;
    assumptions.push("leading site prefix removed");
  }

  const trailingMatch = TRAILING_SITE_SUFFIX.exec(output);
  if (
    trailingMatch !== null &&
    trailingMatch.index > 0 &&
    output.slice(0, trailingMatch.index).trim().length > 0
  ) {
    output = output.slice(0, trailingMatch.index).trimEnd();
    assumptions.push("trailing site suffix removed");
  }

  return output;
}

/**
 * How much of a name is worth reading.
 *
 * A release title is a line, not a document. Something enormous arriving here is
 * a caller with the wrong field — a whole page, a body, a JSON blob passed as a
 * "name" — and the cost of reading it is ours: on a real deployment a search
 * spent minutes inside this file at 100 % CPU with the event loop blocked, which
 * the service experiences as a hang and a restart. A cap turns "unbounded work
 * on a bad input" into a name this file reports rather than one it reads.
 *
 * The name is **not** truncated, because truncating changes identity: the prefix
 * of an over-long title is a different title, and `fingerprintOf` would then use
 * that prefix as the key two indexers' releases merge on. The cap is recorded as
 * `truncatedTo`, the parse refuses on it, and the release keeps its own guid
 * tier — "I cannot read this name" instead of a confident wrong answer.
 */
export function normaliseName(raw: string): NormalisedName {
  const assumptions: string[] = [];
  const whole = raw.normalize("NFKC").trim();
  const limit = CONFIG.parser.maxNameLength.default;
  const truncatedTo = whole.length > limit ? limit : null;
  if (truncatedTo !== null) {
    assumptions.push(`name exceeds ${limit} characters and was refused`);
  }
  const flattened = truncatedTo === null ? whole : whole.slice(0, truncatedTo);
  const withoutExtension = stripExtension(flattened);

  let cleaned = unifyBrackets(withoutExtension.text);
  cleaned = cleaned.replace(/_/g, " ");
  // Site tags contain dots, so they must be stripped before dot-separators are
  // collapsed to spaces.
  cleaned = stripSiteTags(cleaned, assumptions);
  cleaned = collapseDots(cleaned);
  cleaned = cleaned.replace(/\s+/g, " ").trim();

  return {
    raw,
    cleaned,
    extension: withoutExtension.extension,
    assumptions,
    truncatedTo,
  };
}

export function tokenise(cleaned: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;

  while (index < cleaned.length) {
    const char = cleaned[index];
    if (char === undefined) break;
    if (isWhitespace(char)) {
      index += 1;
      continue;
    }

    if (char === "[" || char === "(") {
      const close = char === "[" ? "]" : ")";
      const closeAt = cleaned.indexOf(close, index + 1);
      if (closeAt !== -1) {
        const text = cleaned.slice(index + 1, closeAt).trim();
        if (text.length > 0) {
          tokens.push({
            text,
            raw: cleaned.slice(index, closeAt + 1),
            bracket: char === "[" ? "square" : "round",
            start: index,
            end: closeAt + 1,
            index: tokens.length,
          });
        }
        index = closeAt + 1;
        continue;
      }
    }

    let end = index;
    while (end < cleaned.length) {
      const char = cleaned[end];
      if (char === undefined || isWhitespace(char) || char === "[" || char === "(") break;
      end += 1;
    }
    // A bracket with no closer reaches here: the loop above stops on the
    // opening character itself, so `end` never moved. Advancing past it is the
    // difference between "this title has an unbalanced bracket" and an infinite
    // loop that pins a core and takes the whole process with it — which is
    // exactly what a truncated release title (`… [FLAC`) did on a real search.
    if (end === index) end = index + 1;
    const raw = cleaned.slice(index, end);
    if (raw.length > 0) {
      tokens.push({
        text: raw,
        raw,
        bracket: "none",
        start: index,
        end,
        index: tokens.length,
      });
    }
    index = end;
  }

  return tokens;
}

export function splitWords(text: string): readonly string[] {
  return text.split(/\s+/).filter((word) => word.length > 0);
}

/** Removes punctuation a token may have picked up, without changing inner dots or hyphens. */
/**
 * A hyphen compound may hide a technical token behind the release group:
 * `WEB-DL-GRP` is a web source, `BluRay-GRP` a Blu-ray. Testing the whole word
 * alone loses both, so a classifier sees the word, then its prefixes, then its
 * segments, and takes the first that names a kind.
 */
export function compoundCandidates(word: string): readonly string[] {
  if (!word.includes("-")) return [word];
  const parts = word.split("-").filter((part) => part.length > 0);
  if (parts.length < 2) return [word];

  const out: string[] = [word];
  for (let take = parts.length - 1; take >= 1; take -= 1) {
    out.push(parts.slice(0, take).join("-"));
  }
  for (const part of parts) out.push(part);
  return out;
}

export function trimWord(text: string): string {
  return text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

const RESOLUTION_PATTERNS: readonly RegExp[] = [
  /^(?:240|360|480|540|576|720|900|1080|1440|2160|4320)[pi]$/i,
  /^(?:4k|8k|uhd)$/i,
];

const DIMENSION_PATTERN = /^\d{3,4}x\d{3,4}$/i;

const CODEC_PATTERN =
  /^(?:[xh]\.?26[45]|hevc\d?|avc|av1|vp[89]|mpeg-?2|mpeg-?4|xvid|divx|vc-?1)$/i;

const BIT_DEPTH_PATTERN = /^(?:(?:8|10|12|16)[- ]?bits?|hi10p?)$/i;

const AUDIO_PATTERN =
  /^(?:aac\d?(?:\.\d)?|ac-?3|e-?ac-?3|dts(?:[- ]?hd)?(?:[- ]?ma)?|truehd|atmos|flac|mp3|opus|dd[p+]?\d?(?:\.\d)?|dd\+\d?(?:\.\d)?|[2-9]\.1|[12]\.0)$/i;

const SOURCE_PATTERN =
  /^(?:web[- .]?dl|web[- .]?rip|web|hdtv|pdtv|sdtv|dsr|dvd(?:rip|[59]|remux)?|blu[- .]?ray|bd(?:rip|remux)?|br(?:rip)?|remux|hddvd|hdr(?:ip)?|raw[- .]?hd|vhs(?:rip)?)$/i;

const HDR_PATTERN = /^(?:hdr\d*\+?|dolby[- .]?vision|dovi|dv|sdr)$/i;

export function classifyWord(word: string): TechnicalKind | null {
  const value = trimWord(word);
  if (value.length === 0) return null;
  if (RESOLUTION_PATTERNS.some((pattern) => pattern.test(value))) return "resolution";
  if (DIMENSION_PATTERN.test(value)) return "dimensions";
  if (CODEC_PATTERN.test(value)) return "codec";
  if (BIT_DEPTH_PATTERN.test(value)) return "bit-depth";
  if (AUDIO_PATTERN.test(value)) return "audio";
  if (SOURCE_PATTERN.test(value)) return "source";
  if (HDR_PATTERN.test(value)) return "hdr";
  return null;
}

/**
 * A technical token carries no identity. Sources without digits (BluRay) are
 * included because they are tail metadata too; the number-bearing kinds are
 * the ones that would otherwise poison number matching.
 */
export function isTechnicalToken(token: Token): boolean {
  const words = splitWords(token.text);
  if (words.length === 0) return false;
  return words.every((word) => classifyWord(word) !== null);
}

/**
 * Remove every token that could contribute a misleading number. Called once,
 * before any grammar runs; downstream code may assume no resolution, codec,
 * bit-depth or audio digits are present.
 */
export function stripNumberLikeNonMarkers(tokens: readonly Token[]): readonly Token[] {
  return tokens.filter((token) => !isTechnicalToken(token));
}

export function isYearLike(text: string): boolean {
  const value = trimWord(text);
  if (!/^\d{4}$/.test(value)) return false;
  const year = Number(value);
  return year >= 1888 && year <= 2099;
}

export function isHashToken(text: string): boolean {
  const value = trimWord(text);
  return (
    /^[0-9a-f]{8}$/i.test(value) ||
    /^[0-9a-f]{16,}$/i.test(value) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

const ISO2_LANGUAGES = new Set([
  "en", "fr", "de", "es", "it", "pt", "nl", "sv", "no", "da", "fi", "pl",
  "ru", "ja", "ko", "zh", "hi", "ar", "tr", "cs", "hu", "el", "he", "th",
  "vi", "uk", "ro", "bg", "hr", "sr", "sk", "sl", "et", "lv", "lt", "is",
  "ca", "eu", "gl", "ms", "id", "fa", "ur", "bn", "ta", "te", "ml", "kn",
  "mr", "pa", "sw", "af", "cy", "ga",
]);

const LANGUAGE_WORDS: Readonly<Record<string, string>> = {
  english: "en",
  french: "fr",
  german: "de",
  deutsch: "de",
  spanish: "es",
  castellano: "es",
  latino: "es",
  italian: "it",
  italiano: "it",
  portuguese: "pt",
  dublado: "pt",
  dutch: "nl",
  swedish: "sv",
  norwegian: "no",
  danish: "da",
  finnish: "fi",
  polish: "pl",
  russian: "ru",
  japanese: "ja",
  korean: "ko",
  chinese: "zh",
  mandarin: "zh",
  cantonese: "zh",
  hindi: "hi",
  arabic: "ar",
  turkish: "tr",
  czech: "cs",
  hungarian: "hu",
  greek: "el",
  hebrew: "he",
  thai: "th",
  vietnamese: "vi",
  ukrainian: "uk",
  romanian: "ro",
  bulgarian: "bg",
  croatian: "hr",
  serbian: "sr",
  slovak: "sk",
  slovenian: "sl",
  estonian: "et",
  latvian: "lv",
  lithuanian: "lt",
  icelandic: "is",
  catalan: "ca",
  basque: "eu",
  galician: "gl",
  malay: "ms",
  indonesian: "id",
  persian: "fa",
  farsi: "fa",
  urdu: "ur",
  bengali: "bn",
  tamil: "ta",
  telugu: "te",
  malayalam: "ml",
  kannada: "kn",
  marathi: "mr",
  punjabi: "pa",
  swahili: "sw",
  afrikaans: "af",
  welsh: "cy",
  irish: "ga",
  filipino: "fil",
};

const ISO3_LANGUAGES: Readonly<Record<string, string>> = {
  eng: "en", fre: "fr", fra: "fr", ger: "de", deu: "de", spa: "es",
  ita: "it", por: "pt", dut: "nl", nld: "nl", swe: "sv", nor: "no",
  dan: "da", fin: "fi", pol: "pl", rus: "ru", jpn: "ja", kor: "ko",
  chi: "zh", zho: "zh", hin: "hi", ara: "ar", tur: "tr", cze: "cs",
  ces: "cs", hun: "hu", gre: "el", ell: "el", heb: "he", tha: "th",
  vie: "vi", ukr: "uk", rum: "ro", ron: "ro", bul: "bg", hrv: "hr",
  srp: "sr", slo: "sk", slk: "sk", slv: "sl", est: "et", lav: "lv",
  lit: "lt", ice: "is", isl: "is", cat: "ca", baq: "eu", eus: "eu",
  glg: "gl", msa: "ms", ind: "id", fas: "fa", urd: "ur", ben: "bn",
  tam: "ta", tel: "te", mal: "ml", kan: "kn", mar: "mr", pan: "pa",
  swa: "sw", afr: "af", wel: "cy", cym: "cy", gle: "ga", fil: "fil",
};

/**
 * Word spellings match case-insensitively. Two- and three-letter codes must be
 * uppercase, otherwise the English word "it" would become Italian.
 */
export function languageCodeFor(word: string): string | null {
  const value = trimWord(word);
  if (value.length === 0) return null;
  const lower = value.toLowerCase();
  const byWord = LANGUAGE_WORDS[lower];
  if (byWord !== undefined) return byWord;
  if (/^[A-Z]{2}$/.test(value) && ISO2_LANGUAGES.has(lower)) return lower;
  if (/^[A-Z]{3}$/.test(value)) return ISO3_LANGUAGES[lower] ?? null;
  return null;
}
