/**
 * The opaque public reference for one indexer result.
 *
 * It is a hash of the indexer id and guid so the raw guid (which some sites
 * publish as a private URL) never leaves the server, and it doubles as the grab
 * and candidate-stable `release_id`: a grab recorded from the same candidate
 * carries this exact string.
 */

import { createHash } from "node:crypto";

export function searchResultRef(indexerId: string, guid: string): string {
  const digest = createHash("sha256").update(JSON.stringify([indexerId, guid])).digest("hex");
  return `release-v1-${digest}`;
}
