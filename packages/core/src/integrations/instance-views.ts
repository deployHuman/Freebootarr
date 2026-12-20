/**
 * Availability, row-to-view and row-to-instance mapping for integrations.
 *
 * The view never carries the secret; only `decryptSecret` opens the envelope
 * and its result stays inside the store and the code that builds a client.
 */

import type { IntegrationRow } from "../persist/integrations.js";
import type { SecretStore } from "../secrets/index.js";
import { IntegrationError } from "./errors.js";
import { secretLabelFor, type IntegrationKind } from "./instance-kinds.js";
import type { MediaServerUnavailableReason } from "./types.js";
import type {
  IntegrationInstance,
  IntegrationInstanceView,
  IntegrationSource,
} from "./instance.js";
import { mediaServerImplementation } from "./implementations.js";

export function availability(kind: IntegrationKind): {
  available: boolean;
  unavailableReason: MediaServerUnavailableReason | null;
} {
  if (kind === "qbittorrent") return { available: true, unavailableReason: null };
  const implementation = mediaServerImplementation(kind);
  if (implementation === null) {
    return { available: false, unavailableReason: "unknown-implementation" };
  }
  return implementation.available
    ? { available: true, unavailableReason: null }
    : { available: false, unavailableReason: implementation.unavailableReason };
}

export function viewOfInstance(
  instance: IntegrationInstance,
  source: IntegrationSource,
): IntegrationInstanceView {
  const { apiKey, ...rest } = instance;
  const { available, unavailableReason } = availability(instance.kind);
  return {
    ...rest,
    hasApiKey: apiKey.trim().length > 0,
    source,
    secretLabel: secretLabelFor(instance.kind),
    available,
    unavailableReason,
  };
}

export function viewOfRow(row: IntegrationRow): IntegrationInstanceView {
  const kind = row.kind as IntegrationKind;
  const { available, unavailableReason } = availability(kind);
  return {
    id: row.id,
    kind,
    name: row.name,
    baseUrl: row.base_url,
    ...(row.username === null ? {} : { username: row.username }),
    ...(row.category === null ? {} : { category: row.category }),
    ...(row.playlist_user_id === null ? {} : { playlistUserId: row.playlist_user_id }),
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    createdBy: row.created_by,
    hasApiKey: row.secret_envelope.length > 0,
    source: "stored",
    secretLabel: secretLabelFor(kind),
    available,
    unavailableReason,
  };
}

export function decryptSecret(box: SecretStore, row: IntegrationRow): string {
  try {
    return box.open("integration", row.id, row.secret_envelope);
  } catch {
    throw new IntegrationError(
      "invalid",
      `the stored credential for integration instance ${row.name} could not be decrypted; re-enter it`,
    );
  }
}

export function instanceOfRow(box: SecretStore, row: IntegrationRow): IntegrationInstance {
  return {
    id: row.id,
    kind: row.kind as IntegrationKind,
    name: row.name,
    baseUrl: row.base_url,
    ...(row.username === null ? {} : { username: row.username }),
    ...(row.category === null ? {} : { category: row.category }),
    ...(row.playlist_user_id === null ? {} : { playlistUserId: row.playlist_user_id }),
    apiKey: decryptSecret(box, row),
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    createdBy: row.created_by,
  };
}
