/**
 * The one implementation of `Σ wᵢ·cᵢ`.
 *
 * Two callers need it: the record, when it stores a score beside its
 * components, and the comparator, when it ranks candidates. A second copy
 * would be a second truth about what a score means — and the whole point of
 * storing components pre-weight is that the arithmetic is reproducible.
 *
 * Keys are summed in sorted order. Two candidates whose components were built
 * in a different key order must produce the same floating-point sum, or a tie
 * would be decided by construction order rather than by the comparator.
 *
 * This module is pure: no database, no I/O, so ranking stays testable offline.
 */

import { DEFAULT_WEIGHTS } from "./domain.js";
import { isRecord } from "./json.js";

export function scoreComponents(
  components: Record<string, number>,
  weights: Record<string, number> = DEFAULT_WEIGHTS,
): number {
  if (!isRecord(components)) throw new TypeError("components must be a plain object");
  if (!isRecord(weights)) throw new TypeError("weights must be a plain object");

  let total = 0;
  for (const name of Object.keys(components).sort()) {
    const value = components[name];
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new TypeError(`component ${name} must be a finite number`);
    }
    // A missing weight is a configuration error, not a zero: treating it as
    // zero would silently drop a scorer's contribution and break the replay.
    const weight = weights[name];
    if (typeof weight !== "number" || !Number.isFinite(weight)) {
      throw new TypeError(`no finite weight for component ${name}`);
    }
    total += weight * value;
  }
  return total;
}
