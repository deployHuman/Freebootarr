/**
 * "Is this path inside that one" — the one rule.
 *
 * Four modules grew their own version of this as the pickers, the mount plan
 * and the root readers arrived: `setup/paths.ts`, `setup/path-filters.ts`,
 * `storage/mount-plan.ts` and `fs/roots.ts`. They were not the same function.
 * Two took `(prefix, target)` and two took `(target, candidate)` with the same
 * body, one normalised a trailing slash and handled `/` while the others did
 * not, and one used `path.sep` where the rest used a literal `/`. A containment
 * check whose argument order depends on which module you are in is how an
 * "outside the root" guard ends up inverted, and a trailing slash is how a
 * prefix check admits `/musicbox` as being under `/music`.
 *
 * The implementation delegates to `path.relative`, which is the only version
 * that is right on every platform and for every spelling, and the name and
 * argument order match `isWithinRoot` in `import/guard.ts`: `(root, candidate)`.
 * Both names now mean the same thing and take the same arguments, so a reader
 * moving between the two layers does not have to remember which is which.
 */

import path from "node:path";

/**
 * True when `candidate` is `root` itself or lives below it, on resolved paths.
 * A parent-directory escape (`..`) is not "below" anything, and neither is a
 * sibling that merely shares a prefix.
 */
export function isUnder(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  if (relative === "") return true;
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
