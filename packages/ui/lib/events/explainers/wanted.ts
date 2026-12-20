import {
  WANTED_QUALITY_BEST,
  WANTED_QUALITY_DEFAULT,
} from "../../../components/discover/wanted-types";
import { RSS_ACTION, SCORING_ACTION, wantedAction } from "../actions";
import { EVENT_TYPE, FACT_LABEL, WANTED_BULK_ACTION } from "../constants";
import { EventFacts } from "../facts";
import { asNumber, asRecord, asText } from "../format";
import type { EventAffectedItem, EventExplainer } from "../types";
import { explainFallback } from "./fallback";

function describeBulkChange(from: string | null, to: string | null): string {
  if (to === null) return from === null ? "removed" : `removed (was ${from})`;
  return from === null ? `set to ${to}` : `${from} → ${to}`;
}

function wantedAffectedItems(value: unknown): readonly EventAffectedItem[] {
  if (!Array.isArray(value)) return [];
  const affected: EventAffectedItem[] = [];
  for (const raw of value) {
    const entry = asRecord(raw);
    if (entry === null) continue;
    const name = asText(entry.subjectName) ?? asText(entry.id);
    if (name === null) continue;
    affected.push({
      name,
      change: describeBulkChange(asText(entry.fromState), asText(entry.toState)),
      detail: asText(entry.domainId),
    });
  }
  return affected;
}

