/**
 * Deterministic candidate ranking.
 *
 * The top candidate is what an automatic fetch writes, so the reasons are part
 * of the record. Hash match beats everything; language/region, HI/forced
 * preferences, trusted uploader and release-name similarity break the rest.
 */

import path from "node:path";

import {
  languageMatches,
  normalizeLanguageTag,
  type SubtitleCandidate,
  type SubtitlePreference,
  type SubtitleSearchRequest,
} from "./types.js";

function releaseSimilarity(a: string, b: string): number {
  const left = path.basename(a, path.extname(a)).toLowerCase();
  const right = path.basename(b, path.extname(b)).toLowerCase();
  if (left.length === 0 || right.length === 0) return 0;
  if (left === right) return 1;
  const smaller = left.length < right.length ? left : right;
  const larger = left.length < right.length ? right : left;
  if (larger.includes(smaller)) return 0.6;
  const tokens = new Set(left.split(/[^a-z0-9]+/).filter((token) => token.length > 2));
  let hits = 0;
  for (const token of right.split(/[^a-z0-9]+/).filter((token) => token.length > 2)) {
    if (tokens.has(token)) hits += 1;
  }
  return tokens.size === 0 ? 0 : Math.min(0.5, hits / tokens.size / 2);
}

function preferenceFactor(
  value: boolean,
  preference: SubtitlePreference,
  good: string,
  bad: string,
): { readonly delta: number; readonly reason: string | null } {
  if (preference === "prefer") {
    return value ? { delta: 0.15, reason: good } : { delta: -0.25, reason: bad };
  }
  if (preference === "avoid") {
    return value ? { delta: -0.25, reason: bad } : { delta: 0, reason: null };
  }
  return { delta: 0, reason: null };
}

export function scoreCandidate(
  candidate: SubtitleCandidate,
  request: SubtitleSearchRequest,
): SubtitleCandidate {
  let score = 0;
  const reasons: string[] = [];

  if (candidate.hashMatch) {
    score += 1.0;
    reasons.push("moviehash-match");
  }
  const languageMatch = request.languages.some(
    (language) =>
      languageMatches(language, candidate.language) ||
      normalizeLanguageTag(language) === normalizeLanguageTag(candidate.language),
  );
  if (languageMatch) {
    score += 0.35;
    reasons.push("language-match");
  } else {
    score -= 0.5;
    reasons.push("language-mismatch");
  }
  const exactLanguage = request.languages.some(
    (language) => normalizeLanguageTag(language) === normalizeLanguageTag(candidate.language),
  );
  if (exactLanguage) {
    score += 0.1;
    reasons.push("language-variant-exact");
  }

  const hi = preferenceFactor(
    candidate.hearingImpaired,
    request.hearingImpaired,
    "hearing-impaired-preferred",
    "hearing-impaired-avoided",
  );
  score += hi.delta;
  if (hi.reason !== null) reasons.push(hi.reason);

  const forced = preferenceFactor(
    candidate.forced,
    request.forced,
    "forced-preferred",
    "forced-avoided",
  );
  score += forced.delta;
  if (forced.reason !== null) reasons.push(forced.reason);

  if (candidate.machineTranslated) {
    score -= 0.35;
    reasons.push("machine-translated");
  }
  if (candidate.aiTranslated) {
    score -= 0.25;
    reasons.push("ai-translated");
  }
  if (candidate.fromTrusted) {
    score += 0.05;
    reasons.push("trusted-source");
  }
  const downloads = Math.max(0, candidate.downloadCount);
  score += Math.min(0.2, Math.log10(downloads + 1) / 20);
  if (Math.max(0, candidate.ratings) > 0) {
    score += Math.min(0.1, candidate.ratings / 100);
  }
  const similarity = releaseSimilarity(request.fileName, candidate.releaseName ?? candidate.fileName);
  score += similarity * 0.25;
  if (similarity > 0.5) reasons.push("release-match");

  return {
    ...candidate,
    score: Math.max(0, Math.round(score * 1000) / 1000),
    reasons,
  };
}

export function rankSubtitleCandidates(
  candidates: readonly SubtitleCandidate[],
  request: SubtitleSearchRequest,
): SubtitleCandidate[] {
  return candidates
    .filter((candidate) => {
      if (!request.includeMachineTranslated && candidate.machineTranslated) return false;
      if (!request.includeAiTranslated && candidate.aiTranslated) return false;
      return true;
    })
    .map((candidate) => scoreCandidate(candidate, request))
    .sort(
      (left, right) =>
        right.score - left.score ||
        left.provider.localeCompare(right.provider) ||
        right.downloadCount - left.downloadCount ||
        left.providerFileId.localeCompare(right.providerFileId),
    );
}
