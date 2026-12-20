/**
 * Resolving a scan request into the addresses the sweep may touch.
 *
 * Private-range parsing and `/24` expansion stay in `target.ts`; this module
 * owns the sweep's consent rule — the caller's explicit host list wins, and the
 * expanded list is capped before any backend sees it.
 */

import { CONFIG } from "../../config/index.js";
import { scanHostsForTargets } from "../target.js";

/** The targets the caller named and the concrete hosts the sweep will ask. */
export interface ScanAddresses {
  readonly targets: readonly string[];
  readonly hosts: readonly string[];
}

/** Normalise the target list, expand it, and refuse anything past the cap. */
export function resolveScanAddresses(
  target: string | readonly string[],
  hostsOverride?: readonly string[],
): ScanAddresses {
  const targets = typeof target === "string" ? [target] : [...target];
  const hosts = hostsOverride ?? scanHostsForTargets(targets);
  const cap = CONFIG.discovery.maxHosts.default * CONFIG.discovery.maxTargets.default;
  if (hosts.length > cap) {
    throw new RangeError(`a scan covers at most ${cap} hosts; ${hosts.length} were asked for`);
  }
  return { targets, hosts };
}
