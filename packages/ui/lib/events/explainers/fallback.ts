import { classFallbackActions } from "../actions";
import { FACT_LABEL } from "../constants";
import { EventFacts } from "../facts";
import { decisionHint, wordList } from "../format";
import type { EventExplainer } from "../types";

export const explainFallback: EventExplainer = (event, payload, eventClass) => {
  const facts = new EventFacts()
    .addScalars(payload, 6);
  if (event.subjectKind !== null && event.subjectId !== null) {
    facts.prepend(FACT_LABEL.subject, `${event.subjectKind} · ${event.subjectId}`, true);
  }
  const title = wordList(event.type) || event.type;
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: title || "Event",
    title,
    explanation:
      "This event type does not have a tailored explanation yet. The class, subject and raw record below show what was recorded.",
    facts: facts.toArray(),
    actions: classFallbackActions(eventClass.id, event.mediaType, event.subjectId),
    decision: decisionHint(payload),
  };
};
