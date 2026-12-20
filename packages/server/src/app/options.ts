/**
 * The injectable surface of the app composition.
 *
 * Every field is an option a test may replace; omitted fields fall back to the
 * process composition. Kept apart from the composition itself so callers can
 * import the type without loading the modules it names.
 */

import type { Logger, Policies } from "@freebootarr/core";
import type { AcquisitionDeps } from "../acquisition.js";
import type { ArtworkCacheDeps } from "../artwork-cache.js";
import type { DownloadsDeps } from "../downloads.js";
import type { DiscoverDeps } from "../discover.js";
import type { JobsDeps } from "../jobs.js";
import type { LibraryAdoptDeps } from "../library-adopt.js";
import type { LibraryOrganiseDeps } from "../library-organise.js";
import type { LibraryScanDeps } from "../library-scan.js";
import type { LibraryTagRepairDeps } from "../library-tag-repair.js";
import type { MetadataDeps } from "../metadata.js";
import type { PluginHostDeps } from "../plugin-host.js";
import type { RadioDeps } from "../radio.js";
import type { SecurityDeps } from "../security.js";
import type { SetupDeps } from "../setup.js";
import type { StorageDeps } from "../storage.js";
import type { SubtitleDeps } from "../subtitles.js";
import type { TasteDeps } from "../taste.js";
import type { WantedDeps } from "../wanted.js";

export interface AppOptions {
  /** Isolated registries for tests; defaults to a fresh set per app. */
  policies?: Policies;
  log?: (line: string) => void;
  /** Static root; `null` disables the UI. Defaults to resolving the build. */
  uiDir?: string | null;
  /** Injectable so a test can capture the access line; defaults to the process root. */
  logger?: Logger;
  /** Acquisition composition; a test injects its own store and clients. */
  acquisition?: AcquisitionDeps;
  /** Taste provider map; a test injects a provider with a fake transport. */
  taste?: TasteDeps;
  /** Plugin host composition; a test injects its own admin and records spawns. */
  pluginHost?: PluginHostDeps;
  /** The queue's store; a test injects the one its manager writes to. */
  downloads?: DownloadsDeps;
  /** The scheduler; a test injects wired jobs with fake clients. */
  jobs?: JobsDeps;
  /** Discover composition; a test injects a clock or a wanted store. */
  discover?: Partial<DiscoverDeps>;
  /** Wanted sources and store; a test can run discovery without external providers. */
  wanted?: WantedDeps;
  /**
   * The metadata provider map; a test injects a provider with a fake transport.
   *
   * Without it, `handleMetadata` falls back to the process resolver, so a
   * *configured* provider's search and entity routes could not be driven over
   * HTTP at all — only the provider list and the unavailable reasoning were
   * reachable, which is why `e2e-parse-metadata` stops there. The default is
   * still the real resolver, so production is unchanged.
   */
  metadata?: MetadataDeps;
  /** Subtitle providers and routes; a test injects a fake provider. */
  subtitles?: SubtitleDeps;
  /**
   * The encryption surface. A test injects a keyring-backed store so no spec
   * depends on the ambient state directory's key.
   */
  security?: SecurityDeps;
  /**
   * Setup-route overrides. A test injects the router transport so the check is
   * exercised over HTTP without touching a real LAN; anything omitted still comes
   * from `defaultSetupDeps()`.
   */
  setup?: Partial<SetupDeps>;
  /**
   * Storage-route overrides. A test injects the re-probe and the browse
   * transport so no spec touches a LAN; the store and anything omitted still
   * come from the process composition.
   */
  storage?: Partial<StorageDeps>;
  /** Scan composition; a test injects a scan that finishes synchronously. */
  libraryScan?: LibraryScanDeps;
  /** Adoption composition; a test injects its own recorder. */
  libraryAdopt?: LibraryAdoptDeps;
  /** Music cover lookup; a test injects a fake so no spec touches the archive. */
  coverArt?: { hasFront(releaseId: string): Promise<boolean> } | null;
  /** Organise composition; a test injects its own mover. */
  libraryOrganise?: LibraryOrganiseDeps;
  /** Tag-repair composition; a test injects its own writer. */
  libraryTagRepair?: LibraryTagRepairDeps;
  /** The artwork cache's routes; a test may inject a fake directory and transport. */
  artworkCache?: ArtworkCacheDeps;
  /** Radio catalogue and station routes; a test injects these instead of the network. */
  radio?: RadioDeps;
}
