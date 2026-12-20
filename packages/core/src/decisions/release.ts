import { isRecord } from "../json.js";
import { normaliseInfoHash } from "../search/identity.js";
import { requireText } from "../validators.js";
import type {
  ReleaseIdentity,
  ReleaseIdentityInput,
  ReleaseIdentityTier,
} from "./types.js";

/**
 * Validate and normalise the release a decision judged.
 *
 * The hash goes through `normaliseInfoHash` — the shared rule that lowercases
 * and rejects a wrong length — so this module never grows a second copy of the
 * case handling that stopped the lowercase-hash re-grab. A hash that normalises
 * to nothing is treated as absent, which pushes the key to the guid tier and,
 * if that is absent too, leaves identity unknown.
 */
export function normaliseRelease(release: ReleaseIdentityInput): ReleaseIdentity {
  if (!isRecord(release)) throw new TypeError("release must be an object");

  const indexerId = requireText(release.indexerId, "release.indexerId");

  let guid: string | null = null;
  if (release.guid !== undefined && release.guid !== null) {
    if (typeof release.guid !== "string") throw new TypeError("release.guid must be a string");
    // An empty guid is a missing guid, not a guid of "".
    guid = release.guid.length === 0 ? null : release.guid;
  }

  let infoHash: string | null = null;
  if (release.infoHash !== undefined && release.infoHash !== null) {
    if (typeof release.infoHash !== "string") {
      throw new TypeError("release.infoHash must be a string");
    }
    infoHash = normaliseInfoHash(release.infoHash);
  }

  let sizeBytes: number | null = null;
  if (release.sizeBytes !== undefined && release.sizeBytes !== null) {
    if (!Number.isSafeInteger(release.sizeBytes) || release.sizeBytes < 0) {
      throw new TypeError("release.sizeBytes must be a non-negative safe integer");
    }
    sizeBytes = release.sizeBytes;
  }

  const identityTier: ReleaseIdentityTier =
    infoHash !== null ? "info-hash" : guid !== null ? "guid" : "none";

  return {
    indexerId,
    guid,
    infoHash,
    sizeBytes,
    identityTier,
    // A guid never crosses indexers, so it is always prefixed with the indexer
    // that issued it; a hash is the swarm and is already global.
    identity: infoHash ?? (guid === null ? null : `${indexerId}:${guid}`),
  };
}

/** The ledger key for a release, or null when it carries no usable identity. */
export function releaseIdentity(release: ReleaseIdentityInput): string | null {
  return normaliseRelease(release).identity;
}
