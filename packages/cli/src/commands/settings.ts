/**
 * Settings are sparse overrides with a history. The CLI reads the settings
 * document before writing one so a value can be typed like the default it
 * replaces: `logging.level debug` stays a string, while a numeric key gets a
 * number. Sending "15" where the server wants 15 would be a silent type bug.
 */

import { readFileSync, writeFileSync } from "node:fs";
import type { CommandDefinition, ParsedArgs } from "../command.js";
import type { ApiClient } from "../client.js";
import type {
  SettingDescription,
  SettingsChange,
  SettingsChangedResponse,
  SettingsApplyView,
  SettingsDocumentView,
  SettingsHistoryResponse,
  SettingsResponse,
  SettingResetResponse,
} from "../api-types.js";
import { CliError, UsageError } from "../errors.js";
import { isRecord, keyValues, requirePositional } from "./helpers.js";

// An offline preview cannot ask the server for setting metadata. The one
// credential this command accepts positionally must still be safe to preview.
const WEBHOOK_SETTING = "notifications.webhook_url";

function displayValue(setting: SettingDescription): unknown {
  if (setting.writeOnly !== true) return setting.value;
  return setting.value === null ? "configured (hidden)" : "not configured";
}

function valueRows(setting: SettingDescription): (readonly [string, unknown])[] {
  return [
    ["key", setting.key],
    ["value", displayValue(setting)],
    ["default", setting.default],
    // The published type, so a person (and an agent reading the table) does
    // not have to infer the control from the runtime value.
    ["kind", setting.kind],
    ["group", setting.group],
    ["min", setting.min],
    ["max", setting.max],
    ["values", setting.values == null ? null : setting.values.join(", ")],
    ["unit", setting.unit],
    ["itemKind", setting.itemKind],
    ["opaque", setting.opaque],
    ["isOverride", setting.isOverride],
    ["note", setting.note],
    ["help", setting.help],
    ["updatedAt", setting.updatedAt],
    ["updatedBy", setting.updatedBy],
  ];
}

function coerceValue(setting: SettingDescription, raw: string): unknown {
  const sample = setting.value === null || setting.value === undefined ? setting.default : setting.value;

  if (setting.kind === "tiers") {
    if (!raw.trim().startsWith("[")) {
      throw new UsageError(`${setting.key} must be a JSON array of site-id tiers`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      throw new UsageError(`${setting.key} must be a JSON array of site-id tiers`);
    }
    if (!Array.isArray(parsed) || !parsed.every((tier) => Array.isArray(tier))) {
      throw new UsageError(`${setting.key} must be a JSON array of site-id tiers`);
    }
    return parsed;
  }

  if (Array.isArray(sample)) {
    if (raw.trim().startsWith("[")) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw) as unknown;
      } catch {
        throw new UsageError(`${setting.key} must be a JSON array or a comma-separated list`);
      }
      if (!Array.isArray(parsed)) throw new UsageError(`${setting.key} must be a list`);
      return parsed;
    }

    const parts = raw
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    const first = sample[0] as unknown;
    if (typeof first === "number") {
      return parts.map((part) => {
        const value = Number(part);
        if (!Number.isFinite(value)) throw new UsageError(`${setting.key} must be a list of numbers`);
        return value;
      });
    }
    if (typeof first === "boolean") {
      return parts.map((part) => {
        if (part !== "true" && part !== "false") {
          throw new UsageError(`${setting.key} must be a list of true or false`);
        }
        return part === "true";
      });
    }
    return parts;
  }

  if (typeof sample === "number") {
    const value = Number(raw);
    if (!Number.isFinite(value)) throw new UsageError(`${setting.key} must be a number`);
    return value;
  }

  if (typeof sample === "boolean") {
    if (raw !== "true" && raw !== "false") {
      throw new UsageError(`${setting.key} must be true or false`);
    }
    return raw === "true";
  }

  if (isRecord(sample)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      throw new UsageError(`${setting.key} must be a JSON object`);
    }
    if (!isRecord(parsed)) throw new UsageError(`${setting.key} must be a JSON object`);
    return parsed;
  }

  return raw;
}

async function findSetting(client: ApiClient, key: string): Promise<SettingDescription> {
  const payload = await client.get<SettingsResponse>("/api/settings");
  const setting = payload.settings.find((entry) => entry.key === key);
  if (setting === undefined) throw new CliError(`unknown setting ${key}`, 404);
  return setting;
}

