/**
 * Turning a plan into writes.
 *
 * The writer is a port, not a database: the server passes the one
 * `ProviderService` and the one settings writer that every other route uses.
 * That keeps the import a composition instead of a second write path, and it
 * lets a unit test assert the exact calls without touching SQLite.
 */

import type { SettingUpdate } from "../settings.js";
import { ARR_INDEXER_KEY_FIELD, ARR_PROVIDER_FIELDS } from "./sources.js";
import { implementationFor } from "../registry/implementations.js";
import type { ProviderInput, ProviderKind } from "../registry/types.js";
import type {
  ArrApplyItem,
  ArrApplyOutcome,
  ArrApplyResult,
  ArrClientPlanItem,
  ArrImportChoices,
  ArrIndexerPlanItem,
  ArrPlan,
} from "./types.js";
import {
  ARR_APPLY_RESULT,
  ARR_APPLY_RESULTS,
  ARR_PROVIDER_ACTION,
  ARR_SETTING_ACTION,
} from "./types.js";

/** The one port the apply needs. */
export interface ArrImportWriter {
  createProvider(input: ProviderInput): { readonly id: string };
  writeSettings(
    updates: readonly SettingUpdate[],
    actor: string,
  ):
    | { readonly ok: true; readonly changed: readonly string[] }
    | { readonly ok: false; readonly errors: readonly { readonly path: string; readonly message: string }[] };
}

export interface ArrApplyOptions {
  readonly plan: ArrPlan;
  readonly choices: ArrImportChoices;
  readonly writer: ArrImportWriter;
  readonly actor: string;
  /** The key read from Prowlarr; proxy rows use it and nothing logs it. */
  readonly sourceKey?: string | undefined;
  /** The audit note on every setting write, naming the source and version. */
  readonly note: string;
}

function emptyCounts(): Record<ArrApplyResult, number> {
  return Object.fromEntries(ARR_APPLY_RESULTS.map((result) => [result, 0])) as Record<
    ArrApplyResult,
    number
  >;
}

function count(counts: Record<ArrApplyResult, number>, result: ArrApplyResult): void {
  counts[result] += 1;
}

/** Only the secrets the target descriptor declares survive this filter. */
function suppliedSecrets(
  itemKey: string,
  kind: ProviderKind,
  implementation: string,
  choices: ArrImportChoices,
): Record<string, string> | undefined {
  const supplied = choices.secrets[itemKey];
  if (supplied === undefined) return undefined;
  const descriptor = implementationFor(kind, implementation);
  if (descriptor === null) return undefined;
  const values: Record<string, string> = {};
  for (const spec of descriptor.secrets) {
    const value = supplied[spec.field]?.trim();
    if (value !== undefined && value.length > 0) values[spec.field] = value;
  }
  return Object.keys(values).length === 0 ? undefined : values;
}

function clientInput(
  item: ArrClientPlanItem,
  choices: ArrImportChoices,
): ProviderInput {
  if (item.implementation === null) {
    throw new Error(`client ${item.name} has no implementation`);
  }
  const secrets = suppliedSecrets(item.key, "download-client", item.implementation, choices);
  return {
    id: item.providerId,
    kind: "download-client",
    implementation: item.implementation,
    name: item.name,
    enabled: item.action === ARR_PROVIDER_ACTION.create,
    settings: { ...item.settings },
    ...(secrets === undefined ? {} : { secrets }),
  };
}

function indexerInput(
  item: ArrIndexerPlanItem,
  choices: ArrImportChoices,
  sourceKey: string | undefined,
): ProviderInput {
  if (item.implementation === null) {
    throw new Error(`indexer ${item.name} has no implementation`);
  }
  if (item.viaProwlarr && (sourceKey === undefined || sourceKey.length === 0)) {
    throw new Error("the Prowlarr key is missing, so its feed cannot be added");
  }
  const secrets = item.viaProwlarr
    ? { [ARR_INDEXER_KEY_FIELD]: sourceKey }
    : suppliedSecrets(item.key, "site", item.implementation, choices);
  // A definition row names its document; the URL, protocol and privacy come
  // from the definition itself, so writing them would only risk disagreeing.
  const settings: Record<string, unknown> =
    item.settings !== undefined
      ? { ...item.settings }
      : item.definitionId !== null
        ? { [ARR_PROVIDER_FIELDS.definitionId]: item.definitionId }
        : { [ARR_PROVIDER_FIELDS.baseUrl]: item.baseUrl };
  if (item.settings === undefined && item.definitionId === null) {
    if (item.protocol !== "unknown") settings[ARR_PROVIDER_FIELDS.protocol] = item.protocol;
    if (item.privacy !== null) settings[ARR_PROVIDER_FIELDS.privacy] = item.privacy;
  }
  return {
    id: item.providerId,
    kind: "site",
    implementation: item.implementation,
    name: item.name,
    enabled: item.action === ARR_PROVIDER_ACTION.create,
    settings,
    ...(secrets === undefined ? {} : { secrets }),
  };
}

function failureMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  return "the write was refused";
}

/**
 * Apply the settings first, then the provider rows.
 *
 * The settings writer is atomic for its batch; each provider row is its own
 * row. A failed row is reported and does not roll back the others — one bad
 * client must not hide nine good imports — and the whole call is idempotent
 * because the planner marks an existing row `already`.
 */
