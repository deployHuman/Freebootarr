/**
 * `POST /api/setup/import/arr`: read a running *arr, preview, apply.
 *
 * This is a composition, not a second write path. The planner is pure; the
 * apply receives the process `ProviderService` and the same `writeSettings`
 * every settings route uses. The route's only policy is the request shape and
 * the HTTP mapping of the reader's typed refusals.
 *
 * A secret travels one way: pasted in the request or read from
 * `/initialize.json` inside this call, used as `X-Api-Key`, and stored only by
 * the provider registry (encrypted). The answer never echoes it.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  ARR_INCLUDE_KEYS,
  ARR_KEY_MAX_LENGTH,
  ARR_KINDS,
  ArrImportError,
  EVENT_TYPE,
  MEDIA_ENABLED_LEAF,
  MEDIA_ROOT_LEAF,
  MEDIA_TYPES,
  ProviderService,
  appendEvent,
  applyArrImport,
  effectiveSettings,
  flattenFsRoots,
  isArrKind,
  listFsRoots,
  planArrImport,
  readArrInitialize,
  readArrSnapshot,
  scopedSetting,
  writeSettings,
  type ArrAppView,
  type ArrFetch,
  type ArrFsRoot,
  type ArrImportChoices,
  type ArrKind,
  type ArrPlanContext,
  type MediaType,
  type ProviderInput,
  type ProviderKind,
  type Settings,
} from "@freebootarr/core";
import { HttpError, isRecord, readJson, requireMethod, send } from "./http.js";

export const ARR_IMPORT_PATH = "/api/setup/import/arr";

/** The provider operations the import needs; `ProviderService` satisfies it. */
export interface ArrProviderPort {
  list(): readonly {
    readonly id: string;
    readonly kind: ProviderKind;
    readonly implementation: string;
    readonly enabled: boolean;
    readonly settings: Readonly<Record<string, unknown>>;
  }[];
  create(input: ProviderInput): { readonly id: string };
}

export type ArrImportProviders = Pick<ArrProviderPort, "list" | "create">;

export interface ArrImportDeps {
  readonly providers: ArrImportProviders;
  /** Injected by a test; production uses the core reader. */
  readonly readSnapshot?: typeof readArrSnapshot;
  readonly readInitialize?: typeof readArrInitialize;
  readonly writeSettings?: typeof writeSettings;
  /** The candidate roots the folders step would offer. */
  readonly roots?: () => Promise<readonly ArrFsRoot[]>;
  /** The fetch the reader uses; a test passes a recorded server. */
  readonly fetch?: ArrFetch;
  /** Current effective settings; a test passes a literal. */
  readonly settings?: () => Settings;
}

let fallbackProviders: ProviderService | null = null;

/** Only used when a direct caller did not pass the process registry. */
function providersOrFallback(deps: Partial<ArrImportDeps>): ArrImportProviders {
  if (deps.providers !== undefined) return deps.providers;
  fallbackProviders ??= new ProviderService();
  return fallbackProviders;
}

const ARR_ERROR_STATUS: Readonly<Record<string, number>> = Object.freeze({
  "invalid-target": 400,
  "key-required": 422,
  "key-refused": 422,
  "kind-mismatch": 422,
  unreachable: 502,
  protocol: 502,
});

function failure(error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  if (ArrImportError.is(error)) {
    return new HttpError(ARR_ERROR_STATUS[error.code] ?? 500, error.message, {
      code: error.code,
      ...error.details,
    });
  }
  return new HttpError(500, "internal error");
}

interface ParsedImportRequest {
  readonly kind: ArrKind;
  readonly baseUrl: string;
  readonly apiKey: string | undefined;
  readonly dryRun: boolean;
  readonly choices: ArrImportChoices;
}

function bad(field: string, message: string): never {
  throw new HttpError(400, message, { field });
}

