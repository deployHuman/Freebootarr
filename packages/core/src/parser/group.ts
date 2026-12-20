/**
 * Release-group detection.
 *
 * Bracket groups are stated by the release, so they win. Hyphen groups are a
 * positional guess: the right-most hyphen segment that survives the guards.
 * False positives (a hyphenated title such as "Spider-Man") are inevitable, so
 * every inferred group is marked low confidence and a caller may ignore it.
 */

import type { ReleaseGroup } from "./types.js";
import {
  classifyWord,
  isHashToken,
  isYearLike,
  languageCodeFor,
  splitWords,
  trimWord,
  type Token,
} from "./tokens.js";

const TECHNICAL_GROUP_WORDS = new Set([
  "web",
  "webdl",
  "webrip",
  "dl",
  "hd",
  "sd",
  "uhd",
  "hdr",
  "dv",
  "avc",
  "hevc",
  "av1",
  "x264",
  "x265",
  "h264",
  "h265",
  "mpeg2",
  "mpeg4",
  "remux",
  "bluray",
  "bdrip",
  "brrip",
  "bd",
  "br",
  "dvdrip",
  "hdtv",
  "pdtv",
  "sdtv",
  "rawhd",
  "proper",
  "repack",
  "rerip",
  "internal",
  "retail",
]);

const TECHNICAL_COMPOUND =
  /^(?:web[- .]?dl|web[- .]?rip|blu[- .]?ray|dts[- .]?hd|dts[- .]?x|avc[- .]?hd|hd[- .]?dvd|mpeg[- .]?2|mpeg[- .]?4|hi10p|dd[p+]?[- .]?\d?(?:\.\d)?|e-?ac-?3|true[- .]?hd|aac[- .]?\d?(?:\.\d)?|hevc[- .]?\d?|x[- .]?26[45]|h[- .]?26[45]|10[- .]?bit|raw[- .]?hd|micro[- .]?hd)$/i;

const DOMAIN_LIKE =
  /^(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

function isGroupLikeName(text: string): boolean {
  const value = text.trim().replace(/\s+/g, " ");
  if (value.length === 0 || value.length > 40) return false;
  if (!/\p{L}/u.test(value)) return false;
  if (isHashToken(value)) return false;
  if (isYearLike(value)) return false;
  if (/^\d+$/.test(value)) return false;
  if (DOMAIN_LIKE.test(value)) return false;

  const words = splitWords(value);
  if (words.every((word) => classifyWord(word) !== null)) return false;
  const first = words[0];
  if (words.length === 1 && first !== undefined) {
    const word = first.toLowerCase();
    if (TECHNICAL_GROUP_WORDS.has(word)) return false;
    if (languageCodeFor(first) !== null) return false;
  }
  return true;
}

/** The first leading square-bracket token that can plausibly name a group. */
export function detectLeadingGroup(tokens: readonly Token[]): ReleaseGroup | undefined {
  for (const token of tokens) {
    if (token.bracket === "none") break;
    // Round brackets at the start are usually a year or a country tag, not a group.
    if (token.bracket !== "square") continue;
    if (!isGroupLikeName(token.text)) continue;
    return {
      name: token.text.trim().replace(/\s+/g, " "),
      source: "bracket",
      confidence: "high",
    };
  }
  return undefined;
}

function validHyphenSegment(segment: string): string | null {
  const value = trimWord(segment).replace(/^\.+|\.+$/g, "");
  if (value.length === 0 || value.length > 40) return null;
  if (!/\p{L}/u.test(value)) return null;
  if (/^\d+$/.test(value)) return null;
  // A season/episode marker split by its own hyphen (S01-S03, S01E01-E03) is
  // identity syntax, never a release group.
  if (/^[se]\d/i.test(value)) return null;
  if (/^\d+x\d+/i.test(value)) return null;
  if (isHashToken(value)) return null;
  if (isYearLike(value)) return null;
  if (/^\d{1,4}[pi]$/i.test(value)) return null;
  if (languageCodeFor(value) !== null) return null;
  if (classifyWord(value) !== null) return null;
  if (TECHNICAL_GROUP_WORDS.has(value.toLowerCase())) return null;
  if (TECHNICAL_COMPOUND.test(value)) return null;
  return value;
}

export function detectGroup(tokens: readonly Token[]): ReleaseGroup | undefined {
  const leading = detectLeadingGroup(tokens);
  if (leading !== undefined) return leading;

  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    const token = tokens[index];
    if (token === undefined) continue;
    if (token.bracket !== "none") continue;
    if (!token.text.includes("-")) continue;
    // WEB-DL and Blu-Ray are single technical tokens, not a group around a hyphen.
    if (TECHNICAL_COMPOUND.test(token.text)) continue;

    const segments = token.text.split("-");
    for (let part = segments.length - 1; part >= 1; part -= 1) {
      const segment = segments[part];
      if (segment === undefined) continue;
      const candidate = validHyphenSegment(segment);
      if (candidate !== null) {
        return { name: candidate, source: "hyphen", confidence: "low" };
      }
    }
  }

  return undefined;
}

export { isGroupLikeName };
