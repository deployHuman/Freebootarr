import {
  ACTION,
  getDecision,
  searchTiers,
  type Logger,
  type SearchRequest,
  type Settings,
  type WantedAcquireGrabInput,
  type WantedAcquireGrabResult,
  type WantedAcquireSearchResult,
} from "@freebootarr/core";
import { searchIndexers } from "../search-deps.js";
import type { AcquisitionDeps } from "./deps.js";
import { grabCandidate } from "./grab-request.js";

export interface WantedAcquireTransports {
  readonly indexerCount: number;
  readonly search: (request: SearchRequest) => Promise<WantedAcquireSearchResult>;
  readonly grab: (input: WantedAcquireGrabInput) => Promise<WantedAcquireGrabResult>;
}

/**
 * The server's search and grab transports for the wanted-acquire pass, shared
 * by the scheduled job and the single-item route so both search the same
 * tier plan and send through the same guarded grab helper.
 */
export function wantedAcquireTransports(
  deps: AcquisitionDeps,
  options: { readonly settings: Settings; readonly logger?: Logger },
): WantedAcquireTransports {
  const source =
    deps.indexers !== undefined
      ? { indexers: deps.indexers, unavailable: [] }
      : deps.siteSearch !== undefined
        ? deps.siteSearch.source()
        : searchIndexers(deps.service, options.logger);
  const indexerById = new Map(source.indexers.map((indexer) => [indexer.id, indexer] as const));
  return {
    indexerCount: source.indexers.length,
    search: async (request: SearchRequest): Promise<WantedAcquireSearchResult> => {
      const result = await searchTiers(source.indexers, request, {
        settings: options.settings,
        ...(options.logger === undefined ? {} : { logger: options.logger }),
      });
      return {
        candidates: result.candidates,
        outcomes: result.outcomes.map((outcome) => ({
          indexerId: outcome.indexerId,
          status: outcome.status,
          error: outcome.error,
        })),
        deadlineExceeded: result.deadlineExceeded,
      };
    },
    grab: async (input: WantedAcquireGrabInput): Promise<WantedAcquireGrabResult> => {
      const indexer = indexerById.get(input.candidate.origin.indexerId);
      if (indexer === undefined) {
        throw new Error(
          `indexer ${input.candidate.origin.indexerId} is no longer enabled for this run`,
        );
      }
      const grabRecord = await grabCandidate(deps, {
        indexer,
        release: input.candidate.origin.release,
        decisionId: input.decision.id,
      });
      return {
        grabId: grabRecord.id,
        state: grabRecord.state,
        clientId: grabRecord.clientId.length === 0 ? null : grabRecord.clientId,
      };
    },
  };
}

/** Subject ids of wanted items that already have an active grab in flight. */
export async function subjectIdsWithActiveGrabs(deps: AcquisitionDeps): Promise<Set<string>> {
  const active =
    deps.store.listActive === undefined
      ? await deps.store.listGrabs()
      : await deps.store.listActive();
  const subjects = new Set<string>();
  for (const grab of active) {
    if (grab.decisionId === null) continue;
    const decision = getDecision(grab.decisionId);
    if (decision !== null && decision.action === ACTION.grab) subjects.add(decision.subjectId);
  }
  return subjects;
}
