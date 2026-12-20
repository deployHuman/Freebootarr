/**
 * Encryption at rest, from the terminal.
 *
 * The key is never on this surface, in any form: the status names where it
 * came from and its public fingerprint, and every table prints fields it
 * names rather than dumping a reply. `verify` is a POST because it decrypts
 * every stored value and is deliberately explicit; it mutates nothing.
 *
 * `rotate`, `seal` and `adopt` all preview the same `{ dryRun: true }` body
 * under `--dry-run`, which the client refuses to send.
 */

import type { CommandDefinition } from "../command.js";
import type { RequestOptions } from "../client.js";
import type {
  SecurityEncryptionAdoptResponse,
  SecurityEncryptionRecord,
  SecurityEncryptionRotateResponse,
  SecurityEncryptionSealResponse,
  SecurityEncryptionStatusResponse,
  SecurityEncryptionVerifyResponse,
} from "../api-types.js";
import { keyValues } from "./helpers.js";

const BASE = "/api/security/encryption";

function recordRow(prefix: string, record: SecurityEncryptionRecord): readonly [string, string] {
  return [`${prefix}.${record.scope}/${record.id}`, record.reason];
}

function previewOptions(dryRun: boolean): RequestOptions {
  return dryRun ? { body: { dryRun: true } } : {};
}

export const securityEncryptionStatusCommand: CommandDefinition = {
  name: "security encryption status",
  summary: "Report where the encryption key comes from and how many values it protects.",
  mutates: false,
  endpoint: `GET ${BASE}`,
  args: [],
  example: "freebootarr security encryption status --json",
  async run({ client }) {
    const payload = await client.get<SecurityEncryptionStatusResponse>(BASE);
    return {
      data: payload,
      table: keyValues([
        ["key.source", payload.key.source],
        ["key.fingerprint", payload.key.fingerprint],
        ["key.keyFile", payload.key.keyFile ?? ""],
        ["key.createdAt", payload.key.createdAt ?? ""],
        ["key.archivedKeys", payload.key.archivedKeys],
        ["coverage.sealed", payload.coverage.sealed],
        ["coverage.plaintext", payload.coverage.plaintext],
        ["coverage.unreadable", payload.coverage.unreadable],
        ["coverage.legacy", payload.coverage.legacy],
        ...payload.trouble.map((record) => recordRow("trouble", record)),
      ]),
      quiet: [payload.key.fingerprint],
    };
  },
};

export const securityEncryptionVerifyCommand: CommandDefinition = {
  name: "security encryption verify",
  summary: "Decrypt every sealed value and name the ones that cannot be read.",
  mutates: false,
  endpoint: `POST ${BASE}/verify`,
  args: [],
  example: "freebootarr security encryption verify --json",
  async run({ client }) {
    const payload = await client.request<SecurityEncryptionVerifyResponse>("POST", `${BASE}/verify`);
    return {
      data: payload,
      table: keyValues([
        ["fingerprint", payload.fingerprint],
        ["source", payload.source],
        ["keyFile", payload.keyFile ?? ""],
        ["createdAt", payload.createdAt ?? ""],
        ["archivedKeys", payload.archivedKeys],
        ["coverage.sealed", payload.coverage.sealed],
        ["coverage.plaintext", payload.coverage.plaintext],
        ["coverage.unreadable", payload.coverage.unreadable],
        ["coverage.legacy", payload.coverage.legacy],
        ...payload.plaintext.map((record) => recordRow("plaintext", record)),
        ...payload.unreadable.map((record) => recordRow("unreadable", record)),
        ["checkedAt", payload.checkedAt],
      ]),
      quiet: [payload.fingerprint],
    };
  },
};

export const securityEncryptionSealCommand: CommandDefinition = {
  name: "security encryption seal",
  summary: "Seal write-only settings that were stored before encryption at rest.",
  mutates: true,
  endpoint: `POST ${BASE}/seal`,
  args: [],
  example: "freebootarr security encryption seal --json",
  async run({ client, dryRun }) {
    const payload = await client.request<SecurityEncryptionSealResponse>(
      "POST",
      `${BASE}/seal`,
      previewOptions(dryRun),
    );
    return {
      data: payload,
      table: {
        columns: ["sealed"],
        rows: payload.sealed.map((key) => [key]),
      },
      quiet: [],
    };
  },
};

export const securityEncryptionRotateCommand: CommandDefinition = {
  name: "security encryption rotate",
  summary: "Replace the key, re-seal every value and retire keys nothing uses.",
  mutates: true,
  endpoint: `POST ${BASE}/rotate`,
  args: [],
  example: "freebootarr security encryption rotate --dry-run",
  async run({ client, dryRun }) {
    const payload = await client.request<SecurityEncryptionRotateResponse>(
      "POST",
      `${BASE}/rotate`,
      previewOptions(dryRun),
    );
    return {
      data: payload,
      table: keyValues([
        ["dryRun", payload.dryRun],
        ["previousFingerprint", payload.previousFingerprint],
        ["fingerprint", payload.fingerprint],
        ["rewrapped.provider", payload.rewrapped.provider],
        ["rewrapped.integration", payload.rewrapped.integration ?? 0],
        ["rewrapped.setting", payload.rewrapped.setting],
        ["rewrapped.intent", payload.rewrapped.intent ?? 0],
        ["retiredKeys", payload.retiredKeys.join(", ")],
        ...payload.unreadable.map((record) => recordRow("unreadable", record)),
      ]),
      quiet: [payload.fingerprint],
    };
  },
};

export const securityEncryptionAdoptCommand: CommandDefinition = {
  name: "security encryption adopt",
  summary: "Write the environment-supplied key into the key file.",
  mutates: true,
  endpoint: `POST ${BASE}/adopt`,
  args: [],
  example: "freebootarr security encryption adopt --json",
  async run({ client, dryRun }) {
    const payload = await client.request<SecurityEncryptionAdoptResponse>(
      "POST",
      `${BASE}/adopt`,
      previewOptions(dryRun),
    );
    return {
      data: payload,
      table: keyValues([
        ["keyFile", payload.keyFile],
        ["fingerprint", payload.fingerprint],
        ["variableStillWins", payload.variableStillWins],
      ]),
      quiet: [payload.fingerprint],
    };
  },
};
