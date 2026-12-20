/**
 * The series-tracking job: refresh tracked TV series and turn their policies
 * into wanted items.
 *
 * The policy is the durable rule and this job is the only producer for it:
 * `future` adds aired seasons after the latest covered season as season packs;
 * `all` also adds missing whole seasons as season packs and diffs owned seasons
 * against the provider's aired episode list to add missing episodes one by one.
 * A whole missing season is never split into episodes. The wanted store
 * deduplicates by subject id, so a repeat tick or a still-running acquire pass
 * cannot create the same item twice.
 */

import {
  acquisitionEnabled,
  airedTvSeasons,
  catalogIdentityOf,
  effectiveSettings,
  messageOf,
  parseTvSubjectId,
  planTvTracking,
  policyPursuesFuture,
  selectCatalogGroups,
  selectLibraryFilePaths,
  selectSubjectMetadataByKey,
  selectSubjectPolicies,
  TMDB_PROVIDER_ID,
  TV_EPISODE_DOMAIN_ID,
  tvNameFacts,
  wantedId,
  type JobHandler,
  type MediaType,
  type ScreenSeason,
  type Settings,
  type SubjectMetadataRecord,
  type SubjectPolicyRecord,
  type TvTrackingMode,
  type TvTrackingPlan,
  type WantedItem,
  type WantedItemInput,
  type WantedStore,
} from "@freebootarr/core";
import {
  createLibraryMetadataComposition,
  type LibraryMetadataComposition,
} from "../library-metadata.js";
import { defaultWantedStore } from "../wanted.js";
import {
  SERIES_TRACKING_ITEM_ACTION,
  SERIES_TRACKING_POLICY_ACTION,
  type SeriesTrackingItemAction,
  type SeriesTrackingPolicyAction,
} from "./series-tracking-vocabulary.js";

export interface SeriesTrackingHandlerOptions {
  readonly composition?: Pick<LibraryMetadataComposition, "refreshSeries"> &
    Partial<Pick<LibraryMetadataComposition, "episodesForSeries">>;
  readonly policies?: () => readonly SubjectPolicyRecord[];
  readonly metadata?: (catalogKey: string) => SubjectMetadataRecord | null;
  readonly coverage?: (catalogKey: string) => SeriesTrackingCoverage;
  readonly store?: Pick<WantedStore, "list" | "addMany">;
  readonly acquisitionEnabled?: (mediaType: MediaType, settings: Settings) => boolean;
  readonly settings?: Settings;
  readonly now?: () => string;
}

export interface SeriesTrackingCoverage {
  readonly ownedSeasons: readonly number[];
  readonly ownedEpisodes: Readonly<Record<number, readonly number[]>>;
  readonly seasonPackSeasons: readonly number[];
}

export interface SeriesTrackingSeasonSummary {
  readonly season: number;
  readonly reason: "forward" | "missing-season";
  readonly subjectId: string;
  readonly subjectName: string;
  readonly action: SeriesTrackingItemAction;
  readonly message: string | null;
}

export interface SeriesTrackingEpisodeSummary {
  readonly season: number;
  readonly episode: number;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly action: SeriesTrackingItemAction;
  readonly message: string | null;
}

export interface SeriesTrackingPolicySummary {
  readonly catalogKey: string;
  readonly seriesName: string;
  readonly tracking: TvTrackingMode;
  readonly latestCoveredSeason: number | null;
  readonly latestAiredSeason: number | null;
  readonly action: SeriesTrackingPolicyAction;
  readonly reason: string | null;
  readonly seasons: readonly SeriesTrackingSeasonSummary[];
  readonly episodes: readonly SeriesTrackingEpisodeSummary[];
}

export interface SeriesTrackingSummary {
  readonly scanned: number;
  readonly refreshed: number;
  readonly refreshError: string | null;
  readonly created: number;
  readonly existing: number;
  readonly refused: number;
  readonly skipped: number;
  readonly errors: number;
  readonly note: string | null;
  readonly policies: readonly SeriesTrackingPolicySummary[];
}

const PATH_PAGE = 500;

function episodeNumbersOf(numbers: readonly number[]): number[] {
  return [...new Set(numbers.filter((number) => Number.isSafeInteger(number) && number > 0))].sort(
    (left, right) => left - right,
  );
}

/**
 * What the library already holds for one series: owned seasons, listed
 * episodes and whole-season packs.
 *
 * Episode numbers come from the library rows' subject ids and from the placed
 * file names. An older adoption can record a multi-episode file (`S33E06E07`)
 * as one episode in the subject id; the file name still says both.
 */
