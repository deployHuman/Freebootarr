/**
 * Intent identity: how a client item is matched back to a pending send.
 */

import { randomUUID } from "node:crypto";

import type { ClientItem } from "../../clients/types.js";
import { base32ToHex } from "../../torrent/hash.js";
import type { SendIntent } from "../types.js";

const MARKER_PREFIX = "freebootarr-";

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