export function applyArrImport(options: ArrApplyOptions): ArrApplyOutcome {
  const counts = emptyCounts();
  const items: ArrApplyItem[] = [];
  const { plan, choices, writer, actor, sourceKey, note } = options;

  const settingUpdates: SettingUpdate[] = [];
  const settingItems: { key: string; name: string; value: unknown; action: string }[] = [];
  for (const root of plan.roots) {
    if (root.action === ARR_SETTING_ACTION.set) {
      settingUpdates.push({ key: root.key, value: root.to, note });
      settingItems.push({ key: root.key, name: root.from, value: root.to, action: root.action });
    } else {
      const result: ArrApplyResult =
        root.action === ARR_SETTING_ACTION.keep ? ARR_APPLY_RESULT.kept : ARR_APPLY_RESULT.skipped;
      count(counts, result);
      items.push({
        key: root.key,
        name: root.from,
        result,
        providerId: null,
        detail:
          root.action === ARR_SETTING_ACTION.conflict
            ? `left ${root.current} in place; confirm ${root.to} to replace it`
            : root.action === ARR_SETTING_ACTION.keep
              ? "the root already held this value"
              : "no folder here matched; choose one in the Folders step",
      });
    }
  }
  for (const media of plan.mediaTypes) {
    if (media.action === ARR_SETTING_ACTION.set) {
      settingUpdates.push({ key: media.key, value: media.value, note });
      settingItems.push({
        key: media.key,
        name: media.mediaType,
        value: media.value,
        action: ARR_SETTING_ACTION.set,
      });
    } else {
      count(counts, ARR_APPLY_RESULT.kept);
      items.push({
        key: media.key,
        name: media.mediaType,
        result: ARR_APPLY_RESULT.kept,
        providerId: null,
        detail: "the media type was already on",
      });
    }
  }

  if (settingUpdates.length > 0) {
    const written = writer.writeSettings(settingUpdates, actor);
    for (const item of settingItems) {
      if (written.ok) {
        count(counts, ARR_APPLY_RESULT.set);
        items.push({
          key: item.key,
          name: item.name,
          result: ARR_APPLY_RESULT.set,
          providerId: null,
          detail: `set to ${String(item.value)}`,
        });
      } else {
        count(counts, ARR_APPLY_RESULT.failed);
        items.push({
          key: item.key,
          name: item.name,
          result: ARR_APPLY_RESULT.failed,
          providerId: null,
          detail: written.errors[0]?.message ?? "the setting was refused",
        });
      }
    }
  }

  for (const client of plan.clients) {
    if (client.action === ARR_PROVIDER_ACTION.already) {
      count(counts, ARR_APPLY_RESULT.already);
      items.push({
        key: client.key,
        name: client.name,
        result: ARR_APPLY_RESULT.already,
        providerId: client.providerId,
        detail: "the same client is already here",
      });
      continue;
    }
    if (client.action === ARR_PROVIDER_ACTION.skip) {
      count(counts, ARR_APPLY_RESULT.skipped);
      items.push({
        key: client.key,
        name: client.name,
        result: ARR_APPLY_RESULT.skipped,
        providerId: null,
        detail: client.reason ?? "left out",
      });
      continue;
    }
    try {
      const created = writer.createProvider(clientInput(client, choices));
      count(counts, ARR_APPLY_RESULT.created);
      items.push({
        key: client.key,
        name: client.name,
        result: ARR_APPLY_RESULT.created,
        providerId: created.id,
        detail:
          client.action === ARR_PROVIDER_ACTION["create-disabled"]
            ? "created disabled; a credential is still needed"
            : "created and enabled",
      });
    } catch (error) {
      count(counts, ARR_APPLY_RESULT.failed);
      items.push({
        key: client.key,
        name: client.name,
        result: ARR_APPLY_RESULT.failed,
        providerId: null,
        detail: failureMessage(error),
      });
    }
  }

  for (const indexer of plan.indexers) {
    if (indexer.action === ARR_PROVIDER_ACTION.already) {
      count(counts, ARR_APPLY_RESULT.already);
      items.push({
        key: indexer.key,
        name: indexer.name,
        result: ARR_APPLY_RESULT.already,
        providerId: indexer.providerId,
        detail: "the same feed is already here",
      });
      continue;
    }
    if (indexer.action === ARR_PROVIDER_ACTION.skip) {
      count(counts, ARR_APPLY_RESULT.skipped);
      items.push({
        key: indexer.key,
        name: indexer.name,
        result: ARR_APPLY_RESULT.skipped,
        providerId: null,
        detail: indexer.reason ?? "left out",
      });
      continue;
    }
    try {
      const created = writer.createProvider(indexerInput(indexer, choices, sourceKey));
      count(counts, ARR_APPLY_RESULT.created);
      items.push({
        key: indexer.key,
        name: indexer.name,
        result: ARR_APPLY_RESULT.created,
        providerId: created.id,
        detail:
          indexer.action === ARR_PROVIDER_ACTION["create-disabled"]
            ? "created disabled; its credential is still needed"
            : indexer.viaProwlarr
              ? "created through Prowlarr's own feed"
              : "created and enabled",
      });
    } catch (error) {
      count(counts, ARR_APPLY_RESULT.failed);
      items.push({
        key: indexer.key,
        name: indexer.name,
        result: ARR_APPLY_RESULT.failed,
        providerId: null,
        detail: failureMessage(error),
      });
    }
  }

  return { counts, items };
}
