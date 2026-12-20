import { formatIecBytes } from "../../bytes";
import {
  EVENT_LOG_ACTION,
  EVENTS_ACTION,
  SETTINGS_ACTION,
  settingsHref,
} from "../actions";
import { eventClassLabel } from "../classes";
import {
  EVENT_PRUNE_SCOPE,
  EVENT_TYPE,
  FACT_LABEL,
  SETTINGS_PANE,
  SETTING_SCOPE,
} from "../constants";
import { EventFacts } from "../facts";
import { asNumber, asRecord, asText, wordList } from "../format";
import type { EventAction, EventExplainer } from "../types";
import { explainFallback } from "./fallback";

const RECOVERY_ACTION: EventAction = {
  href: settingsHref(SETTING_SCOPE.shared, SETTINGS_PANE.recovery, null),
  label: "Recovery",
};

function classBreakdown(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const parts: string[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    const eventClass = asText(record?.eventClass);
    const count = asNumber(record?.count);
    if (eventClass !== null && count !== null) {
      parts.push(`${eventClassLabel(eventClass)} ${count}`);
    }
  }
  return parts.length === 0 ? null : parts.join(", ");
}

function recoveryKindLabel(kind: string | null): string {
  if (kind === "tag-repair") return "tag-repair backup";
  if (kind === "import-hold") return "upgrade hold";
  return kind === null ? "recovery copy" : wordList(kind).toLowerCase();
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

function recordNumber(record: Record<string, unknown> | null, key: string): number | null {
  return record === null ? null : asNumber(record[key]);
}

export const explainSystem: EventExplainer = (event, payload, eventClass) => {
  if (event.type === EVENT_TYPE.recoveryPruned) {
    const removed = asNumber(payload.removed);
    const kept = asNumber(payload.kept);
    const refused = asNumber(payload.refused);
    const bytesFreed = asNumber(payload.bytesFreed);
    const retentionDays = asNumber(payload.retentionDays);
    const facts = new EventFacts();
    facts
      .addNumber(FACT_LABEL.removed, removed)
      .addNumber(FACT_LABEL.kept, kept)
      .addNumber(FACT_LABEL.refused, refused)
      .add(
        FACT_LABEL.bytesFreed,
        bytesFreed === null ? null : formatIecBytes(bytesFreed),
        true,
      )
      .add(FACT_LABEL.retention, retentionDays === null ? null : `${retentionDays} days`);
    const removedCount = removed ?? 0;
    const keptCount = kept ?? 0;
    const refusedCount = refused ?? 0;
    const retentionText =
      retentionDays !== null && retentionDays > 0 ? ` older than ${retentionDays} days` : "";
    const freedText =
      bytesFreed === null || bytesFreed <= 0 ? "" : `, freeing ${formatIecBytes(bytesFreed)}`;
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: "Recovery · copies pruned",
      title: `Recovery copies pruned: ${removedCount} removed`,
      explanation:
        `The recovery cleanup deleted ${removedCount} expired ${plural(removedCount, "backup copy", "backup copies")}${retentionText}${freedText}, ` +
        `kept ${keptCount} and refused ${refusedCount}. A copy is only removed when its library target still exists; ` +
        "unreadable copies or failed removals are refused. Manage copies and recovery retention under Settings → Recovery.",
      facts: facts.toArray(),
      actions: [RECOVERY_ACTION, SETTINGS_ACTION],
      decision: null,
    };
  }

  if (event.type === EVENT_TYPE.recoveryRestored) {
    const itemId = asText(payload.itemId);
    const kind = asText(payload.kind);
    const fromPath = asText(payload.fromPath);
    const toPath = asText(payload.toPath);
    const displacedTo = asText(payload.displacedTo);
    const facts = new EventFacts();
    facts
      .add(FACT_LABEL.itemId, itemId, true)
      .add(FACT_LABEL.kind, kind)
      .add(FACT_LABEL.from, fromPath, true)
      .add(FACT_LABEL.to, toPath, true)
      .add(FACT_LABEL.displacedTo, displacedTo, true);
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: "Recovery · copy restored",
      title: `Restored ${recoveryKindLabel(kind)}`,
      explanation:
        "The recovery copy was moved from the hold area back to its library path. If a file was already there, it was moved into the hold area instead of being deleted; a missing target was recreated from the backup. The item is no longer a pending recovery copy.",
      facts: facts.toArray(),
      actions: [RECOVERY_ACTION, SETTINGS_ACTION],
      decision: null,
    };
  }

  if (event.type === EVENT_TYPE.setupArrImport) {
    const kind = asText(payload.kind);
    const address = asText(payload.address);
    const keySource = asText(payload.keySource);
    const counts = asRecord(payload.counts);
    const created = recordNumber(counts, "created");
    const set = recordNumber(counts, "set");
    const facts = new EventFacts();
    facts
      .add(FACT_LABEL.kind, kind)
      .add(FACT_LABEL.address, address, true)
      .add(FACT_LABEL.keySource, keySource)
      .addNumber(FACT_LABEL.created, created)
      .addNumber(FACT_LABEL.settingsSet, set)
      .addNumber(FACT_LABEL.kept, recordNumber(counts, "kept"))
      .addNumber(FACT_LABEL.alreadyPresent, recordNumber(counts, "already"))
      .addNumber(FACT_LABEL.skipped, recordNumber(counts, "skipped"))
      .addNumber(FACT_LABEL.failed, recordNumber(counts, "failed"));
    const appName = kind === null ? "*arr app" : wordList(kind);
    const countTitle =
      created === null && set === null
        ? ""
        : `: ${created ?? 0} ${plural(created ?? 0, "provider row", "provider rows")} created` +
          (set === null ? "" : `, ${set} ${plural(set, "setting", "settings")} set`);
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: "Setup · *arr import",
      title: `${appName} import applied${countTitle}`,
      explanation:
        `Setup read the running ${appName} instance${address === null ? "" : ` at ${address}`} and applied the chosen import into Freebootarr: ` +
        "the settings and provider rows counted below. Rows that already existed or were not chosen were kept or skipped, " +
        `and ${appName} itself was not changed.`,
      facts: facts.toArray(),
      actions: [SETTINGS_ACTION],
      decision: null,
    };
  }

  if (event.type !== EVENT_TYPE.eventPruned) {
    return explainFallback(event, payload, eventClass);
  }
  const scope = asText(payload.scope);
  const retentionDays = asNumber(payload.retentionDays);
  const cutoff = asText(payload.cutoff);
  const deleted = asNumber(payload.deleted);
  const remaining = asNumber(payload.remaining);
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.scope, scope, true)
    .add(FACT_LABEL.retention, retentionDays === null ? null : `${retentionDays} days`)
    .add(FACT_LABEL.cutoff, cutoff, true)
    .add(FACT_LABEL.deleted, deleted === null ? null : String(deleted))
    .add(FACT_LABEL.remaining, remaining === null ? null : String(remaining))
    .add(FACT_LABEL.classes, classBreakdown(payload.byClass));

  const scopeText =
    scope === EVENT_PRUNE_SCOPE.all
      ? "every event in the log"
      : scope === EVENT_PRUNE_SCOPE.before
        ? "events older than an explicit cut-off"
        : retentionDays !== null && retentionDays > 0
          ? `events older than ${retentionDays} days`
          : "no events, because retention is disabled";
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: "Event log · prune",
    title: `Event log pruned: ${deleted ?? 0} removed`,
    explanation:
      `The retention cleanup deleted ${scopeText}. Decisions are never pruned, and one ${EVENT_TYPE.eventPruned} record is kept to show what the cleanup did. ` +
      "Change the retention window or preview a manual cleanup under Settings → Event log.",
    facts: facts.toArray(),
    actions: [EVENT_LOG_ACTION, EVENTS_ACTION],
    decision: null,
  };
};
