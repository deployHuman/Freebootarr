/**
 * Request authentication.
 *
 * One guard the parent mounts in front of its handlers: `createAuth` takes the
 * resolved `auth.enabled` switch and the token store, and answers either
 * `{ ok: true, token }` or a 401/403 with the API's error envelope. It is a
 * factory because `app.ts` owns composition and this module must not read
 * settings itself.
 *
 * The guard `POST`s nothing on the response path it allows: `guard()` is the
 * one-call form, `require()` is the value form, and `deny()` writes a refusal.
 *
 * ## Where the token may travel
 *
 * A header (`Authorization: Bearer`, or `X-Api-Key` for *arr clients) and the
 * `?apikey=` query parameter are both accepted, because Seerr and Bazarr only
 * know the query form and the CLI contract already sends it.
 *
 * The CLI should prefer the header as soon as it can: a query string is copied
 * into proxy logs, shell history, browser history and screenshots, while a
 * header is not. There is no access-log exposure today — the access line in
 * `app.ts` records `url.pathname` only, never the query string — but the
 * header is still the better place for a secret, so the preference stands.
 * When both are present the header wins; a present-but-unparsable
 * `Authorization` header is a refusal rather than a reason to fall back to a
 * weaker location.
 *
 * ## Fine scopes
 *
 * Every route that belongs to an area names a fine grant (`logs`, `settings`,
 * `plugins`, `tokens`) in `ROUTE_SCOPES`; a route outside the table needs the
 * blanket grant for its method. Admission passes when the token holds the fine
 * grant **or** the blanket grant for the method (`read` for GET/HEAD, `write`
 * otherwise). The fallback is deliberate: every token minted before the fine
 * vocabulary existed holds only `read`/`write`, and an old `read`-only token
 * must still read `/api/settings`. A fine grant adds a way to grant one area;
 * it never narrows what a blanket token could already do. The admission
 * decision itself lives in the core `hasScope`, one home for the rule.
 *
 * The token collection is the one route that asks for authentication only: a
 * token may always see itself, and the route's object rule filters the rows it
 * returns (and its `scope` marker says which answer was given).
 *
 * ## The caller, derived once
 *
 * On success the guard attaches the verified token to the request under a
 * module-private symbol. `callerOf` is the single derivation from that verdict
 * to an actor name: `token:<prefix>` (the prefix is public; the secret and the
 * hash are not), `ui:local` when the switch is off, `anonymous` when it is on
 * and no token verified. Handlers record writes with it instead of trusting a
 * request field or restating `ui:local`.
 *
 * ## The status route
 *
 * `handleAuthStatus` answers `GET /api/auth/status` above the blanket guard,
 * because its purpose is to answer before a client knows whether it needs a
 * key. It reveals nothing a 401 would not: a boolean, the caller's own actor,
 * and counts only for a caller holding the `tokens` fine scope. It never prints
 * a token, a hash, or another client's prefix.
 *
 * ## What this module never does
 *
 * It never logs the presented token, and it never logs the request target, so
 * an `apikey` cannot reach a log through it. Every authentication refusal
 * returns the same 401 body whatever the reason; the reason goes to the store's
 * log line, which names the prefix and never the secret.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  blanketScopeFor,
  loggerFor,
  type ApiToken,
  type BlanketScope,
  type FineScope,
  type Logger,
  type TokenScope,
} from "@freebootarr/core";
import { requireMethod, send } from "./http.js";

/** Why a valid-shaped request was refused; mirrors the core store's vocabulary. */
export type TokenDenialReason = "malformed" | "unknown" | "revoked" | "expired" | "scope";

/** The fields a route may act on. The hash and the secret are not among them. */
export interface VerifiedToken {
  readonly id: string;
  readonly name: string;
  readonly prefix: string;
  readonly scopes: readonly TokenScope[];
}

export type TokenDecision =
  | { readonly ok: true; readonly token: VerifiedToken }
  | { readonly ok: false; readonly reason: TokenDenialReason };

/**
 * The slice of the core `TokenStore` this module needs.
 *
 * Declared structurally rather than imported because `@freebootarr/core`'s
 * barrel is another workstream's file; `TokenStore` satisfies this shape, and
 * the barrel line recorded in the journal replaces this declaration with the
 * real import. It is one method, not a second store.
 */
