/**
 * Builds the metadata routes' provider map from the operator's configuration.
 *
 * Operator credentials are stored in the lookup settings; a non-blank value
 * wins over the corresponding environment variable. The settings are read on
 * every `resolve()`, not once at process start, so a key pasted in
 * Setup → External lookups is used by the next request without a restart.
 *
 * The MusicBrainz *contact* is not a setting. It identifies this program to
 * MusicBrainz, not the person running it, so shipping one default is correct
 * and asking an operator to type it was a field that never belonged in the
 * wizard. The project's repository URL is the default; `FREEBOOTARR_CONTACT_URL`
 * stays as an escape hatch for a fork that must present its own contact.
 *
 * MusicBrainz rejects a request whose User-Agent does not identify the client,
 * so the identity is `${CONFIG.http.userAgentProduct.default} ( <contact> )` —
 * the product token config already owns plus the project's contact. The
 * defensive `unavailable` branch below stays for a resolver handed a blank
 * identity, because a provider with no contact sends anonymous traffic to a
 * service that blocks it, and the block arrives at the route as "this artist
 * does not exist".
 *
 * TMDb and AcoustID have no default: an absent key leaves the provider out of
 * the map and `unavailable` names the setting first and the environment
 * fallback second. Neither reason echoes a credential value, so a key pasted
 * into the wrong field reaches neither the API response nor a log line.
 *
 * The provider is built once per credential signature and kept: it owns a serial
 * throttle and a response cache, so one per request would reset both and hammer
 * the service with exactly the pacing the throttle exists to stop. An unchanged
 * signature returns the same instance; a changed credential deliberately rebuilds
 * it, which is the trade that makes a freshly pasted key work immediately.
 */

import {
  messageOf,
  ACOUSTID_KEY_ENV,
  ArtistArtLookup,
  CONFIG,
  MUSICBRAINZ_PROVIDER_ID,
  MusicBrainzProvider,
  FanartTvClient,
  OmdbRatings,
  TMDB_PROVIDER_ID,
  TmdbProvider,
  isTmdbReadAccessToken,
  effectiveSettings,
  metadataPayloadCacheStore,
  probeAcoustIdKey,
  type MetadataFetchLike,
  type MetadataProvider,
  type PayloadCacheStore,
  type ProviderProbeResult,
} from "@freebootarr/core";

/** The variable that carries the operator's contact details to MusicBrainz. */
export const CONTACT_URL_ENV = "FREEBOOTARR_CONTACT_URL";

/** The variable that points MusicBrainz at a mirror or proxy when no setting does. */
export const MUSICBRAINZ_BASE_URL_ENV = "FREEBOOTARR_MUSICBRAINZ_BASE_URL";

/** The variable that carries the TMDB v3 key. */
export const TMDB_API_KEY_ENV = "FREEBOOTARR_TMDB_API_KEY";
export const OMDB_API_KEY_ENV = "FREEBOOTARR_OMDB_API_KEY";
export const FANARTTV_API_KEY_ENV = "FREEBOOTARR_FANARTTV_API_KEY";

/**
 * The contact MusicBrainz receives when the environment names none.
 *
 * A real, reachable contact is what MusicBrainz requires, and it identifies the
 * program rather than the operator, so this is a constant: the repository is
 * the project's own public address. A fork may set `FREEBOOTARR_CONTACT_URL`.
 */
export const DEFAULT_MUSICBRAINZ_CONTACT = "https://github.com/deployHuman/Freebootarr";

/** The lookup credentials a person supplies, as the settings store holds them. */
export interface LookupSettings {
  readonly tmdbApiKey: string;
  readonly omdbApiKey?: string;
  readonly fanarttvApiKey?: string;
  readonly acoustidApiKey: string;
  /** MusicBrainz web service base URL; blank uses the official host. */
  readonly musicbrainzBaseUrl?: string;
  /** Present from the settings store; tests may omit it and get the config default. */
  readonly tmdbLanguage?: string;
  readonly tmdbRequestIntervalMs?: number;
}

export interface UnavailableProvider {
  readonly providerId: string;
  readonly reason: string;
}

