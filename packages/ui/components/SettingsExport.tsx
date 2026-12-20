"use client";

/**
 * Export and import at three levels: sparse settings overrides, an encrypted
 * configuration backup with every credential, and a full encrypted state
 * archive (database, logs and local state). Import is two-step: preview, then
 * an explicit apply. A full state apply only stages the restore; the server
 * applies it on the next start.
 */

import { useId, useState } from "react";
import { apiDownload, apiJson, apiUpload, errorText } from "../lib/api";
import { formatShortBytes } from "../lib/bytes";
import { isRecord } from "../lib/values";
import type {
  BackupChangeSetView,
  BackupImportReportView,
  BackupLevelView,
  BackupStateImportView,
  EncryptedBackupDocumentView,
  SettingsDocumentView,
} from "../lib/types";
import { Button, ErrorNote } from "./ui";

const EXPORT_PATH = "/api/backup/export";
const IMPORT_PATH = "/api/backup/import";
const STATE_IMPORT_PATH = "/api/backup/state/import";
const PASSPHRASE_HEADER = "x-freebootarr-backup-passphrase";
const MIN_PASSPHRASE = 12;

const LEVELS: {
  readonly value: BackupLevelView;
  readonly label: string;
  readonly description: string;
}[] = [
  {
    value: "overrides",
    label: "Overrides only (JSON)",
    description: "Sparse settings overrides, no credentials. Portable between installs.",
  },
  {
    value: "configuration",
    label: "Configuration backup (encrypted JSON)",
    description:
      "Every stored setting and secret, providers, integrations and site definitions. Protected by the passphrase you choose.",
  },
  {
    value: "full",
    label: "Complete state backup (encrypted archive)",
    description:
      "The SQLite database, logs, encryption keys and all local state. Import stages the restore for the next server restart.",
  },
];

type ImportKind = "overrides" | "configuration" | "state" | "unknown";

const PRESENT_LEVELS: readonly BackupLevelView[] = ["overrides", "configuration", "full"];

function isLevel(value: unknown): value is BackupLevelView {
  return typeof value === "string" && (PRESENT_LEVELS as readonly string[]).includes(value);
}

function dateStamp(): string {
  return new Date().toISOString().slice(0, 10);
}

function triggerDownload(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function base64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function countLabel(changes: BackupChangeSetView): string {
  return `${changes.added.length} added · ${changes.changed.length} changed · ${changes.unchanged.length} unchanged`;
}

async function detectImportKind(file: File): Promise<ImportKind> {
  const head = await file.slice(0, Math.min(file.size, 64 * 1024)).text();
  const newline = head.indexOf("\n");
  if (newline > 0) {
    try {
      const header = JSON.parse(head.slice(0, newline)) as unknown;
      if (isRecord(header) && header.format === "freebootarr.state") return "state";
    } catch {
      // Not a state header; try the whole file as JSON below.
    }
  }
  if (file.size > 8 * 1024 * 1024) return "unknown";
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text()) as unknown;
  } catch {
    return "unknown";
  }
  if (!isRecord(parsed)) return "unknown";
  if (parsed.format === "freebootarr.settings") return "overrides";
  if (parsed.format === "freebootarr.backup") return "configuration";
  return "unknown";
}

function isStateView(
  result: BackupImportReportView | BackupStateImportView,
): result is BackupStateImportView {
  return "summary" in result;
}

function SummaryList({ items }: { items: readonly string[] }) {
  if (items.length === 0) return null;
  return (
    <ul className="small" style={{ margin: 0, paddingInlineStart: 18 }}>
      {items.map((item, index) => (
        <li key={`${index}:${item}`}>{item}</li>
      ))}
    </ul>
  );
}

