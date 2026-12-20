/**
 * Settings as a document: export portable overrides, apply a document back.
 *
 * The document is a transport, not a second store. It carries the sparse
 * overrides — the operator's choices — never the defaults, so importing an
 * export from another install does not freeze the defaults of the build that
 * wrote it. Applying is a merge: keys in the document are written, keys it
 * does not mention are left alone, and an unknown or invalid key refuses the
 * whole batch exactly as `PATCH /api/settings` does.
 *
 * The wire shape has a format and a version because it leaves the process. A
 * document from a newer build is refused by name rather than half-understood.
 */

import { isRecord } from "../json.js";
import type { ValidationError } from "./resolve.js";
import { publicSettingOverrides } from "./public.js";
import {
  overrideMap,
  planSettings,
  writeSettings,
  type SettingUpdate,
} from "../settings.js";

export const SETTINGS_DOCUMENT_FORMAT = "freebootarr.settings";
export const SETTINGS_DOCUMENT_VERSION = 1;

export interface SettingsDocument {
  readonly format: typeof SETTINGS_DOCUMENT_FORMAT;
  readonly version: number;
  readonly exportedAt: string;
  /** Sparse overrides, keyed by the dotted setting name. */
  readonly settings: Readonly<Record<string, unknown>>;
}

export interface SettingsDocumentError {
  readonly path: string;
  readonly message: string;
}

export interface SettingsApplyResult {
  readonly dryRun: boolean;
  readonly added: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  /** Keys actually written; empty on a dry run. */
  readonly applied: readonly string[];
}

/**
 * Every non-secret stored override, sorted by key.
 *
 * `overrideMap()` reads the rows rather than `describeSettings()`: a row is an
 * override by definition, while a description answers the effective value and
 * would need a second flag to tell an override from a default.
 */
export function exportSettings(now: Date = new Date()): SettingsDocument {
  const overrides = publicSettingOverrides(overrideMap());
  const settings: Record<string, unknown> = {};
  for (const key of [...overrides.keys()].sort()) settings[key] = overrides.get(key);
  return {
    format: SETTINGS_DOCUMENT_FORMAT,
    version: SETTINGS_DOCUMENT_VERSION,
    exportedAt: now.toISOString(),
    settings,
  };
}

export function parseSettingsDocument(
  value: unknown,
): { ok: true; document: SettingsDocument } | { ok: false; errors: SettingsDocumentError[] } {
  if (!isRecord(value)) {
    return { ok: false, errors: [{ path: "document", message: "must be an object" }] };
  }
  if (value.format !== SETTINGS_DOCUMENT_FORMAT) {
    return {
      ok: false,
      errors: [
        {
          path: "format",
          message: `must be "${SETTINGS_DOCUMENT_FORMAT}"`,
        },
      ],
    };
  }
  const version = value.version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    return { ok: false, errors: [{ path: "version", message: "must be a positive integer" }] };
  }
  if (version > SETTINGS_DOCUMENT_VERSION) {
    return {
      ok: false,
      errors: [
        {
          path: "version",
          message: `was written by a newer build (${version}); this build reads ${SETTINGS_DOCUMENT_VERSION}`,
        },
      ],
    };
  }
  if (!isRecord(value.settings)) {
    return {
      ok: false,
      errors: [{ path: "settings", message: "must be an object of setting key to value" }],
    };
  }

  return {
    ok: true,
    document: {
      format: SETTINGS_DOCUMENT_FORMAT,
      version,
      exportedAt: typeof value.exportedAt === "string" ? value.exportedAt : "",
      settings: { ...value.settings },
    },
  };
}

/**
 * Validate, preview or apply a document.
 *
 * The preview and the write share `planSettings`, so a dry run cannot describe
 * a different batch than the one an apply would write. A failure carries the
 * same `{path, message}` list the PATCH route returns, with the setting key as
 * the path.
 */
export function applySettingsDocument(
  value: unknown,
  actor: string,
  options: { readonly dryRun?: boolean } = {},
): { ok: true; result: SettingsApplyResult } | { ok: false; errors: SettingsDocumentError[] } {
  const parsed = parseSettingsDocument(value);
  if (!parsed.ok) return parsed;

  const updates: SettingUpdate[] = Object.entries(parsed.document.settings).map(([key, entry]) => ({
    key,
    value: entry,
    note: "imported from a settings document",
  }));

  const plan = planSettings(updates);
  if (!plan.ok) {
    return {
      ok: false,
      errors: plan.errors.map((error: ValidationError) => ({
        path: error.path,
        message: error.message,
      })),
    };
  }

  const added = plan.added.map((change) => change.key);
  const changed = plan.changed.map((change) => change.key);
  const unchanged = [...plan.unchanged];

  if (options.dryRun === true) {
    return { ok: true, result: { dryRun: true, added, changed, unchanged, applied: [] } };
  }

  const written = writeSettings(updates, actor);
  if (!written.ok) {
    return {
      ok: false,
      errors: written.errors.map((error: ValidationError) => ({
        path: error.path,
        message: error.message,
      })),
    };
  }

  return {
    ok: true,
    result: { dryRun: false, added, changed, unchanged, applied: written.changed },
  };
}
