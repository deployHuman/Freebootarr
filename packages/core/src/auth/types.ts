/**
 * The token vocabulary: scopes, the listable shape of a token, and the result
 * of a verification.
 *
 * A token's plaintext appears in exactly one value — `IssuedToken.secret`, the
 * return of `TokenStore.create` — and in no record this module hands out
 * afterwards. The listable `ApiToken` carries `prefix`, never the hash and
 * never the secret, so a caller cannot print one by accident.
 */

/**
 * The grant vocabulary.
 *
 * `read` and `write` are **blanket** grants: they admit any route the method
 * allows. `logs`, `settings`, `plugins` and `tokens` are **fine** grants: each
 * admits the routes of one area, reads and writes alike. A fine scope is not a
 * narrower spelling of `read`/`write`; it is an independent grant, so a token
 * holding `read` and `logs` may read logs and read any other route, but it may
 * not revoke another client's token, because that is an object rule the
 * `tokens` scope owns.
 */
export const TOKEN_SCOPES = ["read", "write", "logs", "settings", "plugins", "tokens"] as const;

export type TokenScope = (typeof TOKEN_SCOPES)[number];

/** The two grants that admit every route, split by method. */
export type BlanketScope = "read" | "write";

/** A grant that admits one area of the API. */
export type FineScope = Exclude<TokenScope, BlanketScope>;

export type TokenScopeKind = "blanket" | "fine";

/**
 * One entry of the published vocabulary: what a picker needs to group scopes
 * without hardcoding the two blanket names it was born with.
 */
export interface TokenScopeDefinition {
  readonly name: TokenScope;
  readonly kind: TokenScopeKind;
  /** The routes the grant covers; `all` for the blanket grants. */
  readonly group: string;
  readonly summary: string;
}

/**
 * Metadata keyed by the vocabulary itself, so the type requires an entry for
 * every scope and no second list can drift: `TOKEN_SCOPES` is the only place a
 * name is declared.
 */
const SCOPE_META: Readonly<Record<TokenScope, Omit<TokenScopeDefinition, "name">>> = {
  read: { kind: "blanket", group: "all", summary: "Read every route. Implied by write." },
  write: { kind: "blanket", group: "all", summary: "Read and write every route. Implies read." },
  logs: { kind: "fine", group: "logs", summary: "Read and write the log routes." },
  settings: { kind: "fine", group: "settings", summary: "Read and write the settings routes." },
  plugins: { kind: "fine", group: "plugins", summary: "Read and control the plugin routes." },
  tokens: {
    kind: "fine",
    group: "tokens",
    summary: "List and revoke tokens other than the caller's own.",
  },
};

export const TOKEN_SCOPE_DEFINITIONS: readonly TokenScopeDefinition[] = TOKEN_SCOPES.map(
  (name) => ({ name, ...SCOPE_META[name] }),
);

export function isTokenScope(value: unknown): value is TokenScope {
  return typeof value === "string" && (TOKEN_SCOPES as readonly string[]).includes(value);
}

/** GET and HEAD read; every other method writes. One home for that mapping. */
export function blanketScopeFor(method: string): BlanketScope {
  return method === "GET" || method === "HEAD" ? "read" : "write";
}

/**
 * The scope decision, default deny.
 *
 * A route names either a blanket grant or a fine one:
 *
 * - a blanket `read` is granted by `read` or `write`; `write` only by `write`,
 *   because a client that may change a record but cannot read it back is one
 *   nobody would keep;
 * - a fine grant is granted by the fine scope itself **or** by the blanket
 *   grant for the request method (`read` for GET/HEAD, `write` otherwise).
 *
 * The blanket fallback is the compatibility rule, not a convenience: every
 * token minted before the fine vocabulary existed holds only `read` and/or
 * `write`, and an old `read` token must still read `/api/settings` while an old
 * `write` token must still change it. Fine scopes narrow nothing retroactively;
 * they add a way to grant one area without granting the rest.
 *
 * An unrecognised *required* scope is a refusal and an unrecognised scope
 * stored on a token grants nothing: a typo in either direction closes the door
 * instead of opening it.
 */
export function hasScope(
  scopes: readonly string[],
  required: string,
  method = "GET",
): boolean {
  if (!isTokenScope(required)) return false;
  if (scopes.includes(required)) return true;
  if (required === "read") return scopes.includes("write");
  if (required === "write") return false;

  const blanket = blanketScopeFor(method);
  if (scopes.includes(blanket)) return true;
  // write implies read on a GET/HEAD route, exactly as it does for a blanket
  // read requirement.
  return blanket === "read" && scopes.includes("write");
}

/** A token as it may be listed: identification and timestamps, never the hash. */
export interface ApiToken {
  readonly id: string;
  readonly name: string;
  /** The visible part of the plaintext, safe to list and to log. */
  readonly prefix: string;
  readonly scopes: readonly TokenScope[];
  readonly createdAt: string;
  readonly expiresAt: string | null;
  readonly revokedAt: string | null;
  readonly lastUsedAt: string | null;
}

export interface IssuedToken {
  readonly token: ApiToken;
  /**
   * The full bearer string, prefix included. This is the only time it exists
   * outside the caller's hand; the store keeps its sha256.
   */
  readonly secret: string;
}

export interface CreateTokenInput {
  readonly name: string;
  readonly scopes: readonly string[];
  /** ISO timestamp; absent or null means the token does not expire. */
  readonly expiresAt?: string | null;
}

/**
 * Why a token was refused. `scope` is separate because it is an authorisation
 * answer about a *valid* token, not an authentication failure; a route maps it
 * to 403 and every other reason to the same 401.
 */
export type TokenDenialReason = "malformed" | "unknown" | "revoked" | "expired" | "scope";

export type VerifyResult =
  | { readonly ok: true; readonly token: ApiToken }
  | { readonly ok: false; readonly reason: Exclude<TokenDenialReason, "scope"> };

export type AuthorizeResult =
  | { readonly ok: true; readonly token: ApiToken }
  | { readonly ok: false; readonly reason: TokenDenialReason };

export type AuthErrorReason = "invalid-name" | "invalid-scope" | "invalid-expiry";

/** A refusal to create a token, with the field at fault named in the message. */
export class AuthError extends Error {
  readonly reason: AuthErrorReason;

  constructor(reason: AuthErrorReason, message: string) {
    super(message);
    this.name = "AuthError";
    this.reason = reason;
  }
}
