/**
 * Result and refusal shapes shared by the placement steps, and the internal
 * attempt/outcome unions the step modules return to each other.
 */

import type { Logger } from "../../logs/logger.js";
import type {
  FileIdentity,
  ImportRefusal,
  ImportRefusalReport,
  PlacementResult,
  PlanStep,
} from "../types.js";

export interface PlaceOperations {
  /** Replacement for `fs.link`; the seam that proves the copy fallback. */
  readonly link?: (from: string, to: string) => Promise<void>;
  /** Free bytes at a directory; `null` when the platform cannot say. */
  readonly freeBytes?: (directory: string) => Promise<number | null>;
  /** Called after each chunk written to a temporary; throwing shapes a crash. */
  readonly afterWrite?: (bytesWritten: number) => void;
  /** Injectable so a test can pass `NOOP_LOGGER`; defaults to the process root. */
  readonly logger?: Logger;
}

export interface PlaceOutcome {
  readonly placed: PlacementResult[];
  readonly refused: ImportRefusalReport[];
}

export type Mechanism = "move" | "link" | "copy";

export type Attempt =
  | {
      readonly type: "placed";
      readonly how: PlacementResult["how"];
      readonly bytes: number;
      readonly identity: FileIdentity;
      /** False when the target was adopted, so a move must not remove the source. */
      readonly owned: boolean;
    }
  | { readonly type: "fallback" }
  | { readonly type: "refused"; readonly code: ImportRefusal; readonly message: string };

export type RefusedStep = { readonly refusal: ImportRefusalReport };
export type StepOutcome = { readonly placement: PlacementResult } | RefusedStep;

export type Resolution =
  | { readonly kind: "adopted"; readonly how: PlacementResult["how"]; readonly identity: FileIdentity }
  | { readonly kind: "placed" }
  | { readonly kind: "retry" }
  | { readonly kind: "taken" };

export interface Replacement {
  readonly stage: PlanStep | null;
  readonly hold: PlanStep;
  readonly finalize: PlanStep;
}
