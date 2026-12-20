/**
 * A deterministic source for tests and for a caller that wants a fixed list.
 *
 * No network, no clock: the source returns exactly the array it was given.
 * `truncate` opts into honouring the per-source limit; leave it off to let the
 * engine enforce the cap and record the overflow as `deferred / source_cap`.
 * `failWith` makes a failing source a first-class test case.
 */

import type { CandidateSource } from "../types.js";

export interface MemorySourceOptions {
  readonly id?: string;
  readonly label?: string;
  readonly truncate?: boolean;
  readonly failWith?: string | Error;
}

export function memorySource<TCandidate>(
  candidates: readonly TCandidate[],
  options: MemorySourceOptions = {},
): CandidateSource<TCandidate> {
  return {
    id: options.id ?? "memory",
    label: options.label ?? "In-memory fixture",
    async fetch(context) {
      if (options.failWith !== undefined) {
        throw typeof options.failWith === "string"
          ? new Error(options.failWith)
          : options.failWith;
      }
      const copy = [...candidates];
      return options.truncate === true ? copy.slice(0, Math.max(0, context.limit)) : copy;
    },
  };
}