/**
 * Dry-run cannot read the current value to learn its type without sending a
 * request, so it falls back to the JSON scalar the text already looks like.
 * The real write is always typed from the setting's current value.
 */
function coerceWithoutSample(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === "true" || trimmed === "false") return trimmed === "true";
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return raw;
    }
  }
  return raw;
}

export const settingsListCommand: CommandDefinition = {
  name: "settings list",
  summary: "List every setting with its effective value and whether it is an override.",
  mutates: false,
  endpoint: "GET /api/settings",
  args: [],
  example: "freebootarr settings list --json",
  async run({ client }) {
    const payload = await client.get<SettingsResponse>("/api/settings");
    return {
      data: payload,
      table: {
        columns: ["key", "value", "default", "override", "updatedAt"],
        rows: payload.settings.map((setting) => [
          setting.key,
          displayValue(setting),
          setting.default,
          setting.isOverride,
          setting.updatedAt ?? "",
        ]),
      },
      quiet: payload.settings.map((setting) => setting.key),
    };
  },
};

export const settingsGetCommand: CommandDefinition = {
  name: "settings get",
  summary: "Show one setting's effective value, default and audit fields.",
  mutates: false,
  endpoint: "GET /api/settings",
  args: [{ name: "key", required: true, type: "string", positional: true }],
  example: "freebootarr settings get logging.level --json",
  async run({ client }, args) {
    const key = requirePositional(args, 0, "key");
    const setting = await findSetting(client, key);
    return {
      data: setting,
      table: keyValues(valueRows(setting)),
      quiet: [setting.key],
    };
  },
};

export const settingsSetCommand: CommandDefinition = {
  name: "settings set",
  summary: "Write one setting override; the value is typed like the setting's default.",
  mutates: true,
  endpoint: "PATCH /api/settings",
  args: [
    { name: "key", required: true, type: "string", positional: true },
    { name: "value", required: true, type: "string", positional: true },
    { name: "--note", required: false, type: "string", description: "why this override exists" },
  ],
  example: "freebootarr settings set logging.level debug --json",
  async run({ client, dryRun }, args) {
    const key = requirePositional(args, 0, "key");
    const writeOnly = key === WEBHOOK_SETTING;
    const raw = args.positional(1);
    if (raw === undefined || (raw.length === 0 && !writeOnly)) {
      throw new UsageError("missing required argument <value>");
    }
    let value: unknown = raw;
    if (dryRun) {
      if (writeOnly) value = raw.trim().length === 0 ? "" : "[redacted]";
      else value = coerceWithoutSample(raw);
    } else if (!writeOnly) {
      value = coerceValue(await findSetting(client, key), raw);
    }
    const update: Record<string, unknown> = { key, value };
    const note = noteFrom(args);
    if (note !== undefined) update.note = writeOnly && dryRun ? "[redacted]" : note;

    // The server implements settings writes as PATCH, not PUT.
    const payload = await client.request<SettingsChangedResponse>("PATCH", "/api/settings", {
      body: { updates: [update] },
    });

    return {
      data: payload,
      table: {
        columns: ["changed"],
        rows: payload.changed.map((name) => [name]),
      },
      quiet: payload.changed,
    };
  },
};

function noteFrom(args: ParsedArgs): string | undefined {
  return args.string("--note");
}

export const settingsResetCommand: CommandDefinition = {
  name: "settings reset",
  summary: "Delete one override so the code default applies again.",
  mutates: true,
  endpoint: "DELETE /api/settings/:key",
  args: [{ name: "key", required: true, type: "string", positional: true }],
  example: "freebootarr settings reset logging.level --json",
  async run({ client }, args) {
    const key = requirePositional(args, 0, "key");
    const payload = await client.request<SettingResetResponse>(
      "DELETE",
      `/api/settings/${encodeURIComponent(key)}`,
    );
    return {
      data: payload,
      table: keyValues([
        ["key", payload.key],
        ["reset", payload.reset],
      ]),
      quiet: [payload.key],
    };
  },
};

