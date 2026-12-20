/**
 * Token routes: the only way to mint, list and revoke an API token.
 *
 * The core `TokenStore` does the work; this module is the HTTP shape and the
 * authorisation decision, and nothing else. A router module like
 * `providers.ts`: `handleTokens` returns true when it handled the request and
 * false otherwise.
 *
 * ## The plaintext exists once
 *
 * `POST /api/tokens` returns the bearer string in `secret`, beside
 * `shownOnce: true`. No other answer, event payload or log line ever carries
 * it: the store keeps sha256, `GET /api/tokens` returns the listable
 * `ApiToken` (prefix, never the hash), and this module emits no log line at
 * all. The issuance event the store appends records the id, the name and the
 * prefix. A lost secret is replaced by revoking and minting again; there is no
 * read-back, on purpose.
 *
 * ## Bootstrap while the guard is on
 *
 * A fresh install with `auth.enabled` on has no token, so a guard in front of
 * every route would leave the mint route unreachable: the operator would have
 * to turn the switch off, mint, and turn it on again, and the settings route
 * that flips the switch is itself guarded. So this router is mounted
 * **before** the app's `/api/` guard, and it applies the same guard itself,
 * with one exception.
 *
 * `POST /api/tokens` is allowed without a credential only when **all three**
 * hold:
 *
 * 1. the request arrives from a loopback address;
 * 2. it carries no credential at all — a presented `Authorization`,
 *    `X-Api-Key` or `?apikey=` is always checked and never ignored;
 * 3. no live token exists: every row is revoked or expired.
 *
 * The first token is therefore minted by the operator at the machine, the
 * window closes the moment one live token exists, and revoking every token
 * deliberately reopens it as the documented recovery path — the alternative
 * (file surgery on the database) is worse. Everything outside that window is
 * refused by the same guard every other route uses, with the same 401/403
 * bodies. If this router is ever mounted *after* the guard, nothing breaks
 * except the bootstrap: authenticated callers still mint, list and revoke.
 *
 * `GET /api/tokens/scopes` is public for the same reason: it is the constant
 * vocabulary, not a record and not state, and the first-mint page needs it
 * before any token exists.
 *
 * ## Scopes and object rules
 *
 * The route requirement is the fine grant `tokens`, admitted by that grant or
 * by the blanket grant for the method (`read` for GET/HEAD, `write` otherwise).
 * A token minted `read` before the fine vocabulary existed can still list its
 * own row, because listing asks for authentication only and filters the rows;
 * a token minted `write` can still mint and revoke its own row.
 *
 * Two object rules apply to the loaded row, not to the path:
 *
 * - `GET /api/tokens` returns every row only to a caller holding the `tokens`
 *   fine grant; everyone else gets their own row and a `scope: "own"` marker.
 *   Authentication alone admits the route, because a token may always see
 *   itself; `tokens` is what widens the answer, and the marker says which
 *   answer was given rather than filtering silently.
 * - `DELETE /api/tokens/:id` is refused with a 403 naming `tokens` unless the
 *   caller holds that fine grant or the id is the caller's own token. A token
 *   minted `read`+`logs` therefore cannot enumerate or revoke another client's
 *   token, and the refusal is the same whether the id exists or not — an
 *   ownership check must not become an existence oracle either.
 *
 * With the guard disabled every request is allowed and the actor is
 * `ui:local`, the same derivation every other write uses: no credential exists
 * to name.
 *
 * ## What this module never does
 *
 * It never selects the hash, never logs the presented token, and never echoes
 * a request body. Refusals are `HttpError`s, which the app turns into its
 * `{ error }` envelope; the store's `AuthError` becomes a 400 that names the
 * field and carries the `reason`. The object-rule refusal is logged with the
 * caller's prefix and the target id — a refusal nobody can see is a refusal
 * nobody can tune — but never with a secret or a hash.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  AuthError,
  TOKEN_SCOPES,
  TOKEN_SCOPE_DEFINITIONS,
  loggerFor,
  type ApiToken,
  type CreateTokenInput,
  type IssuedToken,
  type Logger,
  type TokenScope,
} from "@freebootarr/core";
import {
  LOCAL_ACTOR,
  actorOfToken,
  enabledNow,
  scopeRefusal,
  type AuthGuard,
  type AuthOutcome,
  type VerifiedToken,
} from "./auth.js";
import { HttpError, objectBody, readJson, requireMethod, send } from "./http.js";

/**
 * The slice of the core `TokenStore` this router needs.
 *
 * Declared structurally so a test can pass a stub, like `ProviderBackend`.
 * `TokenStore` satisfies it: `list` never selects the hash.
 */
