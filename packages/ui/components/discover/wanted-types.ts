import type { MediaQualityGate, MediaType, WantedAcquireStatus } from "../../lib/types";

export type WantedState = "wanted" | "found" | "grabbed" | "imported" | "ignored";

/** The UI's mirror of the core wanted state names and the active (in progress) set. */
export const WANTED_STATE = {
  wanted: "wanted",
  found: "found",
  grabbed: "grabbed",
  imported: "imported",
  ignored: "ignored",
} as const satisfies Readonly<Record<WantedState, WantedState>>;

export type WantedReason =
  | "discover"
  | "backfill"
  | "forward-tracking"
  | "missing-season"
  | "missing-episode"
  | "imported-by-grab"
  | "grabbed-by"
  | "grab-failed"
  | "grab-vanished"
  | "manual";

/** The UI's mirror of the core wanted reason codes. */
export const WANTED_REASON = {
  discover: "discover",
  backfill: "backfill",
  "forward-tracking": "forward-tracking",
  "missing-season": "missing-season",
  "missing-episode": "missing-episode",
  "imported-by-grab": "imported-by-grab",
  "grabbed-by": "grabbed-by",
  "grab-failed": "grab-failed",
  "grab-vanished": "grab-vanished",
  manual: "manual",
} as const satisfies Readonly<Record<WantedReason, WantedReason>>;

const WANTED_REASON_VALUES: ReadonlySet<string> = new Set(Object.values(WANTED_REASON));

export function isWantedReason(value: unknown): value is WantedReason {
  return typeof value === "string" && WANTED_REASON_VALUES.has(value);
}

export const ACTIVE_WANTED_STATES: readonly WantedState[] = [
  WANTED_STATE.wanted,
  WANTED_STATE.found,
  WANTED_STATE.grabbed,
];

export interface DomainSource {
  id: string;
  label: string;
}

export interface DomainCounts {
  total: number;
  byState: Record<string, number>;
}

export interface WantedCapacitySide {
  limit: number;
  used: number;
  remaining: number | null;
}

export interface WantedDomain {
  id: string;
  mediaType: MediaType;
  subjectKind: string;
  label: string;
  description: string;
  unit: string;
  sources: DomainSource[];
  sourceCount: number;
  hasSources: boolean;
  ownership: "wired" | "not wired";
  note: string | null;
  /** False when media.<type>.enabled is off; rows stay visible, new work is refused. */
  enabled?: boolean;
  /** False when auto-download is off; wanted items are saved but not pursued. */
  acquire?: boolean;
  /** The quality gate applied when this type's wanted items are evaluated. */
  quality?: MediaQualityGate;
  counts: DomainCounts;
  /** Current usage of this media type's daily and active wanted caps. */
  limits?: {
    mediaType: MediaType;
    daily: WantedCapacitySide;
    total: WantedCapacitySide;
    blockedBy: "daily" | "total" | null;
  };
}

export interface DomainsResponse {
  domains: WantedDomain[];
  states: WantedState[];
  transitions: Record<WantedState, WantedState[]>;
  actor: string;
}

export const WANTED_QUALITY_BEST = "best" as const;
export const WANTED_QUALITY_DEFAULT = "default" as const;
export type WantedQualityChoice = typeof WANTED_QUALITY_BEST | typeof WANTED_QUALITY_DEFAULT;

export interface WantedItem {
  id: string;
  domainId: string;
  mediaType: MediaType;
  subjectKind: string;
  subjectId: string;
  subjectName: string;
  state: WantedState;
  reason: string | null;
  /** Stable reason code; absent on old rows that only carried `reason`. */
  reasonCode?: string | null;
  createdAt: string;
  updatedAt: string;
  runId: string | null;
  /** Absent means the media type's quality gate applies; best ignores floor and ceiling. */
  quality?: typeof WANTED_QUALITY_BEST;
  /** Provider original title when subjectName is localized; fallback indexer query. */
  originalTitle?: string | null;
  catalogKey?: string;
  title?: string | null;
  hasPoster?: boolean;
  /** Latest search/grab evidence behind this item; present on the list route. */
  status?: WantedAcquireStatus | null;
}

export interface WantedItemsResponse {
  items: WantedItem[];
  page?: import("../../lib/page").PageWindow;
}

export interface WantedBulkRefusal {
  id: string;
  code: string;
  message: string;
}

export interface WantedBulkReport {
  dryRun: boolean;
  action: "state" | "delete";
  state: WantedState | null;
  matched: number;
  changed: number;
  unchanged: number;
  refused: number;
  changedIds: string[];
  refusals: WantedBulkRefusal[];
}

export interface WantedBulkResponse {
  report: WantedBulkReport;
}

export interface WantedSourceReport {
  id: string;
  label: string;
  runId: string;
  considered: number;
  published: number;
  belowFloor: number;
  rejected: number;
  deferred: number;
  promoted: number;
  byGate: Record<string, number>;
  byReason: Record<string, number>;
  durationMs: number;
  error: string | null;
}

export interface WantedRunReport {
  runId: string;
  domainId: string;
  mediaType: MediaType;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  floor: number;
  weights: Record<string, number>;
  considered: number;
  published: number;
  belowFloor: number;
  rejected: number;
  deferred: number;
  promoted: number;
  /** Eligible survivors held back by a wanted per-run, daily or total cap. */
  held?: number;
  byGate: Record<string, number>;
  byReason: Record<string, number>;
  sources: WantedSourceReport[];
  errors: { source: string; message: string }[];
  note: string | null;
}
