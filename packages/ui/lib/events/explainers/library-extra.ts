import { LIBRARY_ACTION } from "../actions";
import { EVENT_TYPE, FACT_LABEL } from "../constants";
import { EventFacts } from "../facts";
import { asNumber, asRecord, asText, formatScalar } from "../format";
import type { EventExplainer, EventExplanation } from "../types";

type Payload = Record<string, unknown>;

function countValue(value: number | null): string | null {
  return value === null ? null : String(value);
}

function tagChangeList(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const parts: string[] = [];
  for (const raw of value) {
    const change = asRecord(raw);
    if (change === null) continue;
    const field = asText(change.field);
    if (field === null) continue;
    const before = asText(change.before) ?? "(empty)";
    const after = asText(change.after) ?? "(empty)";
    parts.push(`${field}: ${before} → ${after}`);
  }
  return parts.length === 0 ? null : parts.join("; ");
}

function policySummary(record: Payload | null): string | null {
  if (record === null) return null;
  const parts: string[] = [];
  const tracking = asText(record.tracking);
  if (tracking !== null) parts.push(`tracking ${tracking}`);
  if (typeof record.favourite === "boolean") {
    parts.push(`favourite ${record.favourite ? "on" : "off"}`);
  }
  const priority = asNumber(record.priority);
  if (priority !== null) parts.push(`priority ${priority}`);
  const origin = asText(record.origin);
  if (origin !== null) parts.push(`origin ${origin}`);
  return parts.length === 0 ? null : parts.join(", ");
}

function policyChangeLine(before: Payload | null, after: Payload | null): string | null {
  if (before === null || after === null) return null;
  const parts: string[] = [];
  const beforeTracking = asText(before.tracking);
  const afterTracking = asText(after.tracking);
  if (beforeTracking !== afterTracking && afterTracking !== null) {
    parts.push(`tracking ${beforeTracking ?? "none"} → ${afterTracking}`);
  }
  if (
    typeof before.favourite === "boolean" &&
    typeof after.favourite === "boolean" &&
    before.favourite !== after.favourite
  ) {
    parts.push(`favourite ${before.favourite ? "on" : "off"} → ${after.favourite ? "on" : "off"}`);
  }
  const beforePriority = asNumber(before.priority);
  const afterPriority = asNumber(after.priority);
  if (beforePriority !== afterPriority && afterPriority !== null) {
    parts.push(`priority ${beforePriority ?? "none"} → ${afterPriority}`);
  }
  const beforeOrigin = asText(before.origin);
  const afterOrigin = asText(after.origin);
  if (beforeOrigin !== afterOrigin && afterOrigin !== null) {
    parts.push(`origin ${beforeOrigin ?? "none"} → ${afterOrigin}`);
  }
  return parts.length === 0 ? null : parts.join(", ");
}

function addMusicCountFacts(facts: EventFacts, source: Payload | null): void {
  if (source === null) return;
  facts
    .addNumber(FACT_LABEL.files, asNumber(source.files))
    .addNumber(FACT_LABEL.tagsWritten, asNumber(source.tagsWritten))
    .addNumber(FACT_LABEL.tagsSkipped, asNumber(source.tagsSkipped))
    .addNumber(FACT_LABEL.tagsRefused, asNumber(source.tagsRefused))
    .addNumber(FACT_LABEL.artifactsWritten, asNumber(source.artifactsWritten))
    .addNumber(FACT_LABEL.artifactsSkipped, asNumber(source.artifactsSkipped))
    .addNumber(FACT_LABEL.artifactsRefused, asNumber(source.artifactsRefused));
}

