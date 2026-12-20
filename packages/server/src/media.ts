/**
 * Media scope, read as one row per type.
 *
 * `GET /api/media` answers the three media types in `MEDIA_TYPES` order, each
 * with its enabled and acquisition switches, quality gate, the wanted-domain
 * ids registered for it, its library and wanted counts and the number of
 * settings leaves that carry its scope. The wizard's "which media types to
 * run" card, the dashboard navigation and the quality/wanted quick bars all
 * read this one route, so a page and the switch that hides it cannot disagree.
 *
 * There is deliberately **no** `PATCH /api/media/:type`. The switch is the
 * setting `media.<type>.enabled`, and `PATCH /api/settings` is the one write
 * path for it; a second handler would be a second way to write one value, and
 * the two would disagree the first time one of them changed. The CLI follows
 * the same rule: `media list` reads, `settings set media.<type>.enabled` writes.
 *
 * A disabled type still appears with all of its counts. The switch hides a page
 * and its settings; it never deletes or hides a row, and a route that stopped
 * reporting a disabled type's library would make the switch look like data loss.
 *
 * A router module like `setup.ts`: `handleMedia` returns true when it handled
 * the request and false otherwise, so `app.ts` mounts it with one line. The
 * state is a structural port; `defaultMediaDeps()` builds the process readers
 * lazily so importing this module opens no database and reads no file.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  defaultRegistry,
  describeSettings,
  enabledMediaTypes,
  libraryStats,
  MEDIA_TYPES,
  mediaAcquireEnabled,
  mediaEnabled,
  mediaQualityGate,
  WANTED_SCOPE,
  type MediaQualityGate,
  type MediaType,
  type SettingScope,
} from "@freebootarr/core";
import { HttpError, requireMethod, send } from "./http.js";
import { defaultWantedStore } from "./wanted.js";

/** The slice of a wanted domain this route reads; `WantedDomain` satisfies it. */
export interface MediaDomain {
  readonly id: string;
  readonly mediaType: MediaType;
}

/**
 * What the report reads. Every method is injected, so the spec pins the shape
 * over an object literal and never opens a database, a settings store or the
 * wanted file.
 */
export interface MediaState {
  enabled(type: MediaType): boolean;
  /** The enabled types in `MEDIA_TYPES` order, read once per report. */
  enabledTypes(): readonly MediaType[];
  /** Whether `media.<type>.acquire` is on, independent of the enabled switch. */
  acquire(type: MediaType): boolean;
  /** The quality profile, cutoff and upgrade policy for this type. */
  quality(type: MediaType): MediaQualityGate;
  /** Every registered discovery domain; the row keeps those of its own type. */
  domains(): readonly MediaDomain[];
  libraryCount(type: MediaType): number;
  wantedCount(type: MediaType): number;
  /** The `scope` of every declared settings leaf, `shared` included. */
  settingScopes(): readonly SettingScope[];
}

export interface MediaDeps {
  readonly state: MediaState;
}

export interface MediaRow {
  readonly mediaType: MediaType;
  readonly enabled: boolean;
  /** Whether acquisition is on; off means wanted items are saved but not pursued. */
  readonly acquire: boolean;
  /** The quality gate a wanted item is judged against. */
  readonly quality: MediaQualityGate;
  /** Wanted-domain ids registered for this type, in registry order. */
  readonly domains: readonly string[];
  /** Library rows of this type. Reported even when the type is disabled. */
  readonly library: number;
  /** Active wanted rows (wanted, found, grabbed) of this type. Reported even when the type is disabled. */
  readonly wanted: number;
  /** How many declared settings leaves carry this type's scope. */
  readonly settings: number;
}

export interface MediaReport {
  readonly media: readonly MediaRow[];
  /** The enabled types only, for a client that needs the switch and nothing else. */
  readonly enabled: readonly MediaType[];
  readonly count: number;
}

/**
 * Created on first use, never at import. The registry holds no sources (the
 * default one is the three plain domains), so it is safe to share.
 */
let sharedRegistry: ReturnType<typeof defaultRegistry> | null = null;

function registry(): ReturnType<typeof defaultRegistry> {
  sharedRegistry ??= defaultRegistry();
  return sharedRegistry;
}

export function defaultMediaDeps(): MediaDeps {
  return {
    state: {
      enabled: (type) => mediaEnabled(type),
      enabledTypes: () => enabledMediaTypes(),
      acquire: (type) => mediaAcquireEnabled(type),
      quality: (type) => mediaQualityGate(type),
      domains: () => registry().list(),
      // One query over every type; `libraryStats` already groups by media type.
      libraryCount: (type) => libraryStats().byMediaType[type],
      wantedCount: (type) =>
        defaultWantedStore().list({ mediaType: type, scope: WANTED_SCOPE.active }).length,
      settingScopes: () => describeSettings().map((entry) => entry.scope),
    },
  };
}

/** Pure, so the spec can cover every switch position without a server. */
export function mediaReport(state: MediaState): MediaReport {
  const domains = state.domains();
  const scopes = state.settingScopes();

  const media = MEDIA_TYPES.map((type): MediaRow => ({
    mediaType: type,
    enabled: state.enabled(type),
    acquire: state.acquire(type),
    quality: state.quality(type),
    domains: domains.filter((domain) => domain.mediaType === type).map((domain) => domain.id),
    library: state.libraryCount(type),
    wanted: state.wantedCount(type),
    settings: scopes.filter((scope) => scope === type).length,
  }));

  return {
    media,
    enabled: [...state.enabledTypes()],
    count: media.length,
  };
}

export async function handleMedia(
  request: IncomingMessage,
  response: ServerResponse,
  _url: URL,
  path: string,
  _method: string,
  deps: MediaDeps = defaultMediaDeps(),
): Promise<boolean> {
  if (path !== "/api/media" && !path.startsWith("/api/media/")) return false;

  if (path !== "/api/media") {
    // The switch has no route of its own: `PATCH /api/settings` owns the write.
    // A 404 here says so more honestly than a second handler that would drift.
    throw new HttpError(404, "not found");
  }

  // The 405 was written by the helper; returning true says "handled".
  if (!requireMethod(request, response, ["GET"])) return true;

  send(response, 200, mediaReport(deps.state));
  return true;
}
