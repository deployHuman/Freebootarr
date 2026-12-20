/**
 * Quality, language and name-shape detection.
 *
 * These helpers read a tokenised name (or its raw string) and never decide
 * identity: a quality field, a language tag or an obfuscation verdict is
 * evidence that the assembly step attaches to a grammar's match.
 */

import type {
  AirDate,
  LanguageTag,
  Quality,
  QualityField,
  QualityResolution,
  QualitySource,
  ReleaseFlags,
  Revision,
  RevisionKind,
} from "./types.js";
import { compoundCandidates, languageCodeFor, splitWords, trimWord, type Token } from "./tokens.js";

interface QualityScan {
  source?: QualityField<QualitySource>;
  resolution?: QualityField<QualityResolution>;
  revision?: QualityField<Revision>;
}

function sourceForWord(word: string): QualitySource | undefined {
  const value = trimWord(word).toLowerCase();
  if (/^(?:remux|bdremux|blu-?rayremux)$/.test(value)) return "remux";
  if (/^(?:web-?dl|webdl|web-?rip|webrip|web)$/.test(value)) return "web";
  if (/^(?:blu-?ray|bdrip|brrip|bd|br)$/.test(value)) return "bluray";
  if (/^(?:hdtv|raw-?hd)$/.test(value)) return "hdtv";
  if (/^(?:pdtv|sdtv|dsr|hdtvrip)$/.test(value)) return "sdtv";
  if (/^(?:dvd(?:rip|[59]|remux)?)$/.test(value)) return "dvd";
  return undefined;
}

function resolutionForWord(word: string): QualityResolution | undefined {
  const value = trimWord(word).toLowerCase();
  if (value === "480p") return "480p";
  if (value === "576p") return "576p";
  if (value === "720p") return "720p";
  if (value === "1080p") return "1080p";
  if (value === "2160p" || value === "4k") return "2160p";
  return undefined;
}

function resolutionForDimensions(word: string): QualityResolution | undefined {
  const value = trimWord(word).toLowerCase();
  if (value === "1280x720") return "720p";
  if (value === "1920x1080") return "1080p";
  if (value === "3840x2160") return "2160p";
  if (value === "720x480") return "480p";
  if (value === "720x576") return "576p";
  return undefined;
}

export function detectQuality(tokens: readonly Token[]): Quality {
  const scan: QualityScan = {};
  let uhdEvidence: string | undefined;
  let revisionVersion: number | undefined;
  const revisionKinds: RevisionKind[] = [];
  let realCount = 0;
  const revisionEvidence: string[] = [];

  for (const token of tokens) {
    for (const word of splitWords(token.text)) {
      const value = trimWord(word).toLowerCase();
      if (value.length === 0) continue;

      // A group glued to the source must not hide it: `WEB-DL-GRP` still names
      // a web source, and `BluRay-GRP` a Blu-ray.
      const candidates = compoundCandidates(value);

      const sourceToken = candidates.find((candidate) => sourceForWord(candidate) !== undefined);
      if (sourceToken !== undefined) {
        scan.source = {
          value: sourceForWord(sourceToken) as NonNullable<ReturnType<typeof sourceForWord>>,
          provenance: { origin: "name", evidence: word },
        };
      }

      let resolutionValue: ReturnType<typeof resolutionForWord>;
      let resolutionToken: string | undefined;
      for (const candidate of candidates) {
        resolutionValue = resolutionForWord(candidate);
        if (resolutionValue !== undefined) {
          resolutionToken = candidate;
          break;
        }
        resolutionValue = resolutionForDimensions(candidate);
        if (resolutionValue !== undefined) {
          resolutionToken = candidate;
          break;
        }
      }

      if (resolutionValue !== undefined && resolutionToken !== undefined) {
        scan.resolution = {
          value: resolutionValue,
          provenance: { origin: "name", evidence: word },
        };
      } else if (candidates.includes("uhd")) {
        uhdEvidence = word;
      }

      const version = /^v(\d{1,2})$/i.exec(value);
      if (version) {
        revisionVersion =
          revisionVersion === undefined
            ? Number(version[1])
            : Math.max(revisionVersion, Number(version[1]));
        revisionEvidence.push(word);
      }

      const repackWithNumber = /^(?:repack|rerip)(\d{1,2})$/i.exec(value);
      if (repackWithNumber) {
        revisionVersion =
          revisionVersion === undefined
            ? Number(repackWithNumber[1])
            : Math.max(revisionVersion, Number(repackWithNumber[1]));
        revisionEvidence.push(word);
      }

      if (/^(?:proper|repack|rerip)$/i.test(value)) {
        const kind = value as RevisionKind;
        if (!revisionKinds.includes(kind)) revisionKinds.push(kind);
        revisionEvidence.push(word);
      }

      if (/^real$/i.test(value)) {
        realCount += 1;
        if (!revisionKinds.includes("real")) revisionKinds.push("real");
        revisionEvidence.push(word);
      }
    }
  }

  if (scan.resolution === undefined && uhdEvidence !== undefined) {
    scan.resolution = {
      value: "2160p",
      provenance: { origin: "name", evidence: uhdEvidence },
    };
  }

  if (revisionVersion !== undefined || revisionKinds.length > 0) {
    const impliedVersion =
      revisionVersion ??
      (revisionKinds.some((kind) => kind !== "real") ? 2 : 1);
    scan.revision = {
      value: { version: impliedVersion, kinds: revisionKinds, realCount },
      provenance: {
        origin: "name",
        evidence: revisionEvidence.join(" "),
      },
    };
  }

  return scan;
}

