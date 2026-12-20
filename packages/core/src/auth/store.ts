/**
 * The token record.
 *
 * A token has two halves on purpose: a public prefix that finds one row, and a
 * secret that is only ever compared. The row stores sha256 of the whole
 * string, so a copy of the database cannot be replayed, and `list`/`get` never
 * select the hash at all — the safe shape is the only one they know how to
 * return.
 *
 * Verification is deliberately uncached. One indexed lookup per request is
 * cheap; a cache is the thing that would let a revoked token keep working
 * until a TTL expired, which is the wrong direction for a deny.
 *
 * `last_used_at` is write-coalesced: it is diagnostics, and writing it on every
 * request would turn every read into a write against the single SQLite writer.
 * It is allowed to be one window stale — revocation and expiry are never stale,
 * because they are read from the row on every verification.
 *
 * This module is the rules, not the storage: the statements live in
 * `persist/auth.ts`, and nothing below reaches the connection directly. The
 * scope check at the read boundary stays here because it is policy.
 */

import { randomUUID } from "node:crypto";
import { CONFIG } from "../config/index.js";
import { appendEvent } from "../events/stream.js";
import { EVENT_TYPE } from "../events/types.js";
import type { Logger } from "../logs/logger.js";
import { loggerFor } from "../logs/root.js";
import {
  insertToken,
  markTokenRevoked,
  selectToken,
  selectTokenByPrefix,
  selectTokens,
  touchTokenLastUsed,
  type PublicTokenRow,
  type TokenRow,
} from "../persist/auth.js";
import {
  DUMMY_HASH,
  composeToken,
  hashToken,
  hashesMatch,
  newPrefix,
  newSecret,
  parseToken,
} from "./token.js";
import {
  AuthError,
  TOKEN_SCOPES,
  hasScope,
  isTokenScope,
  type ApiToken,
  type AuthorizeResult,
  type CreateTokenInput,
  type IssuedToken,
  type TokenDenialReason,
  type TokenScope,
  type VerifyResult,
} from "./types.js";

export interface TokenStoreOptions {
  /** Millisecond clock; a test advances it to cross an expiry or the coalescing window. */
  readonly clock?: () => number;
  /** Defaults to `CONFIG.auth.lastUsedCoalesceMs.default`. */
  readonly lastUsedCoalesceMs?: number;
  /** Defaults to the process root for the `auth` module. */
  readonly logger?: Logger;
}

const MAX_NAME_LENGTH = 200;
const PREFIX_ATTEMPTS = 5;

/**
 * Input hashed for a presented value that is not a token at all, so the
 * malformed path still pays one hash and one constant-time compare.
 */
const MALFORMED_INPUT = "freebootarr:malformed-token";

function scopesOf(stored: unknown): TokenScope[] {
  let parsed: unknown = stored;
  if (typeof stored === "string") {
    try {
      parsed = JSON.parse(stored);
    } catch {
      parsed = [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  // The stored order is not trusted, and a scope this build does not know
  // grants nothing — filtering is the default-deny rule at the read boundary.
  return TOKEN_SCOPES.filter((scope) => parsed.includes(scope));
}

function toToken(row: PublicTokenRow): ApiToken {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scopes: scopesOf(row.scopes_json),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    lastUsedAt: row.last_used_at,
  };
}

function validateName(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new AuthError("invalid-name", "name must be a non-empty string");
  }
  const name = value.trim();
  if (name.length > MAX_NAME_LENGTH) {
    throw new AuthError("invalid-name", `name must be at most ${MAX_NAME_LENGTH} characters`);
  }
  return name;
}

function validateScopes(value: unknown): TokenScope[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new AuthError(
      "invalid-scope",
      `scopes must be a non-empty array of ${TOKEN_SCOPES.join(", ")}`,
    );
  }
  const scopes: TokenScope[] = [];
  for (const scope of value) {
    if (!isTokenScope(scope)) {
      throw new AuthError("invalid-scope", `scopes contains an unknown scope: ${String(scope)}`);
    }
    if (!scopes.includes(scope)) scopes.push(scope);
  }
  return scopes;
}

function validateExpiry(value: unknown, nowMs: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new AuthError("invalid-expiry", "expiresAt must be an ISO timestamp or null");
  }
  const at = Date.parse(value);
  if (!Number.isFinite(at)) {
    throw new AuthError("invalid-expiry", "expiresAt is not a valid timestamp");
  }
  if (at <= nowMs) {
    throw new AuthError("invalid-expiry", "expiresAt must be in the future");
  }
  return new Date(at).toISOString();
}

function requiredActor(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError("actor must be a non-empty string");
  }
  return value.trim();
}

function isPrefixCollision(error: unknown): boolean {
  return (
    error instanceof Error && /UNIQUE constraint failed: api_tokens\.prefix/.test(error.message)
  );
}

export class TokenStore {
  private readonly clock: () => number;
  private readonly coalesceMs: number;
  private readonly logger: Logger;

  constructor(options: TokenStoreOptions = {}) {
    this.clock = options.clock ?? Date.now;
    this.coalesceMs = options.lastUsedCoalesceMs ?? CONFIG.auth.lastUsedCoalesceMs.default;
    if (!Number.isFinite(this.coalesceMs) || this.coalesceMs < 0) {
      throw new RangeError("lastUsedCoalesceMs must be a non-negative finite number");
    }
    this.logger = options.logger ?? loggerFor("auth");
  }

