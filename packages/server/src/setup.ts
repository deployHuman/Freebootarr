/**
 * The first-run answer.
 *
 * `GET /api/setup` says whether this process has been set up, from state that
 * already exists — there is deliberately no settings key of its own. A setting
 * the wizard writes about itself would be a second source of truth that can
 * disagree with the rows it claims to describe, and the first agent to write it
 * in the wrong order would leave an install that says "ready" over an empty
 * registry.
 *
 * A router module like `sites.ts`: `handleSetup` returns true when it
 * handled the request and false otherwise, so `app.ts` mounts it with one line.
 * The state is a structural port; `defaultSetupDeps()` builds the process
 * service lazily so importing this module opens no database.
 *
 * The checks are facts, one per observable thing:
 *
 * - `roots` — both `import.download_root` and `import.library_root` are set and
 *   absolute. A relative root is not a root the importer can contain a path in.
 *   When the root equals a saved device's planned path and this process no
 *   longer finds a usable mount there, the detail names that device and share.
 *   The sentence is a diagnosis; the `ok` is the pure predicate's alone.
 * - `provider` — at least one enabled download-client row.
 * - `indexer` — at least one enabled indexer row.
 * - `library` — the library has at least one row. **Informational**: a fresh
 *   install has none and that is not a defect, so it never blocks `ready`.
 * - `lookups` — whether the two optional online services that need a key are
 *   configured (TMDb and AcoustID). MusicBrainz needs only a contact, and a
 *   project's own repository contact is always supplied, so it is ready by
 *   default. **Informational**: the app works without either key and the check
 *   never reads a value, so it never blocks `ready`.
 *
 * `search` is a summary rather than a check: it counts the enabled site rows
 * this build searches itself (`direct`), the enabled rows that stand for an
 * external Torznab/Newznab endpoint or a stored definition (`generic`), and the
 * rows this build cannot build (`unavailable`). The wizard shows it so the
 * built-in service is explained before a site is asked for; `site` stays the
 * only search check that can block `ready`.
 *
 * Nothing here probes a provider or reads a caps document. The one disk read is
 * the roots diagnosis: `describeFsPath` says whether a saved device's path is
 * still a usable mount here, never whether the host it names is reachable.
 * "A client that answers" is a live test at `POST /api/providers/:id/test`;
 * this route only counts the rows an operator configured.
 *
 * The wizard's other steps are answers rather than decisions: `GET
 * /api/setup/roots` lists what this process can reach, `POST /api/setup/verify`
 * preflights a candidate root, `POST /api/setup/scan` probes the LAN and — only
 * when the caller sets `persist` — records the file servers it confirmed as
 * device rows, which is an inventory fact rather than a choice this route makes
 * for the operator, `POST /api/setup/libraries` asks a media server where its
 * media already lives,
 * `POST /api/setup/client-paths` asks a download client where it writes so the
 * wizard can propose the `pathMappings` entry the importer needs,
 * `GET /api/setup/network` says which range to scan before anyone types one,
 * `POST /api/setup/network/detect` asks the router directly and names the
 * common ranges to pick from when it does not answer, and
 * `GET /api/setup/discoverable` lists the apps a scan can recognise so the manual
 * picker is generated from the catalogue rather than typed beside it, and
 * `GET /api/setup/storage/suggestions` names the mounted share that looks like
 * each library, so the folders step offers a path rather than a bare mount point,
 * and `GET /api/setup/folders` pages one directory's children, filtered, capped and time-bounded.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  effectiveSettings,
  enabledMediaTypes,
  libraryRootFor,
  libraryStats,
  type ProviderService,
  type StorageDeviceRecord,
} from "@freebootarr/core";
import { HttpError, requireMethod, send } from "./http.js";
import { handleSetupImport, type ArrImportDeps } from "./setup-import.js";
import {
  savedDevices,
  setupReportFor,
  withMountDiagnostics,
} from "./setup-report.js";
import { clientPathsAnswer } from "./setup-client-paths.js";
import { defaultProviderService } from "./default-provider-service.js";
import { handleSetupLibrariesRoutes } from "./setup-libraries-routes.js";
import { handleSetupNetworkRoutes } from "./setup-network-routes.js";
import { handleSetupRootsRoutes } from "./setup-roots-routes.js";
import type { SetupRouteDeps } from "./setup-route-deps.js";
import { handleSetupScanRoutes } from "./setup-scan-routes.js";

export {
  SETUP_CHECK_IDS,
  setupReport,
} from "./setup-report.js";
export type {
  SetupBlockingCheckId,
  SetupCheck,
  SetupCheckId,
  SetupLookupFacts,
  SetupProviderRow,
  SetupReport,
  SetupSearchSummary,
  SetupState,
} from "./setup-report.js";
export type {
  SetupClientPathProposal,
  SetupClientPathRefusal,
  SetupClientPathsAnswer,
} from "./setup-client-paths.js";
export type { SetupLibrariesAnswer } from "./setup-libraries-routes.js";
export type { SetupScanRecorded } from "./setup-scan-routes.js";

export interface SetupDeps extends SetupRouteDeps {
  /**
   * The one provider registry the import writes through. `app.ts` passes the
   * process service so a second SQLite connection is never opened for one
   * composite route.
   */
  readonly providers?: ProviderService;
  /**
   * The saved devices, so the roots check can say when a configured root came
   * from a share whose mount is gone. `app.ts` passes the store the storage
   * routes answer from, so an injected backend is one set of rows in both
   * places; without it the check answers exactly as it did before.
   */
  readonly devices?: () => readonly StorageDeviceRecord[];
  /** Extra import deps a test injects; production uses the route's defaults. */
  readonly arrImport?: Partial<ArrImportDeps>;
}

