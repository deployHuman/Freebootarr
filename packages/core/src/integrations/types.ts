/**
 * The media-server registry's vocabulary.
 *
 * A media-server implementation is one product this build can configure. The
 * descriptor answers four questions in one place: is an adapter available, what
 * is the secret called, which non-secret fields and which operations exist, and
 * how is the port built from a stored row. Capability is therefore data, not a
 * `kind === "jellyfin"` branch in a route or a page.
 *
 * The `settings` and `secrets` declarations use the shared field vocabulary in
 * `fields.ts`, so the same renderer and the same validation serve providers and
 * media servers.
 */

import type { FieldSpec, SecretSpec } from "../fields.js";
import type { MediaServerPort } from "./media-server.js";

export const MEDIA_SERVER_IMPLEMENTATION_IDS = ["jellyfin", "emby", "plex", "kodi"] as const;
export type MediaServerImplementationId = (typeof MEDIA_SERVER_IMPLEMENTATION_IDS)[number];

export function isMediaServerImplementationId(
  value: unknown,
): value is MediaServerImplementationId {
  return (
    typeof value === "string" &&
    (MEDIA_SERVER_IMPLEMENTATION_IDS as readonly string[]).includes(value)
  );
}

/**
 * Why a known implementation cannot be built. `unknown-implementation` is a row
 * from a build that knew an adapter this one does not; the picker never invents
 * it, but a stored row can carry it.
 */
export const MEDIA_SERVER_UNAVAILABLE_REASONS = [
  "adapter-not-implemented",
  "transport-not-supported",
  "unknown-implementation",
] as const;
export type MediaServerUnavailableReason = (typeof MEDIA_SERVER_UNAVAILABLE_REASONS)[number];

/** What the single secret slot holds for this implementation. */
export type IntegrationSecretLabel = "api-key" | "plex-token" | "password";

/**
 * The operations an implementation can answer. A route asks the descriptor, so
 * a read-only server answers "this server has no search" instead of building a
 * client that cannot do it.
 */
export interface MediaServerCapabilities {
  readonly search: boolean;
  readonly item: boolean;
  readonly recentlyAdded: boolean;
  readonly refresh: boolean;
  readonly libraries: boolean;
  /** The adapter can enumerate user accounts for a per-user read. */
  readonly users: boolean;
  /** The adapter can read one user's favourites. */
  readonly favourites: boolean;
  /** The adapter can create and maintain playlists for a user. */
  readonly playlists: boolean;
}

/** The operator-visible identity Plex expects on every request. */
export interface PlexClientIdentity {
  readonly product: string;
  readonly version: string;
  readonly platform: string;
  /** Prefix for the stable per-instance client identifier. */
  readonly clientIdentifierPrefix: string;
}

/**
 * Options the composition passes to an adapter. They come from `CONFIG` and the
 * effective settings, never from a second default inside an adapter.
 */
export interface MediaServerClientOptions {
  readonly timeoutMs: number;
  readonly maxBytes: number;
  readonly maxSearchLimit: number;
  readonly maxRefreshSections: number;
  readonly plex: PlexClientIdentity;
}

export interface MediaServerClientInput {
  /** Stable per stored instance; Plex derives its client identifier from it. */
  readonly instanceId: string;
  readonly baseUrl: string;
  readonly secret: string;
  /** Non-secret settings other than `baseUrl`; empty for today's adapters. */
  readonly settings: Readonly<Record<string, string>>;
  readonly options: MediaServerClientOptions;
  /** A test seam; the process uses the shared fetch. */
  readonly fetch?: typeof fetch;
}

interface MediaServerImplementationBase {
  readonly id: MediaServerImplementationId;
  readonly label: string;
  readonly secretLabel: IntegrationSecretLabel;
  readonly settings: readonly FieldSpec[];
  readonly secrets: readonly SecretSpec[];
  /** Form defaults, e.g. the conventional local URL for the product. */
  readonly defaults: Readonly<Record<string, string>>;
  readonly capabilities: MediaServerCapabilities;
}

/**
 * An available implementation can build a port. An unavailable one carries the
 * reason and a null client, so a caller cannot forget the availability check.
 */
export type MediaServerImplementation =
  | (MediaServerImplementationBase & {
      readonly available: true;
      readonly unavailableReason: null;
      readonly client: (input: MediaServerClientInput) => MediaServerPort;
    })
  | (MediaServerImplementationBase & {
      readonly available: false;
      readonly unavailableReason: MediaServerUnavailableReason;
      readonly client: null;
    });
