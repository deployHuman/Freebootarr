/** A live add can take longer than grace; it is not an interrupted send. */
const outboundGrabs = new Set<string>();

export function isOutboundGrab(grabId: string): boolean {
  return outboundGrabs.has(grabId);
}

export async function withOutboundGrab<T>(grabId: string, run: () => Promise<T>): Promise<T> {
  outboundGrabs.add(grabId);
  try {
    return await run();
  } finally {
    outboundGrabs.delete(grabId);
  }
}
