import type { IncomingMessage, ServerResponse } from "node:http";
import {
  CONFIG,
  EVENT_TYPE,
  METADATA_CANDIDATE_STATE,
  PersistConflictError,
  TMDB_PROVIDER_ID,
  appendEvent,
  artworkRefOf,
  catalogIdentityOf,
  type MetadataCandidateQuery,
  type MetadataCandidateRecord,
  type MetadataCandidateState,
} from "@freebootarr/core";
import {
  HttpError,
  bodyRecordOrEmpty,
  listPageBounds,
  optionalQueryText,
  readJson,
  requireMethod,
  send,
} from "./http.js";
import type { LibraryCatalogDeps } from "./library-catalog-deps.js";
import {
  optionalMediaType,
  reasonFrom,
  reviewState,
} from "./library-catalog-request.js";

const LIBRARY_REVIEW_ROUTE_ACTION = {
  accept: "accept",
  reject: "reject",
  never: "never",
  search: "search",
} as const;

function candidatePosterRef(
  candidate: MetadataCandidateRecord,
): ReturnType<typeof artworkRefOf> | null {
  const posterPath = candidate.posterPath;
  if (
    candidate.provider !== TMDB_PROVIDER_ID ||
    posterPath === null ||
    !posterPath.startsWith("/") ||
    posterPath.includes("..") ||
    posterPath.includes("://")
  ) {
    return null;
  }
  return artworkRefOf({ provider: TMDB_PROVIDER_ID, path: posterPath, size: "w342" });
}

