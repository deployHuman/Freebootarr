import type { ServerResponse } from "node:http";
import {
  catalogKeyOf,
  isMbid,
  latestMusicRecommendations,
  libraryHasSubject,
  mediaEnabled,
  MUSIC_RELEASE_DOMAIN_ID,
  selectSubjectPolicy,
  wantedId,
} from "@freebootarr/core";
import { HttpError, send } from "../http.js";
import type { DiscoverDeps } from "./deps.js";

export function handleMusic(response: ServerResponse, deps: DiscoverDeps): void {
  if (!mediaEnabled("music")) {
    throw new HttpError(403, "Music discovery is disabled", { code: "media-disabled" });
  }
  const { decisions, ...run } = latestMusicRecommendations();
  const store = deps.store();
  const cards = decisions.flatMap((decision) => {
    const { subjectId, subjectKind, subjectName, score, components, reason } = decision;
    const catalogKey = catalogKeyOf("music", subjectKind, subjectId);
    if (
      store.get(wantedId(MUSIC_RELEASE_DOMAIN_ID, subjectId)) !== null ||
      libraryHasSubject({ mediaType: "music", subjectKind, subjectId }) ||
      selectSubjectPolicy(catalogKey)?.tracking === "never"
    ) return [];
    return [{
      subjectId,
      catalogKey,
      title: subjectName,
      score,
      explanation: reason,
      tasteMatch: (components?.relevance ?? 0) > 0,
      coverId: isMbid(subjectId) ? subjectId : null,
    }];
  });
  send(response, 200, { ...run, cards });
}
