import { SETTINGS_ACTION, settingsHrefFor } from "../actions";
import { ACTION_LABEL, FACT_LABEL } from "../constants";
import { EventFacts } from "../facts";
import { asText, formatScalar } from "../format";
import type { EventExplainer } from "../types";

export const explainSettings: EventExplainer = (event, payload, eventClass) => {
  const key = asText(payload.key) ?? "a setting";
  const before = formatScalar(payload.before);
  const after = formatScalar(payload.after);
  const note = asText(payload.note);
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.setting, key, true)
    .add(FACT_LABEL.before, before)
    .add(FACT_LABEL.after, after)
    .add(FACT_LABEL.note, note)
    .add(FACT_LABEL.changedBy, event.actor, true);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: "Setting changed",
    title: `Changed ${key}`,
    explanation: `The setting ${key} changed from ${before} to ${after}. Open the setting to edit it again or reset it to the default.`,
    facts: facts.toArray(),
    actions: [{ href: settingsHrefFor(key), label: ACTION_LABEL.openSetting }, SETTINGS_ACTION],
    decision: null,
  };
};
