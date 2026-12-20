import {
  IndexerError,
  parseReleaseName,
  type Indexer,
  type Release,
} from "@freebootarr/core";
import { HttpError, isRecord, requireText } from "../http.js";
import { searchIndexers, searchResultRef } from "../search-deps.js";
import type { AcquisitionDeps } from "./deps.js";

/**
 * The candidate reference the dashboard posts instead of a link.
 *
 * A tracker's download URL carries the user's passkey, so it must not travel to
 * a browser. The row names what the person clicked (indexer, opaque reference,
 * title), the server asks that indexer again and takes the link from its answer.
 * The re-search is the price of never shipping a credential to the page, and it
 * is one request to one indexer.
 */
export interface CandidateGrabRef {
  readonly indexerId: string;
  readonly guid: string;
  readonly title: string;
}

export function candidateRefOf(body: Record<string, unknown>): CandidateGrabRef | null {
  const candidate = body.candidate;
  if (candidate === undefined || candidate === null) return null;
  if (!isRecord(candidate)) throw new HttpError(400, "candidate must be an object", { field: "candidate" });
  return {
    indexerId: requireText(candidate.indexerId, "candidate.indexerId"),
    guid: requireText(candidate.guid, "candidate.guid"),
    title: requireText(candidate.title, "candidate.title"),
  };
}

export interface ResolvedCandidate {
  readonly indexerId: string;
  readonly release: Release;
  readonly indexer: Indexer;
}

/**
 * Find the release the reference names, through the indexer that offered it.
 *
 * A guid the indexer no longer returns is a `gone` answer, not a 500: the
 * tracker may have deleted it since the search, and "search again" is the
 * honest instruction. The title is the query because a guid alone is not a
 * search key on any protocol.
 */
async function searchCandidateReleases(
  indexer: Indexer,
  query: string,
): Promise<readonly Release[]> {
  try {
    return await indexer.search({ kind: "text", query, limit: 50 });
  } catch (error) {
    throw new HttpError(502, `indexer ${indexer.id} could not answer`, {
      indexerId: indexer.id,
      kind: IndexerError.is(error) ? error.kind : null,
    });
  }
}

function findCandidate(
  indexerId: string,
  releases: readonly Release[],
  guid: string,
): Release | undefined {
  return (
    releases.find((candidate) => searchResultRef(indexerId, candidate.guid) === guid)
    // Older callers may still supply a provider GUID. It stays a private input.
    ?? releases.find((candidate) => candidate.guid === guid)
  );
}

export async function resolveGrabCandidate(
  deps: AcquisitionDeps,
  ref: CandidateGrabRef,
): Promise<ResolvedCandidate> {
  const source =
    deps.indexers !== undefined
      ? { indexers: deps.indexers, unavailable: [] }
      : deps.siteSearch !== undefined
        ? deps.siteSearch.source({ only: ref.indexerId })
        : searchIndexers(deps.service, deps.logger, { only: ref.indexerId });

  const indexer = source.indexers.find((candidate) => candidate.id === ref.indexerId);
  if (indexer === undefined) {
    const reason = source.unavailable.find((entry) => entry.providerId === ref.indexerId)?.reason;
    throw new HttpError(
      409,
      `indexer ${ref.indexerId} cannot be asked: ${reason ?? "no such enabled indexer"}`,
      { indexerId: ref.indexerId, reason: reason ?? null },
    );
  }

  let releases = await searchCandidateReleases(indexer, ref.title);
  let release = findCandidate(indexer.id, releases, ref.guid);
  if (release === undefined) {
    // A scene title's group, year and quality tokens are not always what the
    // tracker indexes. The parser's title is a second, narrower query; the
    // first answer is kept when it already matched.
    const parsed = parseReleaseName(ref.title);
    const title = parsed.ok ? parsed.release.title.trim() : "";
    if (title.length > 0 && title !== ref.title) {
      releases = await searchCandidateReleases(indexer, title);
      release = findCandidate(indexer.id, releases, ref.guid);
    }
  }
  if (release === undefined) {
    throw new HttpError(
      404,
      `indexer ${ref.indexerId} no longer returns that release; search again`,
      { indexerId: ref.indexerId },
    );
  }
  return { indexerId: indexer.id, release, indexer };
}
