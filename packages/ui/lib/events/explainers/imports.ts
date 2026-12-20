import {
  DECISIONS_ACTION,
  DOWNLOADS_ACTION,
  LIBRARY_ACTION,
  SETTINGS_ACTION,
} from "../actions";
import { EVENT_TYPE, FACT_LABEL } from "../constants";
import { EventFacts } from "../facts";
import { asNumber, asText, decisionHint, formatScore } from "../format";
import type { EventExplainer } from "../types";
import { explainFallback } from "./fallback";

export const explainImports: EventExplainer = (event, payload, eventClass) => {
  switch (event.type) {
    case EVENT_TYPE.importPlaced:
    case EVENT_TYPE.importRefused:
      return placedOrRefused(event, payload, eventClass);
    case EVENT_TYPE.importCleanupSkipped:
      return cleanupSkipped(event, payload, eventClass);
    case EVENT_TYPE.importCleanupWaiting:
      return cleanupWaiting(event, payload, eventClass);
    case EVENT_TYPE.importFilesDeleted:
      return filesDeleted(event, payload, eventClass);
    case EVENT_TYPE.importCleanupRefused:
      return cleanupRefused(event, payload, eventClass);
    case EVENT_TYPE.importNamingFallback:
      return namingFallback(event, payload, eventClass);
    case EVENT_TYPE.importHeldSweep:
      return heldSweep(event, payload, eventClass);
    case EVENT_TYPE.importOutsideMatch:
      return outsideMatch(event, payload, eventClass);
    default:
      return explainFallback(event, payload, eventClass);
  }
};

function grabIdOf(payload: Record<string, unknown>, subjectId: string | null): string | null {
  return asText(payload.grabId) ?? subjectId;
}

const placedOrRefused: EventExplainer = (event, payload, eventClass) => {
  const placed = event.type === EVENT_TYPE.importPlaced;
  const files = asNumber(payload.files);
  const refused = asNumber(payload.refused);
  const targetRoot = asText(payload.targetRoot);
  const reason = asText(payload.reason);
  const code = asText(payload.code);
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.target, targetRoot, true)
    .add(FACT_LABEL.filesPlaced, files === null ? null : String(files), true)
    .add(FACT_LABEL.filesRefused, refused === null ? null : String(refused), true)
    .add(FACT_LABEL.code, code, true)
    .add(FACT_LABEL.reason, reason)
    .add(FACT_LABEL.import, event.subjectId, true);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: placed ? "Import · placed" : "Import · refused",
    title: placed
      ? `Import placed${files === null ? "" : `: ${files} file${files === 1 ? "" : "s"}`}`
      : "Import refused",
    explanation: placed
      ? "Finished download files were placed into the library and recorded. The library entry is the record; this event is its receipt."
      : "The import did not complete, so nothing from this attempt became a library record. The reason and code below say why.",
    facts: facts.toArray(),
    actions: [DOWNLOADS_ACTION, LIBRARY_ACTION, DECISIONS_ACTION],
    decision: decisionHint(payload),
  };
};

const cleanupSkipped: EventExplainer = (event, payload, eventClass) => {
  const clientId = asText(payload.clientId);
  const reason = asText(payload.reason);
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.client, clientId, true)
    .add(FACT_LABEL.reason, reason)
    .add(FACT_LABEL.grab, grabIdOf(payload, event.subjectId), true);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: "Import · cleanup skipped",
    title: "Download cleanup skipped",
    explanation:
      "The import finished, but the download files were kept because a placed path sits inside the download root. Deleting them would pull files the library still points at, so the client keeps them.",
    facts: facts.toArray(),
    actions: [DOWNLOADS_ACTION, SETTINGS_ACTION],
    decision: decisionHint(payload),
  };
};

const cleanupWaiting: EventExplainer = (event, payload, eventClass) => {
  const clientId = asText(payload.clientId);
  const ratio = asNumber(payload.ratio);
  const goal = asNumber(payload.goal);
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.client, clientId, true)
    .add(FACT_LABEL.ratio, ratio === null ? null : formatScore(ratio), true)
    .add(FACT_LABEL.goal, goal === null ? null : formatScore(goal), true)
    .add(FACT_LABEL.grab, grabIdOf(payload, event.subjectId), true);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: "Import · cleanup waiting",
    title:
      ratio === null || goal === null
        ? "Waiting for the seed goal before cleanup"
        : `Waiting for the seed goal: ${formatScore(ratio)} of ${formatScore(goal)}`,
    explanation:
      "The import finished, but the torrent has not reached its seed goal, so the download files are still in the client. Cleanup is retried on a later import tick.",
    facts: facts.toArray(),
    actions: [DOWNLOADS_ACTION, SETTINGS_ACTION],
    decision: decisionHint(payload),
  };
};