const explainPolicyChanged: EventExplainer = (event, payload, eventClass) => {
  const before = asRecord(payload.before);
  const after = asRecord(payload.after);
  const catalogKey =
    (after === null ? null : asText(after.catalogKey)) ?? event.subjectId;
  const beforeSummary = policySummary(before);
  const afterSummary = policySummary(after);
  const changeLine = policyChangeLine(before, after);
  const afterTracking = after === null ? null : asText(after.tracking);
  const beforeTracking = before === null ? null : asText(before.tracking);
  const created = before === null && after !== null;
  const title = created
    ? `Set library policy${catalogKey === null ? "" : ` for ${catalogKey}`}${afterTracking === null ? "" : `: tracking ${afterTracking}`}`
    : changeLine === null
      ? `Library policy updated${catalogKey === null ? "" : ` for ${catalogKey}`}`
      : `Library policy changed${catalogKey === null ? "" : ` for ${catalogKey}`}: ${changeLine}`;
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.catalogKey, catalogKey, true)
    .add(FACT_LABEL.media, event.mediaType)
    .add(FACT_LABEL.tracking, afterTracking ?? beforeTracking)
    .add(FACT_LABEL.before, beforeSummary)
    .add(FACT_LABEL.after, afterSummary)
    .add(FACT_LABEL.origin, after === null ? null : asText(after.origin))
    .add(FACT_LABEL.reason, after === null ? null : asText(after.reason))
    .add(FACT_LABEL.changedBy, event.actor, true);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: "Library · policy changed",
    title,
    explanation:
      "A catalog title's policy changed. Tracking decides whether Freebootarr follows future releases, backfills everything or stops pursuing the title; favourite and priority order it for discovery and acquisition. Policies change only by a person, an import list or a migration, never by a metadata refresh.",
    facts: facts.toArray(),
    actions: [LIBRARY_ACTION],
    decision: null,
  };
};

const explainBackfillCompleted: EventExplainer = (event, payload, eventClass) => {
  const runId = asText(payload.runId) ?? event.runId;
  const scanned = asNumber(payload.scanned);
  const matched = asNumber(payload.matched);
  const created = asNumber(payload.created) ?? 0;
  const skipped = asNumber(payload.skipped);
  const complete = typeof payload.complete === "boolean" ? payload.complete : null;
  const nextOffset = asNumber(payload.nextOffset);
  const title = complete === true
    ? `Library backfill finished: ${created} wanted item${created === 1 ? "" : "s"} created`
    : `Library backfill page finished: ${created} wanted item${created === 1 ? "" : "s"} created, more available`;
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.run, runId, true)
    .add(FACT_LABEL.metadataScanned, countValue(scanned))
    .add(FACT_LABEL.matched, countValue(matched))
    .addNumber(FACT_LABEL.created, created)
    .add(FACT_LABEL.skipped, countValue(skipped))
    .addBoolean(FACT_LABEL.complete, complete)
    .addNumber(FACT_LABEL.nextOffset, nextOffset);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: "Library · backfill completed",
    title,
    explanation:
      "A bounded backfill read tracking=all policies and created wanted items for titles that were neither owned nor already wanted. Complete shows whether every matching title has been visited; next offset is where a follow-up continues. Policies that cannot be backfilled yet, such as series without an episode inventory, are left untouched.",
    facts: facts.toArray(),
    actions: [LIBRARY_ACTION],
    decision: null,
  };
};

const explainOrganiseMove: EventExplainer = (event, payload, eventClass) => {
  const held = event.type === EVENT_TYPE.libraryHeld;
  const runId = asText(payload.runId) ?? event.runId;
  const itemId = asNumber(payload.itemId);
  const from = asText(payload.from);
  const to = asText(payload.to);
  const title = held
    ? `Held conflicting file${from === null ? "" : ` “${from}”`}`
    : `Organised${from === null ? " a file" : ` “${from}”`}${to === null ? "" : ` to “${to}”`}`;
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.run, runId, true)
    .add(FACT_LABEL.itemId, countValue(itemId), true)
    .add(FACT_LABEL.from, from, true)
    .add(FACT_LABEL.to, to, true)
    .add(FACT_LABEL.media, event.mediaType);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: held ? "Library · file held aside" : "Library · file organised",
    title,
    explanation: held
      ? "The organise target was already occupied, so the existing file there was moved into the library's hold area instead of being overwritten. The journal keeps the move so a later undo can put it back while the file identity still matches."
      : "The organise run moved the file to its library path and updated the library record and move journal. Nothing was overwritten; a later undo can move it back while the file identity still matches.",
    facts: facts.toArray(),
    actions: [LIBRARY_ACTION],
    decision: null,
  };
};

