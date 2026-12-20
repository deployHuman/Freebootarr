import { ACCESS_ACTION, TOKENS_ACTION } from "../actions";
import { EVENT_TYPE, FACT_LABEL } from "../constants";
import { EventFacts } from "../facts";
import { asText } from "../format";
import type { EventExplainer } from "../types";
import { explainFallback } from "./fallback";

export const explainAccess: EventExplainer = (event, payload, eventClass) => {
  if (
    event.type === EVENT_TYPE.authTokenCreated ||
    event.type === EVENT_TYPE.authTokenRevoked
  ) {
    const created = event.type === EVENT_TYPE.authTokenCreated;
    const name = asText(payload.name);
    const id = asText(payload.id);
    const facts = new EventFacts();
    facts.add(FACT_LABEL.token, name).add(FACT_LABEL.id, id, true);
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: created ? "Access · token created" : "Access · token revoked",
      title: created ? "API token created" : "API token revoked",
      explanation: created
        ? "A new API token was minted. Its secret is shown once and only its fingerprint is stored afterwards."
        : "An API token was revoked and can no longer authenticate requests.",
      facts: facts.toArray(),
      actions: [TOKENS_ACTION],
      decision: null,
    };
  }

  if (event.type === EVENT_TYPE.authOriginRefused) {
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: "Access · origin refused",
      title: "Cross-site request refused",
      explanation:
        "The origin guard refused a mutating request that did not come from this dashboard. The details below name the request.",
      facts: new EventFacts().addScalars(payload, 6).toArray(),
      actions: [ACCESS_ACTION],
      decision: null,
    };
  }

  return explainFallback(event, payload, eventClass);
};