export interface TokenAuthority {
  authorize(presented: string, requiredScope?: string, method?: string): TokenDecision;
}

export interface AuthErrorBody {
  readonly error: {
    readonly message: string;
    readonly details?: Record<string, unknown>;
  };
}

export type AuthOutcome =
  | { readonly ok: true; readonly token: VerifiedToken | null }
  | { readonly ok: false; readonly status: 401 | 403; readonly body: AuthErrorBody };

export interface AuthOptions {
  readonly authority: TokenAuthority;
  /**
   * The `auth.enabled` switch. Required, not defaulted: the default lives in
   * `config/` and the process entry point passes it down, so a fallback here
   * would be a second home for the switch.
   *
   * A function is accepted so the flag can be read per request. A boolean
   * captured at startup reads as "the operator turned it on and nothing
   * happened", which for a security control is worse than the cost of one
   * settings read per guarded request.
   */
  readonly enabled: boolean | (() => boolean);
  /** Defaults to the process root for the `auth` module. */
  readonly logger?: Logger;
}

export interface AuthGuard {
  /** The token, or the refusal the caller should write. */
  require(request: IncomingMessage, url: URL, scope?: string): AuthOutcome;
  /** Writes a refusal and reports whether it did; a success writes nothing. */
  deny(response: ServerResponse, outcome: AuthOutcome): boolean;
  /** `require` then `deny`: true means the handler may continue. */
  guard(request: IncomingMessage, response: ServerResponse, url: URL, scope?: string): boolean;
}

/**
 * One body for every authentication failure. Malformed, unknown, expired and
 * revoked must be indistinguishable to the caller, so they share this object
 * and only the log line names the reason.
 */
const UNAUTHORIZED: AuthErrorBody = Object.freeze({
  error: Object.freeze({ message: "unauthorized; a valid API token is required" }),
});

function forbidden(required: string | undefined): AuthErrorBody {
  return {
    error: {
      message: "forbidden; the token does not grant the required scope",
      details: required === undefined ? {} : { required },
    },
  };
}

/**
 * The same 403 body the guard writes, for an object rule that refuses a row
 * the caller may not name. Exported so `tokens.ts` does not restate the
 * envelope.
 */
export function scopeRefusal(required: string): AuthErrorBody {
  return forbidden(required);
}

export interface RouteScope {
  readonly path: string;
  readonly scope: FineScope;
}

/**
 * The fine grant each route area requires. A route not listed here falls back
 * to the blanket grant for its method, so an unlisted route is never granted
 * by a fine scope it does not name — and a token minted before this table
 * existed keeps the access it had.
 */
export const ROUTE_SCOPES: readonly RouteScope[] = Object.freeze([
  { path: "/api/logs", scope: "logs" },
  { path: "/api/settings", scope: "settings" },
  { path: "/api/plugins", scope: "plugins" },
  { path: "/api/tokens", scope: "tokens" },
] satisfies readonly RouteScope[]);

/** The fine grant for a path, matching the exact route or anything below it. */
export function fineScopeFor(pathname: string): FineScope | undefined {
  return ROUTE_SCOPES.find(
    (rule) => pathname === rule.path || pathname.startsWith(`${rule.path}/`),
  )?.scope;
}

/** GET and HEAD read; every other method writes. One home: the core rule. */
export function coarseScope(method: string): BlanketScope {
  return blanketScopeFor(method);
}

/**
 * The scope a route requires: its fine grant when the table names one, the
 * method's blanket grant otherwise. Exported so the table is testable without
 * an HTTP round trip.
 */
export function requiredScope(pathname: string, method: string): TokenScope {
  return fineScopeFor(pathname) ?? coarseScope(method);
}

function headerValue(value: string | string[] | undefined): string | null {
  if (typeof value === "string") return value.trim().length === 0 ? null : value.trim();
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (entry.trim().length > 0) return entry.trim();
    }
  }
  return null;
}

/**
 * The presented token, in preference order: `Authorization: Bearer`, then
 * `X-Api-Key`, then `?apikey=`.
 */