export interface TokenStoreLike {
  /** The store's clock, so "live" is decided against the same instant it uses. */
  now(): string;
  list(): readonly ApiToken[];
  create(input: CreateTokenInput, actor: string): IssuedToken;
  revoke(id: string, actor: string): ApiToken | null;
}

export interface TokenDeps {
  readonly store: TokenStoreLike;
  /** The same guard the parent mounts; it owns credential extraction and 401/403. */
  readonly auth: AuthGuard;
  /**
   * The resolved `auth.enabled` switch. Passed in rather than read here: the
   * default lives in `config/` and composition passes it down. A function is
   * accepted so the bootstrap window and the disabled actor follow a switch
   * flipped at runtime, not the value captured at startup.
   */
  readonly enabled: boolean | (() => boolean);
  /** Defaults to the process root for the `auth` module. */
  readonly logger?: Logger;
}

/**
 * Who the guard admitted. The actor is the same derivation `callerOf` uses —
 * `token:<prefix>` for a verified token, `ui:local` when the guard is off — and
 * the token object carries the id and grants the object rules need.
 */
interface Admission {
  readonly actor: string;
  readonly token: VerifiedToken | null;
  readonly scopes: readonly TokenScope[];
}

type Admitted = Extract<AuthOutcome, { ok: true }>;

function admitted(outcome: Admitted): Admission {
  if (outcome.token === null) return { actor: LOCAL_ACTOR, token: null, scopes: [] };
  return {
    actor: actorOfToken(outcome.token),
    token: outcome.token,
    scopes: outcome.token.scopes,
  };
}

/** The first token on a fresh install, minted at the machine. */
const BOOTSTRAP_ACTOR = "bootstrap:loopback";

const LOOPBACK = /^(?:::1|::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}|127\.\d{1,3}\.\d{1,3}\.\d{1,3})$/;

function isLoopback(request: IncomingMessage): boolean {
  const address = request.socket.remoteAddress;
  return address !== undefined && LOOPBACK.test(address);
}

/**
 * Whether a credential was presented at all.
 *
 * Presence only, not parsing: the guard owns which location wins and what a
 * malformed header means. This exists so the bootstrap can tell "no token" from
 * "a bad token", and never treats the second as the first.
 */
function hasCredential(request: IncomingMessage, url: URL): boolean {
  const authorization = request.headers.authorization;
  if (typeof authorization === "string" && authorization.trim().length > 0) return true;

  const apiKey = request.headers["x-api-key"];
  if (typeof apiKey === "string" && apiKey.trim().length > 0) return true;
  if (Array.isArray(apiKey) && apiKey.some((value) => value.trim().length > 0)) return true;

  const query = url.searchParams.get("apikey");
  return query !== null && query.length > 0;
}

/** A live token is unrevoked and unexpired; an unreadable expiry is not live. */
function liveTokenCount(store: TokenStoreLike): number {
  const now = Date.parse(store.now());
  return store.list().filter((token) => {
    if (token.revokedAt !== null) return false;
    if (token.expiresAt === null) return true;
    const at = Date.parse(token.expiresAt);
    return Number.isFinite(at) && at > now;
  }).length;
}

/**
 * The one exception to "a token is required". It never consults the credential
 * itself; a presented one is the guard's to refuse.
 */
function bootstrapOpen(deps: TokenDeps, request: IncomingMessage, url: URL): boolean {
  if (!enabledNow(deps.enabled)) return false;
  if (hasCredential(request, url)) return false;
  if (!isLoopback(request)) return false;
  return liveTokenCount(deps.store) === 0;
}

/**
 * Applies the guard's requirement and returns who was admitted, or null when
 * the refusal was written. `scope` is the fine grant the route names; the
 * guard falls back to the method's blanket grant for tokens minted before the
 * fine vocabulary existed.
 */
function authorize(
  deps: TokenDeps,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  scope?: string,
): Admission | null {
  const outcome = deps.auth.require(request, url, scope);
  if (!outcome.ok) {
    deps.auth.deny(response, outcome);
    return null;
  }
  return admitted(outcome);
}

/**
 * The create path's authorisation: the `tokens` fine grant or a blanket
 * `write`, else the bootstrap window, else the guard's refusal. A read-only
 * token gets the guard's 403, not the bootstrap, because a credential was
 * presented.
 */
