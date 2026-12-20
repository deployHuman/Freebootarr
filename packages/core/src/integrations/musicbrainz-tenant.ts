/**
 * Who else talks to MusicBrainz from this address?
 *
 * MusicBrainz rate limits per source address, not per user agent, so an install
 * behind one house IP shares its allowance with every other client there. The
 * one we can see is the media server: Jellyfin (and Emby, which shares the API)
 * ships a built-in MusicBrainz metadata provider and enables it on new music
 * libraries by default, and it re-queries on every library scan.
 *
 * The enabled list in each library's `MetadataFetchers` is the answer. A
 * server's plugin list is not: Jellyfin always lists its built-in MusicBrainz
 * plugin as active and it cannot be uninstalled, even after the provider is
 * turned off in every library. `MetadataFetcherOrder` is not the answer either;
 * it sorts every installed provider, enabled or not. Older Jellyfin builds map
 * `TypeOptions` by item type and Jellyfin 12.4 returns it as an array; both
 * shapes mean the same thing.
 *
 * **This is a report, never a gate.** Three rules, and they are all the same rule
 * in different clothes:
 *
 * - A server that does not answer the question is **unknown**, never "no". These
 *   endpoints are version- and permission-sensitive; a 404, a 401 or a shape this
 *   module does not recognise is a gap in what we know, and reporting it as "no
 *   MusicBrainz here" would be a confident lie about someone's own server.
 * - **The connection test never fails because of it.** A probe is a courtesy; a
 *   media server that cannot enumerate its plugins is still a usable media server.
 * - **Nothing here changes a pace.** The report exists so a person can see the
 *   likely cause of a 503, and decide whether to turn a provider off in Jellyfin
 *   or accept a slower MusicBrainz path here.
 */

import { isRecord } from "../json.js";

/** What a server said about its own MusicBrainz usage. */
export type MusicBrainzTenantVerdict =
  /** A library enables MusicBrainz, or a user-installed plugin names it when libraries cannot be read. */
  | "uses"
  /** The server answered and no library enables MusicBrainz. */
  | "does-not-use"
  /** The server answered, but not about this. */
  | "unknown";

export interface MusicBrainzTenant {
  readonly verdict: MusicBrainzTenantVerdict;
  /** User-installed plugin names that look like a MusicBrainz provider. */
  readonly plugins: readonly string[];
  /** Library names whose enabled metadata fetchers name MusicBrainz. */
  readonly libraries: readonly string[];
  /**
   * Why the verdict is `unknown`, in words a person can act on. Absent when the
   * server answered.
   */
  readonly reason?: string | undefined;
}

const UNKNOWN_REASON = "the server did not answer with its plugin or library configuration";

/**
 * A plugin name is a MusicBrainz provider if it says so.
 *
 * Substring, case-insensitive, on purpose: Jellyfin's own plugin and the
 * community forks all carry the word, and a list of exact ids would go stale the
 * first time one is renamed. The cost of a false positive is a sentence in a
 * report; the cost of a false negative is an operator who never learns why their
 * lookups 503.
 */
function looksLikeMusicBrainz(name: string): boolean {
  return /musicbrainz/i.test(name);
}

function pluginNames(payload: unknown): readonly string[] | null {
  if (!Array.isArray(payload)) return null;
  const names: string[] = [];
  for (const entry of payload) {
    if (!isRecord(entry)) continue;
    // Jellyfin's built-in metadata providers are always installed and active;
    // `CanUninstall: false` marks them, and their presence says nothing about
    // which libraries enable them.
    if (entry.CanUninstall === false || entry.canUninstall === false) continue;
    const name = typeof entry.Name === "string" ? entry.Name : typeof entry.name === "string" ? entry.name : "";
    if (name.length > 0) names.push(name);
  }
  return names;
}

function typeOptionValues(options: Record<string, unknown>): readonly unknown[] {
  const raw = options.TypeOptions;
  if (Array.isArray(raw)) return raw;
  if (isRecord(raw)) return Object.values(raw);
  return [];
}

/**
 * Library names whose enabled per-type metadata fetchers mention MusicBrainz.
 *
 * Only `MetadataFetchers` is read. `MetadataFetcherOrder` lists every installed
 * provider, so a disabled MusicBrainz still appears there.
 */
function librariesUsingMusicBrainz(payload: unknown): readonly string[] | null {
  if (!Array.isArray(payload)) return null;
  const names: string[] = [];
  for (const entry of payload) {
    if (!isRecord(entry)) continue;
    const name = typeof entry.Name === "string" ? entry.Name : "";
    const options = isRecord(entry.LibraryOptions) ? entry.LibraryOptions : null;
    if (options === null) continue;
    for (const typeOption of typeOptionValues(options)) {
      if (!isRecord(typeOption)) continue;
      const rawFetchers = typeOption.MetadataFetchers;
      const fetchers: unknown[] = Array.isArray(rawFetchers) ? rawFetchers : [];
      if (fetchers.some((value) => typeof value === "string" && looksLikeMusicBrainz(value))) {
        names.push(name.length > 0 ? name : "(unnamed library)");
        break;
      }
    }
  }
  return names;
}

/**
 * Turn the two payloads into a verdict.
 *
 * Separated from the HTTP calls so it can be tested on the shapes without a
 * server, and so the "unknown versus no" rule is one function with one comment
 * rather than a branch at each fetch site.
 */
export function musicBrainzTenantOf(input: {
  plugins: unknown;
  libraries: unknown;
}): MusicBrainzTenant {
  const pluginList = pluginNames(input.plugins);
  const libraryList = librariesUsingMusicBrainz(input.libraries);
  const plugins = (pluginList ?? []).filter(looksLikeMusicBrainz);
  const libraries = [...(libraryList ?? [])];

  // Library configuration is authoritative whenever it was readable: a plugin
  // can be installed without being enabled on any library.
  if (libraries.length > 0) return { verdict: "uses", plugins, libraries };
  if (libraryList !== null) return { verdict: "does-not-use", plugins: [], libraries: [] };

  // Some servers (a plugin host rather than a media library) only expose a
  // plugin list. There a user-installed MusicBrainz plugin is the best signal.
  if (plugins.length > 0) return { verdict: "uses", plugins, libraries: [] };
  if (pluginList !== null) return { verdict: "does-not-use", plugins: [], libraries: [] };
  return { verdict: "unknown", plugins: [], libraries: [], reason: UNKNOWN_REASON };
}
