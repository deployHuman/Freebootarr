/**
 * One release, one key — and the order in which the tiers are trusted.
 *
 * 1. **info-hash.** A torrent's swarm is the release: two indexers naming the
 *    same 40-hex hash describe the same bytes whatever their guids or titles
 *    say. The value is normalised first (lowercase, non-hex dropped, wrong
 *    length rejected), because one site pads and uppercases what another sends
 *    bare. Usenet releases never take this tier: there is no swarm to share.
 * 2. **fingerprint.** The parsed identity plus the exact size and the
 *    protocol. Parsed fields rather than the raw title, because two trackers
 *    punctuate and tag the same release differently; the title is compared in
 *    the shared `foldKey` form for the same reason. Size is part of the key
 *    because a title alone cannot separate a 700 MB encode from a 4 GB one.
 *    Revision is excluded: the parser's own rule is that a PROPER or REPACK
 *    corrects the payload but describes the same release. The release group is
 *    excluded too — it is often an inferred low-confidence guess, and excluding
 *    it keeps a re-post under a different group from becoming a second candidate.
 * 3. **guid.** The last resort, and never a cross-indexer key: a guid is chosen
 *    by the site, so two sites can issue the same string for different releases.
 *    A guid only collapses an exact repeat from the same indexer; the same guid
 *    from two indexers stays two candidates rather than one candidate that
 *    silently hides a release.
 */

import { DOWNLOAD_PROTOCOL } from "../domain.js";
import { parseReleaseName } from "../parser/index.js";
import { foldKey } from "../text/index.js";
import type { Release } from "../indexers/index.js";
import type { CandidateKey } from "./types.js";

const INFO_HASH_HEX = /^[0-9a-f]{40}$/;
/** Capture the whole token; length and alphabet are judged by the normaliser. */
const MAGNET_INFO_HASH = /xt=urn:btih:([0-9a-z]+)/i;

/**
 * Lowercase hex, 40 characters, or nothing.
 *
 * Stripping is deliberate: separators, whitespace and a stray `0x` are
 * formatting, not evidence. A base32 hash loses its letters above `f` under
 * the same rule and lands at the wrong length, which is the rejection we want.
 */
export function normaliseInfoHash(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const hex = value.toLowerCase().replace(/[^0-9a-f]/g, "");
  return INFO_HASH_HEX.test(hex) ? hex : null;
}

/**
 * The hash a torrent actually points at: the declared field first, then the
 * magnet, because a proxy may publish only `magneturl` for an old item.
 */
export function infoHashOf(release: Release): string | null {
  if (release.protocol !== DOWNLOAD_PROTOCOL.torrent) return null;
  const declared = normaliseInfoHash(release.infoHash);
  if (declared !== null) return declared;
  return release.magnetUri === null ? null : normaliseInfoHash(MAGNET_INFO_HASH.exec(release.magnetUri)?.[1]);
}

/**
 * The hash in a download link a caller supplied, when the link is a magnet.
 *
 * The grab route receives a link, not a `Release`, so it cannot use
 * `infoHashOf`. This is the same rule over the same regex, exported rather
 * than copied, because two magnet parsers are two answers to one question.
 */
export function infoHashFromLink(link: string): string | null {
  return normaliseInfoHash(MAGNET_INFO_HASH.exec(link)?.[1]);
}

/**
 * A fingerprint needs both a parsed identity and a known size.
 *
 * Without either, the fields are not specific enough to be identity, so the
 * caller falls back to the guid tier rather than merging on a guess.
 */
export function fingerprintOf(release: Release): string | null {
  if (release.sizeBytes === null) return null;
  const parsed = parseReleaseName(release.title);
  if (!parsed.ok) return null;

  const identity = parsed.release;
  const parts = [
    release.protocol,
    foldKey(identity.title),
    identity.year === undefined ? "" : String(identity.year),
    identity.seasons.join(","),
    identity.episodes.join(","),
    identity.absolute === undefined ? "" : String(identity.absolute),
    identity.absoluteRange === undefined ? "" : identity.absoluteRange.join("-"),
    identity.airDate === undefined
      ? ""
      : `${identity.airDate.year}-${identity.airDate.month}-${identity.airDate.day}`,
    identity.part === undefined ? "" : String(identity.part),
    identity.quality.source?.value ?? "",
    identity.quality.resolution?.value ?? "",
    String(release.sizeBytes),
  ];

  return parts.join("|");
}

/** The tier order above, expressed once so the merge and the tests share it. */
export function identityKeyOf(release: Release, indexerId: string): CandidateKey {
  const infoHash = infoHashOf(release);
  if (infoHash !== null) return { tier: "info-hash", value: infoHash };

  const fingerprint = fingerprintOf(release);
  if (fingerprint !== null) return { tier: "fingerprint", value: fingerprint };

  return { tier: "guid", value: `${indexerId}:${release.guid}` };
}