function authorizeCreate(
  deps: TokenDeps,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
): string | null {
  const outcome = deps.auth.require(request, url, "tokens");
  if (outcome.ok) return admitted(outcome).actor;
  if (bootstrapOpen(deps, request, url)) return BOOTSTRAP_ACTOR;
  deps.auth.deny(response, outcome);
  return null;
}

/**
 * The body is untrusted and the store validates every field; the cast states
 * that boundary instead of restating the rules here. A refusal becomes a 400
 * with the store's own message, which names a field and never a value.
 */
function issue(store: TokenStoreLike, raw: unknown, actor: string): IssuedToken {
  const body = objectBody(raw);
  try {
    return store.create(body as unknown as CreateTokenInput, actor);
  } catch (error) {
    if (error instanceof AuthError) {
      throw new HttpError(400, error.message, { reason: error.reason });
    }
    throw error;
  }
}

function tokenId(segment: string | undefined): string {
  if (segment === undefined || segment.length === 0) {
    throw new HttpError(400, "a token id is required", { field: "id" });
  }
  let id: string;
  try {
    id = decodeURIComponent(segment);
  } catch {
    throw new HttpError(400, "the token id is not valid percent-encoding", { field: "id" });
  }
  if (id.length === 0) throw new HttpError(400, "a token id is required", { field: "id" });
  return id;
}

/**
 * `GET /api/tokens`, `POST /api/tokens`, `GET /api/tokens/scopes` and
 * `DELETE /api/tokens/:id`.
 *
 * Everything under `/api/tokens` is this router's even when the shape is
 * unknown, so a typo gets an honest 404 instead of the parent's answer.
 */
export async function handleTokens(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  deps: TokenDeps,
): Promise<boolean> {
  if (path !== "/api/tokens" && !path.startsWith("/api/tokens/")) return false;

  if (path === "/api/tokens/scopes") {
    if (!requireMethod(request, response, ["GET"])) return true;
    // Public by design: a constant vocabulary, and the first-mint page needs
    // it before a token exists. The docstring explains the reasoning.
    // `scopes` stays a bare name list for the clients that predate the
    // metadata; `definitions` carries the kind/group a picker needs.
    send(response, 200, {
      scopes: TOKEN_SCOPES,
      definitions: TOKEN_SCOPE_DEFINITIONS,
    });
    return true;
  }

  if (path === "/api/tokens") {
    if (method === "GET") {
      // Authentication only on purpose: a token may always see itself. The
      // `tokens` fine grant widens the answer to every row; without it the
      // caller gets their own row and the marker says so.
      const caller = authorize(deps, request, response, url);
      if (caller === null) return true;

      const all = caller.token === null || caller.scopes.includes("tokens");
      const tokens = all
        ? deps.store.list()
        : deps.store.list().filter((token) => token.id === caller.token?.id);
      send(response, 200, { tokens, scope: all ? "all" : "own" });
      return true;
    }

    if (method === "POST") {
      const actor = authorizeCreate(deps, request, response, url);
      if (actor === null) return true;
      const issued = issue(deps.store, await readJson(request), actor);
      // The only response that ever contains `issued.secret`.
      send(response, 201, {
        token: issued.token,
        secret: issued.secret,
        shownOnce: true,
        notice: "store this secret now; it is not retrievable again",
      });
      return true;
    }

    requireMethod(request, response, ["GET", "POST"]);
    return true;
  }

  const tokenPath = /^\/api\/tokens\/([^/]+)$/.exec(path);
  if (tokenPath === null) throw new HttpError(404, "not found");

  if (!requireMethod(request, response, ["DELETE"])) return true;

  const id = tokenId(tokenPath[1]);
  const caller = authorize(deps, request, response, url, "tokens");
  if (caller === null) return true;

  // The object rule: `tokens` may name any row; a blanket `write` token may
  // name only itself. The refusal comes before the row is loaded, so a caller
  // without the grant cannot use the answer to learn whether an id exists.
  if (caller.token !== null && !caller.scopes.includes("tokens") && id !== caller.token.id) {
    (deps.logger ?? loggerFor("auth")).warn(
      "token revocation refused: the caller does not hold the tokens grant",
      {
        reason: "scope",
        required: "tokens",
        tokenId: caller.token.id,
        prefix: caller.token.prefix,
        targetId: id,
      },
    );
    send(response, 403, scopeRefusal("tokens"));
    return true;
  }

  const token = deps.store.revoke(id, caller.actor);
  if (token === null) {
    throw new HttpError(404, `token ${id} does not exist`, { tokenId: id });
  }
  send(response, 200, { token });
  return true;
}
