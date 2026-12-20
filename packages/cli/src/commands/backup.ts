/**
 * Three-level export/import from the CLI.
 *
 * The passphrase never travels on the command line: it comes from a file, a
 * dedicated stdin flag, or FREEBOOTARR_BACKUP_PASSPHRASE. Dry-run previews
 * redact it and send nothing, matching the mutating-command contract.
 */

import {
  closeSync,
  createReadStream,
  createWriteStream,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { CommandContext, CommandDefinition, ParsedArgs } from "../command.js";
import type { ApiClient } from "../client.js";
import type {
  BackupImportReportView,
  BackupLevelView,
  BackupStateImportView,
  EncryptedBackupDocumentView,
  SettingsDocumentView,
} from "../api-types.js";
import { CliError, UsageError } from "../errors.js";
import { isRecord, keyValues, requirePositional } from "./helpers.js";

const EXPORT_PATH = "/api/backup/export";
const IMPORT_PATH = "/api/backup/import";
const STATE_IMPORT_PATH = "/api/backup/state/import";
const PASSPHRASE_HEADER = "x-freebootarr-backup-passphrase";
const PASSPHRASE_ENV = "FREEBOOTARR_BACKUP_PASSPHRASE";
const MIN_TRANSFER_TIMEOUT_MS = 300_000;

const PASSPHRASE_ARGS = [
  {
    name: "--passphrase-file",
    required: false,
    type: "string",
    description: "read the backup passphrase from this file (a trailing newline is ignored)",
  },
  {
    name: "--passphrase-stdin",
    required: false,
    type: "boolean",
    description: "read the backup passphrase from stdin (trailing newline ignored)",
  },
] as const;

function stripTrailingNewline(text: string): string {
  return text.replace(/\r?\n$/, "");
}

async function resolvePassphrase(
  context: CommandContext,
  args: ParsedArgs,
  required: boolean,
): Promise<string | undefined> {
  const file = args.string("--passphrase-file");
  const fromStdin = args.boolean("--passphrase-stdin");
  if (file !== undefined && fromStdin) {
    throw new UsageError("use either --passphrase-file or --passphrase-stdin, not both");
  }
  let value = "";
  if (file !== undefined) {
    try {
      value = stripTrailingNewline(readFileSync(file, "utf8"));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new UsageError(`cannot read the backup passphrase file ${file}: ${reason}`);
    }
  } else if (fromStdin) {
    value = stripTrailingNewline(await context.readStdin());
  } else {
    value = process.env[PASSPHRASE_ENV] ?? "";
  }
  if (value.length === 0) {
    if (!required) return undefined;
    throw new UsageError(
      `a backup passphrase is required via --passphrase-file, --passphrase-stdin or ${PASSPHRASE_ENV}`,
    );
  }
  return value;
}

function passphraseForTransfer(
  context: CommandContext,
  args: ParsedArgs,
): Promise<string | undefined> | string {
  if (context.dryRun) return "[redacted]";
  return resolvePassphrase(context, args, true);
}

type BackupFile =
  | { kind: "state"; file: string }
  | { kind: "json"; file: string; document: Record<string, unknown> };

function classifyBackupFile(file: string): BackupFile {
  let first: Buffer;
  try {
    const stat = statSync(file);
    if (!stat.isFile()) throw new UsageError(`${file} is not a regular file`);
    const fd = openSync(file, "r");
    try {
      const buffer = Buffer.alloc(Math.min(64 * 1024, Math.max(1, stat.size)));
      const bytesRead = readSync(fd, buffer, 0, buffer.length, 0);
      first = buffer.subarray(0, bytesRead);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (error instanceof UsageError) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw new UsageError(`cannot read the backup file ${file}: ${reason}`);
  }

  const newline = first.indexOf(0x0a);
  if (newline > 0) {
    try {
      const header = JSON.parse(first.subarray(0, newline).toString("utf8")) as unknown;
      if (isRecord(header) && header.format === "freebootarr.state") {
        return { kind: "state", file };
      }
    } catch {
      // Not a state header; the whole file may still be a JSON document.
    }
  }

  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new UsageError(`cannot read the backup file ${file}: ${reason}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new UsageError(`the backup file ${file} is not valid JSON or a Freebootarr state archive`);
  }
  if (!isRecord(parsed)) throw new UsageError(`the backup file ${file} must contain a JSON object`);
  return { kind: "json", file, document: parsed };
}

function needsPassphrase(document: Record<string, unknown>): boolean {
  return document.format === "freebootarr.backup";
}

function reportResult(payload: BackupImportReportView) {
  const applied = [
    ...payload.settings.applied,
    ...payload.providers.applied,
    ...payload.integrations.applied,
    ...payload.definitions.applied,
  ];
  return {
    data: payload,
    table: keyValues([
      ["dryRun", payload.dryRun],
      ["level", payload.level],
      ["settings", `${payload.settings.added.length} added, ${payload.settings.changed.length} changed`],
      ["providers", `${payload.providers.added.length} added, ${payload.providers.changed.length} changed`],
      ["integrations", `${payload.integrations.added.length} added, ${payload.integrations.changed.length} changed`],
      ["definitions", `${payload.definitions.added.length} added, ${payload.definitions.changed.length} changed`],
      ["applied", applied.length],
      ["warnings", payload.warnings.length],
    ]),
    quiet: applied,
  };
}

function stateImportResult(payload: BackupStateImportView) {
  return {
    data: payload,
    table: keyValues([
      ["dryRun", payload.dryRun],
      ["level", payload.level],
      ["files", payload.summary.files],
      ["bytes", payload.summary.bytes],
      ["schemaVersion", payload.summary.schemaVersion],
      ["createdAt", payload.summary.createdAt],
      ["staged", payload.staged],
      ["restartRequired", payload.restartRequired],
    ]),
    quiet: payload.staged ? ["staged"] : [],
  };
}

function parseLevel(args: ParsedArgs): BackupLevelView {
  const raw = args.string("--level") ?? "overrides";
  if (raw !== "overrides" && raw !== "configuration" && raw !== "full") {
    throw new UsageError("--level must be overrides, configuration or full");
  }
  return raw;
}

function writeJsonOutput(out: string, document: unknown): void {
  try {
    writeFileSync(out, `${JSON.stringify(document, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new CliError(`cannot write ${out}: ${reason}`);
  }
}

async function writeStateOutput(
  _client: ApiClient,
  out: string,
  body: ReadableStream<Uint8Array>,
  headers: Headers,
): Promise<Record<string, unknown>> {
  const temporary = `${out}.${process.pid}.tmp`;
  try {
    await pipeline(
      Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]),
      createWriteStream(temporary, { mode: 0o600 }),
    );
    renameSync(temporary, out);
  } catch (error) {
    rmSync(temporary, { force: true });
    const reason = error instanceof Error ? error.message : String(error);
    throw new CliError(`cannot write the state archive to ${out}: ${reason}`);
  }
  const numberHeader = (name: string): number | null => {
    const raw = headers.get(name);
    if (raw === null || raw.trim() === "") return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  };
  return {
    level: "full",
    out,
    files: numberHeader("x-freebootarr-backup-files"),
    bytes: numberHeader("x-freebootarr-backup-bytes"),
    schemaVersion: numberHeader("x-freebootarr-backup-schema"),
  };
}

export const backupExportCommand: CommandDefinition = {
  name: "backup export",
  summary:
    "Export overrides, an encrypted configuration backup with credentials, or a full encrypted state archive.",
  mutates: false,
  endpoint: `POST ${EXPORT_PATH}`,
  args: [
    {
      name: "--level",
      required: false,
      type: "string",
      description: "overrides (default), configuration, or full",
    },
    {
      name: "--out",
      required: false,
      type: "string",
      description: "write the export to this file instead of only printing it (required for full)",
    },
    ...PASSPHRASE_ARGS.map((arg) => ({ ...arg })),
  ],
  example:
    "freebootarr backup export --level configuration --passphrase-file pass.txt --out freebootarr-backup.json --json",
  async run(context, args) {
    const level = parseLevel(args);
    const out = args.string("--out");
    if (level === "full") {
      if (!context.dryRun && out === undefined) {
        throw new UsageError("--out is required when exporting the full state archive");
      }
      const passphrase = await passphraseForTransfer(context, args);
      const downloaded = await context.client.download("POST", EXPORT_PATH, {
        body: { level, passphrase },
        timeoutMs: Math.max(context.client.timeoutMs, MIN_TRANSFER_TIMEOUT_MS),
      });
      const result = await writeStateOutput(context.client, out as string, downloaded.body, downloaded.headers);
      return {
        data: result,
        table: keyValues([
          ["level", "full"],
          ["out", out],
          ["files", result.files],
          ["bytes", result.bytes],
          ["schemaVersion", result.schemaVersion],
        ]),
        quiet: [out as string],
      };
    }

    const body: Record<string, unknown> = { level };
    if (level === "configuration") {
      body.passphrase = await passphraseForTransfer(context, args);
    }
    const document =
      level === "overrides"
        ? await context.client.request<SettingsDocumentView>("POST", EXPORT_PATH, { body })
        : await context.client.request<EncryptedBackupDocumentView>("POST", EXPORT_PATH, { body });
    if (out !== undefined) writeJsonOutput(out, document);
    return {
      data: document,
      table: {
        columns: ["format", "version", "level", "file"],
        rows: [[document.format, document.version, level, out ?? ""]],
      },
      quiet: out === undefined ? [] : [out],
    };
  },
};

async function previewOrImport(
  context: CommandContext,
  args: ParsedArgs,
  mode: "preview" | "apply",
) {
  const file = requirePositional(args, 0, "file");
  const classified = classifyBackupFile(file);
  if (classified.kind === "state") {
    const passphrase = context.dryRun
      ? "[redacted]"
      : ((await resolvePassphrase(context, args, true)) as string);
    const header = Buffer.from(passphrase, "utf8").toString("base64");
    const stream = context.dryRun
      ? new Uint8Array()
      : (Readable.toWeb(createReadStream(file)) as unknown as ReadableStream<Uint8Array>);
    const payload = await context.client.upload<BackupStateImportView>(
      "POST",
      STATE_IMPORT_PATH,
      stream,
      {
        query: { dryRun: mode === "preview" },
        headers: { [PASSPHRASE_HEADER]: header },
        timeoutMs: Math.max(context.client.timeoutMs, MIN_TRANSFER_TIMEOUT_MS),
      },
    );
    return stateImportResult(payload);
  }

  const body: Record<string, unknown> = {
    document: classified.document,
    dryRun: mode === "preview",
  };
  if (needsPassphrase(classified.document)) {
    body.passphrase = await passphraseForTransfer(context, args);
  }
  const payload = await context.client.request<BackupImportReportView>("POST", IMPORT_PATH, { body });
  return reportResult(payload);
}

const BACKUP_FILE_ARG = { name: "file", required: true, type: "string", positional: true } as const;

export const backupPreviewCommand: CommandDefinition = {
  name: "backup preview",
  summary:
    "Validate a settings, configuration or state backup and show the merge without writing.",
  mutates: false,
  endpoint: `POST ${IMPORT_PATH}`,
  args: [BACKUP_FILE_ARG, ...PASSPHRASE_ARGS.map((arg) => ({ ...arg }))],
  example: "freebootarr backup preview freebootarr-backup.json --passphrase-file pass.txt --json",
  run(context, args) {
    return previewOrImport(context, args, "preview");
  },
};

export const backupImportCommand: CommandDefinition = {
  name: "backup import",
  summary:
    "Import a settings, encrypted configuration or state backup; state restores stage for the next server start.",
  mutates: true,
  endpoint: `POST ${IMPORT_PATH}`,
  args: [BACKUP_FILE_ARG, ...PASSPHRASE_ARGS.map((arg) => ({ ...arg }))],
  example: "freebootarr backup import freebootarr-backup.json --passphrase-file pass.txt --json",
  run(context, args) {
    return previewOrImport(context, args, "apply");
  },
};
