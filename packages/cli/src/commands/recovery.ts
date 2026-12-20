/**
 * Recovery: list keep-before-write backups, restore one, prune expired copies.
 *
 * The three commands target the same routes the Recovery settings pane uses.
 * Restore and prune are dry runs by default; `--apply` asks the server to act,
 * and the shared client's `--dry-run` still prints the request and sends
 * nothing, matching every other mutating command.
 */

import type { CommandDefinition } from "../command.js";
import type {
  RecoveryListResponse,
  RecoveryPruneResponse,
  RecoveryRestoreResponse,
} from "../api-types.js";
import { UsageError } from "../errors.js";
import { humanBytes } from "./helpers.js";

const RECOVERY_PATH = "/api/recovery";
const RESTORE_PATH = "/api/recovery/restore";
const PRUNE_PATH = "/api/recovery/prune";

export const recoveryListCommand: CommandDefinition = {
  name: "recovery list",
  summary: "List tag-repair backups and upgrade holds with their target, expiry and recovery actions.",
  mutates: false,
  endpoint: `GET ${RECOVERY_PATH}`,
  args: [
    { name: "--limit", required: false, type: "number", description: "page size" },
    { name: "--offset", required: false, type: "number", description: "page offset" },
  ],
  example: "freebootarr recovery list --json",
  async run({ client }, args) {
    const payload = await client.get<RecoveryListResponse>(RECOVERY_PATH, {
      limit: args.number("--limit"),
      offset: args.number("--offset"),
    });
    return {
      data: payload,
      table: {
        columns: ["id", "kind", "target", "backup", "size", "expires"],
        rows: payload.items.map((item) => [
          item.id,
          item.kind,
          item.targetPath,
          item.backupPath,
          humanBytes(item.sizeBytes),
          item.expiresAt ?? "never",
        ]),
      },
      quiet: payload.items.map((item) => item.id),
    };
  },
};

export const recoveryRestoreCommand: CommandDefinition = {
  name: "recovery restore",
  summary:
    "Restore a tag-repair backup or upgrade hold. Dry run by default; --apply swaps it into place and holds the copy it replaces.",
  mutates: true,
  endpoint: `POST ${RESTORE_PATH}`,
  args: [
    { name: "id", required: true, positional: true, type: "string", description: "recovery item id" },
    { name: "--apply", required: false, type: "boolean", description: "perform the restore" },
    { name: "--dry-run", required: false, type: "boolean", description: "preview only; the default" },
  ],
  example: "freebootarr recovery restore tag-repair:1 --apply --json",
  async run({ client }, args) {
    const id = args.positional(0);
    if (id === undefined || id.trim().length === 0) throw new UsageError("id is required");
    const payload = await client.request<RecoveryRestoreResponse>("POST", RESTORE_PATH, {
      body: { id: id.trim(), dryRun: args.boolean("--apply") !== true },
    });
    return {
      data: payload,
      text: `${payload.dryRun ? "dry run: " : "restored: "}${payload.outcome} ${payload.toPath}`,
      table: {
        columns: ["item", "from", "to", "outcome", "reason"],
        rows: [[payload.id, payload.fromPath, payload.toPath, payload.outcome, payload.reason ?? ""]],
      },
      quiet: [payload.id],
    };
  },
};

export const recoveryPruneCommand: CommandDefinition = {
  name: "recovery prune",
  summary:
    "Remove expired recovery copies whose library target still exists; only copies are never pruned. Dry run by default; --apply removes.",
  mutates: true,
  endpoint: `POST ${PRUNE_PATH}`,
  args: [
    { name: "--apply", required: false, type: "boolean", description: "remove expired copies" },
    { name: "--dry-run", required: false, type: "boolean", description: "preview only; the default" },
  ],
  example: "freebootarr recovery prune --apply --json",
  async run({ client }, args) {
    const payload = await client.request<RecoveryPruneResponse>("POST", PRUNE_PATH, {
      body: { dryRun: args.boolean("--apply") !== true },
    });
    return {
      data: payload,
      text:
        `${payload.dryRun ? "dry run: " : "pruned: "}` +
        `${payload.removed.length} removed, ${payload.kept.length} kept, ${payload.refused.length} refused`,
      table: {
        columns: ["outcome", "kind", "target", "backup", "detail"],
        rows: [
          ...payload.removed.map((entry) => [
            "removed",
            entry.kind,
            entry.targetPath,
            entry.backupPath,
            entry.detail ?? "",
          ]),
          ...payload.kept.map((entry) => [
            entry.reason,
            entry.kind,
            entry.targetPath,
            entry.backupPath,
            entry.detail ?? "",
          ]),
          ...payload.refused.map((entry) => [
            "refused",
            entry.kind,
            entry.targetPath,
            entry.backupPath,
            entry.detail ?? "",
          ]),
        ],
      },
      quiet: payload.removed.map((entry) => entry.id),
    };
  },
};
