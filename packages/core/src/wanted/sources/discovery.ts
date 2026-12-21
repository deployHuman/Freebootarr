/**
 * The music discovery composition: which sources a run reads, and how the
 * signals are folded into what they return.
 *
 * This is the wiring the deployed generator did in Python: fresh releases and
 * chart albums are candidate sources, popularity/airplay/chart placings and
 * artist tags are signals, and the taste decides what survives. The sources
 * stay pure ports; this file is the only place that knows all of them.
 *
 * The signal reads are memoised per run, so eleven Deezer genre sources do not
 * each fetch the same sitewide chart. Tag lookups share a per-run budget, the
 * same way the deployed scanner capped the expensive MusicBrainz calls.
 */

import { CONFIG } from "../../config/index.js";
import { DISCOVERY_DEFAULTS, DISCOVERY_USER_AGENT } from "../../config/discovery.js";
import { effectiveSettings, type Settings } from "../../settings.js";
import { normaliseMbid } from "../../taste/index.js";
import type { MusicReleaseCandidate } from "../domains/music.js";
import { createMusicDomain, type MusicDomainOptions } from "../domains/music.js";
import type { CandidateSource, DiscoveryContext } from "../types.js";
import { accumulateRadio, type RadioHistory } from "../../radio/evidence.js";
import { createDefaultRadioRegistry, type RadioRegistry } from "../../radio/registry.js";
import { createDeezerAlbumChartSources, fetchChartSignals } from "./charts.js";
import {
  chartScores,
  enrichMusicCandidates,
  normaliseSignalCounts,
  type MusicSignalScores,
} from "./enrich.js";
import { createFreshSource } from "./fresh.js";
import { createMusicBrainzReleaseSource } from "./releases.js";
import {
  fetchPopularity,
  musicBrainzArtistGenreSource,
  normaliseArtistName,
  type ArtistGenreSource,
  type GenreCache,
  type SignalsOptions,
} from "./signals.js";

export interface MusicDiscoveryOptions {
  /** Test seam; production reads the effective settings once per composition. */
  readonly settings?: Settings;
  readonly fetch?: typeof fetch;
  readonly userAgent?: string;
  readonly now?: () => Date;
  /** MusicBrainz pacing; tests pass 0, production uses the provider interval. */
  readonly paceMs?: number;
  /** Radio source registry; tests can inject fake sources without a network. */
  readonly radio?: RadioRegistry;
  /**
   * Artist genre tags. Defaults to MusicBrainz; another provider implements
   * `ArtistGenreSource` and is selected here without touching the run.
   */
  readonly genreSource?: ArtistGenreSource;
  readonly ownership?: MusicDomainOptions["ownership"];
}

interface BaseSignals {
  readonly popularity: ReadonlyMap<string, number>;
  readonly radio: ReadonlyMap<string, number>;
  readonly chart: ReadonlyMap<string, number>;
}

const EMPTY_BASE: BaseSignals = Object.freeze({
  popularity: new Map<string, number>(),
  radio: new Map<string, number>(),
  chart: new Map<string, number>(),
});

function buildSources(
  settings: Settings,
  options: MusicDiscoveryOptions,
  userAgent: string,
): readonly CandidateSource<MusicReleaseCandidate>[] {
  const cfg = DISCOVERY_DEFAULTS;
  const fetch = options.fetch;
  const now = options.now;
  const sources: CandidateSource<MusicReleaseCandidate>[] = [];

  if (cfg.discoverySources.listenbrainzFresh) {
    sources.push(
      createFreshSource({
        days: settings.lookback_days,
        releaseTypes: cfg.releaseTypes,
        userAgent,
        ...(fetch === undefined ? {} : { fetch }),
        ...(now === undefined ? {} : { now }),
      }),
    );
  }

  if (cfg.charts.enabled) {
    sources.push(
      ...createDeezerAlbumChartSources({
        deezerGenres: cfg.charts.deezerGenres,
        deezerEntries: cfg.charts.deezerEntries,
        deezer: cfg.charts.deezer,
        ...(fetch === undefined ? {} : { fetch }),
        userAgent,
      }),
    );
  }

  if (cfg.discoverySources.musicbrainzSearch) {
    const common = {
      lookbackDays: settings.lookback_days,
      releaseTypes: cfg.releaseTypes,
      excludeSecondaryTypes: cfg.excludeSecondaryTypes,
      maxPages: cfg.maxReleasePages,
      userAgent,
      paceMs: options.paceMs ?? CONFIG.provider.requestIntervalMs.default,
      ...(fetch === undefined ? {} : { fetch }),
      ...(now === undefined ? {} : { now }),
    } as const;
    sources.push(createMusicBrainzReleaseSource(common));
    for (const genre of cfg.genreQueries) {
      sources.push(createMusicBrainzReleaseSource({ ...common, genre }));
    }
  }

  return sources;
}

