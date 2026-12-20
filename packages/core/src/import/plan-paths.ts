/**
 * Path helpers shared by the import planner and its replacement checks.
 */

import { promises as fs } from "node:fs";
import path from "node:path";

/**
 * The real path of the deepest existing ancestor plus the missing tail, so a
 * target that does not exist yet can still be checked against a symlinked root.
 */
export async function realPathOfNearest(input: string): Promise<string> {
  let current = path.resolve(input);
  const tail: string[] = [];
  for (;;) {
    try {
      const real = await fs.realpath(current);
      return path.join(real, ...tail.slice().reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.join(current, ...tail.slice().reverse());
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

export async function nearestExisting(input: string): Promise<string | null> {
  let current = path.resolve(input);
  for (;;) {
    try {
      await fs.stat(current);
      return current;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }
}

export async function readDirectory(directory: string): Promise<string[] | null> {
  try {
    return await fs.readdir(directory);
  } catch {
    // A directory that does not exist yet has no siblings to collide with.
    return null;
  }
}
