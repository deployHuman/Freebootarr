import { num, textOf } from "./spec.js";

/**
 * Media-server adapters. Search bounds and the refresh bound are here because
 * a large library and a small one want different caps; Plex's identity is here
 * because it is what the server shows a person in its own client list.
 */
export const integrations = Object.freeze({
  searchLimit: num(
    "integrations.search_limit",
    20,
    1,
    500,
    "Default number of items one media-server search returns.",
    "count",
  ),
  searchLimitMax: num(
    "integrations.search_limit_max",
    100,
    1,
    1_000,
    "Hard ceiling on one media-server search; a larger request is refused.",
    "count",
  ),
  refreshMaxSections: num(
    "integrations.refresh_max_sections",
    50,
    1,
    500,
    "Most library sections one whole-server refresh may touch.",
    "count",
  ),
  favouritesLimit: num(
    "integrations.favourites_limit",
    5_000,
    1,
    50_000,
    "Most favourites one media-server sync reads for one user.",
    "count",
  ),
  queueLimit: num(
    null,
    50,
    1,
    10_000,
    "Default number of qBittorrent queue items one page returns.",
    "count",
  ),
  queueLimitMax: num(
    null,
    500,
    1,
    10_000,
    "Hard ceiling on one qBittorrent queue page; a larger request is refused.",
    "count",
  ),
  plexProduct: textOf(
    "integrations.plex_product",
    "Freebootarr",
    "Product name Plex shows for this client.",
  ),
  plexVersion: textOf(
    "integrations.plex_version",
    "0.1",
    "Client version Plex shows for this client.",
  ),
  plexPlatform: textOf(
    "integrations.plex_platform",
    "Node",
    "Platform Plex shows for this client.",
  ),
  plexClientIdentifierPrefix: textOf(
    "integrations.plex_client_identifier_prefix",
    "freebootarr",
    "Prefix for the stable per-instance Plex client identifier.",
  ),
});
