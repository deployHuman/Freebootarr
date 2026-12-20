import { ACCESS_ACTION, LIBRARY_ACTION } from "../actions";
import { EVENT_TYPE, FACT_LABEL } from "../constants";
import { EventFacts } from "../facts";
import { asNumber, asText } from "../format";
import type { EventExplainer } from "../types";
import { explainFallback } from "./fallback";

function idText(value: unknown): string | null {
  const text = asText(value);
  if (text !== null) return text;
  const number = asNumber(value);
  return number === null ? null : String(number);
}

const SOURCE_NOTE =
  "It came from an *arr-style API client through the Sonarr/Radarr/Lidarr/Prowlarr compatibility surface, not from the Freebootarr dashboard.";

export const explainCompat: EventExplainer = (event, payload, eventClass) => {
  if (event.type === EVENT_TYPE.compatCommand) {
    const command = asText(payload.command);
    const status = asText(payload.status);
    const message = asText(payload.message);
    const facts = new EventFacts()
      .add(FACT_LABEL.command, command, true)
      .add(FACT_LABEL.status, status)
      .add(FACT_LABEL.message, message)
      .add(FACT_LABEL.media, event.mediaType);
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: "Compat API · command",
      title:
        command === null
          ? `*arr API command ${status ?? "recorded"}`
          : `*arr API command “${command}” ${status ?? "recorded"}`,
      explanation:
        `An *arr-style client asked the compatibility API to run this command. ${SOURCE_NOTE} ` +
        "The status and message below are the reply the client received.",
      facts: facts.toArray(),
      actions: [ACCESS_ACTION],
      decision: null,
    };
  }

  if (event.type === EVENT_TYPE.compatCommandRefused) {
    const command = asText(payload.command);
    const facts = new EventFacts().add(FACT_LABEL.command, command, true);
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: "Compat API · command refused",
      title:
        command === null
          ? "*arr API refused an unknown command"
          : `*arr API refused unknown command “${command}”`,
      explanation:
        `An *arr-style client posted a command name the compatibility API does not recognise, so it was refused and had no effect. ${SOURCE_NOTE}`,
      facts: facts.toArray(),
      actions: [ACCESS_ACTION],
      decision: null,
    };
  }

  if (event.type === EVENT_TYPE.compatCommandTargetRefused) {
    const command = asText(payload.command);
    const target = asText(payload.target);
    const facts = new EventFacts()
      .add(FACT_LABEL.command, command, true)
      .add(FACT_LABEL.target, target, true)
      .add(FACT_LABEL.media, event.mediaType);
    const title =
      command === null
        ? target === null
          ? "*arr API refused a command target"
          : `*arr API refused a command for target ${target}`
        : target === null
          ? `*arr API refused “${command}” target`
          : `*arr API refused “${command}” for target ${target}`;
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: "Compat API · target refused",
      title,
      explanation:
        `An *arr-style client named a target id the compatibility API could not resolve, so the command was refused and had no effect. ${SOURCE_NOTE}`,
      facts: facts.toArray(),
      actions: [ACCESS_ACTION],
      decision: null,
    };
  }

  if (
    event.type === EVENT_TYPE.compatTitleCreated ||
    event.type === EVENT_TYPE.compatTitleUpdated
  ) {
    const created = event.type === EVENT_TYPE.compatTitleCreated;
    const id = idText(payload.id);
    const catalogKey = asText(payload.catalogKey);
    const titleName = asText(payload.title);
    const monitored =
      typeof payload.monitored === "boolean" ? payload.monitored : null;
    const facts = new EventFacts()
      .add(FACT_LABEL.id, id, true)
      .add(FACT_LABEL.catalogKey, catalogKey, true)
      .add(FACT_LABEL.media, event.mediaType)
      .add(FACT_LABEL.title, titleName)
      .addBoolean(FACT_LABEL.monitored, monitored)
      .addNumber(FACT_LABEL.qualityProfileId, asNumber(payload.qualityProfileId))
      .add(FACT_LABEL.rootFolderPath, asText(payload.rootFolderPath), true);
    const verb = created ? "created" : "updated";
    const label = catalogKey ?? (id === null ? null : `#${id}`);
    return {
      classId: eventClass.id,
      classLabel: eventClass.label,
      subclass: created ? "Compat API · title created" : "Compat API · title updated",
      title:
        label === null
          ? `*arr API ${verb} a title`
          : `*arr API ${verb} title “${label}”`,
      explanation: created
        ? `An *arr-style client added a title through the compatibility API and a compatibility record was written for it. ${SOURCE_NOTE}`
        : `An *arr-style client re-sent an existing title through the compatibility API and its compatibility record was updated. ${SOURCE_NOTE}`,
      facts: facts.toArray(),
      actions: [LIBRARY_ACTION, ACCESS_ACTION],
      decision: null,
    };
  }

  return explainFallback(event, payload, eventClass);
};