export interface AcoustIdProbe {
  probe(): Promise<ProviderProbeResult>;
}

export interface MetadataProviderSource {
  /** Configured providers by id, ready to answer lookups. */
  readonly providers: ReadonlyMap<string, MetadataProvider>;
  /** Providers the configuration could name but not build, with the reason. */
  readonly unavailable: readonly UnavailableProvider[];
  readonly ratings: OmdbRatings | null;
  /** Optional Fanart.tv artwork source; absent without an operator key. */
  readonly fanarttv: FanartTvClient | null;
  /** Optional AcoustID key probe; absent without an operator key. */
  readonly acoustid: AcoustIdProbe | null;
  /** Test a candidate key before saving it; builds a one-shot probe client. */
  readonly probeKey: (providerId: string, apiKey: string) => Promise<ProviderProbeResult>;
}

export interface MetadataResolverOptions {
  /** Configuration to read; defaults to `process.env`. Tests pass a plain object. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Injected transport. Tests pass a fake; production uses the shared fetch. */
  readonly fetch?: MetadataFetchLike;
  /**
   * The stored lookup settings, read on every `resolve()` so a value saved
   * after startup is picked up. Defaults to `effectiveSettings().lookups`;
   * tests pass a plain function and need no database.
   */
  readonly readLookups?: () => LookupSettings;
  /**
   * The persistent payload cache store; absent keeps every provider cache in
   * memory, which is what a resolver test wants and what a process with no
   * migrated database would fall back to.
   */
  readonly cacheStore?: PayloadCacheStore;
}

export interface MetadataResolver {
  /** The providers for the credentials as they are now, built per signature. */
  resolve(): MetadataProviderSource;
}

interface ResolvedLookups {
  readonly musicbrainzContact: string;
  readonly musicbrainzBaseUrl: string;
  readonly tmdbApiKey: string;
  readonly omdbApiKey: string;
  readonly fanarttvApiKey: string;
  readonly tmdbLanguage: string;
  readonly tmdbRequestIntervalMs: number;
  readonly acoustidApiKey: string;
}

interface BuiltSource {
  readonly signature: string;
  readonly source: MetadataProviderSource;
}

function readVariable(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
): string {
  const raw = env[name];
  return typeof raw === "string" ? raw.trim() : "";
}

/** Stored non-blank setting, then the environment, then the caller's default. */
function choose(stored: string, variable: string, fallback: string): string {
  const setting = stored.trim();
  if (setting !== "") return setting;
  const fromEnv = variable.trim();
  return fromEnv !== "" ? fromEnv : fallback;
}

function resolveLookups(
  settings: LookupSettings,
  env: Readonly<Record<string, string | undefined>>,
): ResolvedLookups {
  const contactVariable = readVariable(env, CONTACT_URL_ENV);
  const configuredLanguage = (settings.tmdbLanguage ?? "").trim();
  const language =
    configuredLanguage !== "" ? configuredLanguage : CONFIG.discover.language.default;
  const configuredInterval = settings.tmdbRequestIntervalMs;
  const requestIntervalMs =
    typeof configuredInterval === "number" && Number.isFinite(configuredInterval) && configuredInterval >= 0
      ? configuredInterval
      : CONFIG.discover.tmdbRequestIntervalMs.default;
  return {
    // No stored value: the contact is the project's, and the variable is the
    // one deliberate override a fork may make.
    musicbrainzContact:
      contactVariable !== "" ? contactVariable : DEFAULT_MUSICBRAINZ_CONTACT,
    // Blank means the official host; the provider owns that default, so no
    // second copy of the URL lives here.
    musicbrainzBaseUrl: choose(
      settings.musicbrainzBaseUrl ?? "",
      readVariable(env, MUSICBRAINZ_BASE_URL_ENV),
      "",
    ),
    tmdbApiKey: choose(settings.tmdbApiKey, readVariable(env, TMDB_API_KEY_ENV), ""),
    omdbApiKey: choose(settings.omdbApiKey ?? "", readVariable(env, OMDB_API_KEY_ENV), ""),
    fanarttvApiKey: choose(
      settings.fanarttvApiKey ?? "",
      readVariable(env, FANARTTV_API_KEY_ENV),
      "",
    ),
    tmdbLanguage: language,
    tmdbRequestIntervalMs: requestIntervalMs,
    // Resolved for the signature, not for a provider: the fingerprint rung in
    // `library-scan.ts` owns the AcoustID key. Keeping it in the signature means
    // one resolver reports the whole credential state a rebuild depends on.
    acoustidApiKey: choose(settings.acoustidApiKey, readVariable(env, ACOUSTID_KEY_ENV), ""),
  };
}

