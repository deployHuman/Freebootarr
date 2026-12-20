/**
 * The dependency slice the setup route modules share.
 *
 * Kept out of `setup.ts` so the route modules never import the router that
 * dispatches them; a route module importing `setup.ts` would create a cycle.
 */

import type {
  FolderListing,
  FolderQuery,
  FsRootCandidate,
  GatewayConnect,
  runScan,
  StorageScanOperations,
} from "@freebootarr/core";
import type { SetupClientPathsAnswer } from "./setup-client-paths.js";
import type { SetupState } from "./setup-report.js";
import type { StorageBackend } from "./storage.js";

export interface SetupRouteDeps {
  readonly state: SetupState;
  /**
   * Builds the client-path answer. Optional so the pure report spec keeps its
   * object literal; the default asks the process registry and never opens a
   * database at import time.
   */
  readonly clientPaths?: (providerId: string) => Promise<SetupClientPathsAnswer>;
  /**
   * One TCP connection for the router check. A test injects a table so no spec
   * touches a real LAN; production uses the transport in `gateway.ts`.
   */
  readonly gatewayConnect?: GatewayConnect;
  /**
   * The sweep itself, injectable so a route test can prove the progress stream
   * without touching a real network. Production uses `runScan`.
   */
  readonly scan?: typeof runScan;
  /**
   * The storage probes the optional storage pass speaks, injectable for the same
   * reason: a route test hands over recorded answers instead of a LAN.
   */
  readonly storageOperations?: StorageScanOperations;
  /**
   * The mounts the suggestion route reads. Injected so a route spec hands over
   * fixtures instead of whatever this host happens to have mounted; the default
   * is the real listing.
   */
  readonly storageRoots?: () => Promise<readonly FsRootCandidate[]>;
  /**
   * The one-level listing the folder picker pages through. Injected so a route
   * spec records the query instead of reading this host's mounts; the default
   * reads the real filesystem behind a timeout.
   */
  readonly folders?: (query: FolderQuery) => Promise<FolderListing>;
  /**
   * Where a scan with `persist` records the devices it confirmed. `app.ts`
   * passes the store the storage page answers from; without it the route builds
   * the process store lazily, and a scan that does not ask to record opens
   * nothing.
   */
  readonly storageStore?: StorageBackend;
}