export function detectLanguages(tail: string): readonly LanguageTag[] {
  const languages: LanguageTag[] = [];
  const seen = new Set<string>();

  for (const word of splitWords(tail)) {
    const code = languageCodeFor(word);
    if (code === null || seen.has(code)) continue;
    seen.add(code);
    languages.push({ code, evidence: word });
  }

  return languages;
}

export function tailHasSpecialTag(tail: string): boolean {
  return splitWords(tail).some((word) =>
    /^(?:special|specials|ova|oad|ncop|nced|bonus)$/i.test(trimWord(word)),
  );
}

export function flagsFor(
  seasons: readonly number[],
  episodes: readonly number[],
  absolute: number | undefined,
  absoluteRange: readonly [number, number] | undefined,
  airDate: AirDate | undefined,
  part: number | undefined,
  special: boolean,
  split: boolean,
  miniSeries: boolean,
): ReleaseFlags {
  return {
    seasonPack:
      seasons.length > 0 &&
      episodes.length === 0 &&
      absolute === undefined &&
      absoluteRange === undefined &&
      airDate === undefined,
    multiSeason: seasons.length > 1,
    partialSeason: part !== undefined,
    special,
    split,
    miniSeries,
  };
}

export function isObfuscated(cleaned: string): boolean {
  const parts = cleaned.split(/\s+/).filter((part) => part.length > 0);
  if (parts.length === 0) return false;

  const stripBrackets = (value: string): string =>
    value.replace(/^[\[(]+/, "").replace(/[\])]+$/, "");

  const firstPart = parts[0];
  if (parts.length === 1 && firstPart !== undefined) {
    const value = stripBrackets(firstPart);
    if (/^[0-9a-f]{16,}$/i.test(value)) return true;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
      return true;
    }
    if (/^[A-Za-z0-9]{16,}$/.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value)) {
      // A long word-shaped title normally contains vowels; random hash/base64
      // blobs usually do not, so require both properties before refusing.
      return !/[aeiouy]/i.test(value);
    }
  }

  return parts.every((part) => {
    const value = stripBrackets(part);
    if (/^[0-9a-f]{16,}$/i.test(value)) return true;
    return /^[A-Za-z0-9]{16,}$/.test(value) && !/[aeiouy]/i.test(value);
  });
}

export function isYenc(raw: string): boolean {
  return /yenc/i.test(raw) || /^=y(?:begin|part|end)/i.test(raw.trim());
}
