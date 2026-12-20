import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import {
  checkDiscoverAvailability,
  DISCOVER_AVAILABILITY_OUTCOME,
  effectiveSettings,
  wantedReleaseIsFuture,
} from "@freebootarr/core";
import { annotateWantedCandidates, wantedAcquireTransports } from "../acquisition.js";
import { HttpError, send } from "../http.js";
import { acquisitionFor, nowOf, requireMediaEnabled, requireProvider, type DiscoverDeps } from "./deps.js";
import { mediaParam, qualityFrom, tmdbIdFrom, tvWantModeFrom } from "./params.js";
import { availabilityPlan } from "./plan.js";
import { resolveCardDetails } from "./service.js";

export async function handleAvailability(
  response: ServerResponse,
  deps: DiscoverDeps,
  body: Record<string, unknown>,
): Promise<void> {
  const media = mediaParam(typeof body.media === "string" ? body.media : undefined);
  requireMediaEnabled(media);
  const tmdb = requireProvider(deps);
  const tmdbId = tmdbIdFrom(body.tmdbId);
  const mode = media === "tv" ? tvWantModeFrom(body.mode) : null;
  if (media === "movie" && body.mode !== undefined && body.mode !== null) {
    throw new HttpError(400, "mode only applies to tv");
  }
  if (body.searchAnyway !== undefined && typeof body.searchAnyway !== "boolean") {
    throw new HttpError(400, "searchAnyway must be a boolean", { field: "searchAnyway" });
  }
  const quality = qualityFrom(body);
  const searchAnyway = body.searchAnyway === true;
  const details = await resolveCardDetails(tmdb, media, tmdbId);
  const settings = effectiveSettings();
  const at = nowOf(deps);
  const plan = availabilityPlan(
    media,
    details.card,
    details.seasons,
    mode ?? settings.discover.tv_want,
    quality,
    at,
  );
  const base = {
    media,
    tmdbId,
    catalogKey: details.card.catalogKey,
    title: details.card.title,
    releaseDate: plan.releaseDate,
    generatedAt: at,
  };
  const released = !wantedReleaseIsFuture(plan.releaseDate, at);
  const noAiredSeasons = media === "tv" && plan.subjects.length === 0;
  if (!released && (media === "movie" || noAiredSeasons) && !searchAnyway) {
    send(response, 200, {
      ...base,
      released: false,
      outcome: DISCOVER_AVAILABILITY_OUTCOME["not-released"],
      items: [],
      note: null,
    });
    return;
  }
  if (noAiredSeasons) {
    send(response, 200, {
      ...base,
      released,
      outcome: DISCOVER_AVAILABILITY_OUTCOME.none,
      items: [],
      note: "No aired seasons to search yet.",
    });
    return;
  }
  const acquisition = acquisitionFor(deps);
  const transports = wantedAcquireTransports(acquisition, { settings });
  if (transports.indexerCount === 0) {
    send(response, 200, {
      ...base,
      released,
      outcome: DISCOVER_AVAILABILITY_OUTCOME.none,
      items: [],
      note: "No configured sites can be searched.",
    });
    return;
  }
  const result = await checkDiscoverAvailability({
    items: plan.subjects,
    settings,
    now: at,
    runId: randomUUID(),
    search: (request) => transports.search(request),
  });
  const items = await Promise.all(
    result.items.map(async (item) => ({
      ...item,
      candidates: await annotateWantedCandidates(acquisition, item.candidates),
    })),
  );
  send(response, 200, { ...base, released, outcome: result.outcome, items, note: null });
}
