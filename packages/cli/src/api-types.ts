/**
 * The wire types the CLI reads, re-exported from `./wire/`.
 *
 * The declarations live in `./wire/*.ts`, grouped by the domain they describe.
 * This file remains the import path for the command modules, and it is what
 * `scripts/check-drift.sh` reads to learn which files to compare against the UI
 * mirror: a module missing from the `export *` lines below is a module D3b
 * cannot see.
 */
export * from "./wire/common.js";
export * from "./wire/decisions.js";
export * from "./wire/events.js";
export * from "./wire/system.js";
export * from "./wire/settings.js";
export * from "./wire/library.js";
export * from "./wire/library-scan.js";
export * from "./wire/recovery.js";
export * from "./wire/plugins.js";
export * from "./wire/setup.js";
export * from "./wire/storage.js";
export * from "./wire/arr-import.js";
export * from "./wire/wanted.js";
export * from "./wire/discover.js";
export * from "./wire/integrations.js";
export * from "./wire/search.js";
export * from "./wire/metadata.js";
export * from "./wire/artwork.js";
export * from "./wire/downloads.js";
export * from "./wire/providers.js";
export * from "./wire/sites.js";
export * from "./wire/tokens.js";
export * from "./wire/import.js";
export * from "./wire/jobs.js";
export * from "./wire/taste.js";
export * from "./wire/security.js";
export * from "./wire/backup.js";