export const explainWanted: EventExplainer = (event, payload, eventClass) => {
  const item = asRecord(payload.item) ?? payload;
  const name = asText(item.subjectName) ?? event.subjectId ?? "an item";
  const itemId = asText(item.id);
  const domainId = asText(item.domainId);
  const state = asText(item.state);
  const reason = asText(item.reason);
  const actions = [wantedAction(event.mediaType), RSS_ACTION, SCORING_ACTION];

  if (event.type === EVENT_TYPE.wantedAdded) {
    const facts = new EventFacts();
    facts
      .add(FACT_LABEL.domain, domainId, true)
      .add(FACT_LABEL.state, state)
      .add(FACT_LABEL.why, reason)
      .add(FACT_LABEL.wantedId, itemId, true)
      .add(FACT_LABEL.run, event.runId, true);
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: "Wanted item · added",
      title: `Added “${name}” to the wanted list`,
      explanation:
        "Discovery put a new subject on the wanted list. The wanted list is what Freebootarr is trying to acquire; open it to inspect, ignore or remove the item.",
      facts: facts.toArray(),
      actions,
      decision: null,
    };
  }

  if (event.type === EVENT_TYPE.wantedStateChanged) {
    const from = asText(payload.from) ?? "unknown";
    const to = asText(payload.to) ?? "unknown";
    const changeReason = asText(payload.reason) ?? reason;
    const facts = new EventFacts();
    facts
      .add(FACT_LABEL.from, from)
      .add(FACT_LABEL.to, to)
      .add(FACT_LABEL.why, changeReason)
      .add(FACT_LABEL.wantedId, itemId, true);
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: `Wanted item · ${from} → ${to}`,
      title: `Moved “${name}” from ${from} to ${to}`,
      explanation:
        "A wanted item changed state. The wanted list shows its current state and lets you change it.",
      facts: facts.toArray(),
      actions,
      decision: null,
    };
  }

  if (event.type === EVENT_TYPE.wantedQualityChanged) {
    const from = asText(payload.from) ?? WANTED_QUALITY_DEFAULT;
    const to = asText(payload.to) ?? WANTED_QUALITY_DEFAULT;
    const facts = new EventFacts();
    facts
      .add(FACT_LABEL.from, from)
      .add(FACT_LABEL.to, to)
      .add(FACT_LABEL.wantedId, itemId, true);
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: `Wanted item · quality ${from} → ${to}`,
      title: to === WANTED_QUALITY_BEST
        ? `“${name}” will fetch the best quality available`
        : `“${name}” follows the media quality gate again`,
      explanation: to === WANTED_QUALITY_BEST
        ? "Acquisition ignores this media type's quality floor and ceiling for this item and picks the highest-ranked recognised release."
        : "Acquisition again applies this media type's quality floor and ceiling to this item.",
      facts: facts.toArray(),
      actions,
      decision: null,
    };
  }

  if (event.type === EVENT_TYPE.wantedRemoved) {
    const facts = new EventFacts();
    facts
      .add(FACT_LABEL.wantedId, itemId, true)
      .add(FACT_LABEL.domain, domainId, true)
      .add(FACT_LABEL.why, reason);
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: "Wanted item · removed",
      title: `Removed “${name}” from the wanted list`,
      explanation:
        "This item is no longer on the wanted list. It stays in the event record as an audit trail.",
      facts: facts.toArray(),
      actions: [wantedAction(event.mediaType)],
      decision: null,
    };
  }

  if (event.type === EVENT_TYPE.wantedCapHeld) {
    const held = asNumber(payload.held) ?? 0;
    const byCap = asRecord(payload.byCap);
    const daily = asNumber(byCap?.daily) ?? 0;
    const total = asNumber(byCap?.total) ?? 0;
    const facts = new EventFacts();
    facts
      .add(FACT_LABEL.domain, asText(payload.domainId), true)
      .addNumber(FACT_LABEL.held, held)
      .addNumber(FACT_LABEL.daily, daily)
      .addNumber(FACT_LABEL.total, total)
      .add(FACT_LABEL.run, event.runId, true);
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: "Wanted list · cap held",
      title: `Held ${held} eligible survivor${held === 1 ? "" : "s"} at the wanted cap`,
      explanation:
        "The run found these subjects eligible but a wanted cap had no room. Nothing was added for them; raise the cap or pause/delete active items to make room.",
      facts: facts.toArray(),
      actions: [wantedAction(event.mediaType)],
      decision: null,
    };
  }

  if (event.type === EVENT_TYPE.wantedBulkApplied) {
    const action = asText(payload.action);
    const isDelete = action === WANTED_BULK_ACTION.delete;
    const changed = asNumber(payload.changed) ?? 0;
    const matched = asNumber(payload.matched) ?? 0;
    const unchanged = asNumber(payload.unchanged) ?? 0;
    const refused = asNumber(payload.refused) ?? 0;
    const bulkState = asText(payload.state);
    const bulkReason = asText(payload.reason);
    const affected = wantedAffectedItems(payload.items);
    const facts = new EventFacts();
    facts
      .add(FACT_LABEL.action, action)
      .add(FACT_LABEL.state, bulkState)
      .addNumber(FACT_LABEL.matched, matched)
      .addNumber(FACT_LABEL.changed, changed)
      .addNumber(FACT_LABEL.unchanged, unchanged)
      .addNumber(FACT_LABEL.refused, refused)
      .add(FACT_LABEL.why, bulkReason);
    const noun = changed === 1 ? "item" : "items";
    const refusedNote = refused > 0 ? `; ${refused} ${refused === 1 ? "was" : "were"} refused` : "";
    const listedNote = affected.length > 0 ? " Every affected item is listed below." : "";
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: isDelete ? "Wanted list · bulk delete" : "Wanted list · bulk state change",
      title: isDelete
        ? `Bulk wanted delete: ${changed} ${noun} removed`
        : `Bulk wanted state change: ${changed} ${noun} moved to ${bulkState ?? "a new state"}`,
      explanation: isDelete
        ? `A single bulk delete matched ${matched} wanted item${matched === 1 ? "" : "s"} and removed ${changed}${refusedNote}.${listedNote}`
        : `A single bulk action matched ${matched} wanted item${matched === 1 ? "" : "s"} and moved ${changed} to ${bulkState ?? "a new state"}${refusedNote}.${listedNote}`,
      facts: facts.toArray(),
      affected,
      actions: [wantedAction(event.mediaType)],
      decision: null,
    };
  }

  return explainFallback(event, payload, eventClass);
};
