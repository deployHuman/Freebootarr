import { createHash } from "node:crypto";
import { getDecision } from "../decisions.js";
import { EVENT_TYPE } from "../events/types.js";
import { appendEvent, listEvents } from "../events/stream.js";
import { effectiveSettings, type Settings } from "../settings.js";
import { listTasteArtists, tasteView } from "../taste/index.js";
import type { DiscoveryTaste } from "./types.js";

export function discoveryTaste(settings: Settings): DiscoveryTaste {
  const view = tasteView(settings, listTasteArtists());
  return {
    preferredGenres: Object.fromEntries(view.genres.map(({ genre, weight }) => [genre, weight])),
    extraGenres: view.extraGenres,
    excludeGenres: view.excludeGenres,
    seedArtists: view.seedArtists.map((artist) => artist.mbid),
    blockedArtists: view.blockedArtists.map((artist) => artist.mbid),
    genreTopN: view.genreTopN,
  };
}

function tasteFingerprint(taste: DiscoveryTaste, lookbackDays: number): string {
  // Saved artists aren't consumed by the shipped sources. A name-cache write
  // or saving an artist must not make an otherwise identical run look stale.
  return createHash("sha256").update(JSON.stringify([
    Object.entries(taste.preferredGenres), [...taste.excludeGenres].sort(),
    [...taste.blockedArtists].sort(), taste.genreTopN, lookbackDays,
  ])).digest("hex");
}

export function recordMusicRecommendations(
  runId: string, actor: string, decisionIds: number[], taste: DiscoveryTaste, lookbackDays: number,
): void {
  appendEvent({
    type: EVENT_TYPE.discoverMusicRecommended, actor, mediaType: "music", runId,
    payload: { decisionIds, tasteFingerprint: tasteFingerprint(taste, lookbackDays) },
  });
}

export function latestMusicRecommendations() {
  const event = listEvents({ type: EVENT_TYPE.discoverMusicRecommended, limit: 1 })[0];
  if (event === undefined) return { runId: null, generatedAt: null, tasteChanged: null, decisions: [] };
  const { decisionIds } = event.payload;
  if (!Array.isArray(decisionIds)) throw new Error("Music recommendations have no decision ids");
  const decisions = decisionIds.map((id: unknown) => {
    if (typeof id !== "number") throw new Error("A music recommendation has an invalid decision id");
    const decision = getDecision(id);
    if (decision === null || decision.runId !== event.runId || decision.mediaType !== "music") {
      throw new Error(`Music recommendation ${id} is not in run ${event.runId}`);
    }
    return decision;
  });
  const settings = effectiveSettings();
  const fingerprint = event.payload.tasteFingerprint;
  const tasteChanged = typeof fingerprint === "string"
    ? fingerprint !== tasteFingerprint(discoveryTaste(settings), settings.lookback_days)
    : null;
  return { runId: event.runId, generatedAt: event.at, tasteChanged, decisions };
}
