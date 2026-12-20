/**
 * Encryption at rest. Mirrors `packages/server/src/security.ts` and the
 * keyring's own status. No field on any of these carries a key or a secret
 * value: a fingerprint identifies a key without being usable.
 */

export type EncryptionKeySource = "file" | "environment" | "memory";

/** One row the server could not read or has not sealed. */
export interface EncryptionRowView {
  scope: string;
  id: string;
  reason: string;
}

export interface EncryptionStatus {
  key: {
    source: EncryptionKeySource;
    fingerprint: string;
    keyFile: string | null;
    createdAt: string | null;
    archivedKeys: number;
    problem?: string | null;
  };
  coverage: {
    sealed: number;
    plaintext: number;
    unreadable: number;
    legacy: number;
  };
  trouble: EncryptionRowView[];
  /**
   * The server's own answer to "may this process rotate?". Absent on an older
   * payload, which is why the card also checks `key.source`.
   */
  rotation?: { allowed: boolean; reason: string | null };
}

export interface EncryptionVerify {
  fingerprint: string;
  coverage: {
    sealed: number;
    plaintext: number;
    unreadable: number;
    legacy: number;
  };
  plaintext: EncryptionRowView[];
  unreadable: EncryptionRowView[];
  checkedAt: string;
  rotation?: { allowed: boolean; reason: string | null };
}

export interface EncryptionRotate {
  dryRun: boolean;
  previousFingerprint: string;
  fingerprint: string;
  rewrapped: { provider: number; integration?: number; setting: number; intent?: number };
  retiredKeys: string[];
  unreadable: EncryptionRowView[];
}

export interface EncryptionAdopt {
  keyFile: string;
  fingerprint: string;
  variableStillWins: boolean;
}

/**
 * Recovery: tag-repair backups and upgrade holds. Mirrors
 * `packages/server/src/recovery.ts` and the core recovery service.
 */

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

export type BackupLevelView = "overrides" | "configuration" | "full";

export interface BackupChangeSetView {
  added: string[];
  changed: string[];
  unchanged: string[];
  applied: string[];
}

export interface BackupImportReportView {
  dryRun: boolean;
  level: BackupLevelView;
  settings: BackupChangeSetView;
  providers: BackupChangeSetView;
  integrations: BackupChangeSetView;
  definitions: BackupChangeSetView;
  warnings: string[];
}

export interface BackupStateSummaryView {
  createdAt: string;
  schemaVersion: number;
  files: number;
  bytes: number;
  omitted: string[];
  environmentNotes: string[];
  notes: string[];
}

export interface BackupStateImportView {
  dryRun: boolean;
  level: "full";
  summary: BackupStateSummaryView;
  staged: boolean;
  restartRequired: boolean;
}

export interface EncryptedBackupDocumentView {
  format: string;
  version: number;
  exportedAt: string;
  kdf: {
    name: string;
    salt: string;
    N: number;
    r: number;
    p: number;
    keyLen: number;
  };
  cipher: {
    name: string;
    iv: string;
    tag: string;
  };
  ciphertext: string;
}
