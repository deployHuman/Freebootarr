/** Shared report/error shapes for the three backup levels. */

export type BackupLevel = "overrides" | "configuration" | "full";

export interface BackupFieldError {
  readonly path: string;
  readonly message: string;
}

export interface BackupChangeSet {
  readonly added: string[];
  readonly changed: string[];
  readonly unchanged: string[];
  /** Ids/keys actually written; empty for a dry run. */
  readonly applied: string[];
}

export function emptyChangeSet(): BackupChangeSet {
  return { added: [], changed: [], unchanged: [], applied: [] };
}

export interface BackupImportReport {
  readonly dryRun: boolean;
  readonly level: BackupLevel;
  readonly settings: BackupChangeSet;
  readonly providers: BackupChangeSet;
  readonly integrations: BackupChangeSet;
  readonly definitions: BackupChangeSet;
  readonly warnings: string[];
}