export function SettingsExport() {
  const id = useId();
  const [level, setLevel] = useState<BackupLevelView>("overrides");
  const [passphrase, setPassphrase] = useState("");
  const [confirm, setConfirm] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportDone, setExportDone] = useState<string | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [importKind, setImportKind] = useState<ImportKind | null>(null);
  const [importPassphrase, setImportPassphrase] = useState("");
  const [preview, setPreview] = useState<BackupImportReportView | BackupStateImportView | null>(null);
  const [importBusy, setImportBusy] = useState<"preview" | "apply" | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importDone, setImportDone] = useState<string | null>(null);

  const exportNeedsPassphrase = level !== "overrides";
  const exportReady =
    !exporting &&
    (!exportNeedsPassphrase || (passphrase.length >= MIN_PASSPHRASE && confirm === passphrase));
  const importNeedsPassphrase = importKind === "configuration" || importKind === "state";
  const importReady =
    file !== null &&
    importKind !== null &&
    importKind !== "unknown" &&
    !importBusy &&
    (!importNeedsPassphrase || importPassphrase.length > 0);

  async function runExport(): Promise<void> {
    if (!exportReady) return;
    setExporting(true);
    setExportError(null);
    setExportDone(null);
    try {
      const stamp = dateStamp();
      if (level === "overrides") {
        const exported = await apiJson<SettingsDocumentView>(EXPORT_PATH, "POST", { level });
        const name = `freebootarr-settings-${stamp}.json`;
        triggerDownload(
          new Blob([`${JSON.stringify(exported, null, 2)}\n`], { type: "application/json" }),
          name,
        );
        setExportDone(`${Object.keys(exported.settings).length} overrides exported to ${name}`);
      } else if (level === "configuration") {
        const exported = await apiJson<EncryptedBackupDocumentView>(EXPORT_PATH, "POST", {
          level,
          passphrase,
        });
        const name = `freebootarr-backup-${stamp}.json`;
        triggerDownload(
          new Blob([`${JSON.stringify(exported, null, 2)}\n`], { type: "application/json" }),
          name,
        );
        setExportDone(`Encrypted configuration backup downloaded to ${name}`);
      } else {
        const downloaded = await apiDownload(EXPORT_PATH, {
          method: "POST",
          body: JSON.stringify({ level, passphrase }),
        });
        const name = downloaded.filename ?? `freebootarr-state-${stamp}.fbbak`;
        triggerDownload(downloaded.blob, name);
        setExportDone(`Encrypted full state archive downloaded to ${name}`);
      }
      setPassphrase("");
      setConfirm("");
    } catch (cause) {
      setExportError(errorText(cause));
    } finally {
      setExporting(false);
    }
  }

  async function chooseFile(selected: File | null): Promise<void> {
    setFile(selected);
    setPreview(null);
    setImportError(null);
    setImportDone(null);
    setImportKind(null);
    if (selected === null) return;
    const kind = await detectImportKind(selected);
    setImportKind(kind);
    if (kind === "unknown") {
      setImportError("This file is not a recognized Freebootarr settings, configuration or state backup.");
    }
  }

  async function readImportBody(apply: boolean): Promise<void> {
    if (!importReady || file === null || importKind === null) return;
    setImportBusy(apply ? "apply" : "preview");
    setImportError(null);
    setImportDone(null);
    try {
      if (importKind === "state") {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const result = await apiUpload<BackupStateImportView>(
          `${STATE_IMPORT_PATH}?dryRun=${apply ? "false" : "true"}`,
          bytes,
          { [PASSPHRASE_HEADER]: base64Utf8(importPassphrase) },
        );
        setPreview(result);
        if (apply) {
          setImportDone(
            result.restartRequired
              ? "Restore staged. Restart Freebootarr to apply it; the current state is untouched until then."
              : "Restore staged.",
          );
          setImportPassphrase("");
        }
      } else {
        let document: unknown;
        try {
          document = JSON.parse(await file.text()) as unknown;
        } catch {
          throw new Error("This file is not valid JSON.");
        }
        const body: Record<string, unknown> = { document, dryRun: !apply };
        if (importKind === "configuration") body.passphrase = importPassphrase;
        const result = await apiJson<BackupImportReportView>(IMPORT_PATH, "POST", body);
        setPreview(result);
        if (apply) {
          setImportDone("Import applied.");
          setImportPassphrase("");
        }
      }
    } catch (cause) {
      setPreview(null);
      setImportError(errorText(cause));
    } finally {
      setImportBusy(null);
    }
  }

  return (
    <div className="stack" style={{ marginTop: 8 }}>
      <div className="field" style={{ maxWidth: "34rem" }}>
        <label className="field-label" htmlFor={`${id}-level`}>
          Backup level
        </label>
        <select
          id={`${id}-level`}
          className="select"
          value={level}
          onChange={(event) => {
            const next = event.target.value;
            if (isLevel(next)) setLevel(next);
          }}
        >
          {LEVELS.map((entry) => (
            <option key={entry.value} value={entry.value}>
              {entry.label}
            </option>
          ))}
        </select>
        <span className="field-hint">
          {LEVELS.find((entry) => entry.value === level)?.description}
        </span>
      </div>

      {exportNeedsPassphrase ? (
        <div className="toolbar" style={{ alignItems: "flex-start" }}>
          <div className="field" style={{ minWidth: "15rem" }}>
            <label className="field-label" htmlFor={`${id}-export-passphrase`}>
              Export passphrase
            </label>
            <input
              id={`${id}-export-passphrase`}
              className="input"
              type="password"
              autoComplete="new-password"
              value={passphrase}
              onChange={(event) => setPassphrase(event.target.value)}
              placeholder={`At least ${MIN_PASSPHRASE} characters`}
            />
            <span className="field-hint">Never stored; needed again to import this file.</span>
          </div>
          <div className="field" style={{ minWidth: "15rem" }}>
            <label className="field-label" htmlFor={`${id}-confirm-passphrase`}>
              Confirm passphrase
            </label>
            <input
              id={`${id}-confirm-passphrase`}
              className="input"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
            />
          </div>
        </div>
      ) : null}

      <div className="row" style={{ flexWrap: "wrap" }}>
        <Button small onClick={() => void runExport()} disabled={!exportReady}>
          {exporting
            ? "Exporting…"
            : level === "overrides"
              ? "Export settings"
              : level === "configuration"
                ? "Export encrypted configuration"
                : "Export full state archive"}
        </Button>
        {exportDone === null ? null : <span className="small faint">{exportDone}</span>}
      </div>
      {exportError === null ? null : <ErrorNote>{exportError}</ErrorNote>}

      <div className="field-label" style={{ marginTop: 6 }}>
        Import a backup
      </div>
      <div className="field" style={{ maxWidth: "34rem" }}>
        <label className="field-label" htmlFor={`${id}-file`}>
          Backup file
        </label>
        <input
          id={`${id}-file`}
          className="input"
          type="file"
          accept=".json,.fbbak,application/json,application/octet-stream"
          onChange={(event) => void chooseFile(event.target.files?.[0] ?? null)}
        />
        {importKind === null ? null : (
          <span className="field-hint">
            {importKind === "state"
              ? "Full state archive: preview verifies and summarizes it, then stages it for the next start."
              : importKind === "configuration"
                ? "Encrypted configuration backup: every credential is replaced by the backup values."
                : importKind === "overrides"
                  ? "Sparse settings overrides: keys not in the file are left alone."
                  : "Unrecognized backup file."}
          </span>
        )}
      </div>

      {importNeedsPassphrase ? (
        <div className="field" style={{ maxWidth: "22rem" }}>
          <label className="field-label" htmlFor={`${id}-import-passphrase`}>
            Import passphrase
          </label>
          <input
            id={`${id}-import-passphrase`}
            className="input"
            type="password"
            autoComplete="off"
            value={importPassphrase}
            onChange={(event) => {
              setImportPassphrase(event.target.value);
              setPreview(null);
            }}
          />
        </div>
      ) : null}

      <div className="row" style={{ flexWrap: "wrap" }}>
        <Button
          small
          onClick={() => void readImportBody(false)}
          disabled={!importReady || importBusy !== null}
        >
          {importBusy === "preview" ? "Previewing…" : "Preview import"}
        </Button>
        <Button
          small
          variant={preview === null ? undefined : "primary"}
          onClick={() => void readImportBody(true)}
          disabled={!importReady || importBusy !== null || preview === null}
        >
          {importBusy === "apply"
            ? "Applying…"
            : importKind === "state"
              ? "Stage state restore"
              : "Apply import"}
        </Button>
        {importDone === null ? null : <span className="small faint">{importDone}</span>}
      </div>
      {importError === null ? null : <ErrorNote>{importError}</ErrorNote>}

      {preview === null ? null : (
        <div className="small">
          {isStateView(preview) ? (
            <div className="stack" style={{ gap: 4 }}>
              <strong>{preview.dryRun ? "State archive preview" : "State archive staged"}</strong>
              <span>
                {preview.summary.files} files · {formatShortBytes(preview.summary.bytes)} · schema v
                {preview.summary.schemaVersion} · created {preview.summary.createdAt}
              </span>
              {preview.restartRequired || preview.dryRun ? (
                <span>
                  {preview.restartRequired
                    ? "Restart Freebootarr to apply the staged restore."
                    : "Restart Freebootarr after staging to apply the restore."}
                </span>
              ) : null}
              <SummaryList items={[...preview.summary.notes, ...preview.summary.environmentNotes]} />
              {preview.summary.omitted.length > 0 ? (
                <span className="faint">Not included: {preview.summary.omitted.join(", ")}</span>
              ) : null}
            </div>
          ) : (
            <div className="stack" style={{ gap: 4 }}>
              <strong>{preview.dryRun ? "Import preview" : "Import applied"}</strong>
              <span>Settings: {countLabel(preview.settings)}</span>
              <span>Providers: {countLabel(preview.providers)}</span>
              <span>Integrations: {countLabel(preview.integrations)}</span>
              <span>Site definitions: {countLabel(preview.definitions)}</span>
              <SummaryList items={preview.warnings} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