export const settingsHistoryCommand: CommandDefinition = {
  name: "settings history",
  summary: "List settings changes, newest first, optionally for one key.",
  mutates: false,
  endpoint: "GET /api/settings/history",
  args: [
    { name: "--key", required: false, type: "string" },
    { name: "--limit", required: false, type: "number" },
  ],
  example: "freebootarr settings history --key logging.level --limit 10 --json",
  async run({ client }, args) {
    const payload = await client.get<SettingsHistoryResponse>("/api/settings/history", {
      key: args.string("--key"),
      limit: args.number("--limit"),
    });
    return {
      data: payload,
      table: {
        columns: ["id", "at", "by", "key", "before", "after", "note"],
        rows: payload.changes.map((change: SettingsChange) => [
          change.id,
          change.at,
          change.by,
          change.key,
          change.before,
          change.after,
          change.note ?? "",
        ]),
      },
      quiet: payload.changes.map((change) => String(change.id)),
    };
  },
};

export const settingsExportCommand: CommandDefinition = {
  name: "settings export",
  summary: "Print non-secret settings overrides as a portable JSON document.",
  mutates: false,
  endpoint: "GET /api/settings/export",
  args: [
    {
      name: "--out",
      required: false,
      type: "string",
      description: "write the document to this file instead of only printing it",
    },
  ],
  example: "freebootarr settings export --out freebootarr-settings.json --json",
  async run({ client }, args) {
    const document = await client.request<SettingsDocumentView>("GET", "/api/settings/export");
    const out = args.string("--out");
    if (out !== undefined) {
      writeFileSync(out, `${JSON.stringify(document, null, 2)}\n`, "utf8");
    }
    const keys = Object.keys(document.settings);
    return {
      data: document,
      table: {
        columns: ["format", "version", "keys", "file"],
        rows: [[document.format, document.version, keys.length, out ?? ""]],
      },
      quiet: out === undefined ? [] : [out],
    };
  },
};

const SETTINGS_FILE_ARG = { name: "file", required: true, type: "string", positional: true } as const;
const SETTINGS_APPLY_PATH = "/api/settings/apply";

function readSettingsDocument(file: string): unknown {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new UsageError(`cannot read a settings document from ${file}: ${reason}`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // A JSON parser error can quote part of the document.
    throw new UsageError(`the settings document in ${file} is not valid JSON`);
  }
}

function settingsTransferResult(payload: SettingsApplyView) {
  return {
    data: payload,
    table: keyValues([
      ["dryRun", payload.dryRun],
      ["added", payload.added.length],
      ["changed", payload.changed.length],
      ["unchanged", payload.unchanged.length],
      ["applied", payload.applied.length],
    ]),
    quiet: payload.applied,
  };
}

export const settingsPreviewCommand: CommandDefinition = {
  name: "settings preview",
  summary: "Ask the server to validate a settings document and show the changes without writing.",
  mutates: false,
  endpoint: `POST ${SETTINGS_APPLY_PATH}`,
  args: [SETTINGS_FILE_ARG],
  example: "freebootarr settings preview freebootarr-settings.json --json",
  async run({ client }, args) {
    const document = readSettingsDocument(requirePositional(args, 0, "file"));
    return settingsTransferResult(await client.request<SettingsApplyView>("POST", SETTINGS_APPLY_PATH, {
      body: document,
      query: { dryRun: true },
    }));
  },
};

export const settingsApplyCommand: CommandDefinition = {
  name: "settings apply",
  summary:
    "Apply a settings document; --dry-run prints the request and writes nothing.",
  mutates: true,
  endpoint: `POST ${SETTINGS_APPLY_PATH}`,
  args: [SETTINGS_FILE_ARG],
  example: "freebootarr settings apply freebootarr-settings.json --dry-run --json",
  async run({ client, dryRun }, args) {
    const file = requirePositional(args, 0, "file");
    const document = readSettingsDocument(file);

    if (dryRun) {
      const keys =
        isRecord(document) && isRecord(document.settings) ? Object.keys(document.settings) : [];
      return {
        data: { dryRun: true, file, keys },
        table: keyValues([
          ["file", file],
          ["keys", keys.length],
          ["dry-run", true],
        ]),
        quiet: [file],
      };
    }

    return settingsTransferResult(await client.request<SettingsApplyView>("POST", SETTINGS_APPLY_PATH, {
      body: document,
    }));
  },
};
