import type { Stats } from "node:fs";

import type { MoveRow } from "../../persist/library-moves.js";
import { ORGANISE_STEP_OUTCOME } from "./types.js";
import type {
  OrganiseCounts,
  OrganiseOptions,
  OrganiseRefusal,
  OrganiseRefusalCode,
  OrganiseStep,
} from "./types.js";

export function atOf(options: OrganiseOptions): string {
  return options.recordedAt ?? new Date().toISOString();
}

export function refusal(
  itemId: number | null,
  file: string,
  code: OrganiseRefusalCode,
  message: string,
): OrganiseRefusal {
  return { itemId, path: file, code, message };
}

export function identityOf(stat: Stats): {
  readonly dev: number;
  readonly ino: number;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
} {
  return { dev: stat.dev, ino: stat.ino, sizeBytes: stat.size, mtimeMs: stat.mtimeMs };
}

export function originBeforeOf(row: MoveRow): "import" | "adopted" | "organised" | null {
  return originOfRow(row.origin_before);
}

export function originOfRow(value: string | null | undefined): "import" | "adopted" | "organised" | null {
  return value === "import" || value === "adopted" || value === "organised" ? value : null;
}

export function stepCounts(
  steps: readonly OrganiseStep[],
  refusals: readonly OrganiseRefusal[],
): OrganiseCounts {
  return {
    moves: steps.filter(
      (step) => step.kind === "move" && step.outcome !== ORGANISE_STEP_OUTCOME.failed,
    ).length,
    holds: steps.filter(
      (step) => step.kind === "hold" && step.outcome !== ORGANISE_STEP_OUTCOME.failed,
    ).length,
    skipped: steps.filter((step) => step.kind === "skip").length,
    refused: refusals.length,
  };
}
