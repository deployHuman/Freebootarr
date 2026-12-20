/**
 * The music-discovery job handler: the scheduled Taste-aware music pass.
 */

import {
  MUSIC_RELEASE_DOMAIN_ID,
  WantedRegistry,
  createMusicDiscoveryDomain,
  effectiveSettings,
  mediaEnabled,
  musicDiscoveryEnabled,
  runDiscovery,
  type JobContext,
  type JobHandler,
  type Logger,
  type Settings,
  type SubjectPolicyOracle,
  type WantedStore,
} from "@freebootarr/core";
import { subjectPolicyOracle } from "../subject-policy.js";
import { defaultWantedStore } from "../wanted.js";
import { musicLibraryOwnership } from "../wanted-ownership.js";

export interface MusicDiscoveryHandlerOptions {
  /** Replaces the default Taste-aware music registry; tests inject an offline one. */
  readonly registry?: WantedRegistry;
  /** The wanted store to promote into; defaults to the shared process store. */
  readonly store?: WantedStore;
  /** Pins the settings read; defaults to the effective settings at tick time. */
  readonly settings?: Settings;
  /** Pins the run's clock; defaults to the scheduler's `context.now`. */
  readonly now?: () => string;
  readonly logger?: Logger;
  /** Subject policy resolved from the database; tests may inject one. */
  readonly policyFor?: SubjectPolicyOracle;
}

export interface MusicDiscoverySummary {
  readonly wired: boolean;
  readonly reason?: string;
  readonly runId?: string;
  readonly domainId?: string;
  readonly considered?: number;
  readonly published?: number;
  readonly belowFloor?: number;
  readonly rejected?: number;
  readonly deferred?: number;
  readonly promoted?: number;
  readonly held?: number;
  readonly note?: string | null;
  readonly errors?: readonly { readonly source: string; readonly message: string }[];
}

let sharedMusicDiscoveryRegistry: WantedRegistry | null = null;

function musicDiscoveryRegistry(): WantedRegistry {
  sharedMusicDiscoveryRegistry ??= new WantedRegistry().register(
    createMusicDiscoveryDomain({ ownership: musicLibraryOwnership() }),
  );
  return sharedMusicDiscoveryRegistry;
}

/**
 * The scheduled Taste-aware music pass.
 *
 * Unlike RSS sync, this is the discovery composition the Taste page shapes:
 * ListenBrainz fresh releases, Deezer genre charts, and MusicBrainz genre
 * searches when enabled, enriched with signals and gated by the taste. Its
 * survivors promote through the same wanted store and therefore obey the same
 * admission caps.
 */
export function createMusicDiscoveryHandler(
  options: MusicDiscoveryHandlerOptions = {},
): JobHandler {
  return async (context: JobContext): Promise<MusicDiscoverySummary> => {
    const settings = options.settings ?? effectiveSettings();
    if (!mediaEnabled("music", settings)) {
      return { wired: false, reason: "music is disabled" };
    }
    if (!musicDiscoveryEnabled(settings)) {
      return { wired: false, reason: "music auto-discovery is off" };
    }
    if (context.signal.aborted) throw new Error("music discovery aborted before start");
    const registry = options.registry ?? musicDiscoveryRegistry();
    const store = options.store ?? defaultWantedStore();
    const now = options.now?.() ?? new Date(context.now).toISOString();
    const report = await runDiscovery(registry, MUSIC_RELEASE_DOMAIN_ID, {
      promote: true,
      store,
      settings,
      now,
      actor: "job:music-discovery",
      musicRecommendationLimit: settings.discover.shelf_size,
      policyFor: options.policyFor ?? subjectPolicyOracle(),
      signal: context.signal,
    });
    return {
      wired: true,
      runId: report.runId,
      domainId: report.domainId,
      considered: report.considered,
      published: report.published,
      belowFloor: report.belowFloor,
      rejected: report.rejected,
      deferred: report.deferred,
      promoted: report.promoted,
      held: report.held,
      note: report.note,
      ...(report.errors.length === 0 ? {} : { errors: report.errors }),
    };
  };
}

