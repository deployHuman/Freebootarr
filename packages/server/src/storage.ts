/**
 * Storage routes: saved devices, one authenticated browse, the generated mount
 * plan.
 *
 * A router module, like `providers.ts`: `handleStorage` returns true when it
 * answered and false when the path is outside its prefix, so `app.ts` mounts it
 * with a line and this file knows nothing else about the HTTP surface. The
 * store is passed by composition — `app.ts` owns the one database connection —
 * and the scan and the browse transport are injectable so a spec drives the
 * route without touching a LAN.
 *
 * Two rules shape the file:
 *
 * - **A credential is used once and never repeated.** The browse body is read
 *   with `readJson`, handed to the transport and dropped. No response, refusal
 *   sentence, event or log line carries it, and the Synology call sends it in a
 *   POST body because a query string is logged by every proxy in the path.
 * - **The plan is generated, never applied.** The route asks the pure core
 *   generator and frames its answer; there is no write path, no Docker socket
 *   and no `fstab` edit here.
 *
 * Read actions never write: list, get and the mount plan only select rows.
 * Saving, refreshing and forgetting are the three mutations, and refresh is the
 * only one that re-probes the device.
 *
 * A device is answered as a **view**: the stored row plus `mountState`, derived
 * from this process's own mount table on read. Nothing is written by that
 * derivation, so a remount shows up without re-saving the device — which is the
 * point, since the row that says "mounted" would otherwise outlive the mount.
 *
 * The implementation lives in `./storage/` by responsibility; this module is
 * the stable barrel `app.ts` and the setup routes import.
 */

export { handleStorage } from "./storage/router.js";
export type {
  StorageBackend,
  StorageBrowse,
  StorageBrowseAnswer,
  StorageBrowseInput,
  StorageDeps,
  StorageDeviceView,
  StorageMountState,
} from "./storage/types.js";
