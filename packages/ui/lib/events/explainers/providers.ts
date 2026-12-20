import { providerAction, SETTINGS_ACTION } from "../actions";
import { EVENT_AREA, EVENT_TYPE, FACT_LABEL } from "../constants";
import { EventFacts } from "../facts";
import { asText, wordList } from "../format";
import type { EventExplainer } from "../types";

const PROVIDER_VERB: Readonly<Record<string, string>> = {
  [EVENT_TYPE.providerCreated]: "Added",
  [EVENT_TYPE.providerUpdated]: "Updated",
  [EVENT_TYPE.providerEnabled]: "Enabled",
  [EVENT_TYPE.providerDisabled]: "Disabled",
  [EVENT_TYPE.providerArchived]: "Archived",
  [EVENT_TYPE.providerFoldersProvisioned]: "Provisioned folders for",
};

export const explainProvider: EventExplainer = (event, payload, eventClass) => {
  const providerId = asText(payload.providerId) ?? event.subjectId;
  const kind = asText(payload.kind);
  const name = asText(payload.name);
  const implementation = asText(payload.implementation);
  const verb = PROVIDER_VERB[event.type] ?? "Changed";
  const label = name ?? providerId ?? "a provider";
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.provider, providerId, true)
    .add(FACT_LABEL.kind, kind)
    .add(FACT_LABEL.implementation, implementation, true);
  const suffix = event.type.startsWith(`${EVENT_AREA.provider}.`)
    ? event.type.slice(EVENT_AREA.provider.length + 1)
    : event.type;
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: `Provider · ${wordList(suffix).toLowerCase()}`,
    title: `${verb} provider “${label}”`,
    explanation:
      "An indexer or download-client record changed. Open its page to edit its address, credentials or enabled state.",
    facts: facts.toArray(),
    actions: [providerAction(kind), SETTINGS_ACTION],
    decision: null,
  };
};
