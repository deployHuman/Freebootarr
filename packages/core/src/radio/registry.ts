/**
 * The radio source registry: the one place that routes a source-qualified
 * station ref to its catalogue or evidence provider and memoises catalogue
 * reads for the provider metadata TTL.
 *
 * Catalogue failures and evidence failures are returned per source instead of
 * emptying the whole result: one unreachable broadcaster must not hide the
 * stations or plays another source can still answer.
 */

import { CONFIG } from "../config/index.js";
import { messageOf } from "../errors.js";
import { DEFAULT_PAYLOAD_CACHE_MAX_ENTRIES, PayloadCache } from "../metadata/cache.js";
import { countRadioPlays } from "./evidence.js";
import { RADIO_SOURCE_ID_PATTERN, parseRadioStationRef } from "./refs.js";
import { createRadioBrowserSource } from "./sources/radio-browser.js";
import { createSverigesRadioSource } from "./sources/sveriges-radio.js";
import type {
  RadioCataloguePort,
  RadioEvidenceResult,
  RadioPlayWindow,
  RadioResolveResult,
  RadioSource,
  RadioSourceFailure,
  RadioSourceSummary,
  RadioStation,
  RadioStationQuery,
} from "./types.js";
import type { RadioHttpOptions } from "./http.js";

export interface RadioRegistryOptions {
  readonly sources: readonly RadioSource[];
  /** 0 disables the catalogue cache (tests and one-shot callers). */
  readonly cacheTtlMs?: number;
  /** Entry bound for the catalogue memo; defaults to the shared payload ceiling. */
  readonly cacheMaxEntries?: number;
  /** Byte budget for the catalogue memo; defaults to one JSON body's cap. */
  readonly cacheMaxBytes?: number;
  readonly clock?: () => number;
}

export interface DefaultRadioRegistryOptions extends RadioHttpOptions {
  readonly srBaseUrl?: string;
  readonly radioBrowserMirrors?: readonly string[];
  readonly radioBrowserResolveMirrors?: () => Promise<readonly string[]>;
  readonly cacheTtlMs?: number;
  readonly cacheMaxEntries?: number;
  readonly cacheMaxBytes?: number;
  readonly clock?: () => number;
}

export class RadioRegistry {
  private readonly sources: readonly RadioSource[];
  private readonly byId: ReadonlyMap<string, RadioSource>;
  private readonly cacheTtlMs: number;
  private readonly clock: () => number;
  private readonly cache: PayloadCache;

  constructor(options: RadioRegistryOptions) {
    const seen = new Set<string>();
    for (const source of options.sources) {
      if (!RADIO_SOURCE_ID_PATTERN.test(source.id)) {
        throw new TypeError(`radio source id must match ${RADIO_SOURCE_ID_PATTERN} (got "${source.id}")`);
      }
      if (seen.has(source.id)) {
        throw new Error(`radio source ${source.id} is registered twice`);
      }
      seen.add(source.id);
    }
    this.sources = [...options.sources];
    this.byId = new Map(this.sources.map((source) => [source.id, source]));
    this.cacheTtlMs = options.cacheTtlMs ?? CONFIG.provider.cacheTtlMs.default;
    this.clock = options.clock ?? (() => Date.now());
    // A memo keyed by a caller's search text is unbounded unless both ceilings
    // are real: the shared payload cache carries the entry and byte bounds.
    this.cache = new PayloadCache({
      ttlMs: this.cacheTtlMs,
      maxEntries: options.cacheMaxEntries ?? DEFAULT_PAYLOAD_CACHE_MAX_ENTRIES,
      maxBytes: options.cacheMaxBytes ?? CONFIG.http.maxJsonBytes.default,
      now: this.clock,
    });
  }

  listSources(): readonly RadioSourceSummary[] {
    return this.sources.map((source) => ({
      id: source.id,
      label: source.label,
      countries: [...source.countries],
      catalogue: source.catalogue !== undefined,
      evidence: source.evidence !== undefined,
    }));
  }

  async listStations(
    sourceId: string,
    query: RadioStationQuery,
  ): Promise<readonly RadioStation[]> {
    const source = this.sourceFor(sourceId);
    const catalogue = source.catalogue;
    if (catalogue === undefined) {
      throw new RangeError(`radio source ${sourceId} has no station catalogue`);
    }
    const normalized = normalizeQuery(query);
    const key = `list:${sourceId}:${JSON.stringify([
      normalized.country ?? "",
      normalized.language ?? "",
      normalized.search ?? "",
      normalized.limit,
    ])}`;
    return this.cached(key, () => catalogue.listStations(normalized));
  }

