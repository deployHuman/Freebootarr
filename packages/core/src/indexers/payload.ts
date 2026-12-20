/**
 * What a fetched payload actually is, from its first bytes.
 *
 * Two adapters download a link and have to decide, before parsing anything,
 * whether the site handed them the file they asked for or an HTML page wearing
 * a 200. They each grew their own copy of that decision and the copies
 * disagreed: one accepted any window containing `<nzb`, the other first
 * required the XML declaration or the `<nzb` opening tag, so the same payload
 * was a torrent to one adapter and an error page to the other.
 *
 * One rule, here, because "is this a torrent" and "is this an nzb" are facts
 * about bytes and not about a site.
 */

/** A torrent's first bytes are its bencoded announce key. */
const TORRENT_PREFIX = new TextEncoder().encode("d8:announce");

/** How much of the head to read before deciding. Enough for a declaration and
 *  a root element; small enough that a 2 GB download is not read to judge it. */
const SNIFF_BYTES = 512;

export function startsWithBytes(bytes: Uint8Array, prefix: Uint8Array): boolean {
  if (bytes.byteLength < prefix.byteLength) return false;
  for (let index = 0; index < prefix.byteLength; index += 1) {
    if (bytes[index] !== prefix[index]) return false;
  }
  return true;
}

/** EF BB BF: a UTF-8 byte-order mark, which is three bytes, not one character. */
const BOM = [0xef, 0xbb, 0xbf] as const;

/**
 * The head of a payload as text, with a byte-order mark and leading space gone.
 *
 * The BOM is dropped as **bytes**, before decoding: both copies this replaces
 * tested `toString("latin1")` output for `\uFEFF`, and latin1 renders those
 * three bytes as "ï»¿", so neither ever stripped one. A latent bug is exactly
 * what a duplicated rule hides — one copy cannot disagree with itself.
 */
function headOf(bytes: Uint8Array): string {
  let start = 0;
  if (bytes[0] === BOM[0] && bytes[1] === BOM[1] && bytes[2] === BOM[2]) start = BOM.length;
  return Buffer.from(bytes.subarray(start, start + SNIFF_BYTES))
    .toString("latin1")
    .trimStart();
}

export function looksLikeTorrent(bytes: Uint8Array): boolean {
  return startsWithBytes(bytes, TORRENT_PREFIX);
}

export function looksLikeNzb(bytes: Uint8Array): boolean {
  const head = headOf(bytes);
  if (!head.startsWith("<?xml") && !head.startsWith("<nzb")) return false;
  return /<nzb(\s|>)/.test(head);
}