/** One signature for the resolved values; unambiguous without a separator. */
function signatureOf(lookups: ResolvedLookups): string {
  return JSON.stringify([
    lookups.musicbrainzContact,
    lookups.musicbrainzBaseUrl,
    lookups.tmdbApiKey,
    lookups.omdbApiKey,
    lookups.fanarttvApiKey,
    lookups.tmdbLanguage,
    lookups.tmdbRequestIntervalMs,
    lookups.acoustidApiKey,
  ]);
}

/** The stored settings, or blanks when the store has no row (its defaults). */
function storedLookups(): LookupSettings {
  const { lookups, discover } = effectiveSettings();
  return {
    tmdbApiKey: lookups.tmdb_api_key,
    omdbApiKey: lookups.omdb_api_key,
    fanarttvApiKey: lookups.fanarttv_api_key,
    acoustidApiKey: lookups.acoustid_api_key,
    musicbrainzBaseUrl: lookups.musicbrainz_base_url,
    tmdbLanguage: discover.language,
    tmdbRequestIntervalMs: discover.tmdb_request_interval_ms,
  };
}

function userAgentFor(contact: string): string {
  return `${CONFIG.http.userAgentProduct.default} ( ${contact} )`;
}

/** Per-instance options the live provider and the one-shot probe pass differently. */
interface ProviderOverrides {
  readonly language?: string;
  readonly requestIntervalMs?: number;
  readonly cacheTtlMs?: number;
}

type ProviderBuild<T> =
  | { readonly ok: true; readonly provider: T }
  | { readonly ok: false; readonly reason: string };

function attemptBuild<T>(build: () => T): ProviderBuild<T> {
  try {
    return { ok: true, provider: build() };
  } catch (error) {
    return { ok: false, reason: messageOf(error) };
  }
}

/**
 * One constructor for the live TMDb provider and the unsaved-key probe: the
 * credential shape decides the transport, and only pacing/language differ.
 */
function buildTmdbProvider(
  key: string,
  overrides: ProviderOverrides,
  fetchImpl: MetadataFetchLike | undefined,
): ProviderBuild<TmdbProvider> {
  return attemptBuild(
    () =>
      new TmdbProvider({
        // TMDb shows an operator either a v3 key or a v4 Read Access Token. The
        // shape decides the transport: one field, no second thing to paste.
        ...(isTmdbReadAccessToken(key) ? { readAccessToken: key } : { apiKey: key }),
        ...(overrides.language === undefined ? {} : { language: overrides.language }),
        ...(overrides.requestIntervalMs === undefined
          ? {}
          : { requestIntervalMs: overrides.requestIntervalMs }),
        ...(overrides.cacheTtlMs === undefined ? {} : { cacheTtlMs: overrides.cacheTtlMs }),
        ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
      }),
  );
}

function buildFanartTvClient(
  apiKey: string,
  overrides: ProviderOverrides,
  fetchImpl: MetadataFetchLike | undefined,
): ProviderBuild<FanartTvClient> {
  return attemptBuild(
    () =>
      new FanartTvClient({
        apiKey,
        ...(overrides.requestIntervalMs === undefined
          ? {}
          : { requestIntervalMs: overrides.requestIntervalMs }),
        ...(overrides.cacheTtlMs === undefined ? {} : { cacheTtlMs: overrides.cacheTtlMs }),
        ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
      }),
  );
}

