/**
 * The inputs the planner accepts and the default choice set a preview starts
 * from. Kept apart from the plan sections so every module can take the same
 * narrow context.
 */

import type { MediaType } from "../../domain.js";
import type { ProviderKind } from "../../registry/types.js";
import type { ArrFsCandidate, ArrImportChoices } from "../types.js";

/** One stored row the planner must not duplicate. Settings never carry a secret. */
export interface ArrExistingProvider {
  readonly id: string;
  readonly kind: ProviderKind;
  readonly implementation: string;
  readonly enabled: boolean;
  readonly settings: Readonly<Record<string, unknown>>;
}

export interface ArrPlanContext {
  readonly choices: ArrImportChoices;
  readonly existing: readonly ArrExistingProvider[];
  readonly currentRoots: Readonly<Partial<Record<MediaType, string>>>;
  readonly currentMediaEnabled: Readonly<Record<MediaType, boolean>>;
  readonly fsCandidates: readonly ArrFsCandidate[];
}

export function defaultArrChoices(): ArrImportChoices {
  return {
    include: { roots: true, mediaTypes: true, clients: true, indexers: true },
    rootChoices: {},
    secrets: {},
  };
}
