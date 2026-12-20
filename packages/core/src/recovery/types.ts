/** Public shapes and error type for recovery listing, restore and prune. */

export const RECOVERY_KINDS = ["tag-repair", "import-hold"] as const;
export type RecoveryKind = (typeof RECOVERY_KINDS)[number];

export const RECOVERY_ACTION = {
  restore: "restore",
  prune: "prune",
} as const;
export type RecoveryActionType = (typeof RECOVERY_ACTION)[keyof typeof RECOVERY_ACTION];

export type RecoveryActionOutcome = "restored" | "pruned" | "refused" | "failed";
export const RECOVERY_ACTION_OUTCOME = {
  restored: "restored",
  pruned: "pruned",
  refused: "refused",
  failed: "failed",
} as const satisfies Readonly<Record<RecoveryActionOutcome, RecoveryActionOutcome>>;

export type RecoveryRestoreOutcome = "planned" | "restored" | "refused";
export const RECOVERY_RESTORE_OUTCOME = {
  planned: "planned",
  restored: "restored",
  refused: "refused",
} as const satisfies Readonly<Record<RecoveryRestoreOutcome, RecoveryRestoreOutcome>>;

export interface RecoveryChange {
  readonly field: string;
  readonly before: string | null;
  readonly after: string;
}

export interface RecoveryItem {
  readonly id: string;
  readonly kind: RecoveryKind;
  readonly targetPath: string;
  readonly backupPath: string;
  readonly sizeBytes: number;
  readonly createdAt: string;
  readonly expiresAt: string | null;
  readonly expired: boolean;
  readonly restorable: boolean;
  readonly reason: string | null;
  readonly changes: readonly RecoveryChange[];
}

export interface RecoveryAction {
  readonly id: number;
  readonly at: string;
  readonly actor: string;
  readonly action: RecoveryActionType;
  readonly kind: RecoveryKind;
  readonly itemId: string;
  readonly fromPath: string | null;
  readonly toPath: string | null;
  readonly outcome: RecoveryActionOutcome;
  readonly detail: string | null;
}

export interface RecoveryListResponse {
  readonly items: readonly RecoveryItem[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  readonly retentionDays: number;
  readonly generatedAt: string;
  readonly actions: readonly RecoveryAction[];
}

export interface RecoveryRestoreResponse {
  readonly id: string;
  readonly kind: RecoveryKind;
  readonly dryRun: boolean;
  readonly fromPath: string;
  readonly toPath: string;
  readonly sizeBytes: number;
  readonly replacesExisting: boolean;
  readonly displacedTo: string | null;
  readonly outcome: RecoveryRestoreOutcome;
  readonly reason: string | null;
}

export type RecoveryPruneReason = "expired" | "retained" | "only-copy" | "disabled" | "refused";

export interface RecoveryPruneEntry {
  readonly id: string;
  readonly kind: RecoveryKind;
  readonly targetPath: string;
  readonly backupPath: string;
  readonly sizeBytes: number;
  readonly createdAt: string;
  readonly expiresAt: string | null;
  readonly reason: RecoveryPruneReason;
  readonly detail: string | null;
}

export interface RecoveryPruneResponse {
  readonly dryRun: boolean;
  readonly retentionDays: number;
  readonly now: string;
  readonly removed: readonly RecoveryPruneEntry[];
  readonly kept: readonly RecoveryPruneEntry[];
  readonly refused: readonly RecoveryPruneEntry[];
  readonly bytesFreed: number;
}

export class RecoveryError extends Error {
  readonly code: "unknown-item" | "not-restorable" | "restore-failed";

  constructor(code: RecoveryError["code"], message: string) {
    super(message);
    this.name = "RecoveryError";
    this.code = code;
  }
}

export interface RecoveryListOptions {
  readonly now?: number | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
  readonly actionLimit?: number | undefined;
}

export interface RecoveryRestoreRequest {
  readonly id: string;
  readonly dryRun?: boolean;
  readonly actor?: string;
  readonly now?: number;
}

export interface RecoveryPruneRequest {
  readonly dryRun?: boolean;
  readonly actor?: string;
  readonly now?: number;
}
