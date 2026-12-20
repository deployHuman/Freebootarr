/**
 * One bounded read for a JSON document this process owns.
 *
 * The store files under the state directory are written by us, but they are
 * also hand-editable and can be corrupted or replaced. `readFileSync` on a
 * two-gigabyte file allocates it whole and *then* `JSON.parse` allocates the
 * object graph on top. This is a corruption guard, not the expected size: a
 * file past it is not a store, and refusing names the file instead of dying in
 * the parse.
 */

import fs from "node:fs";

/**
 * Sixty-four mebibytes. Large enough for a wanted list or an assignment log of
 * tens of thousands of rows; small enough that a runaway file is refused before
 * it becomes the process's whole heap.
 */
export const JSON_STORE_MAX_BYTES = 64 * 1024 * 1024;

export function readJsonStoreFile(
  file: string,
  maxBytes: number = JSON_STORE_MAX_BYTES,
): string {
  const stat = fs.statSync(file);
  if (!stat.isFile()) {
    throw new Error(`${file} is not a regular file; refusing to read it as a store`);
  }
  if (stat.size > maxBytes) {
    throw new RangeError(
      `${file} is ${stat.size} bytes; a store file may not exceed ${maxBytes} bytes`,
    );
  }
  // The stat is a pre-check, not the proof: a file that grew between the two
  // calls would otherwise be read and parsed whole. Measure what was read.
  const bytes = fs.readFileSync(file);
  if (bytes.length > maxBytes) {
    throw new RangeError(
      `${file} grew to ${bytes.length} bytes while it was read; the cap is ${maxBytes}`,
    );
  }
  return bytes.toString("utf8");
}