/**
 * Wrap each source so its candidates get the run's signals.
 *
 * The wrapper is deliberate rather than a hook in the engine: the engine
 * evaluates a source's rows as soon as it has them, and a signal that changes
 * after evaluation is a signal that did not apply. Each row is enriched before
 * the engine sees it, and an empty source costs no signal read at all.
 */
function withSignals(
  sources: readonly CandidateSource<MusicReleaseCandidate>[],
  load: (
    candidates: readonly MusicReleaseCandidate[],
    context: DiscoveryContext,
  ) => Promise<MusicSignalScores>,
): readonly CandidateSource<MusicReleaseCandidate>[] {
  return sources.map((source) => ({
    id: source.id,
    label: source.label,
    async fetch(context) {
      const rows = await source.fetch(context);
      if (rows.length === 0) return rows;
      const signals = await load(rows, context);
      return enrichMusicCandidates(rows, signals);
    },
  }));
}

export function createMusicDiscoverySources(
  options: MusicDiscoveryOptions = {},
): readonly CandidateSource<MusicReleaseCandidate>[] {
  const settings = options.settings ?? effectiveSettings();
  const userAgent = options.userAgent ?? DISCOVERY_USER_AGENT;
  const sources = buildSources(settings, options, userAgent);
  if (sources.length === 0) return sources;

  const cfg = DISCOVERY_DEFAULTS;
  const signals: SignalsOptions = {
    listenbrainzRange: cfg.popularity.listenbrainzRange,
    listenbrainzCount: cfg.popularity.listenbrainzCount,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.now === undefined ? {} : { now: options.now }),
    userAgent,
  };
  const radio =
    options.radio ??
    createDefaultRadioRegistry({
      ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
      userAgent,
    });
  const genreSource = options.genreSource ?? musicBrainzArtistGenreSource;

  let genreCache: GenreCache = { tags: {} };
  let radioHistory: RadioHistory = { radio: {} };
  let base: { key: string; promise: Promise<BaseSignals> } | null = null;
  let budgetKey = "";
  let tagBudget = cfg.maxTagLookups;

  async function loadBase(context: DiscoveryContext): Promise<BaseSignals> {
    if (base !== null && base.key === context.now) return base.promise;
    const key = context.now;
    const day = key.slice(0, 10);
    const promise = (async (): Promise<BaseSignals> => {
      const radioPlayResult = await radio
        .fetchPlays(settings.radio.stations, {
          hours: cfg.radio.hours,
          now: new Date(context.now),
        })
        .catch(() => ({
          // A registry-level failure must not prune the rolling history:
          // treat every selected station as an outage with no new plays.
          byStation: new Map(
            settings.radio.stations.map((ref) => [ref, new Map<string, number>()]),
          ),
          failures: [],
        }));
      const [popularityRaw, chartRaw] = await Promise.all([
        fetchPopularity(signals).catch(() => new Map<string, number>()),
        fetchChartSignals({
          deezer: cfg.charts.deezer,
          deezerEntries: cfg.charts.deezerEntries,
          appleCountries: cfg.charts.appleCountries,
          appleEntries: cfg.charts.appleEntries,
          ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
          userAgent,
        }).catch(() => new Map<string, number>()),
      ]);

      const rolled = accumulateRadio(
        radioHistory,
        day,
        cfg.radio.historyDays,
        radioPlayResult.byStation,
      );
      radioHistory = rolled.history;

      // The rolling tally already spans the window; on a day when every
      // station failed, the existing history is still the best radio signal.
      // `radio.min_plays` is the prior pipeline's evidence floor: an artist
      // heard fewer times than that contributes nothing to the signal.
      const radioCounts = new Map<string, number>();
      for (const [artist, total] of rolled.combined) {
        if (total >= settings.radio.min_plays) radioCounts.set(artist, total);
      }

      return {
        popularity: normaliseSignalCounts(popularityRaw),
        radio: normaliseSignalCounts(radioCounts),
        chart: chartScores(chartRaw),
      };
    })();
    base = { key, promise };
    return promise;
  }

  async function loadSignals(
    candidates: readonly MusicReleaseCandidate[],
    context: DiscoveryContext,
  ): Promise<MusicSignalScores> {
    const baseSignals = await loadBase(context).catch(() => EMPTY_BASE);

    if (budgetKey !== context.now) {
      budgetKey = context.now;
      tagBudget = cfg.maxTagLookups;
    }

    // One row per artist: a week's fresh releases are mostly one album each,
    // but a chart can repeat an artist, and a tag lookup is per artist.
    const byArtist = new Map<string, MusicReleaseCandidate>();
    for (const candidate of candidates) {
      const id = normaliseMbid(candidate.artistId);
      if (id.length > 0 && !byArtist.has(id)) byArtist.set(id, candidate);
    }

    const buzz = (candidate: MusicReleaseCandidate): number =>
      (baseSignals.radio.get(normaliseArtistName(candidate.artist ?? "")) ?? 0) * 2 +
      (baseSignals.popularity.get(normaliseMbid(candidate.artistId)) ?? 0);

    const ordered = [...byArtist.entries()]
      .sort((left, right) => {
        const byScore = buzz(right[1]) - buzz(left[1]);
        if (byScore !== 0) return byScore;
        return (right[1].released ?? "").localeCompare(left[1].released ?? "");
      })
      .map(([id]) => id);

    const isFresh = (id: string): boolean => {
      const entry = genreCache.tags[id];
      if (entry === undefined) return false;
      const stamp = Date.parse(entry.ts);
      return Number.isFinite(stamp) && Date.now() - stamp < cfg.tagCacheDays * 86_400_000;
    };
    const cacheHits = ordered.filter(isFresh);
    const uncached = ordered.filter((id) => !isFresh(id)).slice(0, Math.max(0, tagBudget));
    tagBudget -= uncached.length;
    const wanted = [...cacheHits, ...uncached];

    let genres: ReadonlyMap<string, readonly string[]> = new Map();
    if (wanted.length > 0) {
      try {
        const result = await genreSource.fetch(
          wanted.map((id) => ({ artistId: id, artist: byArtist.get(id)?.artist ?? "" })),
          genreCache,
          {
            userAgent,
            ttlDays: cfg.tagCacheDays,
            breaker: cfg.tagLookupBreaker,
            paceMs: options.paceMs ?? CONFIG.provider.requestIntervalMs.default,
            ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
            ...(options.now === undefined ? {} : { now: options.now }),
          },
        );
        genreCache = result.cache;
        genres = result.genres;
      } catch {
        // A degraded tag source costs tags, not the run; the chart and source
        // evidence still score the candidates.
      }
    }

    return { ...baseSignals, genres };
  }

  return withSignals(sources, loadSignals);
}

export function createMusicDiscoveryDomain(
  options: MusicDiscoveryOptions = {},
): ReturnType<typeof createMusicDomain> {
  return createMusicDomain({
    sources: createMusicDiscoverySources(options),
    ...(options.ownership === undefined ? {} : { ownership: options.ownership }),
  });
}