const explainUndone: EventExplainer = (event, payload, eventClass) => {
  const runId = asText(payload.runId) ?? event.runId;
  const reversedMoveId = asNumber(payload.reversedMoveId);
  const from = asText(payload.from);
  const to = asText(payload.to);
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.run, runId, true)
    .add(FACT_LABEL.reversedMoveId, countValue(reversedMoveId), true)
    .add(FACT_LABEL.from, from, true)
    .add(FACT_LABEL.to, to, true);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: "Library · organise undone",
    title:
      to === null
        ? "Undid an organise move"
        : `Restored “${to}” to its previous path`,
    explanation:
      "An organise undo reversed one journaled move, putting the file back at its original path and restoring the library record. Files that changed or disappeared since the move are refused instead of being overwritten.",
    facts: facts.toArray(),
    actions: [LIBRARY_ACTION],
    decision: null,
  };
};

const explainMetadataResearched: EventExplainer = (event, payload, eventClass) => {
  const candidateId = asNumber(payload.candidateId);
  const provider = asText(payload.provider);
  const query = asText(payload.query);
  const year = asNumber(payload.year);
  const found = asNumber(payload.found);
  const written = asNumber(payload.written);
  const warnings =
    Array.isArray(payload.warnings) && payload.warnings.length > 0
      ? formatScalar(payload.warnings)
      : null;
  const title =
    found === null
      ? "Metadata re-search finished"
      : `Metadata re-search found ${found} candidate${found === 1 ? "" : "s"}${written === null ? "" : `, ${written} written`}`;
  const facts = new EventFacts();
  facts
    .addNumber(FACT_LABEL.candidateId, candidateId)
    .add(FACT_LABEL.provider, provider)
    .add(FACT_LABEL.query, query)
    .addNumber(FACT_LABEL.year, year)
    .addNumber(FACT_LABEL.found, found)
    .addNumber(FACT_LABEL.written, written)
    .add(FACT_LABEL.warnings, warnings)
    .add(FACT_LABEL.media, event.mediaType);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: "Library · metadata researched",
    title,
    explanation:
      "An operator re-ran the metadata provider search for a review candidate. The provider, query and year are recorded with how many candidates were returned and saved to the review queue; warnings show anything the provider reported.",
    facts: facts.toArray(),
    actions: [LIBRARY_ACTION],
    decision: null,
  };
};

const explainMetadataDecided: EventExplainer = (event, payload, eventClass) => {
  const candidateId = asNumber(payload.candidateId);
  const provider = asText(payload.provider);
  const providerId = asText(payload.providerId);
  const state = asText(payload.state) ?? "decided";
  const providerText = provider ?? "the provider";
  let title: string;
  let explanation: string;
  if (state === "accepted") {
    title = `Accepted metadata match from ${providerText}`;
    explanation =
      "The candidate was accepted as the title's metadata. Accepting writes the subject metadata, the provider alias and this decision in one transaction, and a later metadata refresh keeps the accepted row.";
  } else if (state === "rejected") {
    title = `Rejected metadata match from ${providerText}`;
    explanation =
      "The candidate was dismissed from the review queue. The title's stored metadata did not change.";
  } else if (state === "never") {
    title = `Blocked metadata match from ${providerText}`;
    explanation =
      "The candidate was marked never-suggest, so this provider match is not offered for the title again. The title's stored metadata did not change.";
  } else {
    title = `Metadata candidate decision: ${state}`;
    explanation = `The review candidate was marked ${state}. The title's stored metadata did not change.`;
  }
  const facts = new EventFacts();
  facts
    .addNumber(FACT_LABEL.candidateId, candidateId)
    .add(FACT_LABEL.provider, provider)
    .add(FACT_LABEL.providerId, providerId, true)
    .add(FACT_LABEL.state, state)
    .add(FACT_LABEL.reason, asText(payload.reason))
    .add(FACT_LABEL.media, event.mediaType);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: `Library · metadata ${state}`,
    title,
    explanation,
    facts: facts.toArray(),
    actions: [LIBRARY_ACTION],
    decision: null,
  };
};