function tokenFrom(request: IncomingMessage, url: URL): string | null {
  const authorization = request.headers.authorization;
  if (typeof authorization === "string") {
    const match = /^Bearer\s+(\S+)\s*$/i.exec(authorization.trim());
    return match?.[1] ?? null;
  }

  const apiKeyHeader = headerValue(request.headers["x-api-key"]);
  if (apiKeyHeader !== null) return apiKeyHeader;

  const query = url.searchParams.get("apikey");
  return query !== null && query.length > 0 ? query : null;
}

/**
 * The verified token, attached to the request by the guard.
 *
 * The guard's verdict already knows the token; carrying it on the request is
 * what lets a handler attribute a write without re-parsing the credential or
 * trusting a request field. The symbol is module-private, so nothing a client
 * sends can populate it.
 */
const REQUEST_TOKEN = Symbol("freebootarr.auth.token");

interface AuthRequest extends IncomingMessage {
  [REQUEST_TOKEN]?: VerifiedToken;
}

function attachToken(request: IncomingMessage, token: VerifiedToken): void {
  (request as AuthRequest)[REQUEST_TOKEN] = token;
}

function attachedToken(request: IncomingMessage): VerifiedToken | null {
  return (request as AuthRequest)[REQUEST_TOKEN] ?? null;
}

/** No credential identified the caller because the guard is switched off. */
export const LOCAL_ACTOR = "ui:local";

/** The guard is on and the request carried no valid token. */
export const ANONYMOUS_ACTOR = "anonymous";

/** The actor a route's deps name, or the local actor when they name none. */
export function actorOf(deps: { readonly actor?: string }): string {
  return deps.actor ?? LOCAL_ACTOR;
}

/**
 * Who a request is, derived only from the guard's verdict.
 *
 * `token:<prefix>` names a token that verified; the prefix is public by design
 * — listing shows it — and the secret and hash never travel. With the guard
 * off the transport is the caller, so the name is `ui:local`; with the guard on
 * and no verified token it is `anonymous`. A request field is never consulted.
 */
export interface Caller {
  readonly actor: string;
  readonly scopes: readonly TokenScope[];
  readonly authenticated: boolean;
}

/** `token:<prefix>`: the one spelling of a token's actor, shared by every writer. */
export function actorOfToken(token: VerifiedToken): string {
  return `token:${token.prefix}`;
}

export function callerOf(
  request: IncomingMessage,
  authEnabled: boolean | (() => boolean),
): Caller {
  const enabled = typeof authEnabled === "function" ? authEnabled() : authEnabled;
  if (!enabled) return { actor: LOCAL_ACTOR, scopes: [], authenticated: false };

  const token = attachedToken(request);
  if (token === null) return { actor: ANONYMOUS_ACTOR, scopes: [], authenticated: false };
  return { actor: actorOfToken(token), scopes: token.scopes, authenticated: true };
}

export function createAuth(options: AuthOptions): AuthGuard {
  if (typeof options.enabled !== "boolean" && typeof options.enabled !== "function") {
    throw new TypeError("auth.enabled must be a boolean or a function returning one");
  }
  const logger = options.logger ?? loggerFor("auth");

  // One startup line, never one per request: the decision is a property of the
  // process, and a per-request line would bury the access log it belongs beside.
  const resolveEnabled = (): boolean =>
    typeof options.enabled === "function" ? options.enabled() : options.enabled;

  if (resolveEnabled()) {
    logger.info("authentication enabled; a token is required on every guarded route", {
      setting: "auth.enabled",
      header: "authorization",
      query: "apikey",
    });
  } else {
    logger.info("authentication disabled; every guarded request is allowed", {
      setting: "auth.enabled",
    });
  }

  const requireAuth = (
    request: IncomingMessage,
    url: URL,
    scope?: string,
  ): AuthOutcome => {
    if (!resolveEnabled()) return { ok: true, token: null };

    const presented = tokenFrom(request, url);
    if (presented === null) return { ok: false, status: 401, body: UNAUTHORIZED };

    // A route that names a fine grant uses it; anything else keeps the
    // blanket grant for the method. `scope === undefined` means the route
    // asked for authentication only (the token collection, which filters its
    // rows instead) and must not be widened to a fine requirement here.
    const required = scope === undefined ? undefined : (fineScopeFor(url.pathname) ?? scope);
    const verdict = options.authority.authorize(presented, required, request.method ?? "GET");
    if (!verdict.ok) {
      return verdict.reason === "scope"
        ? { ok: false, status: 403, body: forbidden(required) }
        : { ok: false, status: 401, body: UNAUTHORIZED };
    }
    attachToken(request, verdict.token);
    return { ok: true, token: verdict.token };
  };

  const deny = (response: ServerResponse, outcome: AuthOutcome): boolean => {
    if (outcome.ok) return false;
    send(response, outcome.status, outcome.body);
    return true;
  };

  return {
    require: requireAuth,
    deny,
    guard(request, response, url, scope) {
      return !deny(response, requireAuth(request, url, scope));
    },
  };
}

