/** Read-only recovery listing: items plus the recent action audit. */

import {
  listRecoveryActions,
  type RecoveryActionRow,
} from "../persist/index.js";
import { effectiveSettings } from "../settings.js";
import { collectItems } from "./collect.js";
import { clampLimit, clampOffset, recoveryRetentionDays } from "./shared.js";
import type {
  RecoveryAction,
  RecoveryKind,
  RecoveryListOptions,
  RecoveryListResponse,
} from "./types.js";

function actionView(row: RecoveryActionRow): RecoveryAction {
  return {
    id: row.id,
    at: row.at,
    actor: row.actor,
    action: row.action,
    kind: row.kind as RecoveryKind,
    itemId: row.item_id,
    fromPath: row.from_path,
    toPath: row.to_path,
    outcome: row.outcome,
    detail: row.detail,
  };
}

export async function listRecovery(options: RecoveryListOptions = {}): Promise<RecoveryListResponse> {
  const settings = effectiveSettings();
  const nowMs = options.now ?? Date.now();
  const retentionDays = recoveryRetentionDays(settings);
  const limit = clampLimit(options.limit);
  const offset = clampOffset(options.offset);
  const all = await collectItems(settings, nowMs, retentionDays);
  const actionLimit = clampLimit(options.actionLimit ?? 50);
  return {
    items: all.slice(offset, offset + limit).map(({ item }) => item),
    total: all.length,
    limit,
    offset,
    retentionDays,
    generatedAt: new Date(nowMs).toISOString(),
    actions: listRecoveryActions(actionLimit).map(actionView),
  };
}