export async function handleLibraryCatalogReview(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  deps: LibraryCatalogDeps,
  actor: string,
): Promise<boolean> {
  if (path === "/api/library/review") {
    if (!requireMethod(request, response, ["GET"])) return true;
    const bounds = listPageBounds(url);
    const query: MetadataCandidateQuery = {
      ...(reviewState(url) === undefined ? {} : { state: reviewState(url) }),
      ...(optionalMediaType(url) === undefined ? {} : { mediaType: optionalMediaType(url) }),
      ...(optionalQueryText(url, "q") === undefined ? {} : { text: optionalQueryText(url, "q") }),
      ...(optionalQueryText(url, "catalogKey") === undefined ? {} : { catalogKey: optionalQueryText(url, "catalogKey") }),
      limit: bounds.limit,
      offset: bounds.offset,
    };
    send(response, 200, deps.candidates(query));
    return true;
  }

  const reviewAction = /^\/api\/library\/review\/(\d+)\/(accept|reject|never|search)$/.exec(path);
  if (reviewAction !== null) {
    if (!requireMethod(request, response, ["POST"])) return true;
    const id = Number(reviewAction[1]);
    const action = reviewAction[2];
    const body = await readJson(request);
    const raw = bodyRecordOrEmpty(body);
    if (action === LIBRARY_REVIEW_ROUTE_ACTION.search) {
      const candidate = deps.candidate(id);
      if (candidate === null) throw new HttpError(404, "metadata candidate not found");
      if (candidate.mediaType === "music") {
        throw new HttpError(400, "online metadata re-search is available for movies and series only");
      }
      const queryInput = raw.query;
      const evidenceQuery =
        typeof candidate.evidence.query === "string" ? candidate.evidence.query.trim() : "";
      // The library title is the fixed point; a provider's localized name is
      // not what the person typed and may search worse on the next round.
      let query =
        evidenceQuery !== ""
          ? evidenceQuery
          : candidate.subjectName.trim() || candidate.name.trim();
      if (queryInput !== undefined) {
        if (typeof queryInput !== "string" || queryInput.trim().length === 0) {
          throw new HttpError(400, "query must be a non-empty string");
        }
        query = queryInput.trim();
      }
      let year = candidate.year;
      if (raw.year !== undefined) {
        if (raw.year === null) year = null;
        else if (typeof raw.year !== "number" || !Number.isInteger(raw.year)) {
          throw new HttpError(400, "year must be an integer or null");
        } else year = raw.year;
      }
      const dryRun = raw.dryRun === true;
      const research = await deps.research({
        catalogKey: candidate.catalogKey,
        mediaType: candidate.mediaType,
        subjectName: candidate.subjectName,
        query,
        year,
        limit: CONFIG.library.metadataReviewCandidates.default,
        dryRun,
      });
      if (research.provider === null) {
        const message = research.warnings[0] ?? "online metadata re-search is unavailable";
        throw new HttpError(message.includes("search failed") ? 502 : 503, message);
      }
      if (!dryRun) {
        const identity = catalogIdentityOf(candidate.catalogKey);
        appendEvent({
          type: EVENT_TYPE.libraryMetadataResearched,
          actor,
          at: deps.now(),
          mediaType: candidate.mediaType,
          subjectKind: identity.subjectKind,
          subjectId: identity.subjectId,
          payload: {
            candidateId: candidate.id,
            provider: research.provider,
            query: research.query,
            year: research.year,
            found: research.candidates.length,
            written: research.written,
            warnings: research.warnings,
          },
        });
      }
      send(response, 200, {
        candidate,
        dryRun,
        query: research.query,
        year: research.year,
        found: research.candidates.length,
        written: research.written,
        warnings: research.warnings,
      });
      return true;
    }
    const state: Exclude<MetadataCandidateState, typeof METADATA_CANDIDATE_STATE.pending> =
      action === LIBRARY_REVIEW_ROUTE_ACTION.accept
        ? METADATA_CANDIDATE_STATE.accepted
        : action === LIBRARY_REVIEW_ROUTE_ACTION.reject
          ? METADATA_CANDIDATE_STATE.rejected
          : METADATA_CANDIDATE_STATE.never;
    const reason = reasonFrom(body);
    const dryRun = raw.dryRun === true;
    const at = deps.now();
    if (dryRun) {
      const current = deps.candidate(id);
      if (current === null) throw new HttpError(404, "metadata candidate not found");
      send(response, 200, { candidate: { ...current, state }, dryRun: true });
      return true;
    }
    const candidate = deps.candidate(id);
    if (candidate === null) throw new HttpError(404, "metadata candidate not found");
    let decided: MetadataCandidateRecord | null;
    if (state === METADATA_CANDIDATE_STATE.accepted) {
      // Accepting a candidate is what makes it a fact. Local fields stay local;
      // an online/review/missing row takes the provider's title and year, and
      // fills a missing overview or poster from the candidate's search answer.
      const identity = catalogIdentityOf(candidate.catalogKey);
      const existing = deps.metadataByKey(candidate.catalogKey);
      const preserveLocal =
        existing !== null && (existing.state === "local" || existing.state === "partial");
      const candidatePoster = candidatePosterRef(candidate);
      try {
        deps.acceptCandidate({
          metadata: {
            catalogKey: candidate.catalogKey,
            mediaType: identity.mediaType,
            subjectKind: identity.subjectKind,
            subjectId: identity.subjectId,
            name: preserveLocal
              ? existing.name
              : candidate.name || candidate.originalTitle || candidate.subjectName,
            sortName: existing?.sortName ?? candidate.originalTitle ?? null,
            year: preserveLocal ? existing.year : candidate.year ?? existing?.year ?? null,
            overview: existing?.overview ?? candidate.overview ?? null,
            provider: existing?.provider ?? candidate.provider,
            providerId: existing?.providerId ?? candidate.providerId,
            poster: existing?.poster ?? candidatePoster,
            backdrop: existing?.backdrop ?? null,
            details: existing?.details ?? null,
            artwork: existing?.artwork ?? [],
            localNfoPath: existing?.localNfoPath ?? null,
            localArt: existing?.localArt ?? [],
            provenance: {
              ...(existing?.provenance ?? {}),
              ...(preserveLocal ? {} : { name: candidate.provider, year: candidate.provider }),
              ...(existing?.overview === null && candidate.overview !== null
                ? { overview: candidate.provider }
                : {}),
              ...(existing?.poster === null && candidatePoster !== null
                ? { art: candidate.provider }
                : {}),
            },
            // Accepting is the provider answering, which is what `online` means.
            // A refresh skips `online` rows, so the candidate's stored poster and
            // overview are what keep the accepted title from staying blank.
            state: preserveLocal ? existing.state : "online",
            fetchedAt: existing?.fetchedAt ?? at,
            updatedAt: at,
          },
          alias: {
            catalogKey: candidate.catalogKey,
            provider: candidate.provider,
            providerId: candidate.providerId,
            kind: candidate.kind,
          },
          decision: { id, state, actor, reason, at },
        });
      } catch (error) {
        // A provider id another title already claims is the caller's to
        // settle, not a server fault: the candidate keeps its pending state
        // and nothing was written, because the three writes are one
        // transaction.
        if (error instanceof PersistConflictError) throw new HttpError(409, error.message);
        throw error;
      }
      // The decision was written in the same transaction as the row it decides.
      decided = deps.candidate(id);
    } else {
      decided = deps.decideCandidate({ id, state, actor, reason, at });
    }
    if (decided === null) throw new HttpError(404, "metadata candidate not found");
    appendEvent({
      type: EVENT_TYPE.libraryMetadataDecided,
      actor,
      at,
      mediaType: decided.mediaType,
      // The subject's identity, as every other event logs it. The provider id is
      // the candidate's key, not the title's, and putting it here made this one
      // event unjoinable with the rest of the log.
      subjectKind: catalogIdentityOf(decided.catalogKey).subjectKind,
      subjectId: catalogIdentityOf(decided.catalogKey).subjectId,
      payload: {
        candidateId: decided.id,
        provider: decided.provider,
        providerId: decided.providerId,
        state: decided.state,
        reason: decided.reason,
      },
    });
    send(response, 200, { candidate: decided });
    return true;
  }

  return false;
}
