/**
 * The first-run checks as a command.
 *
 * `setup status` is `GET /api/setup` unchanged: the same derivation the
 * dashboard reads, so a scripted install and a clicked one cannot disagree.
 * `setup libraries` asks a Jellyfin where its media already lives; it only
 * reads, and prints the `settings set` command that would apply each suggested
 * root rather than writing one itself. `setup client-paths` does the same for a
 * download client's namespaces: it reads one listing and prints the
 * `providers update --path-mapping` command that would join each reported path
 * to `import.download_root`. `setup storage` reads the local mount table and
 * says which mounted share looks like which library, matched by share or path
 * name; it reads mounts only, so it scans nothing and contacts no host.
 *
 * There is deliberately no `setup apply`: the step-by-step commands stay the
 * primitive writes. The *arr import is the one composite: both the wizard and
 * `setup import` call the same route, which composes those writes rather than
 * reimplementing them.
 *
 * The command definitions live in `setup/` by group; this module is the
 * single import surface the registry reads.
 */

export {
  setupDetectCommand,
  setupDiscoverableCommand,
  setupNetworkCommand,
} from "./setup/network.js";
export {
  setupFoldersCommand,
  setupRootsCommand,
  setupStatusCommand,
  setupStorageCommand,
  setupVerifyCommand,
} from "./setup/status.js";
export { setupScanCommand } from "./setup/scan.js";
export { setupLibrariesCommand } from "./setup/libraries.js";
export { setupClientPathsCommand } from "./setup/client-paths.js";
export { setupImportCommand, setupImportPreviewCommand } from "./setup/arr-import.js";