const explainMetadataWritten: EventExplainer = (event, payload, eventClass) => {
  const undone = event.type === EVENT_TYPE.libraryMetadataUndone;
  const writeId = asNumber(payload.writeId);
  const catalogKey = asText(payload.catalogKey);
  const kind = asText(payload.kind);
  const targetPath = asText(payload.targetPath);
  const backupPath = asText(payload.backupPath);
  const sha256 = asText(payload.sha256);
  const bytes = asNumber(payload.bytes);
  const subject = targetPath ?? catalogKey ?? "a library file";
  const kindLabel = kind ?? "metadata";
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.writeId, countValue(writeId), true)
    .add(FACT_LABEL.catalogKey, catalogKey, true)
    .add(FACT_LABEL.kind, kind)
    .add(FACT_LABEL.targetPath, targetPath, true)
    .add(FACT_LABEL.backupPath, backupPath, true)
    .add(FACT_LABEL.sha256, sha256, true)
    .addNumber(FACT_LABEL.bytes, bytes)
    .add(FACT_LABEL.origin, undone ? null : asText(payload.source))
    .add(FACT_LABEL.run, asText(payload.runId) ?? event.runId, true)
    .add(FACT_LABEL.media, event.mediaType);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: undone
      ? "Library · metadata write undone"
      : "Library · metadata written",
    title: undone
      ? `Undid ${kindLabel} write: ${subject}`
      : `Wrote ${kindLabel}: ${subject}`,
    explanation: undone
      ? "The metadata write was reversed. The previous file came back from its backup, or a file the write created was removed; only targets whose bytes still matched the recorded SHA-256 were reversed."
      : "The metadata writer created or replaced a library file and journaled the write. When an existing file was replaced a backup was kept, so the run can be undone while the file still matches the recorded SHA-256.",
    facts: facts.toArray(),
    actions: [LIBRARY_ACTION],
    decision: null,
  };
};

const explainTagsRepaired: EventExplainer = (event, payload, eventClass) => {
  const itemId = asNumber(payload.itemId);
  const catalogKey = asText(payload.catalogKey);
  const path = asText(payload.path);
  const backupPath = asText(payload.backupPath);
  const changes = tagChangeList(payload.changes);
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.itemId, countValue(itemId), true)
    .add(FACT_LABEL.catalogKey, catalogKey, true)
    .add(FACT_LABEL.path, path, true)
    .add(FACT_LABEL.backupPath, backupPath, true)
    .add(FACT_LABEL.changes, changes)
    .add(FACT_LABEL.run, event.runId, true)
    .add(FACT_LABEL.media, event.mediaType);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: "Library · music tags repaired",
    title: path === null ? "Repaired music tags" : `Repaired music tags: ${path}`,
    explanation:
      "The file's embedded music tags were rewritten to match the scan's confirmed match template. Only the fields that differed were changed, and a byte-identical backup was kept before writing so the change can be reversed.",
    facts: facts.toArray(),
    actions: [LIBRARY_ACTION],
    decision: null,
  };
};

const explainMusicEnriched: EventExplainer = (event, payload, eventClass) => {
  const catalogKey = asText(payload.catalogKey);
  const releaseId = asText(payload.releaseId) ?? event.subjectId;
  const title = asText(payload.title);
  const artist = asText(payload.artist);
  const status = asText(payload.status);
  const album = title ?? catalogKey ?? "a music album";
  const titleText =
    status === "review"
      ? `Music enrichment needs review: “${album}”`
      : `Enriched “${album}”${artist === null ? "" : ` by ${artist}`}`;
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.catalogKey, catalogKey, true)
    .add(FACT_LABEL.title, title)
    .add(FACT_LABEL.artist, artist)
    .add(FACT_LABEL.releaseId, releaseId, true)
    .add(FACT_LABEL.status, status);
  addMusicCountFacts(facts, payload);
  facts
    .add(FACT_LABEL.run, asText(payload.runId) ?? event.runId, true)
    .add(FACT_LABEL.media, event.mediaType);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: status === "review" ? "Library · music enrichment review" : "Library · music enriched",
    title: titleText,
    explanation:
      status === "review"
        ? "MusicBrainz resolved the album and enrichment ran, but at least one tag or sidecar was refused, so the album needs review. Refused changes were left untouched; written items have backups in the journal."
        : "MusicBrainz resolved the album and enriched its files with canonical tags and sidecars. Written items have backups in the journal; skipped items already matched what the provider returned.",
    facts: facts.toArray(),
    actions: [LIBRARY_ACTION],
    decision: null,
  };
};