/** The setting first, the environment fallback second, never a value. */
function missingReason(setting: string, variable: string, consequence: string): string {
  return `set \`${setting}\` in Setup → External lookups (or \`${variable}\`); ${consequence}`;
}

function buildSource(
  lookups: ResolvedLookups,
  fetchImpl: MetadataFetchLike | undefined,
  cacheStore: PayloadCacheStore | undefined,
): MetadataProviderSource {
  const providers = new Map<string, MetadataProvider>();
  const unavailable: UnavailableProvider[] = [];

  if (lookups.musicbrainzContact === "") {
    // Resolution supplies `DEFAULT_MUSICBRAINZ_CONTACT`, so this is defensive:
    // it fires only for a resolver handed a blank identity, and it must not
    // become a provider MusicBrainz would block.
    unavailable.push({
      providerId: MUSICBRAINZ_PROVIDER_ID,
      // Unreachable through the resolver below, which always supplies the
      // project contact. It exists so a resolver handed a blank identity fails
      // loudly instead of sending anonymous traffic MusicBrainz will block.
      reason: "MusicBrainz needs a contact in its User-Agent and none was supplied",
    });
  } else {
    try {
      const provider = new MusicBrainzProvider({
        userAgent: userAgentFor(lookups.musicbrainzContact),
        // Freshness is operational policy, so config owns it rather than the
        // adapter's own constant; the throttle interval already defaults to the
        // same config group inside the provider.
        cacheTtlMs: CONFIG.provider.cacheTtlMs.default,
        ...(lookups.musicbrainzBaseUrl === "" ? {} : { baseUrl: lookups.musicbrainzBaseUrl }),
        ...(cacheStore === undefined ? {} : { cacheStore }),
        ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
      });
      providers.set(provider.id, provider);
    } catch (error) {
      // A non-empty contact cannot reach the constructor's blank-identity
      // refusal, but a build that fails for another reason must degrade to
      // "unavailable" rather than take every metadata route down with it.
      unavailable.push({ providerId: MUSICBRAINZ_PROVIDER_ID, reason: messageOf(error) });
    }
  }

  // TMDB is a second, independent provider: a missing key disables movies and
  // TV without touching the music vertical, which is the whole reason the port
  // reports unavailability per provider id.
  if (lookups.tmdbApiKey === "") {
    unavailable.push({
      providerId: TMDB_PROVIDER_ID,
      reason: missingReason(
        "lookups.tmdb_api_key",
        TMDB_API_KEY_ENV,
        "TMDb answers 401 without a v3 key or a v4 read token",
      ),
    });
  } else {
    const built = buildTmdbProvider(
      lookups.tmdbApiKey,
      {
        language: lookups.tmdbLanguage,
        requestIntervalMs: lookups.tmdbRequestIntervalMs,
        cacheTtlMs: CONFIG.provider.cacheTtlMs.default,
      },
      fetchImpl,
    );
    if (built.ok) {
      providers.set(built.provider.id, built.provider);
    } else {
      unavailable.push({ providerId: TMDB_PROVIDER_ID, reason: built.reason });
    }
  }

  const ratings = lookups.omdbApiKey === "" ? null : new OmdbRatings(lookups.omdbApiKey, fetchImpl);
  let fanarttv: FanartTvClient | null = null;
  if (lookups.fanarttvApiKey !== "") {
    const built = buildFanartTvClient(
      lookups.fanarttvApiKey,
      {
        requestIntervalMs: lookups.tmdbRequestIntervalMs,
        cacheTtlMs: CONFIG.provider.cacheTtlMs.default,
      },
      fetchImpl,
    );
    fanarttv = built.ok ? built.provider : null;
  }
  const acoustid =
    lookups.acoustidApiKey === ""
      ? null
      : {
          probe: () =>
            probeAcoustIdKey(
              lookups.acoustidApiKey,
              fetchImpl === undefined ? {} : { fetch: fetchImpl },
            ),
        };
  return {
    providers,
    unavailable,
    ratings,
    fanarttv,
    acoustid,
    probeKey: (providerId, apiKey) => probeLookupKey(providerId, apiKey, fetchImpl),
  };
}

