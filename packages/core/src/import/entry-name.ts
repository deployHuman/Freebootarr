/**
 * The two rules every archive entry name is judged by, in one home.
 *
 * A name inside an archive is exactly as untrusted as a name a download client
 * reports, so it goes through the same component rule the planner uses
 * (`isSafePathSegment`) rather than a second, looser copy. Both archive readers
 * — the in-process ZIP reader and the external-tool adapter — call these, so a
 * hole in one cannot be a hole the other does not share.
 */

import { isSafePathSegment } from "../text/names.js";

/** Entry names may arrive with either separator; the walk always uses `/`. */
export function normalizeEntryName(name: string): string {
  return name.replaceAll("\\", "/");
}

/** Why a name may not become a destination, or null when it may. */
export function entryNameProblem(rawName: string): string | null {
  const name = normalizeEntryName(rawName);
  if (name.startsWith("/")) return "is absolute, so it would leave the extraction root";
  if (/^[A-Za-z]:/.test(name)) {
    return "starts with a drive letter, so it would leave the extraction root";
  }
  for (const segment of name.split("/")) {
    if (segment === "") return "has an empty path segment";
    if (segment === "." || segment === "..") return `has the "${segment}" path segment`;
    const check = isSafePathSegment(segment);
    if (!check.ok) return check.detail;
  }
  return null;
}
