/**
 * Reserving a unique backup path under a library root's hold directory.
 *
 * Metadata writes, subtitle writes and tag repair all copy an existing sidecar
 * into `.held/<kind>/<relative path>` before replacing it. Each gets its own
 * filename shape, but the containment check, directory creation and bounded
 * collision suffixing are the same rule for all three.
 */

import { promises as fs } from "node:fs";
import path from "node:path";

import { reserveUniqueFile } from "../fs/lstat.js";
import { isWithinRoot } from "./guard.js";
import { realPathOfNearest } from "./plan.js";
import { HOLD_DIRECTORY, relativeWithin } from "./target.js";

export interface HoldBackupRequest {
  readonly root: string;
  readonly target: string;
  readonly subdirectory: string;
  readonly label: string;
  readonly fileNameOf: (relative: string) => string;
}

export async function reserveHoldBackup(input: HoldBackupRequest): Promise<string> {
  const relative = relativeWithin(input.root, input.target);
  if (relative === null) throw new Error(`"${input.target}" is not inside "${input.root}"`);
  const directory = path.join(
    input.root,
    HOLD_DIRECTORY,
    input.subdirectory,
    path.dirname(relative),
  );
  const resolved = await realPathOfNearest(directory);
  if (resolved !== null && !isWithinRoot(input.root, resolved)) {
    throw new Error(
      `the ${input.label} backup directory "${directory}" resolves outside "${input.root}"`,
    );
  }
  await fs.mkdir(directory, { recursive: true });
  const base = path.join(directory, input.fileNameOf(relative));
  return reserveUniqueFile(base, `${input.label} backup path for "${input.target}"`);
}
