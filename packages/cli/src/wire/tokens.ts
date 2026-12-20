/** API tokens, their scopes and the auth status a caller can read without a key. */

/**
 * Token routes. Mirrors `packages/server/src/tokens.ts` and
 * `packages/core/src/auth/types.ts`. A listable `TokenView` never carries the
 * secret or the hash; only `TokenIssuedResponse` does, once.
 */
export type TokenScopeView =
  | "read"
  | "write"
  | "logs"
  | "settings"
  | "plugins"
  | "tokens";

export interface TokenView {
  id: string;
  name: string;
  /** The visible part of the plaintext, safe to list. */
  prefix: string;
  scopes: TokenScopeView[];
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

/** `GET /api/auth/status`: the switch and the caller, without needing a key to ask. */
export interface AuthStatusResponse {
  enabled: boolean;
  authenticated: boolean;
  actor: string;
  scope: TokenScopeView | null;
  scopes: TokenScopeView[];
  /** Counts only, and only to a caller who may enumerate; null otherwise. */
  tokens: { active: number; expired: number; revoked: number } | null;
}

export interface TokensResponse {
  tokens: TokenView[];
  /** `own` means the answer was filtered to the caller's row, not a full list. */
  scope: "own" | "all";
}

export interface TokenResponse {
  token: TokenView;
}

export interface TokenScopeDefinitionView {
  name: TokenScopeView;
  kind: "blanket" | "fine";
  group: string;
  summary: string;
}

export interface TokenScopesResponse {
  scopes: string[];
  definitions: TokenScopeDefinitionView[];
}

/** The only response shape that carries the plaintext, and only at mint time. */
export interface TokenIssuedResponse {
  token: TokenView;
  secret: string;
  shownOnce: true;
  notice: string;
}
