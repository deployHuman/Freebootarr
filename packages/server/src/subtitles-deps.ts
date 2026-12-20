/**
 * Builds the subtitle provider map from the operator's configuration.
 *
 * A provider is rebuilt only when its credential signature changes, so a token
 * and the serial throttle survive across requests. The environment remains the
 * bootstrap fallback when a stored setting is blank. An unavailable provider is
 * reported with a reason that names the setting and the variable, never a value.
 */

import {
  CONFIG,
  OPENSUBTITLES_PROVIDER_ID,
  OpenSubtitlesProvider,
  effectiveSettings,
  probeOpenSubtitlesKey,
  type ProviderProbeResult,
  type Settings,
  type SubtitleProvider,
  type SubtitleProviderAvailability,
} from "@freebootarr/core";

export const OPENSUBTITLES_API_KEY_ENV = "FREEBOOTARR_OPENSUBTITLES_API_KEY";
export const OPENSUBTITLES_USERNAME_ENV = "FREEBOOTARR_OPENSUBTITLES_USERNAME";
export const OPENSUBTITLES_PASSWORD_ENV = "FREEBOOTARR_OPENSUBTITLES_PASSWORD";

export type SubtitleFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface SubtitleProviderSourceOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly readSettings?: () => Settings;
  readonly fetch?: SubtitleFetchLike;
}

export interface SubtitleProviderSource {
  readonly providers: ReadonlyMap<string, SubtitleProvider>;
  readonly unavailable: readonly SubtitleProviderAvailability[];
  readonly providerOrder: readonly string[];
  readonly probeKey: (providerId: string, apiKey: string) => Promise<ProviderProbeResult>;
}

interface Built {
  readonly signature: string;
  readonly source: ResolvedSubtitleSource;
}

interface ResolvedSubtitleSource {
  readonly providers: ReadonlyMap<string, SubtitleProvider>;
  readonly unavailable: readonly SubtitleProviderAvailability[];
  readonly providerOrder: readonly string[];
  readonly probeKey: (providerId: string, apiKey: string) => Promise<ProviderProbeResult>;
}

function readVariable(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
): string {
  const value = env[name];
  return typeof value === "string" ? value.trim() : "";
}

function choose(stored: string, variable: string): string {
  const setting = stored.trim();
  if (setting.length > 0) return setting;
  return variable.trim();
}

/**
 * A live source: the getters resolve on each access, so a key pasted after
 * startup is used by the next request without a restart while an unchanged
 * credential signature returns the same provider (and its token/throttle).
 */
export function subtitleProviderSource(
  options: SubtitleProviderSourceOptions = {},
): SubtitleProviderSource {
  let cached: Built | null = null;
  const resolve = (): ResolvedSubtitleSource => {
    const env = options.env ?? process.env;
    const settings = (options.readSettings ?? effectiveSettings)();
    const apiKey = choose(settings.lookups.opensubtitles_api_key, readVariable(env, OPENSUBTITLES_API_KEY_ENV));
    const username = choose(settings.lookups.opensubtitles_username, readVariable(env, OPENSUBTITLES_USERNAME_ENV));
    const password = choose(settings.lookups.opensubtitles_password, readVariable(env, OPENSUBTITLES_PASSWORD_ENV));
    const interval = CONFIG.subtitles.requestIntervalMs.default;
    const maxBytes = CONFIG.subtitles.maxBytes.default;
    const providerOrder = [...settings.subtitles.providers];
    const signature = JSON.stringify([apiKey, username, password, interval, maxBytes, providerOrder]);
    if (cached !== null && cached.signature === signature) return cached.source;

    const providers = new Map<string, SubtitleProvider>();
    const unavailable: SubtitleProviderAvailability[] = [];
    if (apiKey.length === 0) {
      unavailable.push({
        providerId: OPENSUBTITLES_PROVIDER_ID,
        reason:
          `set \`lookups.opensubtitles_api_key\` in Setup → External lookups (or \`${OPENSUBTITLES_API_KEY_ENV}\`); ` +
          "OpenSubtitles needs an operator API key",
      });
    } else {
      try {
        const provider = new OpenSubtitlesProvider({
          apiKey,
          ...(username.length === 0 ? {} : { username }),
          ...(password.length === 0 ? {} : { password }),
          requestIntervalMs: interval,
          maxBytes,
          ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        });
        providers.set(provider.id, provider);
      } catch (error) {
        unavailable.push({
          providerId: OPENSUBTITLES_PROVIDER_ID,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const source: ResolvedSubtitleSource = {
      providers,
      unavailable,
      providerOrder,
      probeKey: (providerId, key) => {
        if (providerId !== OPENSUBTITLES_PROVIDER_ID) {
          return Promise.resolve({
            status: null,
            reason: `subtitle provider ${providerId} cannot test an unsaved key`,
          });
        }
        return probeOpenSubtitlesKey(key, {
          ...(username.length === 0 ? {} : { username }),
          ...(password.length === 0 ? {} : { password }),
          ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        });
      },
    };
    cached = { signature, source };
    return source;
  };
  return {
    get providers() {
      return resolve().providers;
    },
    get unavailable() {
      return resolve().unavailable;
    },
    get providerOrder() {
      return resolve().providerOrder;
    },
    get probeKey() {
      return resolve().probeKey;
    },
  };
}

export function resetSubtitleProviderSourceCache(): void {
  // Live sources own their cache; retained for callers that reset between tests.
}
