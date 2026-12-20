import { num, bool, en, pathOf } from "./spec.js";

/**
 * Import safety.
 *
 * The two roots are the boundary every source and target is checked against,
 * so an operator pins them once instead of trusting each request. Blank means
 * unset rather than a missing number: until the operator names a root, the
 * caller supplies one and containment is only as good as that name. They are
 * paths whose empty string is a legitimate value, so `allowEmpty` is part of
 * the spec rather than a reason to hide the control behind a text box.
 */
export const importConfig = Object.freeze({
  downloadRoot: pathOf(
    "import.download_root",
    "",
    "Absolute path every source must resolve inside. Blank means unset: the request names the root instead.",
    true,
  ),
  libraryRoot: pathOf(
    "import.library_root",
    "",
    "Absolute path every target must resolve inside. Blank means unset: the request names the root instead.",
    true,
  ),
  mode: en(
    "import.mode",
    "dry-run",
    ["dry-run", "apply"] as const,
    "Dry-run plans without touching disk.",
  ),
  /**
   * Which external unpacker may be called, if any.
   *
   * The built-in reader handles classic ZIP with no dependency, and it is
   * always tried first. Everything else — 7z, a compressed or solid RAR,
   * bzip2, xz — needs a decompressor Node does not ship, so this names the
   * one program the pass may run. `auto` takes the first 7-Zip on `PATH`,
   * which is the binary the product image installs; a host install without it
   * answers `archive-unsupported` naming the tool, never silently.
   */
  unpackTool: en(
    "import.unpack_tool",
    "auto",
    ["auto", "none", "7zz"] as const,
    "External unpacker for formats the built-in reader cannot open: auto uses 7-Zip when it is on PATH, none refuses them, 7zz requires it.",
  ),
  /** How long one list or extract call may run before it is stopped. */
  unpackTimeoutSeconds: num(
    "import.unpack_timeout_seconds",
    7_200,
    60,
    86_400,
    "How long one unpacker call may run before it is stopped and the archive is refused.",
    "seconds",
  ),
  /**
   * Structural: the version probe is a diagnostic, not an import, so it may
   * not inherit the operator's (hours-long) unpack timeout.
   */
  unpackProbeSeconds: num(
    null,
    15,
    1,
    300,
    "How long the unpacker's version probe may run.",
    "seconds",
  ),
  /**
   * Structural: what one tool call may print. A listing larger than this is
   * a refusal, not something to hold in memory.
   */
  unpackOutputMegabytes: num(
    null,
    32,
    1,
    256,
    "How many megabytes of a tool's own output are held before it is stopped.",
    "megabytes",
  ),
  allowMove: bool("import.allow_move", false, "Allow moving instead of linking."),
  allowSymlinkSource: bool("import.allow_symlink_source", false, "Accept a symlinked source."),
  allowUpgrades: bool(
    "import.allow_upgrades",
    false,
    "Replace a file in the library when a strictly better release arrives. The old copy is held, never deleted.",
  ),
  matchOutsideDownloads: bool(
    "import.match_outside_downloads",
    true,
    "Look for finished downloads in the configured clients that have no approved grab and match a wanted item's release name (or a recorded release hash); matches are logged as import.outside_match events and shown on the wanted card. On by default.",
  ),
  /**
   * The blast radius of one apply.
   *
   * Not a limit on what a library may hold — a limit on what one run may change
   * without being asked twice. Both are tunable, because importing a 900-album
   * archive and adding one release want different answers and neither should be
   * a code change.
   */
  bulkTargetLimit: num(
    "import.bulk_target_limit",
    100,
    1,
    100_000,
    "Targets one apply may place or replace before it refuses and asks for confirmation.",
    "count",
  ),
  bulkShareRatio: num(
    "import.bulk_share_ratio",
    0.1,
    0.01,
    1,
    "Largest share of a destination directory's files one apply may change before it refuses; 0.1 means a tenth.",
    "ratio",
  ),
  /**
   * The file-set guard's thresholds.
   *
   * A sample beside the feature, a set that arrived half-downloaded and a file
   * that is a different release are all decided from the download's own
   * files: how large one file is against its siblings and against the size
   * the approving decision expected. None of them has a settings key, because
   * these are ratios between two files in one download rather than an
   * operator's preference — a deployment that disagrees with a value is
   * arguing with the guard, and a dashboard input the plan then contradicts
   * is worse than no input.
   */
  sampleSizeRatio: num(
    null,
    0.25,
    0.01,
    0.5,
    "A video file at most this share of the largest video file beside it is a sample, not the feature. Audio is never judged by size: album tracks vary several-fold.",
    "ratio",
  ),
  setSizeTolerance: num(
    null,
    0.9,
    0.5,
    0.99,
    "A media file under this share of the size the decision's release stated is treated as an incomplete set.",
    "ratio",
  ),
  titleMatchConfidence: num(
    null,
    0.5,
    0,
    1,
    "The parser confidence from which a parsed name is trusted enough to refuse a subject it does not match.",
    "ratio",
  ),
  // The held-copy retention moved to the recovery group beside tag-repair
  // backups; a single policy covers every backup this process keeps.
  /**
   * The archive guard's caps.
   *
   * Unpacking is the one import step that expands bytes the download client
   * wrote, so these are a bomb guard rather than a preference: how many
   * entries an archive may hold, how much it may expand to in total and in
   * one file, and how far one entry may expand against its stored size. No
   * settings key, for the same reason the sample and set ratios have none — a
   * deployment that raises these is arguing with the guard.
   */
  unpackMaxEntries: num(
    null,
    5_000,
    1,
    1_000_000,
    "Entries one archive may hold before it is refused instead of unpacked.",
    "count",
  ),
  /**
   * Two hundred gibibytes, which is the reference implementation's own bound
   * and about a large UHD season. The earlier default (64 GiB total, 32 GiB
   * per file) refused a single 4K remux — a legitimate 60-90 GB file — so it
   * was a bound on the wrong thing: this cap exists to stop a runaway *claim*,
   * and the expansion ratio is what stops a bomb.
   */
  unpackMaxTotalMegabytes: num(
    null,
    204_800,
    1,
    4_194_304,
    "Total size, in megabytes, one archive may expand to before it is refused.",
    "megabytes",
  ),
  unpackMaxEntryMegabytes: num(
    null,
    102_400,
    1,
    4_194_304,
    "Size, in megabytes, one archived file may expand to before the archive is refused.",
    "megabytes",
  ),
  /** Spare room kept free beside the download, on top of what is unpacked. */
  unpackMarginMegabytes: num(
    null,
    16,
    0,
    65_536,
    "Free space, in megabytes, kept spare beside the download after an archive is unpacked.",
    "megabytes",
  ),
  unpackMaxRatio: num(
    null,
    100,
    1,
    10_000,
    "How far one entry may expand against its stored size before the archive is treated as a bomb.",
    "multiplier",
  ),
});
