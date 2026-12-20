/** Public surface of torrent identity: one spelling for one info hash. */

export {
  INFO_HASH_LENGTHS,
  base32ToHex,
  V1_INFO_HASH_LENGTHS,
  infoHashFromMagnet,
  normaliseTorrentHash,
  type InfoHashLength,
} from "./hash.js";
