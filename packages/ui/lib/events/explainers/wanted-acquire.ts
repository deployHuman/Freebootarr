import { DECISIONS_ACTION, DOWNLOADS_ACTION, wantedAction } from "../actions";
import { EVENT_TYPE, FACT_LABEL } from "../constants";
import { EventFacts } from "../facts";
import { asNumber, asText, decisionHint } from "../format";
import type { EventExplainer } from "../types";
import { explainFallback } from "./fallback";

export const explainWantedAcquire: EventExplainer = (event, payload, eventClass) => {
  if (
    event.type !== EVENT_TYPE.wantedAcquireGrabbed &&
    event.type !== EVENT_TYPE.wantedAcquireFailed
  ) {
    return explainFallback(event, payload, eventClass);
  }

  const grabbed = event.type === EVENT_TYPE.wantedAcquireGrabbed;
  const wantedId = asText(payload.wantedId);
  const subjectId = asText(payload.subjectId);
  const decisionNumber = asNumber(payload.decisionId);
  const decisionId = decisionNumber === null ? null : String(decisionNumber);
  const grabId = asText(payload.grabId);
  const release = asText(payload.release);
  const reason = asText(payload.reason);
  const facts = new EventFacts();
  if (grabbed) {
    facts
      .add(FACT_LABEL.release, release, true)
      .add(FACT_LABEL.grab, grabId, true)
      .add(FACT_LABEL.wantedId, wantedId, true)
      .add(FACT_LABEL.subject, subjectId, true)
      .add(FACT_LABEL.decisionId, decisionId, true)
      .add(FACT_LABEL.run, event.runId, true);
  } else {
    facts
      .add(FACT_LABEL.reason, reason)
      .add(FACT_LABEL.release, release, true)
      .add(FACT_LABEL.wantedId, wantedId, true)
      .add(FACT_LABEL.subject, subjectId, true)
      .add(FACT_LABEL.decisionId, decisionId, true)
      .add(FACT_LABEL.grab, grabId, true)
      .add(FACT_LABEL.run, event.runId, true);
  }
  const title = grabbed
    ? release === null
      ? "Wanted acquisition grabbed a release"
      : `Wanted acquisition grabbed “${release}”`
    : subjectId === null
      ? "Wanted acquisition could not grab a release"
      : `Wanted acquisition could not grab a release for ${subjectId}`;
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: grabbed ? "Wanted acquisition · grabbed" : "Wanted acquisition · failed",
    title,
    explanation: grabbed
      ? "The scheduled wanted-acquire pass found an approved release for this wanted item and sent it to a download client. The grab record tracks it through import."
      : "The scheduled wanted-acquire pass approved a release for this wanted item but the grab did not complete, so the item stays on the wanted list for the next run. The reason below is what the pass recorded.",
    facts: facts.toArray(),
    actions: [wantedAction(event.mediaType), DOWNLOADS_ACTION, DECISIONS_ACTION],
    decision: decisionHint(payload),
  };
};
