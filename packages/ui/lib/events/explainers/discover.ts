import {
  DECISIONS_ACTION,
  TASTE_ACTION,
  wantedAction,
} from "../actions";
import { EVENT_TYPE, FACT_LABEL } from "../constants";
import { EventFacts } from "../facts";
import { asNumber, asRecord, asText, decisionHint } from "../format";
import type { EventExplainer, EventExplanation } from "../types";
import { explainFallback } from "./fallback";

function listText(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const parts: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string" && entry.length > 0) parts.push(entry);
    else if (typeof entry === "number" && Number.isFinite(entry)) parts.push(String(entry));
  }
  return parts.length === 0 ? null : parts.join(", ");
}

function refusedCount(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return Array.isArray(value) ? value.length : null;
}

function refusalMessages(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const messages: string[] = [];
  for (const entry of value) {
    const message = asText(asRecord(entry)?.message);
    if (message !== null) messages.push(message);
  }
  return messages;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function discoverLabel(
  catalogKey: string | null,
  tmdbId: string | null,
  eventSubjectId: string | null,
): string {
  return catalogKey ?? tmdbId ?? eventSubjectId ?? "a discover card";
}

type EventInput = Parameters<EventExplainer>;

function explainWant(
  event: EventInput[0],
  payload: EventInput[1],
  eventClass: EventInput[2],
): EventExplanation {
  const media = asText(payload.media) ?? event.mediaType;
  const tmdbId = asText(payload.tmdbId);
  const catalogKey = asText(payload.catalogKey) ?? event.subjectId;
  const label = discoverLabel(catalogKey, tmdbId, event.subjectId);
  const mode = asText(payload.mode);
  const tracking = asText(payload.tracking);
  const seasons = listText(payload.seasons);
  const created = asNumber(payload.created);
  const createdIds = listText(payload.createdIds);
  const refused = refusedCount(payload.refused);
  const refusals = refusalMessages(payload.refused);

  const facts = new EventFacts()
    .add(FACT_LABEL.media, media)
    .add(FACT_LABEL.catalogKey, catalogKey, true)
    .add(FACT_LABEL.tmdbId, tmdbId, true)
    .add(FACT_LABEL.mode, mode)
    .add(FACT_LABEL.tracking, tracking)
    .add(FACT_LABEL.seasons, seasons, true)
    .addNumber(FACT_LABEL.created, created)
    .add(FACT_LABEL.createdIds, createdIds, true)
    .addNumber(FACT_LABEL.refused, refused)
    .add(FACT_LABEL.run, event.runId, true);

  const refusedTotal = refused ?? 0;
  const title =
    created === 0
      ? refusedTotal > 0
        ? `Wanted cap refused “${label}”`
        : `“${label}” was already on the wanted list`
      : created !== null && created > 1
        ? `Added ${plural(created, "wanted item")} from “${label}”`
        : `Added “${label}” to the wanted list`;

  const addedClause =
    created !== null && created > 0
      ? `A Discover card was added to the wanted list (${plural(created, "new wanted item")}).`
      : created === 0
        ? "A Discover card was sent to the wanted list, but no new wanted items were written."
        : "A Discover card was added to the wanted list.";
  const refusedClause =
    refusedTotal > 0
      ? ` ${plural(refusedTotal, "wanted item")} ${refusedTotal === 1 ? "was" : "were"} refused by a wanted cap.` +
        (refusals.length > 0 ? ` ${refusals.join("; ")}` : "")
      : "";
  const explanation = `${addedClause} For a TV series this writes one wanted item per selected season; the tracking setting decides whether future seasons follow automatically. The paired library policy event records the tracking change.${refusedClause}`;

  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: "Discover · added to wanted list",
    title,
    explanation,
    facts: facts.toArray(),
    actions: [wantedAction(event.mediaType)],
    decision: decisionHint(payload),
  };
}

function explainDismissed(
  event: EventInput[0],
  payload: EventInput[1],
  eventClass: EventInput[2],
): EventExplanation {
  const media = asText(payload.media) ?? event.mediaType;
  const tmdbId = asText(payload.tmdbId);
  const catalogKey = asText(payload.catalogKey) ?? event.subjectId;
  const label = discoverLabel(catalogKey, tmdbId, event.subjectId);
  const facts = new EventFacts()
    .add(FACT_LABEL.media, media)
    .add(FACT_LABEL.catalogKey, catalogKey, true)
    .add(FACT_LABEL.tmdbId, tmdbId, true)
    .add(FACT_LABEL.run, event.runId, true);

  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: "Discover · card dismissed",
    title: `Dismissed “${label}” from Discover`,
    explanation:
      "A Discover card was dismissed, so discovery stops suggesting it. The library policy event emitted alongside this one sets the subject's tracking to never; that policy is where the dismissal can be reversed.",
    facts: facts.toArray(),
    actions: [wantedAction(event.mediaType)],
    decision: decisionHint(payload),
  };
}

function explainMusicRecommended(
  event: EventInput[0],
  payload: EventInput[1],
  eventClass: EventInput[2],
): EventExplanation {
  const rawIds = payload.decisionIds;
  const decisionIds = listText(rawIds);
  const count = Array.isArray(rawIds) ? rawIds.length : null;
  const fingerprint = asText(payload.tasteFingerprint);
  const facts = new EventFacts()
    .add(FACT_LABEL.run, event.runId, true)
    .add(FACT_LABEL.decisionIds, decisionIds, true)
    .add(FACT_LABEL.fingerprint, fingerprint, true);

  const title =
    count === 0
      ? "Music discovery recorded no recommendations"
      : count === null
        ? "Music discovery recorded its recommendations"
        : `Music discovery recorded ${plural(count, "recommendation")}`;
  const explanation =
    count === 0
      ? "A music discovery run finished without recommending anything this time. The taste fingerprint hashes the taste settings the run used."
      : "A music discovery run recorded the decisions it recommends on the music recommendations shelf. The taste fingerprint hashes the taste settings used for the run; if it no longer matches your current taste, the recommendations were made with older preferences.";

  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: "Discover · music recommendations",
    title,
    explanation,
    facts: facts.toArray(),
    actions: [DECISIONS_ACTION, TASTE_ACTION],
    decision: decisionHint(payload),
  };
}

export const explainDiscover: EventExplainer = (event, payload, eventClass) => {
  if (event.type === EVENT_TYPE.discoverWantApplied) {
    return explainWant(event, payload, eventClass);
  }
  if (event.type === EVENT_TYPE.discoverDismissed) {
    return explainDismissed(event, payload, eventClass);
  }
  if (event.type === EVENT_TYPE.discoverMusicRecommended) {
    return explainMusicRecommended(event, payload, eventClass);
  }
  return explainFallback(event, payload, eventClass);
};
