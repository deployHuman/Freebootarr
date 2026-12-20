/**
 * API tokens. Mirrors `packages/core/src/auth/types.ts` as the server
 * serialises it: the listable shape never carries the hash, and only the
 * create response carries `secret`.
 */
/**
 * The scope vocabulary. `read` and `write` are blanket grants that predate the
 * fine ones; a fine grant admits its own area and nothing else.
 */
export type TokenScope = "read" | "write" | "logs" | "settings" | "plugins" | "tokens";

export interface ApiTokenView {
  id: string;
  name: string;
  prefix: string;
  scopes: TokenScope[];
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

export interface TokenScopeDefinition {
  name: TokenScope;
  kind: "blanket" | "fine";
  group: string;
  summary: string;
}

/** `GET /api/auth/status`: the switch and the caller, without needing a key to ask. */
export interface AuthStatusResponse {
  enabled: boolean;
  authenticated: boolean;
  actor: string;
  scope: TokenScope | null;
  scopes: TokenScope[];
  /** Counts only, and only to a caller who may enumerate; null otherwise. */
  tokens: { active: number; expired: number; revoked: number } | null;
}

export interface TokensResponse {
  tokens: ApiTokenView[];
  /** `own` means the rows were filtered to the caller; `all` needs the `tokens` grant. */
  scope: "own" | "all";
}

export interface TokenScopesResponse {
  scopes: TokenScope[];
  definitions: TokenScopeDefinition[];
}

/** The one response that carries plaintext, once. Nothing reads it back. */
export interface IssuedTokenResponse {
  token: ApiTokenView;
  secret: string;
  shownOnce: boolean;
  notice: string;
}
