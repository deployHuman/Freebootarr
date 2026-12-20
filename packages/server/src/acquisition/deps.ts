import {
  ProviderService,
  type DownloadClient,
  type GrabStore,
  type Indexer,
  type Logger,
  type SiteSearch,
} from "@freebootarr/core";
import { grabStore } from "../downloads.js";

export interface AcquisitionDeps {
  /** The manager's store. The same instance the queue and history read. */
  readonly store: GrabStore;
  /** The provider registry: where the configured download clients live. */
  readonly service: ProviderService;
  readonly logger?: Logger;
  /** Injected so a test can pin a grab's timestamps; defaults to the wall clock. */
  readonly now?: () => number;
  /**
   * Test seam: the clients this route may use, resolved by the caller instead
   * of the registry. Absent in production, where `service` is the only source.
   */
  readonly clients?: readonly DownloadClient[];
  /**
   * Test seam: the indexers a candidate reference may resolve against.
   * Absent in production, where the registry is the only source.
   */
  readonly indexers?: readonly Indexer[];
  /**
   * The process search service. When present it is the one adapter-building
   * path; `indexers` stays for tests that want to pin the list.
   */
  readonly siteSearch?: SiteSearch;
}

let processService: ProviderService | null = null;

let processDeps: AcquisitionDeps | null = null;

/**
 * The process-wide composition: the shared grab store and one registry.
 *
 * The service is memoised because a new `ProviderService` per request would
 * reopen the secret box and re-read the registry on every grab. The database
 * connection underneath it is the core's singleton, so this is not a second
 * writer — it is the same writer, reached through one object.
 */
export function defaultAcquisitionDeps(): AcquisitionDeps {
  processService ??= new ProviderService();
  processDeps ??= { store: grabStore(), service: processService };
  return processDeps;
}
