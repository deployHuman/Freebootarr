import { DECISIONS_ACTION, DOWNLOADS_ACTION } from "../actions";
import { EVENT_TYPE, FACT_LABEL } from "../constants";
import { EventFacts } from "../facts";
import { asNumber, asText, decisionHint } from "../format";
import type { EventExplainer } from "../types";
import { explainFallback } from "./fallback";

export const explainDownloads: EventExplainer = (event, payload, eventClass) => {
  if (event.type === EVENT_TYPE.grabSent || event.type === EVENT_TYPE.grabFailed) {
    return grabNarrative(event, payload, eventClass);
  }
  if (
    event.type === EVENT_TYPE.acquisitionGrabRefused ||
    event.type === EVENT_TYPE.acquisitionGrabUnapproved
  ) {
    return acquisitionNarrative(event, payload, eventClass);
  }
  return explainFallback(event, payload, eventClass);
};

const grabNarrative: EventExplainer = (event, payload, eventClass) => {
  const sent = event.type === EVENT_TYPE.grabSent;
  const clientId = asText(payload.clientId);
  const releaseId = asText(payload.releaseId);
  const attempts = asNumber(payload.attempts);
  const reason = asText(payload.reason);
  const code = asText(payload.code);
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.client, clientId, true)
    .add(FACT_LABEL.release, releaseId, true)
    .add(FACT_LABEL.attempts, attempts === null ? null : String(attempts), true)
    .add(FACT_LABEL.code, code, true)
    .add(FACT_LABEL.reason, reason)
    .add(FACT_LABEL.grab, event.subjectId, true);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: sent ? "Download · sent to client" : "Download · failed",
    title: sent
      ? `Sent a release to ${clientId ?? "the download client"}`
      : "Download grab failed",
    explanation: sent
      ? "The grab was accepted by the download client. The grab record tracks it until the import finishes."
      : "Sending the grab to the download client failed. The client and reason below show where it stopped.",
    facts: facts.toArray(),
    actions: [DOWNLOADS_ACTION, DECISIONS_ACTION],
    decision: decisionHint(payload),
  };
};

const acquisitionNarrative: EventExplainer = (event, payload, eventClass) => {
  const refused = event.type === EVENT_TYPE.acquisitionGrabRefused;
  const releaseId = asText(payload.releaseId) ?? event.subjectId;
  const code = asText(payload.code);
  const reason = asText(payload.reason) ?? asText(payload.note);
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.release, releaseId, true)
    .add(FACT_LABEL.code, code, true)
    .add(FACT_LABEL.reason, reason);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: refused ? "Download · grab refused" : "Download · grab without approval",
    title: refused
      ? `Grab refused${releaseId === null ? "" : ` for ${releaseId}`}`
      : "Grab sent without an approved decision",
    explanation: refused
      ? "The grab request was refused before anything was sent to a download client."
      : "A grab was allowed without an approved decision because the approval requirement is off. The importer will refuse a library row until one exists.",
    facts: facts.toArray(),
    actions: [DOWNLOADS_ACTION, DECISIONS_ACTION],
    decision: decisionHint(payload),
  };
};
