import { num } from "./spec.js";

/**
 * Backup and restore bounds. These are transport and archive caps, not
 * preferences: a full state snapshot can be large, and accepting it must not
 * let one request exhaust memory or disk.
 */
export const backup = Object.freeze({
  migrationCopies: num(null, 3, 1, 100, "Successful pre-migration snapshots retained.", "count"),
  maxConfigRequestBytes: num(
    null,
    8 * 1024 * 1024,
    64 * 1024,
    64 * 1024 * 1024,
    "Cap on an encrypted configuration backup request body.",
  ),
  maxStateArchiveMb: num(
    null,
    4096,
    1,
    65_536,
    "Cap on one encrypted state archive transfer.",
    "megabytes",
  ),
  maxManifestBytes: num(
    null,
    4 * 1024 * 1024,
    64 * 1024,
    64 * 1024 * 1024,
    "Cap on a state archive's JSON manifest line.",
  ),
  maxRestoreFiles: num(
    null,
    100_000,
    1,
    1_000_000,
    "Most files one state archive may restore.",
    "count",
  ),
  maxRestoreUncompressedMb: num(
    null,
    16_384,
    1,
    262_144,
    "Cap on uncompressed bytes one state archive may restore.",
    "megabytes",
  ),
});

/**
 * Reading another app's configuration.
 *
 * Structural, not settings: these bounds keep one import from becoming a
 * fan-out or a long request. A cap truncates the read and says so in the
 * preview; it never silently drops rows.
 */
export const arrImport = Object.freeze({
  maxRoots: num(null, 25, 1, 250, "Most root folders one import reads.", "count"),
  maxClients: num(null, 50, 1, 250, "Most download clients one import reads.", "count"),
  maxIndexers: num(null, 200, 1, 1_000, "Most indexers one import reads.", "count"),
  maxRemotePathMappings: num(
    null,
    50,
    1,
    500,
    "Most remote path mappings one import reads.",
    "count",
  ),
  maxApplications: num(null, 100, 1, 500, "Most Prowlarr applications one import reads.", "count"),
  timeoutMs: num(
    null,
    15_000,
    1_000,
    120_000,
    "How long one request to the old app may run.",
    "milliseconds",
  ),
});