function stringField(record: Record<string, unknown>, field: string): string | undefined {
  const value = record[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") bad(field, `${field} must be a string`);
  return value.trim();
}

function parseInclude(value: unknown): Readonly<Record<string, boolean>> {
  const include = Object.fromEntries(ARR_INCLUDE_KEYS.map((key) => [key, true])) as Record<
    string,
    boolean
  >;
  if (value === undefined) return include;
  if (!isRecord(value)) bad("include", "include must be an object of booleans");
  for (const key of ARR_INCLUDE_KEYS) {
    const entry = value[key];
    if (entry === undefined) continue;
    if (typeof entry !== "boolean") bad(`include.${key}`, `include.${key} must be a boolean`);
    include[key] = entry;
  }
  return include;
}

function parseMap(value: unknown, field: string): Record<string, string> {
  if (value === undefined) return {};
  if (!isRecord(value)) bad(field, `${field} must be an object`);
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "string") bad(`${field}.${key}`, `${field}.${key} must be a string`);
    const trimmed = entry.trim();
    if (trimmed.length > 0) out[key] = trimmed;
  }
  return out;
}

function parseSecrets(value: unknown): Record<string, Readonly<Record<string, string>>> {
  if (value === undefined) return {};
  if (!isRecord(value)) bad("secrets", "secrets must be an object");
  const out: Record<string, Readonly<Record<string, string>>> = {};
  for (const [itemKey, fields] of Object.entries(value)) {
    if (!isRecord(fields)) bad(`secrets.${itemKey}`, `secrets.${itemKey} must be an object`);
    const parsed: Record<string, string> = {};
    for (const [field, secret] of Object.entries(fields)) {
      if (typeof secret !== "string") {
        bad(`secrets.${itemKey}.${field}`, `${field} must be a string`);
      }
      const trimmed = secret.trim();
      if (trimmed.length > 0) parsed[field] = trimmed;
    }
    if (Object.keys(parsed).length > 0) out[itemKey] = parsed;
  }
  return out;
}

function parseRequest(body: unknown): ParsedImportRequest {
  if (!isRecord(body)) bad("body", "body must be an object");
  const kind = body["kind"];
  if (!isArrKind(kind)) bad("kind", `kind must be ${ARR_KINDS.join(", ")}`);
  const baseUrl = stringField(body, "baseUrl") ?? "";
  if (baseUrl.length === 0) bad("baseUrl", "baseUrl is required");
  const dryRun = body["dryRun"];
  if (typeof dryRun !== "boolean") bad("dryRun", "dryRun is required and must be a boolean");
  const apiKey = stringField(body, "apiKey");
  if (apiKey !== undefined && apiKey.length > ARR_KEY_MAX_LENGTH) {
    bad("apiKey", `apiKey must be at most ${ARR_KEY_MAX_LENGTH} characters`);
  }

  return {
    kind,
    baseUrl,
    apiKey: apiKey === undefined || apiKey.length === 0 ? undefined : apiKey,
    dryRun,
    choices: {
      include: parseInclude(body["include"]),
      rootChoices: parseMap(body["rootChoices"], "rootChoices"),
      secrets: parseSecrets(body["secrets"]),
      // `prowlarrKey` is not used: a Prowlarr import already holds its own key,
      // and a Sonarr entry pointing at a Prowlarr needs its key supplied as a
      // normal indexer secret. Keeping a second key on the request would be a
      // second place to leak it.
    },
  };
}

function currentRoots(settings: Settings): Readonly<Partial<Record<MediaType, string>>> {
  const roots: Partial<Record<MediaType, string>> = {};
  for (const mediaType of MEDIA_TYPES) {
    const value = scopedSetting<string>(MEDIA_ROOT_LEAF, mediaType, settings);
    if (typeof value === "string") roots[mediaType] = value;
  }
  return roots;
}

function currentMediaEnabled(settings: Settings): Readonly<Record<MediaType, boolean>> {
  const enabled = {} as Record<MediaType, boolean>;
  for (const mediaType of MEDIA_TYPES) {
    enabled[mediaType] = scopedSetting<boolean>(MEDIA_ENABLED_LEAF, mediaType, settings);
  }
  return enabled;
}

function existingProviders(providers: ArrImportProviders): ArrPlanContext["existing"] {
  return providers.list().map((provider) => ({
    id: provider.id,
    kind: provider.kind,
    implementation: provider.implementation,
    enabled: provider.enabled,
    settings: provider.settings,
  }));
}

