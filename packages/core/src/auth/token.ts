/**
 * The wire format of a token, and the two primitives that touch it.
 *
 * `fbk_<12 hex>_<43 base64url>`: the product name, then a prefix that finds
 * one row without a scan, then 32 random bytes. The prefix is public by design
 * — listing shows it — and the rest never leaves the minting response and the
 * request that presents it.
 *
 * At rest the store keeps sha256 of the whole string. That is enough because
 * the secret is 256 random bits: there is nothing to guess, so a slow hash
 * would only make every request slower. The comparison is still constant time,
 * so a wrong token cannot be narrowed by watching the clock.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const PRODUCT = "fbk";
const PREFIX_HEX_LENGTH = 12; // from 6 random bytes
const PREFIX_BYTES = PREFIX_HEX_LENGTH / 2;
const SECRET_BYTES = 32; // 43 base64url characters
const SECRET_LENGTH = 43;
const MAX_TOKEN_LENGTH = PRODUCT.length + 1 + PREFIX_HEX_LENGTH + 1 + SECRET_LENGTH;

const TOKEN_PATTERN = new RegExp(
  `^(${PRODUCT}_[0-9a-f]{${PREFIX_HEX_LENGTH}})_[A-Za-z0-9_-]{${SECRET_LENGTH}}$`,
);

/**
 * A fixed well-formed token that was never issued. An unknown prefix is
 * compared against this hash, so the no-row path performs the same hash and
 * the same constant-time compare as the row path.
 */
const NEVER_ISSUED = `${PRODUCT}_${"0".repeat(PREFIX_HEX_LENGTH)}_${"0".repeat(SECRET_LENGTH)}`;
export const DUMMY_HASH = createHash("sha256").update(NEVER_ISSUED, "utf8").digest("hex");

export function newPrefix(): string {
  return `${PRODUCT}_${randomBytes(PREFIX_BYTES).toString("hex")}`;
}

/**
 * Parses a presented token. The length check runs before the pattern so a
 * megabyte-long `?apikey=` is rejected without being hashed or scanned.
 */
export function parseToken(presented: unknown): { prefix: string; token: string } | null {
  if (typeof presented !== "string" || presented.length !== MAX_TOKEN_LENGTH) return null;
  const match = TOKEN_PATTERN.exec(presented);
  if (match === null) return null;
  return { prefix: match[1] ?? "", token: presented };
}

export function composeToken(prefix: string, secret: string): string {
  return `${prefix}_${secret}`;
}

export function newSecret(): string {
  return randomBytes(SECRET_BYTES).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * Constant-time equality for two hex digests.
 *
 * Length is checked first and a comparison still runs on the mismatch, so the
 * branch is the only thing an observer can measure — and it reveals nothing,
 * because both sides are sha256 hex (always 64 characters). The secret itself
 * never reaches this function; only its digest does.
 */
export function hashesMatch(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) {
    timingSafeEqual(a, a);
    return false;
  }
  return timingSafeEqual(a, b);
}
