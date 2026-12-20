/**
 * One torrent info hash, one spelling.
 *
 * A v1 btih is a 20-byte SHA-1 written as 40 hex characters, or as 32 base32
 * characters naming the same bytes. A v2 btmh is a 32-byte SHA-256 written as
 * 64 hex, wrapped in a multihash (`1220` prefix). Every adapter used to carry
 * its own anchored pattern for those shapes, so one client's valid id was
 * another client's rejection. The recognition rules live here once and each
 * adapter passes the id lengths its client actually speaks.
 *
 * This is the **strict** form, because the value becomes an id that is sent to
 * a client: surrounding whitespace is trimmed and case is folded, and nothing
 * else. `search/identity.ts`'s `normaliseInfoHash` is the lenient comparison
 * form on purpose — it strips separators so two indexers naming one swarm
 * compare equal — and its job is metadata matching, not naming a job in a
 * client. The two contracts differ, so they remain two functions.
 */

/** The hex lengths a client can name: v1 SHA-1 is 40, v2 SHA-256 is 64. */
export type InfoHashLength = 40 | 64;

/** The ids a v1-only client speaks (Deluge, Transmission, rTorrent). */
export const V1_INFO_HASH_LENGTHS: readonly InfoHashLength[] = [40];

/** The ids a client that holds v2 torrents speaks (qBittorrent, aria2). */
export const INFO_HASH_LENGTHS: readonly InfoHashLength[] = [40, 64];

const V2_INFO_HASH_LENGTHS: readonly InfoHashLength[] = [64];

const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const BASE32_BTIH = /^[a-z2-7]{32}$/;
const HEX = /^[0-9a-f]+$/;

/** Fold a 32-character base32 btih to its 40-hex form; null if it is not one. */
export function base32ToHex(value: string): string | null {
  if (value.length !== 32) return null;
  let bits = 0;
  let accumulator = 0;
  let hex = "";
  for (const character of value.toLowerCase()) {
    const index = BASE32_ALPHABET.indexOf(character);
    if (index < 0) return null;
    accumulator = (accumulator << 5) | index;
    bits += 5;
    while (bits >= 8) {
      bits -= 8;
      hex += ((accumulator >>> bits) & 0xff).toString(16).padStart(2, "0");
    }
  }
  return hex.length === 40 ? hex : null;
}

/**
 * The one spelling of an info hash: lower-case hex of an accepted length.
 *
 * A 32-character base32 value folds to its 40-hex form, so it is accepted only
 * when 40 is one of `lengths`. Anything else — a shorter or longer hex string,
 * a base32 value whose folding fails, text that is not a hash — is null.
 */
export function normaliseTorrentHash(
  value: unknown,
  lengths: readonly InfoHashLength[] = INFO_HASH_LENGTHS,
): string | null {
  if (typeof value !== "string") return null;
  const lower = value.trim().toLowerCase();
  if (lengths.includes(40) && BASE32_BTIH.test(lower)) return base32ToHex(lower);
  if (!HEX.test(lower)) return null;
  const v1 = lengths.includes(40) && lower.length === 40;
  const v2 = lengths.includes(64) && lower.length === 64;
  return v1 || v2 ? lower : null;
}

function hashFromXt(xt: string, lengths: readonly InfoHashLength[]): string | null {
  const value = xt.trim().toLowerCase();
  if (value.startsWith("urn:btih:")) {
    // `btih` is the v1 name by definition; a 64-hex value there is not a btih.
    if (!lengths.includes(40)) return null;
    return normaliseTorrentHash(value.slice("urn:btih:".length), V1_INFO_HASH_LENGTHS);
  }
  if (value.startsWith("urn:btmh:")) {
    if (!lengths.includes(64)) return null;
    const rest = value.slice("urn:btmh:".length);
    // Multihash wraps SHA-256 in 0x12 (sha2-256) + 0x20 (32 bytes).
    const hash = rest.startsWith("1220") ? rest.slice(4) : rest;
    return normaliseTorrentHash(hash, V2_INFO_HASH_LENGTHS);
  }
  return null;
}

/**
 * The info hash a magnet names; a URL add leaves none behind.
 *
 * `lengths` filters what the caller's client can name: rTorrent's `d.hash` is
 * a v1 hash, so it passes `V1_INFO_HASH_LENGTHS` and a v2-only magnet yields
 * null instead of a 64-hex id the daemon would never accept.
 */
export function infoHashFromMagnet(
  link: string,
  lengths: readonly InfoHashLength[] = INFO_HASH_LENGTHS,
): string | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== "magnet:") return null;
  for (const xt of url.searchParams.getAll("xt")) {
    const hash = hashFromXt(xt, lengths);
    if (hash !== null) return hash;
  }
  return null;
}
