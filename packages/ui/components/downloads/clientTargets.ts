import type { ProviderView } from "../../lib/types";

const QBITTORRENT = "qbittorrent";

/** The id prefixes `/api/qbit/:id` addresses. */
export const QBIT_TARGET_PREFIX = { provider: "provider:", legacy: "legacy:" } as const;

/** One download client the queue view can inspect, whether configured or legacy. */
export interface QbitTarget {
  id: string;
  name: string;
  legacy: boolean;
  enabled: boolean;
}

export interface IntegrationsPayload {
  instances: readonly {
    id: string;
    kind: string;
    name: string;
    enabled: boolean;
    providerId?: string;
  }[];
}

/**
 * The qBittorrent rows from both stores, in the one id shape `/api/qbit/:id`
 * addresses: `provider:<id>` for a registry instance and `legacy:<id>` for an
 * older integration record.
 */
export function qbitTargets(
  providers: readonly ProviderView[],
  instances: IntegrationsPayload["instances"],
): QbitTarget[] {
  const configured = providers
    .filter(({ implementation }) => implementation === QBITTORRENT)
    .map(({ id, name, enabled }) => ({
      id: `${QBIT_TARGET_PREFIX.provider}${id}`,
      name,
      enabled,
      legacy: false,
    }));
  const legacy = instances
    .filter(({ kind, providerId }) => kind === QBITTORRENT && providerId === undefined)
    .map(({ id, name, enabled }) => ({
      id: `${QBIT_TARGET_PREFIX.legacy}${id}`,
      name,
      enabled,
      legacy: true,
    }));
  return [...configured, ...legacy];
}

/** True when a grab's client id names this target, with or without its prefix. */
export function targetMatchesClientId(target: QbitTarget, clientId: string): boolean {
  return (
    target.id === clientId ||
    target.id === `${QBIT_TARGET_PREFIX.provider}${clientId}` ||
    target.id === `${QBIT_TARGET_PREFIX.legacy}${clientId}` ||
    target.name === clientId
  );
}

export function queueTargetLabel(target: QbitTarget): string {
  if (target.legacy) return `${target.name} (legacy)`;
  return target.enabled ? target.name : `${target.name} (disabled)`;
}
