/**
 * Internal state of one discovery run.
 *
 * These shapes stay inside the engine: the public report is `DiscoveryRunReport`
 * and nothing in a run exposes a candidate or its partial evaluation.
 */

import type { Gate } from "../../domain.js";
import type { DecisionQuality, DecisionReason } from "../../decisions.js";
import type { Validation } from "../../engine/types.js";

export interface SourceRunState {
  readonly source: { id: string; label: string };
  considered: number;
  durationMs: number;
  error: string | null;
}

export interface Evaluated {
  readonly sourceIndex: number;
  readonly sourceId: string;
  readonly candidateIndex: number;
  readonly candidate: unknown;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly key: string;
  outcome: "published" | "below_floor" | "rejected" | "deferred";
  gate: Gate | null;
  reasons: DecisionReason[];
  reason: string | null;
  components: Record<string, number> | null;
  score: number | null;
  quality: DecisionQuality | null;
  validation: Validation | null;
  promoted: boolean;
  /** Policy ordering inputs; 0/false when the subject has no policy row. */
  priority: number;
  favourite: boolean;
}
