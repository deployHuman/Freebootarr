/**
 * The plugin filesystem boundary: whether a path stays inside a root.
 *
 * Shared by the bundle materialiser, the in-process conformance context, the
 * preflight check and the state store, which all enforce the same containment
 * rule on resolved paths.
 */

import path from "node:path";

export function isWithinPluginRoot(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
