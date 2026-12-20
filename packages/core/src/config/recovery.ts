import { hiddenFromSettings, num } from "./spec.js";

/**
 * Recovery copies: tag-repair backups and the copies an upgrade holds.
 *
 * One retention policy covers both, because both are app-made copies that
 * otherwise grow without bound. A copy whose library target is missing is
 * never pruned: it may be the only complete file left after a crash.
 * `0` keeps every copy until a person prunes by hand.
 */
export const recovery = Object.freeze({
  retentionDays: hiddenFromSettings(
    num(
      "recovery.retention_days",
      30,
      0,
      3_650,
      "Days a backup copy is kept before pruning may remove it; 0 keeps every copy until a manual prune. Covers tag-repair backups and upgrade holds. A copy whose library target is missing is never pruned.",
      "days",
    ),
  ),
});