/** The public state route; mounted above the blanket guard. */
export const AUTH_STATUS_PATH = "/api/auth/status";

/** The slice of the token store the status route counts. `TokenStore` fits. */
export interface AuthStatusTokenStore {
  list(): readonly ApiToken[];
  now(): string;
}

export interface AuthStatusDeps {
  readonly auth: AuthGuard;
  /** The same `auth.enabled` switch the guard reads, per request. */
  readonly enabled: boolean | (() => boolean);
  readonly tokens: AuthStatusTokenStore;
}

/** One row per token, never one per field: counts only. */
export interface TokenCensus {
  readonly active: number;
  readonly expired: number;
  readonly revoked: number;
}

/**
 * Categorises every row against the store's own clock. A revoked row is
 * revoked even if it also expired; an unreadable expiry fails closed as
 * expired, the same rule verification applies.
 */
export function tokenCensus(tokens: readonly ApiToken[], now: string): TokenCensus {
  const at = Date.parse(now);
  let active = 0;
  let expired = 0;
  let revoked = 0;

  for (const token of tokens) {
    if (token.revokedAt !== null) {
      revoked += 1;
      continue;
    }
    if (token.expiresAt === null) {
      active += 1;
      continue;
    }
    const expiresAt = Date.parse(token.expiresAt);
    if (!Number.isFinite(expiresAt) || expiresAt <= at) {
      expired += 1;
    } else {
      active += 1;
    }
  }

  return { active, expired, revoked };
}

export function enabledNow(value: boolean | (() => boolean)): boolean {
  return typeof value === "function" ? value() : value;
}

/**
 * `GET /api/auth/status`: the guard's state, answerable before a client knows
 * whether it needs a key.
 *
 * It is mounted above the blanket guard for that reason. A caller with no
 * token gets `authenticated: false` and `anonymous`; a valid token gets its own
 * actor and grants. Nothing here identifies a token the caller does not own:
 * the census is counts only, and only for a caller holding the `tokens` fine
 * scope (the only grant that may enumerate other clients' rows). With the
 * switch off there is no identity, so the actor is `ui:local` and the census
 * is `null`.
 *
 * `scope` is the blanket grant this request used — `read` for a GET — and
 * `null` when authentication is off or the caller is not authenticated.
 */
export function handleAuthStatus(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  deps: AuthStatusDeps,
): boolean {
  if (path !== AUTH_STATUS_PATH) return false;
  if (!requireMethod(request, response, ["GET"])) return true;

  if (!enabledNow(deps.enabled)) {
    send(response, 200, {
      enabled: false,
      authenticated: false,
      actor: LOCAL_ACTOR,
      scope: null,
      scopes: [],
      tokens: null,
    });
    return true;
  }

  const outcome = deps.auth.require(request, url);
  if (!outcome.ok || outcome.token === null) {
    send(response, 200, {
      enabled: true,
      authenticated: false,
      actor: ANONYMOUS_ACTOR,
      scope: null,
      scopes: [],
      tokens: null,
    });
    return true;
  }

  const token = outcome.token;
  send(response, 200, {
    enabled: true,
    authenticated: true,
    actor: actorOfToken(token),
    scope: coarseScope(method),
    scopes: token.scopes,
    tokens: token.scopes.includes("tokens")
      ? tokenCensus(deps.tokens.list(), deps.tokens.now())
      : null,
  });
  return true;
}
