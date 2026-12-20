/**
 * Failover candidate order: resting clients are skipped, equal priorities
 * rotate by a durable cursor, and the preferred client goes first when it can.
 */

import type { DownloadClient } from "../../clients/types.js";
import type { DownloadProtocol } from "../../domain.js";

export async function orderCandidates(
  clients: readonly DownloadClient[],
  protocol: DownloadProtocol,
  preferredClientId: string | undefined,
  at: number,
  isResting: (clientId: string, at: number) => boolean,
  countIntents: () => Promise<ReadonlyMap<string, number>>,
): Promise<readonly DownloadClient[]> {
  const sameProtocol = clients.filter(
    (client) => client.protocol === protocol && !isResting(client.id, at),
  );
  if (sameProtocol.length === 0) return [];

  // Equal priority rotates by a cursor derived from the intents already
  // recorded: the store is the only durable place, and every send leaves an
  // intent, so no extra cursor API is needed.
  const ids = new Set(sameProtocol.map((client) => client.id));
  const counted = await countIntents();
  const offset =
    [...ids].reduce((total, id) => total + (counted.get(id) ?? 0), 0) %
    sameProtocol.length;
  let ordered = [...sameProtocol.slice(offset), ...sameProtocol.slice(0, offset)];

  if (preferredClientId !== undefined) {
    const preferred = ordered.find((client) => client.id === preferredClientId);
    if (preferred !== undefined) {
      ordered = [preferred, ...ordered.filter((client) => client !== preferred)];
    }
  }
  return ordered;
}