const explainMusicEnrichFailed: EventExplainer = (event, payload, eventClass) => {
  const catalogKey = asText(payload.catalogKey);
  const reason = asText(payload.reason);
  const counts = asRecord(payload.counts);
  const tagsFailed = counts === null ? null : asNumber(counts.tagsFailed);
  const artifactsFailed = counts === null ? null : asNumber(counts.artifactsFailed);
  const failedParts: string[] = [];
  if (tagsFailed !== null) failedParts.push(`${tagsFailed} tag write${tagsFailed === 1 ? "" : "s"}`);
  if (artifactsFailed !== null) {
    failedParts.push(`${artifactsFailed} sidecar write${artifactsFailed === 1 ? "" : "s"}`);
  }
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.catalogKey, catalogKey, true)
    .add(FACT_LABEL.releaseId, event.subjectId, true)
    .add(FACT_LABEL.reason, reason)
    .add(FACT_LABEL.failed, failedParts.length === 0 ? null : failedParts.join(", "));
  addMusicCountFacts(facts, counts);
  facts
    .add(FACT_LABEL.run, asText(payload.runId) ?? event.runId, true)
    .add(FACT_LABEL.media, event.mediaType);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: "Library · music enrichment failed",
    title:
      catalogKey === null
        ? "Music enrichment failed"
        : `Music enrichment failed for ${catalogKey}`,
    explanation:
      "The album's enrichment pass ended with failed writes. Items that were written stay journaled with their backups; the reason and counts show what failed.",
    facts: facts.toArray(),
    actions: [LIBRARY_ACTION],
    decision: null,
  };
};

const explainMusicEnrichQueued: EventExplainer = (event, payload, eventClass) => {
  const runId = asText(payload.runId) ?? event.runId;
  const queued = asNumber(payload.queued);
  const skipped = asNumber(payload.skipped);
  const complete = typeof payload.complete === "boolean" ? payload.complete : null;
  const title =
    queued === null
      ? "Queued music albums for enrichment"
      : queued === 0
        ? "No albums newly queued for enrichment"
        : `Queued ${queued} album${queued === 1 ? "" : "s"} for enrichment${complete === false ? " (more available)" : ""}`;
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.run, runId, true)
    .add(FACT_LABEL.items, countValue(queued), true)
    .add(FACT_LABEL.skipped, countValue(skipped), true)
    .addBoolean(FACT_LABEL.complete, complete)
    .add(FACT_LABEL.media, event.mediaType);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: "Library · music enrichment queued",
    title,
    explanation:
      "A bounded page of the music catalog was added to the enrichment queue. Albums already tracked are skipped unless they were explicitly requeued, so queuing again does not reset finished or in-progress rows; complete shows whether the end of the catalog was reached.",
    facts: facts.toArray(),
    actions: [LIBRARY_ACTION],
    decision: null,
  };
};

export function explainLibraryExtra(
  event: Parameters<EventExplainer>[0],
  payload: Payload,
  eventClass: Parameters<EventExplainer>[2],
): EventExplanation | null {
  switch (event.type) {
    case EVENT_TYPE.libraryPolicyChanged:
      return explainPolicyChanged(event, payload, eventClass);
    case EVENT_TYPE.libraryBackfillCompleted:
      return explainBackfillCompleted(event, payload, eventClass);
    case EVENT_TYPE.libraryHeld:
    case EVENT_TYPE.libraryOrganised:
      return explainOrganiseMove(event, payload, eventClass);
    case EVENT_TYPE.libraryUndone:
      return explainUndone(event, payload, eventClass);
    case EVENT_TYPE.libraryMetadataResearched:
      return explainMetadataResearched(event, payload, eventClass);
    case EVENT_TYPE.libraryMetadataDecided:
      return explainMetadataDecided(event, payload, eventClass);
    case EVENT_TYPE.libraryMetadataWritten:
    case EVENT_TYPE.libraryMetadataUndone:
      return explainMetadataWritten(event, payload, eventClass);
    case EVENT_TYPE.libraryTagsRepaired:
      return explainTagsRepaired(event, payload, eventClass);
    case EVENT_TYPE.libraryMusicEnriched:
      return explainMusicEnriched(event, payload, eventClass);
    case EVENT_TYPE.libraryMusicEnrichFailed:
      return explainMusicEnrichFailed(event, payload, eventClass);
    case EVENT_TYPE.libraryMusicEnrichQueued:
      return explainMusicEnrichQueued(event, payload, eventClass);
    default:
      return null;
  }
}