  /** The store's clock, so a route can explain an expiry against the same instant. */
  now(): string {
    return new Date(this.clock()).toISOString();
  }

  /**
   * Mints a token. The returned `secret` is the only copy that will ever exist:
   * the row keeps its sha256, and no later call can reconstruct it.
   */
  create(input: CreateTokenInput, actor: string): IssuedToken {
    const by = requiredActor(actor);
    const name = validateName(input?.name);
    const scopes = validateScopes(input?.scopes);
    const createdAt = this.now();
    const expiresAt = validateExpiry(input?.expiresAt, this.clock());
    const id = randomUUID();

    for (let attempt = 1; attempt <= PREFIX_ATTEMPTS; attempt += 1) {
      const prefix = newPrefix();
      const secret = composeToken(prefix, newSecret());
      try {
        insertToken({
          id,
          name,
          prefix,
          hash: hashToken(secret),
          scopesJson: JSON.stringify(scopes),
          createdAt,
          expiresAt,
          revokedAt: null,
          lastUsedAt: null,
        });
      } catch (error) {
        // A prefix collision is a 48-bit accident; a second draw is cheaper
        // than a longer prefix on every token.
        if (attempt < PREFIX_ATTEMPTS && isPrefixCollision(error)) continue;
        throw error;
      }

      const token = this.get(id);
      if (token === null) throw new Error("token row vanished immediately after insert");

      appendEvent({
        type: EVENT_TYPE.authTokenCreated,
        actor: by,
        at: createdAt,
        payload: { id, name, prefix, scopes, expiresAt },
      });
      return { token, secret };
    }

    throw new Error("could not allocate a unique token prefix");
  }

  /** Every token, newest first. The hash is never selected. */
  list(): ApiToken[] {
    return selectTokens().map(toToken);
  }

  get(id: string): ApiToken | null {
    const row = selectToken(id);
    return row === undefined ? null : toToken(row);
  }

  /** Revocation is one-way; a second call returns the row without changing it. */
  revoke(id: string, actor: string): ApiToken | null {
    const by = requiredActor(actor);
    const at = this.now();
    const changed = markTokenRevoked(id, at);

    const token = this.get(id);
    if (token === null) return null;

    if (changed > 0) {
      appendEvent({
        type: EVENT_TYPE.authTokenRevoked,
        actor: by,
        at,
        payload: { id: token.id, name: token.name, prefix: token.prefix },
      });
    }
    return token;
  }

  /**
   * Checks a presented token.
   *
   * Every failure returns a reason for the log and nothing for the caller to
   * tell apart: a malformed string, an unknown prefix, a wrong secret, an
   * expired row and a revoked row all take the same hash-and-compare path, and
   * the route above them answers with one 401 body.
   */
  verify(presented: string): VerifyResult {
    const at = this.clock();
    const parsed = parseToken(presented);
    const digest = hashToken(parsed === null ? MALFORMED_INPUT : parsed.token);
    const row = parsed === null ? undefined : selectTokenByPrefix(parsed.prefix);
    const matches = hashesMatch(digest, row?.hash ?? DUMMY_HASH);

    if (parsed === null || row === undefined || !matches) {
      const reason = parsed === null ? "malformed" : "unknown";
      this.reject(reason, parsed?.prefix ?? null);
      return { ok: false, reason };
    }

    const token = toToken(row);

    if (token.revokedAt !== null) {
      this.reject("revoked", token.prefix, token.id);
      return { ok: false, reason: "revoked" };
    }

    const expiresAt = token.expiresAt === null ? null : Date.parse(token.expiresAt);
    // An unreadable expiry fails closed rather than granting a token forever.
    if (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= at)) {
      this.reject("expired", token.prefix, token.id);
      return { ok: false, reason: "expired" };
    }

    this.touch(row, at);
    return { ok: true, token };
  }

  /**
   * Verify, then apply the scope rule. `required` is a scope name from the
   * route; `method` decides which blanket grant admits a fine scope.
   */
  authorize(presented: string, required?: string, method = "GET"): AuthorizeResult {
    const verified = this.verify(presented);
    if (!verified.ok) return verified;

    if (required !== undefined && !hasScope(verified.token.scopes, required, method)) {
      this.logger.warn("token refused: the required scope is not granted", {
        reason: "scope",
        required,
        method,
        tokenId: verified.token.id,
        prefix: verified.token.prefix,
      });
      return { ok: false, reason: "scope" };
    }
    return verified;
  }

  /**
   * Records a refusal with its reason and never with the presented value: the
   * prefix identifies which token was meant, which is what an operator needs,
   * and it is public anyway.
   */
  private reject(
    reason: Exclude<TokenDenialReason, "scope">,
    prefix: string | null,
    tokenId?: string,
  ): void {
    this.logger.warn("token rejected", {
      reason,
      ...(prefix === null ? {} : { prefix }),
      ...(tokenId === undefined ? {} : { tokenId }),
    });
  }

  /**
   * Writes `last_used_at` at most once per coalescing window. The UPDATE is
   * guarded rather than read-then-write so two requests racing on the same
   * token cannot both decide the row is old and both write.
   */
  private touch(row: TokenRow, at: number): void {
    const lastUsed = row.last_used_at === null ? null : Date.parse(row.last_used_at);
    if (lastUsed !== null && Number.isFinite(lastUsed) && at - lastUsed < this.coalesceMs) return;

    touchTokenLastUsed(
      row.id,
      new Date(at).toISOString(),
      new Date(at - this.coalesceMs).toISOString(),
    );
  }
}