/** Build a one-shot probe for a key that may not be saved yet. */
function probeLookupKey(
  providerId: string,
  apiKey: string,
  fetchImpl: MetadataFetchLike | undefined,
): Promise<ProviderProbeResult> {
  const key = apiKey.trim();
  if (key === "") {
    return Promise.resolve({ status: null, reason: "a key is required to test this lookup service" });
  }
  if (providerId === TMDB_PROVIDER_ID) {
    const built = buildTmdbProvider(key, { requestIntervalMs: 0, cacheTtlMs: 0 }, fetchImpl);
    return built.ok
      ? built.provider.probe()
      : Promise.resolve({ status: null, reason: built.reason });
  }
  if (providerId === "omdb") {
    try {
      return new OmdbRatings(key, fetchImpl).probe();
    } catch (error) {
      return Promise.resolve({ status: null, reason: messageOf(error) });
    }
  }
  if (providerId === "fanarttv") {
    const built = buildFanartTvClient(key, { requestIntervalMs: 0, cacheTtlMs: 0 }, fetchImpl);
    return built.ok
      ? built.provider.probe()
      : Promise.resolve({ status: null, reason: built.reason });
  }
  if (providerId === "acoustid") {
    return probeAcoustIdKey(key, fetchImpl === undefined ? {} : { fetch: fetchImpl });
  }
  return Promise.resolve({ status: null, reason: `${providerId} cannot test an unsaved key` });
}

export function createMetadataResolver(options: MetadataResolverOptions = {}): MetadataResolver {
  const env = options.env ?? process.env;
  const readLookups = options.readLookups ?? storedLookups;
  let built: BuiltSource | null = null;
  return {
    resolve(): MetadataProviderSource {
      const lookups = resolveLookups(readLookups(), env);
      const signature = signatureOf(lookups);
      if (built !== null && built.signature === signature) return built.source;
      built = {
        signature,
        source: buildSource(lookups, options.fetch, options.cacheStore),
      };
      return built.source;
    },
  };
}

/**
 * A live view of one resolver: reading a field asks it again, so a credential
 * saved after startup appears on the next request even though the dependency
 * object was handed out once. The provider behind it is still cached per
 * signature, which is what keeps one throttle and one payload cache.
 */
export function liveMetadataSource(resolver: MetadataResolver): MetadataProviderSource {
  return {
    get providers(): ReadonlyMap<string, MetadataProvider> {
      return resolver.resolve().providers;
    },
    get unavailable(): readonly UnavailableProvider[] {
      return resolver.resolve().unavailable;
    },
    get ratings(): OmdbRatings | null {
      return resolver.resolve().ratings;
    },
    get fanarttv(): FanartTvClient | null {
      return resolver.resolve().fanarttv;
    },
    get acoustid(): AcoustIdProbe | null {
      return resolver.resolve().acoustid;
    },
    get probeKey(): (providerId: string, apiKey: string) => Promise<ProviderProbeResult> {
      return resolver.resolve().probeKey;
    },
  };
}

let shared: MetadataResolver | null = null;

/** The process-wide, live source the metadata routes use by default. */
export function metadataProviderSource(): MetadataProviderSource {
  // The process-wide resolver is the one that keeps payloads between restarts;
  // the persistent store is an optimisation, so an unmigrated database leaves
  // it as a cache miss rather than an error.
  const cacheStore = cachedPayloadStore();
  shared ??= createMetadataResolver(cacheStore === undefined ? {} : { cacheStore });
  return liveMetadataSource(shared);
}

function cachedPayloadStore(): PayloadCacheStore | undefined {
  try {
    return metadataPayloadCacheStore();
  } catch {
    return undefined;
  }
}

let sharedArtistArt: ArtistArtLookup | null = null;

/**
 * The process-wide portrait lookup.
 *
 * One instance because it owns a serial queue and a payload cache: a new one
 * per search would reset both and ask Deezer on every debounced keystroke.
 */
export function artistArtLookup(): ArtistArtLookup {
  sharedArtistArt ??= new ArtistArtLookup();
  return sharedArtistArt;
}
