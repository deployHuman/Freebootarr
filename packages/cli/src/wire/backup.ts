/** Export/import levels, preview reports and state-restore summaries. */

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