export function defaultSetupDeps(): SetupDeps {
  return {
    state: {
      roots: () => {
        const settings = effectiveSettings();
        const { download_root: downloadRoot, library_root: libraryRoot } = settings.import;
        const mediaRoots = Object.fromEntries(
          enabledMediaTypes(settings).map((type) => [type, libraryRootFor(type, settings)]),
        );
        return { downloadRoot, libraryRoot, mediaRoots };
      },
      providers: (kind) => defaultProviderService().list({ kind }),
      libraryEntries: () => libraryStats().total,
      lookups: () => {
        const { lookups } = effectiveSettings();
        return {
          // The contact is the project's own and always resolved, so the service
          // is usable as shipped.
          musicbrainz: true,
          tmdb: lookups.tmdb_api_key.trim() !== "",
          acoustid: lookups.acoustid_api_key.trim() !== "",
        };
      },
    },
    clientPaths: (providerId) =>
      clientPathsAnswer(
        defaultProviderService(),
        providerId,
        effectiveSettings().import.download_root,
      ),
  };
}

export async function handleSetup(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  method: string,
  deps: SetupDeps = defaultSetupDeps(),
): Promise<boolean> {
  if (path !== "/api/setup" && !path.startsWith("/api/setup/")) return false;

  // The *arr import is its own router: it composes the reader, the planner and
  // the existing writes, and keeps this file about the first-run checks.
  if (path.startsWith("/api/setup/import")) {
    return handleSetupImport(request, response, path, method, {
      ...deps.arrImport,
      ...(deps.providers === undefined ? {} : { providers: deps.providers }),
    });
  }

  if (await handleSetupRootsRoutes(request, response, url, path, method, deps)) return true;
  if (await handleSetupNetworkRoutes(request, response, path, method, deps)) return true;
  if (await handleSetupScanRoutes(request, response, path, method, deps)) return true;
  if (await handleSetupLibrariesRoutes(request, response, path, method, deps)) return true;

  if (path !== "/api/setup") {
    // `/api/setup/...` is ours even when the shape is unknown; a 404 here is
    // more honest than letting the parent answer for a typo'd sub-route.
    throw new HttpError(404, "not found");
  }

  // The 405 was written by the helper; returning true says "handled".
  if (!requireMethod(request, response, ["GET"])) return true;

  const roots = deps.state.roots();
  const report = setupReportFor(roots, deps.state);
  // One local `describeFsPath` per configured root that a saved device claims,
  // never a probe of the host it names: this answer has to stay cheap and stay
  // inside this process. Without a device list the diagnosis is simply absent,
  // which is the whole answer the check gave before it existed.
  const devices = deps.devices === undefined ? [] : savedDevices(deps.devices);
  const checks = await Promise.all(
    report.checks.map((check) => withMountDiagnostics(check, roots, devices)),
  );
  send(response, 200, { ...report, checks });
  return true;
}