  async resolveStations(refs: readonly string[]): Promise<RadioResolveResult> {
    const stations = new Map<string, RadioStation>();
    const failures: RadioSourceFailure[] = [];
    const groups = new Map<
      string,
      { catalogue: RadioCataloguePort; ids: string[]; refs: string[] }
    >();

    for (const raw of refs) {
      const parsed = parseRadioStationRef(raw);
      if (parsed === null) {
        failures.push({ ref: raw, source: "", message: "not a source-qualified station reference" });
        continue;
      }
      const source = this.byId.get(parsed.source);
      if (source === undefined) {
        failures.push({ ref: raw, source: parsed.source, message: "unknown radio source" });
        continue;
      }
      const catalogue = source.catalogue;
      if (catalogue === undefined) {
        failures.push({ ref: raw, source: parsed.source, message: "source has no station catalogue" });
        continue;
      }
      const group = groups.get(parsed.source) ?? { catalogue, ids: [], refs: [] };
      if (!group.refs.includes(raw)) {
        group.refs.push(raw);
        group.ids.push(parsed.id);
      }
      groups.set(parsed.source, group);
    }

    for (const [sourceId, group] of groups) {
      const key = `resolve:${sourceId}:${JSON.stringify([...group.ids].sort())}`;
      try {
        // Cache an array of entries rather than a Map: the byte estimator walks
        // arrays and plain objects, so a Map would be counted as an empty object.
        const resolved = await this.cached(key, async () =>
          [...(await group.catalogue.resolveStations(group.ids)).entries()],
        );
        for (const [ref, station] of resolved) stations.set(ref, station);
      } catch (error) {
        const message = errorMessage(error);
        for (const ref of group.refs) failures.push({ ref, source: sourceId, message });
      }
    }

    return { stations, failures };
  }

  async fetchPlays(
    refs: readonly string[],
    window: RadioPlayWindow,
  ): Promise<RadioEvidenceResult> {
    const byStation = new Map<string, ReadonlyMap<string, number>>();
    const failures: RadioSourceFailure[] = [];
    const seen = new Set<string>();

    for (const raw of refs) {
      if (seen.has(raw)) continue;
      seen.add(raw);
      const parsed = parseRadioStationRef(raw);
      if (parsed === null) {
        failures.push({ ref: raw, source: "", message: "not a source-qualified station reference" });
        continue;
      }
      const source = this.byId.get(parsed.source);
      if (source === undefined) {
        failures.push({ ref: raw, source: parsed.source, message: "unknown radio source" });
        continue;
      }
      if (source.evidence === undefined) {
        failures.push({
          ref: raw,
          source: parsed.source,
          message: "source provides a station directory but no play-history evidence",
        });
        continue;
      }
      try {
        const plays = await source.evidence.fetchPlays(parsed, window);
        byStation.set(raw, countRadioPlays(plays));
      } catch (error) {
        byStation.set(raw, new Map());
        failures.push({ ref: raw, source: parsed.source, message: errorMessage(error) });
      }
    }

    return { byStation, failures };
  }

  private sourceFor(sourceId: string): RadioSource {
    const source = this.byId.get(sourceId);
    if (source === undefined) throw new RangeError(`unknown radio source: ${sourceId}`);
    return source;
  }

  private async cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    if (this.cacheTtlMs <= 0) return load();
    const hit = this.cache.read(key);
    if (hit !== null) return hit.payload as T;
    const value = await load();
    this.cache.write(key, value, this.clock());
    return value;
  }
}

export function createDefaultRadioRegistry(
  options: DefaultRadioRegistryOptions = {},
): RadioRegistry {
  const httpOptions: RadioHttpOptions = {
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.userAgent === undefined ? {} : { userAgent: options.userAgent }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  };
  const sources: RadioSource[] = [
    createSverigesRadioSource({
      ...httpOptions,
      ...(options.srBaseUrl === undefined ? {} : { baseUrl: options.srBaseUrl }),
    }),
    createRadioBrowserSource({
      ...httpOptions,
      ...(options.radioBrowserMirrors === undefined
        ? {}
        : { mirrors: options.radioBrowserMirrors }),
      ...(options.radioBrowserResolveMirrors === undefined
        ? {}
        : { resolveMirrors: options.radioBrowserResolveMirrors }),
    }),
  ];
  return new RadioRegistry({
    sources,
    ...(options.cacheTtlMs === undefined ? {} : { cacheTtlMs: options.cacheTtlMs }),
    ...(options.cacheMaxEntries === undefined ? {} : { cacheMaxEntries: options.cacheMaxEntries }),
    ...(options.cacheMaxBytes === undefined ? {} : { cacheMaxBytes: options.cacheMaxBytes }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  });
}

function normalizeQuery(query: RadioStationQuery): RadioStationQuery {
  if (!Number.isFinite(query.limit) || query.limit < 1) {
    throw new RangeError("radio station query limit must be a positive number");
  }
  const country = query.country?.trim().toUpperCase() ?? "";
  const language = query.language?.trim() ?? "";
  const search = query.search?.trim() ?? "";
  return {
    ...(country.length > 0 ? { country } : {}),
    ...(language.length > 0 ? { language } : {}),
    ...(search.length > 0 ? { search } : {}),
    limit: Math.trunc(query.limit),
  };
}

function errorMessage(error: unknown): string {
  return messageOf(error, "unknown radio source failure");
}
