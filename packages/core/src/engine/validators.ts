/**
 * Reusable validators for the checks every media type needs in some form.
 *
 * Thresholds are always supplied by the caller. A default number here would
 * become policy nobody chose, and the reference implementations' worst bugs
 * are exactly that: a size rule applied to a subject with no runtime.
 */

import { GATE } from "../domain.js";
import type { ReasonInput, Validator } from "./types.js";

export interface SizedCandidate {
  readonly sizeBytes?: number;
  readonly runtimeMinutes?: number;
}

export interface SizeForRuntimeOptions {
  id?: string;
  version?: number;
  priority?: number;
  /** Bytes per minute of runtime. At least one bound is required. */
  minBytesPerMinute?: number;
  maxBytesPerMinute?: number;
}

function positiveOrUndefined(value: number | undefined, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new TypeError(`${field} must be a positive finite number`);
  }
  return value;
}

/**
 * Size is judged against the subject's runtime, never as a flat number: a
 * 90-minute film and a 45-minute episode cannot share a byte threshold.
 *
 * Unknown size and unknown runtime both return no reason. Dropping a release
 * for missing metadata is the indexer layer's policy (it drops missing sizes
 * before automatic search); turning it into a rejection here would contradict
 * that and would punish a title whose runtime is not yet known.
 */
export function sizeForRuntime<TCandidate extends SizedCandidate>(
  options: SizeForRuntimeOptions,
): Validator<TCandidate> {
  const min = positiveOrUndefined(options.minBytesPerMinute, "minBytesPerMinute");
  const max = positiveOrUndefined(options.maxBytesPerMinute, "maxBytesPerMinute");
  if (min === undefined && max === undefined) {
    throw new TypeError("sizeForRuntime needs minBytesPerMinute or maxBytesPerMinute");
  }
  if (min !== undefined && max !== undefined && min > max) {
    throw new TypeError("minBytesPerMinute must not exceed maxBytesPerMinute");
  }

  return {
    id: options.id ?? "size.for-runtime",
    version: options.version ?? 1,
    priority: options.priority,
    validate(candidate: TCandidate): readonly ReasonInput[] {
      const size = candidate.sizeBytes;
      const runtime = candidate.runtimeMinutes;
      if (typeof size !== "number" || !Number.isFinite(size) || size <= 0) return [];
      if (typeof runtime !== "number" || !Number.isFinite(runtime) || runtime <= 0) return [];

      if (min !== undefined && size < min * runtime) {
        return [
          {
            code: GATE.sizeBelowMin,
            severity: "reject",
            message: `${Math.round(size / runtime)} bytes/minute is below the ${min} minimum`,
          },
        ];
      }
      if (max !== undefined && size > max * runtime) {
        return [
          {
            code: GATE.sizeAboveMax,
            severity: "reject",
            message: `${Math.round(size / runtime)} bytes/minute is above the ${max} maximum`,
          },
        ];
      }
      return [];
    },
  };
}

export interface MinSeedersOptions {
  id?: string;
  version?: number;
  priority?: number;
  minimum: number;
}

export function minSeeders<TCandidate extends { seeders?: number }>(
  options: MinSeedersOptions,
): Validator<TCandidate> {
  if (
    typeof options.minimum !== "number" ||
    !Number.isInteger(options.minimum) ||
    options.minimum < 0
  ) {
    throw new TypeError("minimum must be a non-negative integer");
  }

  return {
    id: options.id ?? "seeders.minimum",
    version: options.version ?? 1,
    priority: options.priority,
    validate(candidate: TCandidate): readonly ReasonInput[] {
      const seeders = candidate.seeders;
      if (typeof seeders !== "number" || !Number.isFinite(seeders)) return [];
      if (seeders >= options.minimum) return [];
      return [
        {
          code: GATE.seedersBelowMin,
          severity: "reject",
          message: `${seeders} seeders is below the required ${options.minimum}`,
        },
      ];
    },
  };
}