export function seriesCoverage(catalogKey: string): SeriesTrackingCoverage {
  const ownedSeasons = new Set<number>();
  const ownedEpisodes = new Map<number, Set<number>>();
  const seasonPacks = new Set<number>();
  const addEpisode = (season: number, episode: number): void => {
    if (!Number.isSafeInteger(season) || season <= 0) return;
    if (!Number.isSafeInteger(episode) || episode <= 0) return;
    let set = ownedEpisodes.get(season);
    if (set === undefined) {
      set = new Set<number>();
      ownedEpisodes.set(season, set);
    }
    set.add(episode);
  };
  for (const group of selectCatalogGroups("tv", catalogKey)) {
    const parsed = parseTvSubjectId(group.subjectId);
    if (parsed === null || parsed.seasonNumber === null || parsed.seasonNumber <= 0) continue;
    ownedSeasons.add(parsed.seasonNumber);
    if (parsed.seasonPack) seasonPacks.add(parsed.seasonNumber);
    for (const episode of parsed.episodes) addEpisode(parsed.seasonNumber, episode);
  }
  let seriesId: string;
  try {
    seriesId = catalogIdentityOf(catalogKey).subjectId;
  } catch {
    seriesId = catalogKey;
  }
  for (let offset = 0; ; offset += PATH_PAGE) {
    const paths = selectLibraryFilePaths({
      mediaType: "tv",
      subjectKind: "episode",
      subjectId: seriesId,
      limit: PATH_PAGE,
      offset,
    });
    for (const filePath of paths) {
      const facts = tvNameFacts(filePath, "");
      if (facts.season === null || facts.season <= 0) continue;
      ownedSeasons.add(facts.season);
      if (facts.seasonPack) seasonPacks.add(facts.season);
      for (const episode of facts.episodes) addEpisode(facts.season, episode);
    }
    if (paths.length < PATH_PAGE) break;
  }
  return {
    ownedSeasons: [...ownedSeasons].sort((left, right) => left - right),
    ownedEpisodes: Object.fromEntries(
      [...ownedEpisodes.entries()].map(([season, episodes]) => [
        season,
        episodeNumbersOf([...episodes]),
      ]),
    ),
    seasonPackSeasons: [...seasonPacks].sort((left, right) => left - right),
  };
}

interface SeriesWantedPresence {
  /** Seasons with any wanted item (a season pack or an episode). */
  readonly seasons: readonly number[];
  /** Seasons with a wanted season-pack item. */
  readonly seasonPacks: readonly number[];
  /** Episode numbers with a wanted item, per season. */
  readonly episodes: Readonly<Record<number, readonly number[]>>;
}

function wantedPresenceBySeries(
  items: readonly WantedItem[],
): ReadonlyMap<string, SeriesWantedPresence> {
  const seasons = new Map<string, Set<number>>();
  const seasonPacks = new Map<string, Set<number>>();
  const episodes = new Map<string, Map<number, Set<number>>>();
  for (const item of items) {
    if (item.mediaType !== "tv") continue;
    const parsed = parseTvSubjectId(item.subjectId);
    if (parsed === null || parsed.seasonNumber === null || parsed.seasonNumber <= 0) continue;
    let seasonSet = seasons.get(parsed.seriesKey);
    if (seasonSet === undefined) {
      seasonSet = new Set<number>();
      seasons.set(parsed.seriesKey, seasonSet);
    }
    seasonSet.add(parsed.seasonNumber);
    if (parsed.seasonPack) {
      let packSet = seasonPacks.get(parsed.seriesKey);
      if (packSet === undefined) {
        packSet = new Set<number>();
        seasonPacks.set(parsed.seriesKey, packSet);
      }
      packSet.add(parsed.seasonNumber);
    }
    if (parsed.episodes.length > 0) {
      let bySeason = episodes.get(parsed.seriesKey);
      if (bySeason === undefined) {
        bySeason = new Map<number, Set<number>>();
        episodes.set(parsed.seriesKey, bySeason);
      }
      let seasonEpisodes = bySeason.get(parsed.seasonNumber);
      if (seasonEpisodes === undefined) {
        seasonEpisodes = new Set<number>();
        bySeason.set(parsed.seasonNumber, seasonEpisodes);
      }
      for (const episode of parsed.episodes) {
        if (Number.isSafeInteger(episode) && episode > 0) seasonEpisodes.add(episode);
      }
    }
  }
  return new Map(
    [...seasons.entries()].map(([key, seasonSet]) => {
      const bySeason = episodes.get(key);
      return [
        key,
        {
          seasons: [...seasonSet].sort((left, right) => left - right),
          seasonPacks: [...(seasonPacks.get(key) ?? [])].sort((left, right) => left - right),
          episodes:
            bySeason === undefined
              ? {}
              : Object.fromEntries(
                  [...bySeason.entries()].map(([season, numbers]) => [
                    season,
                    episodeNumbersOf([...numbers]),
                  ]),
                ),
        },
      ];
    }),
  );
}