/** The default deps a direct caller gets; production passes the process service. */
export function defaultArrImportDeps(): Partial<ArrImportDeps> {
  return {
    readSnapshot: readArrSnapshot,
    readInitialize: readArrInitialize,
    writeSettings,
    roots: () => listFsRoots(),
    settings: () => effectiveSettings(),
  };
}

/**
 * Handle the import route. Returns false for a path this module does not own,
 * so `handleSetup` can keep the 404 for a typo'd setup sub-route.
 */
export async function handleSetupImport(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  _method: string,
  partial: Partial<ArrImportDeps> = {},
): Promise<boolean> {
  if (path !== ARR_IMPORT_PATH) return false;
  if (!requireMethod(request, response, ["POST"])) return true;

  const deps = { ...defaultArrImportDeps(), ...partial };
  const providers = providersOrFallback(deps);
  const parsed = parseRequest(await readJson(request));

  try {
    const key =
      parsed.apiKey === undefined
        ? await initializeKey(parsed.baseUrl, deps)
        : { key: parsed.apiKey, keySource: "pasted" as const, apiRoot: undefined };
    const snapshot = await (deps.readSnapshot ?? readArrSnapshot)({
      kind: parsed.kind,
      baseUrl: parsed.baseUrl,
      apiKey: key.key,
      ...(key.apiRoot === undefined ? {} : { apiRoot: key.apiRoot }),
      ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
    });
    const settings = (deps.settings ?? effectiveSettings)();
    const plan = planArrImport(snapshot, {
      choices: parsed.choices,
      existing: existingProviders(providers),
      currentRoots: currentRoots(settings),
      currentMediaEnabled: currentMediaEnabled(settings),
      fsCandidates: flattenFsRoots(await (deps.roots ?? listFsRoots)()),
    });

    const app: ArrAppView = {
      kind: snapshot.kind,
      appName: snapshot.status.appName,
      version: snapshot.status.version,
      instanceName: snapshot.status.instanceName,
      address: snapshot.baseUrl,
      apiRoot: snapshot.apiRoot,
      keySource: key.keySource,
    };

    if (parsed.dryRun) {
      send(response, 200, { dryRun: true, app, plan, result: null });
      return true;
    }

    const result = applyArrImport({
      plan,
      choices: parsed.choices,
      actor: "setup:arr-import",
      note: `imported from ${snapshot.status.appName} ${snapshot.status.version}`.trim(),
      writer: {
        createProvider: (input) => providers.create(input),
        writeSettings: deps.writeSettings ?? writeSettings,
      },
      sourceKey: key.key,
    });
    appendEvent({
      type: EVENT_TYPE.setupArrImport,
      actor: "setup:arr-import",
      payload: {
        kind: snapshot.kind,
        address: snapshot.baseUrl,
        dryRun: false,
        keySource: key.keySource,
        counts: result.counts,
      },
    });
    send(response, 200, { dryRun: false, app, plan, result });
    return true;
  } catch (error) {
    throw failure(error);
  }
}

interface InitializeKey {
  readonly key: string;
  readonly keySource: "initialize";
  readonly apiRoot: string | undefined;
}

/**
 * The one credential read. `/initialize.json` answers only when the app's own
 * authentication is off; a refusal is a prompt for a pasted key, never a
 * fallback to the app's password.
 */
async function initializeKey(
  baseUrl: string,
  deps: Partial<ArrImportDeps>,
): Promise<InitializeKey> {
  const answer = await (deps.readInitialize ?? readArrInitialize)({
    baseUrl,
    ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
  });
  if (answer.ok) {
    return {
      key: answer.value.apiKey,
      keySource: "initialize",
      apiRoot: answer.value.apiRoot.length > 0 ? answer.value.apiRoot : undefined,
    };
  }
  if (answer.reason === "unreachable") {
    throw new ArrImportError(
      "unreachable",
      "the app did not answer; check the address and that it is reachable from here",
    );
  }
  throw new ArrImportError(
    "key-required",
    "paste the app's API key from Settings → General; this app does not hand it out without a sign-in",
    { needsKey: true, reason: answer.reason },
  );
}
