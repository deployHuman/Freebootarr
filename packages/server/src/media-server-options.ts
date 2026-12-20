/**
 * The one place the effective settings become media-server adapter options.
 *
 * The adapters take every bound as an option; they do not import the settings
 * store and they do not invent a default. This function is the composition
 * seam, so the integrations route and the setup preflight cannot disagree about
 * the search ceiling, the refresh bound or Plex's client identity.
 */

import {
  CONFIG,
  effectiveSettings,
  type MediaServerClientOptions,
} from "@freebootarr/core";

export interface MediaServerOptionsOverrides {
  /** The setup preflight may ask for a shorter deadline than the shared one. */
  readonly timeoutMs?: number;
}

export function mediaServerClientOptions(
  overrides: MediaServerOptionsOverrides = {},
): MediaServerClientOptions {
  const settings = effectiveSettings().integrations;
  return {
    timeoutMs: overrides.timeoutMs ?? CONFIG.http.timeoutMs.default,
    maxBytes: CONFIG.http.maxJsonBytes.default,
    maxSearchLimit: settings.search_limit_max,
    maxRefreshSections: settings.refresh_max_sections,
    plex: {
      product: settings.plex_product,
      version: settings.plex_version,
      platform: settings.plex_platform,
      clientIdentifierPrefix: settings.plex_client_identifier_prefix,
    },
  };
}