function tmdbProviderId(metadata: SubjectMetadataRecord | null, subjectId: string): string | null {
  if (
    metadata?.provider === TMDB_PROVIDER_ID &&
    metadata.providerId !== null &&
    metadata.providerId.trim() !== ""
  ) {
    return metadata.providerId.trim();
  }
  const match = /^tmdb:(.+)$/i.exec(subjectId.trim());
  const id = match?.[1]?.trim();
  return id !== undefined && id.length > 0 ? id : null;
}

function emptyPolicySummary(
  policy: SubjectPolicyRecord,
  seriesName: string,
  action: SeriesTrackingPolicySummary["action"],
  reason: string | null,
): SeriesTrackingPolicySummary {
  return {
    catalogKey: policy.catalogKey,
    seriesName,
    tracking: policy.tracking === "all" ? "all" : "future",
    latestCoveredSeason: null,
    latestAiredSeason: null,
    action,
    reason,
    seasons: [],
    episodes: [],
  };
}

export function createSeriesTrackingHandler(
  options: SeriesTrackingHandlerOptions = {},
): JobHandler {
  const composition = options.composition ?? createLibraryMetadataComposition();
  const readPolicies = options.policies ?? (() => selectSubjectPolicies());
  const readMetadata = options.metadata ?? selectSubjectMetadataByKey;
  const readCoverage = options.coverage ?? seriesCoverage;
  const store = options.store ?? defaultWantedStore();
  const enabled = options.acquisitionEnabled ?? acquisitionEnabled;

  return async (context): Promise<SeriesTrackingSummary> => {
    const settings = options.settings ?? effectiveSettings();
    const now = options.now?.() ?? new Date(context.now).toISOString();
    const tracked = readPolicies().filter(
      (policy) => policy.mediaType === "tv" && policyPursuesFuture(policy),
    );
    const summary = {
      scanned: tracked.length,
      refreshed: 0,
      refreshError: null as string | null,
      created: 0,
      existing: 0,
      refused: 0,
      skipped: 0,
      errors: 0,
      note: null as string | null,
      policies: [] as SeriesTrackingPolicySummary[],
    };
    if (tracked.length === 0) return summary;

    if (!enabled("tv", settings)) {
      const policies = tracked.map((policy) => {
        const metadata = readMetadata(policy.catalogKey);
        return emptyPolicySummary(
          policy,
          metadata?.name.trim() || policy.subjectId,
          SERIES_TRACKING_POLICY_ACTION.skipped,
          "acquisition-disabled",
        );
      });
      return {
        ...summary,
        skipped: policies.length,
        note: "tv acquisition is off",
        policies,
      };
    }

    try {
      const refreshed = await composition.refreshSeries(
        tracked.map((policy) => policy.catalogKey),
        { signal: context.signal },
      );
      summary.refreshed = refreshed.scanned;
    } catch (error) {
      summary.refreshError = messageOf(error);
      context.log.warn("series-tracking metadata refresh failed", {
        reason: summary.refreshError,
      });
    }

    if (context.signal.aborted) {
      throw new Error("series tracking aborted before planning");
    }

    const wantedBySeries = wantedPresenceBySeries(store.list());
    const pending: {
      readonly policy: SubjectPolicyRecord;
      readonly plan: TvTrackingPlan;
    }[] = [];
    const inputs: WantedItemInput[] = [];
    const policies: SeriesTrackingPolicySummary[] = [];

    for (const policy of tracked) {
      const metadata = readMetadata(policy.catalogKey);
      const seriesName = metadata?.name.trim() || policy.subjectId;
      const seasons = metadata?.details?.seasons ?? [];
      if (seasons.length === 0) {
        summary.skipped += 1;
        policies.push(
          emptyPolicySummary(
            policy,
            seriesName,
            SERIES_TRACKING_POLICY_ACTION.skipped,
            "no-provider-seasons",
          ),
        );
        continue;
      }
      const tracking: TvTrackingMode = policy.tracking === "all" ? "all" : "future";
      const coverage = readCoverage(policy.catalogKey);
      const wanted = wantedBySeries.get(policy.subjectId);
      try {
        let seasonsForPlan: readonly ScreenSeason[] = seasons;
        if (tracking === "all" && composition.episodesForSeries !== undefined) {
          const providerId = tmdbProviderId(metadata, policy.subjectId);
          if (providerId !== null) {
            const wantedSeasonPacks = new Set(wanted?.seasonPacks ?? []);
            const packSeasons = new Set(coverage.seasonPackSeasons);
            const candidateSeasons = airedTvSeasons(seasons, now).filter(
              (seasonNumber) =>
                coverage.ownedSeasons.includes(seasonNumber) &&
                !packSeasons.has(seasonNumber) &&
                !wantedSeasonPacks.has(seasonNumber) &&
                (coverage.ownedEpisodes[seasonNumber]?.length ?? 0) > 0,
            );
            if (candidateSeasons.length > 0) {
              const listing = await composition.episodesForSeries({
                providerId,
                seasonNumbers: candidateSeasons,
                ...(context.signal === undefined ? {} : { signal: context.signal }),
              });
              if (listing.failedSeasons.length > 0) {
                context.log.warn("series-tracking episode listing failed", {
                  catalogKey: policy.catalogKey,
                  seasons: listing.failedSeasons,
                });
              }
              seasonsForPlan = seasons.map((season) => {
                const episodes = listing.episodesBySeason.get(season.seasonNumber);
                return episodes === undefined ? season : { ...season, episodes };
              });
            }
          }
        }
        const plan = planTvTracking({
          series: {
            catalogKey: policy.catalogKey,
            seriesId: policy.subjectId,
            seriesName,
            tracking,
          },
          seasons: seasonsForPlan,
          ownedSeasons: coverage.ownedSeasons,
          ownedEpisodes: coverage.ownedEpisodes,
          seasonPackSeasons: coverage.seasonPackSeasons,
          wantedSeasons: wanted?.seasons ?? [],
          wantedSeasonPacks: wanted?.seasonPacks ?? [],
          wantedEpisodes: wanted?.episodes ?? {},
          now,
        });
        pending.push({ policy, plan });
        inputs.push(...plan.items);
      } catch (error) {
        summary.errors += 1;
        policies.push(
          emptyPolicySummary(
            policy,
            seriesName,
            SERIES_TRACKING_POLICY_ACTION.error,
            messageOf(error),
          ),
        );
      }
    }

    const result = store.addMany(inputs, "job:series-tracking");
    const createdIds = new Set(result.createdIds);
    const refused = new Map(result.refused.map((entry) => [entry.id, entry.message]));

    for (const { policy, plan } of pending) {
      const actionOf = (subjectId: string): SeriesTrackingItemAction => {
        const id = wantedId(TV_EPISODE_DOMAIN_ID, subjectId);
        return createdIds.has(id)
          ? SERIES_TRACKING_ITEM_ACTION.created
          : refused.has(id)
            ? SERIES_TRACKING_ITEM_ACTION.refused
            : SERIES_TRACKING_ITEM_ACTION.exists;
      };
      const messageOfSubject = (subjectId: string): string | null =>
        refused.get(wantedId(TV_EPISODE_DOMAIN_ID, subjectId)) ?? null;
      const seasonSummaries: SeriesTrackingSeasonSummary[] = plan.seasons.map((season) => ({
        season: season.season,
        reason: season.reason,
        subjectId: season.subjectId,
        subjectName: season.subjectName,
        action: actionOf(season.subjectId),
        message: messageOfSubject(season.subjectId),
      }));
      const episodeSummaries: SeriesTrackingEpisodeSummary[] = plan.episodes.map((episode) => ({
        season: episode.season,
        episode: episode.episode,
        subjectId: episode.subjectId,
        subjectName: episode.subjectName,
        action: actionOf(episode.subjectId),
        message: messageOfSubject(episode.subjectId),
      }));
      const all = [...seasonSummaries, ...episodeSummaries];
      const created = all.filter(
        (entry) => entry.action === SERIES_TRACKING_ITEM_ACTION.created,
      ).length;
      const refusedCount = all.filter(
        (entry) => entry.action === SERIES_TRACKING_ITEM_ACTION.refused,
      ).length;
      const existing = all.filter(
        (entry) => entry.action === SERIES_TRACKING_ITEM_ACTION.exists,
      ).length;
      summary.created += created;
      summary.refused += refusedCount;
      summary.existing += existing;
      const metadata = readMetadata(policy.catalogKey);
      const action: SeriesTrackingPolicySummary["action"] =
        all.length === 0
          ? SERIES_TRACKING_POLICY_ACTION["up-to-date"]
          : created > 0
            ? SERIES_TRACKING_POLICY_ACTION.synced
            : refusedCount > 0
              ? SERIES_TRACKING_POLICY_ACTION.skipped
              : SERIES_TRACKING_POLICY_ACTION["up-to-date"];
      policies.push({
        catalogKey: policy.catalogKey,
        seriesName: metadata?.name.trim() || policy.subjectId,
        tracking: plan.tracking,
        latestCoveredSeason: plan.latestCoveredSeason,
        latestAiredSeason: plan.latestAiredSeason,
        action,
        reason: action === SERIES_TRACKING_POLICY_ACTION.skipped ? "wanted-cap" : null,
        seasons: seasonSummaries,
        episodes: episodeSummaries,
      });
    }

    summary.policies = policies;
    return summary;
  };
}
