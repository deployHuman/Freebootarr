/**
 * The search route's view of the site-search service.
 *
 * Adapter construction lives in core's `SearchService`; this module keeps the
 * server's public lookup reference and a compatibility wrapper for callers that
 * still ask for an indexer source. A provider added in the dashboard is visible
 * on the next call because the service reads the registry per request.
 */

import {
  SearchService,
  searchResultRef,
  type Logger,
  type ProviderService,
  type SiteSearchOptions,
  type SiteSearchSource,
} from "@freebootarr/core";

/** Re-exported so existing server callers keep one import path. */
export { searchResultRef };

export type SearchIndexerSource = SiteSearchSource;

export type SearchIndexerOptions = SiteSearchOptions;

export function searchIndexers(
  service: ProviderService,
  logger?: Logger,
  options: SearchIndexerOptions = {},
): SearchIndexerSource {
  return new SearchService({ service, logger }).source(options);
}
