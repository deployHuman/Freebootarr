/**
 * Backup and restore over HTTP.
 *
 * `POST /api/backup/export` serves the three levels:
 *   - overrides: the existing sparse settings JSON document
 *   - configuration: passphrase-encrypted JSON with all configuration and credentials
 *   - full: passphrase-encrypted streaming state archive (database + state files)
 *
 * `POST /api/backup/import` imports the two JSON levels and defaults to a
 * preview (`dryRun: true`). `POST /api/backup/state/import` streams a state
 * archive; the passphrase travels base64-encoded in a header, never a URL.
 * A state apply only stages the restore: the server restarts into it.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import {
  BackupCryptoError,
  BackupStateError,
  CONFIG,
  SETTINGS_DOCUMENT_FORMAT,
  applySettingsDocument,
  emptyChangeSet,
  exportConfigurationBackup,
  exportSettings,
  exportStateArchive,
  importConfigurationBackup,
  isEncryptedBackupDocument,
  restoreStateArchive,
  type ConfigurationBackupStores,
} from "@freebootarr/core";
import type { ProviderStore } from "@freebootarr/core";
import {
  CACHE_CONTROL_NO_STORE,
  HEADER_CACHE_CONTROL,
  HEADER_CONTENT_TYPE,
  HttpError,
  OCTET_STREAM_MIME,
  booleanParam,
  dryRunOf,
  isRecord,
  objectBody,
  readJson,
  requireMethod,
  send,
} from "./http.js";
import { integrationStore } from "./integrations.js";

export const BACKUP_PASSPHRASE_HEADER = "x-freebootarr-backup-passphrase";

export interface BackupDeps {
  readonly providers: ProviderStore;
  readonly onSettingsApplied: () => void;
}

function backupFailure(error: unknown): unknown {
  if (error instanceof BackupCryptoError) {
    const status = error.code === "unsupported-version" ? 409 : 400;
    return new HttpError(status, error.message, { code: error.code });
  }
  if (error instanceof BackupStateError) {
    const status =
      error.code === "too-large"
        ? 413
        : error.code === "restore-pending" || error.code === "unsupported-version"
          ? 409
          : error.code === "io"
            ? 500
            : 400;
    return new HttpError(status, error.message, { code: error.code });
  }
  return error;
}

function passphraseField(value: unknown, required: boolean): string | undefined {
  if (value === undefined || value === null) {
    if (required) throw new HttpError(400, "passphrase is required for this backup level", { field: "passphrase" });
    return undefined;
  }
  if (typeof value !== "string") throw new HttpError(400, "passphrase must be a string", { field: "passphrase" });
  return value;
}

function passphraseFromHeader(request: IncomingMessage): string {
  const raw = request.headers[BACKUP_PASSPHRASE_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== "string" || value.length === 0) {
    throw new HttpError(400, "the backup passphrase header is missing", {
      header: BACKUP_PASSPHRASE_HEADER,
    });
  }
  const decoded = Buffer.from(value, "base64").toString("utf8");
  if (decoded.length === 0) {
    throw new HttpError(400, "the backup passphrase header is empty", {
      header: BACKUP_PASSPHRASE_HEADER,
    });
  }
  return decoded;
}

function backupStores(deps: BackupDeps): ConfigurationBackupStores {
  return {
    providers: deps.providers,
    integrations: integrationStore(),
  };
}

export async function handleBackup(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  path: string,
  _method: string,
  actor: string,
  deps: BackupDeps,
): Promise<boolean> {
  if (path === "/api/backup/export") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = objectBody(await readJson(request, CONFIG.backup.maxConfigRequestBytes.default));
    for (const key of Object.keys(body)) {
      if (key !== "level" && key !== "passphrase") {
        throw new HttpError(400, `${key} is not a backup export field`);
      }
    }
    const level = body.level;
    if (level !== "overrides" && level !== "configuration" && level !== "full") {
      throw new HttpError(400, "level must be overrides, configuration or full", { field: "level" });
    }

    try {
      if (level === "overrides") {
        send(response, 200, exportSettings());
        return true;
      }
      const passphrase = passphraseField(body.passphrase, true) as string;
      if (level === "configuration") {
        send(response, 200, await exportConfigurationBackup(backupStores(deps), passphrase));
        return true;
      }
      const archive = await exportStateArchive(passphrase);
      const stamp = (archive.header.exportedAt ?? new Date().toISOString()).slice(0, 10);
      response.writeHead(200, {
        [HEADER_CONTENT_TYPE]: OCTET_STREAM_MIME,
        "content-disposition": `attachment; filename="freebootarr-state-${stamp}.fbbak"`,
        [HEADER_CACHE_CONTROL]: CACHE_CONTROL_NO_STORE,
        "x-freebootarr-backup-files": String(archive.summary.files),
        "x-freebootarr-backup-bytes": String(archive.summary.bytes),
        "x-freebootarr-backup-schema": String(archive.summary.schemaVersion),
      });
      await pipeline(archive.stream, response);
      return true;
    } catch (error) {
      throw backupFailure(error);
    }
  }

  if (path === "/api/backup/import") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const body = objectBody(await readJson(request, CONFIG.backup.maxConfigRequestBytes.default));
    for (const key of Object.keys(body)) {
      if (key !== "document" && key !== "passphrase" && key !== "dryRun") {
        throw new HttpError(400, `${key} is not a backup import field`);
      }
    }
    const dryRun = dryRunOf(body, { details: { field: "dryRun" } });
    const document = body.document;

    if (isRecord(document) && document.format === SETTINGS_DOCUMENT_FORMAT) {
      const result = applySettingsDocument(document, actor, { dryRun });
      if (!result.ok) {
        throw new HttpError(400, "settings were refused; nothing was written", result.errors);
      }
      if (!dryRun) deps.onSettingsApplied();
      send(response, 200, {
        dryRun,
        level: "overrides",
        settings: {
          added: [...result.result.added],
          changed: [...result.result.changed],
          unchanged: [...result.result.unchanged],
          applied: [...result.result.applied],
        },
        providers: emptyChangeSet(),
        integrations: emptyChangeSet(),
        definitions: emptyChangeSet(),
        warnings: [],
      });
      return true;
    }

    if (isEncryptedBackupDocument(document)) {
      try {
        const imported = await importConfigurationBackup(
          document,
          body.passphrase,
          backupStores(deps),
          { dryRun, actor },
        );
        if (!imported.ok) {
          throw new HttpError(400, "the configuration backup was refused; nothing was written", imported.errors);
        }
        if (!dryRun) deps.onSettingsApplied();
        send(response, 200, imported.report);
        return true;
      } catch (error) {
        throw backupFailure(error);
      }
    }

    throw new HttpError(
      400,
      "unrecognized backup document; expected format freebootarr.settings or freebootarr.backup",
      { field: "document" },
    );
  }

  if (path === "/api/backup/state/import") {
    if (!requireMethod(request, response, ["POST"])) return true;
    const passphrase = passphraseFromHeader(request);
    const dryRun = booleanParam(url, "dryRun") !== false;
    try {
      const restored = await restoreStateArchive(request, { passphrase, dryRun });
      send(response, 200, { ...restored, level: "full" });
      return true;
    } catch (error) {
      throw backupFailure(error);
    }
  }

  return false;
}
