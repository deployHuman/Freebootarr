/** Recovery: backups, upgrade holds, restore/apply and pruning. Mirrors `packages/server/src/recovery.ts`. */

export type RecoveryKind = "tag-repair" | "import-hold";

export interface RecoveryChange {
  field: string;
  before: string | null;
  after: string;
}

export interface RecoveryItem {
  id: string;
  kind: RecoveryKind;
  targetPath: string;
  backupPath: string;
  sizeBytes: number;
  createdAt: string;
  expiresAt: string | null;
  expired: boolean;
  restorable: boolean;
  reason: string | null;
  changes: RecoveryChange[];
}

export interface RecoveryAction {
  id: number;
  at: string;
  actor: string;
  action: "restore" | "prune";
  kind: RecoveryKind;
  itemId: string;
  fromPath: string | null;
  toPath: string | null;
  outcome: "restored" | "pruned" | "refused" | "failed";
  detail: string | null;
}

export interface RecoveryListResponse {
  items: RecoveryItem[];
  total: number;
  limit: number;
  offset: number;
  retentionDays: number;
  generatedAt: string;
  actions: RecoveryAction[];
}

export interface RecoveryRestoreResponse {
  id: string;
  kind: RecoveryKind;
  dryRun: boolean;
  fromPath: string;
  toPath: string;
  sizeBytes: number;
  replacesExisting: boolean;
  displacedTo: string | null;
  outcome: "planned" | "restored" | "refused";
  reason: string | null;
}

export interface RecoveryPruneEntry {
  id: string;
  kind: RecoveryKind;
  targetPath: string;
  backupPath: string;
  sizeBytes: number;
  createdAt: string;
  expiresAt: string | null;
  reason: "expired" | "retained" | "only-copy" | "disabled" | "refused";
  detail: string | null;
}

export interface RecoveryPruneResponse {
  dryRun: boolean;
  retentionDays: number;
  now: string;
  removed: RecoveryPruneEntry[];
  kept: RecoveryPruneEntry[];
  refused: RecoveryPruneEntry[];
  bytesFreed: number;
}
