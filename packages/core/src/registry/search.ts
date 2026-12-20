/**
 * The site-search service: one composition from provider rows to answers.
 *
 * The registry owns the rows and the encrypted secrets; the search module owns
 * fan-out, merge and per-site outcomes; the indexer port owns one site. This
 * module is the seam that turns the first into the others, so no route or job
 * has to rebuild an adapter list of its own. It is deliberately a port with a
 * constructor, not a module-level singleton: the server composition root passes
 * one instance to every consumer, and a test passes a fake.
 *
 * It performs no I/O of its own and speaks no protocol. `search()` returns
 * opaque candidates, never `Release.downloadUrl`; resolving a chosen reference
 * is a separate call so a credential-bearing link cannot leak through a search
 * view.
 */

import type { Indexer, SearchRequest } from "../indexers/index.js";
import { instantiateProvider, type InstantiateOptions } from "./instantiate.js";
import type { ProviderService } from "./service.js";
import { searchAll } from "../search/search.js";
import type { SearchAllOptions, SearchAllResult } from "../search/types.js";
import type { Logger } from "../logs/logger.js";
import { messageOf } from "../errors.js";

export interface SiteSearchUnavailable {
  readonly providerId: string;
  readonly reason: string;
}

export interface SiteSearchSource {
  readonly indexers: readonly Indexer[];
  readonly unavailable: readonly SiteSearchUnavailable[];
}

export interface SiteSearchOptions {
  /**
   * Forwarded to every adapter. A test injects a fake transport and clock here;
   * production passes nothing and the adapters use their configured defaults.
   */
  readonly instantiate?: InstantiateOptions;
  /** Build only this provider. */
  readonly only?: string;
}

export interface SiteSearchScope {
  readonly kind: "all" | "site";
  readonly id?: string;
}

export interface SiteSearchAnswer extends SearchAllResult {
  readonly unavailable: readonly SiteSearchUnavailable[];
  readonly scope: SiteSearchScope;
}

export interface SiteSearch {
  source(options?: SiteSearchOptions): SiteSearchSource;
  indexer(id: string): Indexer | null;
  search(
    request: SearchRequest,
    scope?: SiteSearchScope,
    options?: SearchAllOptions,
  ): Promise<SiteSearchAnswer>;
}

export interface SearchServiceOptions {
  readonly service: ProviderService;
  readonly logger?: Logger | undefined;
}

export class SearchService implements SiteSearch {
  readonly #service: ProviderService;
  readonly #logger: Logger | undefined;

  constructor(options: SearchServiceOptions) {
    this.#service = options.service;
    this.#logger = options.logger;
  }

  /**
   * The enabled adapters, and the rows that exist but cannot be built.
   *
   * A provider that cannot be instantiated is skipped and named, never fatal:
   * one misconfigured tracker must not make every search a 500. The caller's
   * per-site outcome list is the place that reports the skip.
   */
  source(options: SiteSearchOptions = {}): SiteSearchSource {
    const indexers: Indexer[] = [];
    const unavailable: SiteSearchUnavailable[] = [];

    let rows;
    try {
      rows = this.#service.list({ kind: "site" });
    } catch (error) {
      const reason = messageOf(error);
      this.#logger?.error("the provider registry could not be read", { reason });
      // Reported, not swallowed. An empty `unavailable` list made a failed read
      // indistinguishable from "no sites configured", so the search answered
      // zero candidates with nothing to explain it.
      return {
        indexers,
        unavailable: [
          { providerId: "registry", reason: `the provider registry could not be read: ${reason}` },
        ],
      };
    }

    for (const row of rows) {
      if (options.only !== undefined && row.id !== options.only) continue;
      if (!row.enabled) continue;
      if (!row.available) {
        unavailable.push({
          providerId: row.id,
          reason: row.unavailableReason ?? "the implementation is not available",
        });
        continue;
      }
      try {
        const resolved = this.#service.store.withSecrets(row.id);
        if (resolved === null) {
          unavailable.push({ providerId: row.id, reason: "the provider row disappeared" });
          continue;
        }
        const instantiated = instantiateProvider(resolved, options.instantiate);
        if (instantiated.kind !== "indexer") {
          unavailable.push({ providerId: row.id, reason: "the row is not an indexer" });
          continue;
        }
        indexers.push(instantiated.indexer);
      } catch (error) {
        unavailable.push({ providerId: row.id, reason: messageOf(error) });
        this.#logger?.debug("an indexer provider could not be instantiated", {
          providerId: row.id,
          reason: messageOf(error),
        });
      }
    }

    return { indexers, unavailable };
  }

  indexer(id: string): Indexer | null {
    return this.source({ only: id }).indexers[0] ?? null;
  }

  async search(
    request: SearchRequest,
    scope: SiteSearchScope = { kind: "all" },
    options: SearchAllOptions = {},
  ): Promise<SiteSearchAnswer> {
    let source: SiteSearchSource;
    if (scope.kind === "site") {
      const id = scope.id;
      if (id === undefined || id.length === 0) {
        throw new TypeError("a site scope needs an id");
      }
      source = this.source({ only: id });
    } else {
      source = this.source();
    }
    const result = await searchAll(source.indexers, request, options);
    return { ...result, unavailable: source.unavailable, scope };
  }
}