const filesDeleted: EventExplainer = (event, payload, eventClass) => {
  const clientId = asText(payload.clientId);
  const itemId = asText(payload.itemId);
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.client, clientId, true)
    .add(FACT_LABEL.itemId, itemId, true)
    .add(FACT_LABEL.grab, grabIdOf(payload, event.subjectId), true);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: "Import · files deleted",
    title: "Download files deleted",
    explanation:
      "The import finished and the download client removed the item and its files. The copy in the library is now the only one.",
    facts: facts.toArray(),
    actions: [DOWNLOADS_ACTION, LIBRARY_ACTION],
    decision: decisionHint(payload),
  };
};

const cleanupRefused: EventExplainer = (event, payload, eventClass) => {
  const clientId = asText(payload.clientId);
  const itemId = asText(payload.itemId);
  const kind = asText(payload.kind);
  const message = asText(payload.message);
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.client, clientId, true)
    .add(FACT_LABEL.itemId, itemId, true)
    .add(FACT_LABEL.kind, kind, true)
    .add(FACT_LABEL.message, message)
    .add(FACT_LABEL.grab, grabIdOf(payload, event.subjectId), true);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: "Import · cleanup refused",
    title: `Download cleanup refused${kind === null ? "" : `: ${kind}`}`,
    explanation:
      "The import finished, but the download client refused to delete the item's files. The kind and message below say why; cleanup is retried on a later tick unless the client cannot support the request.",
    facts: facts.toArray(),
    actions: [DOWNLOADS_ACTION, SETTINGS_ACTION],
    decision: decisionHint(payload),
  };
};

const namingFallback: EventExplainer = (event, payload, eventClass) => {
  const message = asText(payload.message);
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.message, message)
    .add(FACT_LABEL.grab, grabIdOf(payload, event.subjectId), true);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: "Import · naming fallback",
    title: "Naming template fell back",
    explanation:
      "The import naming template could not be applied to a file, so the importer used a default name. The warning below says what the template could not do.",
    facts: facts.toArray(),
    actions: [SETTINGS_ACTION, LIBRARY_ACTION],
    decision: decisionHint(payload),
  };
};

const heldSweep: EventExplainer = (_event, payload, eventClass) => {
  const removed = asNumber(payload.removed) ?? 0;
  const kept = asNumber(payload.kept) ?? 0;
  const refused = asNumber(payload.refused) ?? 0;
  const warnings = asNumber(payload.warnings) ?? 0;
  const facts = new EventFacts();
  facts
    .addNumber(FACT_LABEL.removed, removed)
    .addNumber(FACT_LABEL.kept, kept)
    .addNumber(FACT_LABEL.refused, refused)
    .addNumber(FACT_LABEL.warnings, warnings);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: "Import · held-copy sweep",
    title: `Held-copy sweep: ${removed} removed, ${kept} kept`,
    explanation:
      "The post-import sweep pruned expired held copies from upgraded targets. Held copies still inside the retention window are kept; refusals and warnings below are entries the sweep left alone.",
    facts: facts.toArray(),
    actions: [LIBRARY_ACTION, SETTINGS_ACTION],
    decision: null,
  };
};

const outsideMatch: EventExplainer = (_event, payload, eventClass) => {
  const clientId = asText(payload.clientId);
  const itemName = asText(payload.itemName);
  const itemId = asText(payload.itemId);
  const wantedId = asText(payload.wantedId);
  const matchedBy = asText(payload.matchedBy);
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.client, clientId, true)
    .add(FACT_LABEL.itemName, itemName, true)
    .add(FACT_LABEL.itemId, itemId, true)
    .add(FACT_LABEL.wantedId, wantedId, true)
    .add(FACT_LABEL.matchedBy, matchedBy, true);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: "Import · outside match",
    title: "Downloaded outside Freebootarr",
    explanation:
      "A finished download in a configured client has no approved grab, but its release matches a wanted item. The import poll records it as an outside match and approves it automatically — recording an approval and linking or creating the grab — so the normal import step can unpack and place it. Turn the scan off with import.match_outside_downloads.",
    facts: facts.toArray(),
    actions: [DOWNLOADS_ACTION, SETTINGS_ACTION],
    decision: null,
  };
};
