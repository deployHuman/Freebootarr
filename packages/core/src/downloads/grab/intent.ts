/**
 * Intent identity: how a client item is matched back to a pending send.
 */

import { randomUUID } from "node:crypto";

import type { ClientItem, DownloadClient } from "../../clients/types.js";
import { messageOf } from "../../errors.js";
import type { Logger } from "../../logs/logger.js";
import { base32ToHex } from "../../torrent/hash.js";
import type { SendIntent } from "../types.js";

const MARKER_PREFIX = "freebootarr-";
const MARKER_PATTERN = new RegExp(
  `^${MARKER_PREFIX}[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`,
  "i",
);

function hashFromLink(link: string): string | null {
  const match = /urn:btih:([a-z0-9]+)/i.exec(link);
  if (match === null || match[1] === undefined) return null;
  const value = match[1].toLowerCase();
  if (value.length === 40) return value;
  return base32ToHex(value) ?? value;
}

/**
 * Identity is an id, never a title. These are the id-shaped facts a manager
 * may compare without knowing a client's quirks: a known id, a marker it
 * planted, the link it sent, or the info hash inside it.
 */
export function matchesIntent(item: ClientItem, intent: SendIntent): boolean {
  if (intent.expectedId !== null && item.id === intent.expectedId) return true;
  if (item.id === intent.marker || item.name === intent.marker) return true;
  if (item.name === intent.link) return true;
  // A URL add leaves no hash behind, so the tag the manager planted is the
  // only correlation a client can report back.
  if (item.tags.includes(intent.marker)) return true;
  if (item.detail !== null && item.detail.includes(intent.marker)) return true;

  const hash = hashFromLink(intent.link);
  if (hash !== null) {
    if (item.id.toLowerCase() === hash) return true;
    if (item.name.toLowerCase().includes(hash)) return true;
  }
  return false;
}

export function createMarker(): string {
  return `${MARKER_PREFIX}${randomUUID()}`;
}

/** True for the correlation tag the manager plants; never a user's own label. */
export function isMarkerTag(value: string): boolean {
  return MARKER_PATTERN.test(value);
}

/**
 * Removes the planted marker once the send has an identity.
 *
 * Best-effort: the send already succeeded, so a client that cannot remove tags
 * or refuses the call is not a failed grab.
 */
export async function removeMarkerTag(
  client: DownloadClient,
  itemId: string,
  marker: string,
  logger: Logger,
): Promise<void> {
  if (client.removeTags === undefined) return;
  try {
    await client.removeTags(itemId, [marker]);
  } catch (error) {
    logger.debug("the planted marker tag could not be removed", {
      clientId: client.id,
      itemId,
      message: messageOf(error),
    });
  }
}
