/**
 * Conformance for a subtitle provider: the same boundary discipline as the
 * metadata provider check. The check uses fakes supplied by the caller so it
 * never contacts a live service.
 */

import { isRecord } from "../json.js";
import { messageOf } from "../errors.js";
import type {
  SubtitleCandidate,
  SubtitleProvider,
  SubtitleSearchRequest,
} from "./types.js";

export interface SubtitleProviderViolation {
  readonly check: string;
  readonly message: string;
}

export interface CheckSubtitleProviderOptions {
  readonly request?: SubtitleSearchRequest;
}

const DEFAULT_REQUEST: SubtitleSearchRequest = {
  mediaType: "movie",
  title: "Example",
  year: 2020,
  imdbId: "tt0133093",
  tmdbId: "603",
  tvdbId: null,
  season: null,
  episode: null,
  fileName: "Example.2020.mkv",
  fileSizeBytes: 1000,
  movieHash: "0123456789abcdef",
  languages: ["en"],
  hearingImpaired: "avoid",
  forced: "avoid",
  includeMachineTranslated: false,
  includeAiTranslated: false,
  limit: 5,
};

function expectCandidate(
  violations: SubtitleProviderViolation[],
  candidate: SubtitleCandidate,
): void {
  if (typeof candidate.provider !== "string" || candidate.provider.trim().length === 0) {
    violations.push({ check: "search", message: "candidate provider must be a non-empty string" });
  }
  if (typeof candidate.providerFileId !== "string" || candidate.providerFileId.trim().length === 0) {
    violations.push({ check: "search", message: "candidate providerFileId must be a non-empty string" });
  }
  if (typeof candidate.providerSubtitleId !== "string" || candidate.providerSubtitleId.trim().length === 0) {
    violations.push({ check: "search", message: "candidate providerSubtitleId must be a non-empty string" });
  }
  if (typeof candidate.language !== "string" || candidate.language.trim().length === 0) {
    violations.push({ check: "search", message: "candidate language must be a non-empty string" });
  }
}

export async function checkSubtitleProvider(
  provider: SubtitleProvider,
  options: CheckSubtitleProviderOptions = {},
): Promise<SubtitleProviderViolation[]> {
  const violations: SubtitleProviderViolation[] = [];
  const request = options.request ?? DEFAULT_REQUEST;
  if (typeof provider.id !== "string" || provider.id.trim().length === 0) {
    violations.push({ check: "identity", message: "provider id must be a non-empty string" });
  }
  if (typeof provider.label !== "string" || provider.label.trim().length === 0) {
    violations.push({ check: "identity", message: "provider label must be a non-empty string" });
  }
  try {
    const candidates = await provider.search(request);
    const rawCandidates: unknown = candidates;
    if (!Array.isArray(rawCandidates)) {
      violations.push({ check: "search", message: "search must return an array" });
    } else {
      for (const candidate of candidates) expectCandidate(violations, candidate);
      const first = candidates[0];
      if (first !== undefined) {
        try {
          const download = await provider.download(first);
          if (!isRecord(download) || !Array.isArray(download.files) || download.files.length === 0) {
            violations.push({ check: "download", message: "download must return at least one file" });
          } else {
            for (const file of download.files) {
              if (!isRecord(file) || !(file.bytes instanceof Uint8Array) || file.bytes.byteLength === 0) {
                violations.push({ check: "download", message: "download file bytes must be a non-empty Uint8Array" });
              }
            }
          }
        } catch (error) {
          violations.push({ check: "download", message: messageOf(error) });
        }
      }
    }
  } catch (error) {
    violations.push({ check: "search", message: messageOf(error) });
  }
  try {
    const probe = await provider.probe();
    if (!isRecord(probe) || typeof probe.reason !== "string" && probe.reason !== null) {
      violations.push({ check: "probe", message: "probe must answer { status, reason }" });
    }
  } catch (error) {
    violations.push({ check: "probe", message: messageOf(error) });
  }
  return violations;
}
