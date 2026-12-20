import {
  GrabManager,
  GrabManagerRuntime,
  MS_PER_HOUR,
  effectiveSettings,
  type DownloadClient,
  type DownloadProtocol,
  type GrabStore,
  type Logger,
} from "@freebootarr/core";
import { downloadClients, type UnavailableClient } from "./clients.js";
import type { AcquisitionDeps } from "./deps.js";

export interface BuiltGrabManager {
  readonly manager: GrabManager;
  readonly clients: readonly DownloadClient[];
  readonly unavailable: readonly UnavailableClient[];
}

export interface BuildGrabManagerOptions {
  /**
   * The protocol a grab may send. Absent builds a poll-only manager: the
   * scheduled poll never sends, and asking it to would be a composition bug.
   */
  readonly protocol?: DownloadProtocol;
  /** Read per call, so a poller can move its clock between runs. */
  readonly now?: () => number;
  readonly logger?: Logger;
}

const grabRuntimes = new WeakMap<GrabStore, GrabManagerRuntime>();

/**
 * The one place a `GrabManager` is constructed.
 *
 * The grab route and the scheduled poll must run the same options — the same
 * store, client resolution, attempts bound and stall policy — or the state the
 * route records and the state the scheduler advances would be measured by two
 * different policies. `effectiveSettings()` is read here for the same reason:
 * `downloads.attempts`, `downloads.stall_hours` and `downloads.fail_hours`
 * have one home and one reader.
 *
 * `protocol` is supplied by a grab and omitted by a poll. A poll-only manager
 * has no release to ask for a protocol, so the guard turns a mistaken `grab()`
 * into an error instead of a send to a client of the wrong kind.
 */
export function buildGrabManager(
  deps: AcquisitionDeps,
  options: BuildGrabManagerOptions = {},
): BuiltGrabManager {
  const resolved =
    deps.clients === undefined
      ? downloadClients(deps.service, options.logger ?? deps.logger)
      : { clients: deps.clients, unavailable: [] };
  const settings = effectiveSettings();
  const now = options.now ?? deps.now;
  const logger = options.logger ?? deps.logger;
  let runtime = grabRuntimes.get(deps.store);
  if (runtime === undefined) {
    runtime = new GrabManagerRuntime();
    grabRuntimes.set(deps.store, runtime);
  }

  const manager = new GrabManager({
    clients: resolved.clients,
    store: deps.store,
    runtime,
    attemptsPerGrab: settings.downloads.attempts,
    stallPolicy: {
      stallAfterMs: settings.downloads.stall_hours * MS_PER_HOUR,
      failAfterMs: settings.downloads.fail_hours * MS_PER_HOUR,
    },
    protocolOf: (releaseId) => {
      if (options.protocol === undefined) {
        throw new Error(
          `this grab manager was built to poll; it cannot send release ${releaseId}`,
        );
      }
      return options.protocol;
    },
    ...(now === undefined ? {} : { now }),
    ...(logger === undefined ? {} : { logger }),
  });

  return { manager, clients: resolved.clients, unavailable: resolved.unavailable };
}
