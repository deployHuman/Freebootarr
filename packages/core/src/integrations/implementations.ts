/**
 * The media-server implementations this build knows.
 *
 * The descriptor is the one place that answers whether an adapter exists, what
 * its secret is called, which fields a form collects and which operations a
 * route may offer. `INTEGRATION_KINDS` and the setup picker derive from this
 * list, so adding an adapter is adding an entry (and the translation file it
 * names), not a new `if` in a route and three more in a page.
 *
 * Kodi is known and deliberately unavailable: its library is a player-local
 * database reached over JSON-RPC, with no general text search and no folder
 * enumeration. Saying so is more useful than omitting it, and the null client
 * makes the gap impossible to call by accident.
 */

import type { FieldSpec, SecretSpec } from "../fields.js";
import { MediaBrowserClient } from "./media-browser.js";
import { PlexClient } from "./plex.js";
import type {
  MediaServerImplementation,
  MediaServerImplementationId,
} from "./types.js";

const BASE_URL_FIELD: FieldSpec = {
  field: "baseUrl",
  label: "Base URL",
  kind: "url",
  required: true,
  help: "Absolute http or https URL. Credentials in the URL are refused; put the secret in the field below.",
};

const API_KEY_SECRET: SecretSpec = {
  field: "apiKey",
  label: "API key",
  required: true,
  help: "Created in the server's dashboard under API keys.",
};

const PASSWORD_SECRET: SecretSpec = {
  field: "apiKey",
  label: "Password",
  required: true,
  help: "The web server's own password.",
};

const PLEX_TOKEN_SECRET: SecretSpec = {
  field: "apiKey",
  label: "Plex token",
  required: true,
  help: "The X-Plex-Token from your Plex account or server. It is sent as a header, never a URL.",
};

const MEDIA_BROWSER_CAPABILITIES = Object.freeze({
  search: true,
  item: true,
  recentlyAdded: true,
  refresh: true,
  libraries: true,
  users: true,
  favourites: true,
  playlists: true,
});

const PLEX_CAPABILITIES = Object.freeze({
  ...MEDIA_BROWSER_CAPABILITIES,
  users: false,
  favourites: false,
  playlists: false,
});

/**
 * Jellyfin and Emby are one adapter with a different product name and family,
 * so they are one entry builder rather than two copies of the same fields.
 */
function mediaBrowserImplementation(
  id: "jellyfin" | "emby",
  label: string,
  baseUrl: string,
): MediaServerImplementation {
  return {
    id,
    label,
    available: true,
    unavailableReason: null,
    secretLabel: "api-key",
    settings: [BASE_URL_FIELD],
    secrets: [API_KEY_SECRET],
    defaults: Object.freeze({ baseUrl }),
    capabilities: MEDIA_BROWSER_CAPABILITIES,
    client: (input) =>
      new MediaBrowserClient({
        baseUrl: input.baseUrl,
        apiKey: input.secret,
        family: id,
        timeoutMs: input.options.timeoutMs,
        maxBytes: input.options.maxBytes,
        maxSearchLimit: input.options.maxSearchLimit,
        ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
      }),
  };
}

const JELLYFIN = mediaBrowserImplementation("jellyfin", "Jellyfin", "http://127.0.0.1:8096");
const EMBY = mediaBrowserImplementation("emby", "Emby", "http://127.0.0.1:8096");
const PLEX: MediaServerImplementation = {
  id: "plex",
  label: "Plex",
  available: true,
  unavailableReason: null,
  secretLabel: "plex-token",
  settings: [BASE_URL_FIELD],
  secrets: [PLEX_TOKEN_SECRET],
  defaults: Object.freeze({ baseUrl: "http://127.0.0.1:32400" }),
  capabilities: PLEX_CAPABILITIES,
  client: (input) =>
    new PlexClient({
      baseUrl: input.baseUrl,
      token: input.secret,
      clientIdentifier: `${input.options.plex.clientIdentifierPrefix}-${input.instanceId}`,
      product: input.options.plex.product,
      version: input.options.plex.version,
      platform: input.options.plex.platform,
      timeoutMs: input.options.timeoutMs,
      maxBytes: input.options.maxBytes,
      maxSearchLimit: input.options.maxSearchLimit,
      maxRefreshSections: input.options.maxRefreshSections,
      ...(input.fetch === undefined ? {} : { fetch: input.fetch }),
    }),
};

const KODI: MediaServerImplementation = {
  id: "kodi",
  label: "Kodi",
  available: false,
  unavailableReason: "transport-not-supported",
  secretLabel: "password",
  settings: [BASE_URL_FIELD],
  secrets: [PASSWORD_SECRET],
  defaults: Object.freeze({ baseUrl: "http://127.0.0.1:8080" }),
  capabilities: Object.freeze({
    search: false,
    item: true,
    recentlyAdded: true,
    refresh: true,
    libraries: false,
    users: false,
    favourites: false,
    playlists: false,
  }),
  client: null,
};

const IMPLEMENTATIONS: readonly MediaServerImplementation[] = Object.freeze([
  JELLYFIN,
  EMBY,
  PLEX,
  KODI,
]);

/** The wire shape: everything a client needs to render and validate a row. */
export interface MediaServerImplementationView {
  readonly id: MediaServerImplementationId;
  readonly label: string;
  readonly available: boolean;
  readonly unavailableReason: MediaServerImplementation["unavailableReason"];
  readonly secretLabel: MediaServerImplementation["secretLabel"];
  readonly settings: MediaServerImplementation["settings"];
  readonly secrets: MediaServerImplementation["secrets"];
  readonly defaults: MediaServerImplementation["defaults"];
  readonly capabilities: MediaServerImplementation["capabilities"];
}

export function mediaServerImplementationView(
  implementation: MediaServerImplementation,
): MediaServerImplementationView {
  return {
    id: implementation.id,
    label: implementation.label,
    available: implementation.available,
    unavailableReason: implementation.unavailableReason,
    secretLabel: implementation.secretLabel,
    settings: implementation.settings,
    secrets: implementation.secrets,
    defaults: implementation.defaults,
    capabilities: implementation.capabilities,
  };
}

/**
 * The secret's human name. A form takes it from the secret spec; a refusal
 * names the same word instead of showing the machine token `plex-token`.
 */
export function mediaServerSecretName(implementation: MediaServerImplementation): string {
  const secret =
    implementation.secrets.find((entry) => entry.required) ?? implementation.secrets[0];
  return secret?.label ?? implementation.secretLabel;
}

export function listMediaServerImplementations(): readonly MediaServerImplementation[] {
  return IMPLEMENTATIONS;
}

export function mediaServerImplementation(id: string): MediaServerImplementation | null {
  return IMPLEMENTATIONS.find((implementation) => implementation.id === id) ?? null;
}

/** The ids a write may store. An unavailable implementation is known, not storable. */
export function availableMediaServerIds(): readonly MediaServerImplementationId[] {
  return IMPLEMENTATIONS.filter(
    (implementation): implementation is Extract<MediaServerImplementation, { available: true }> =>
      implementation.available,
  ).map((implementation) => implementation.id);
}
