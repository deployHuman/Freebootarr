import { EVENTS_ACTION, NOTIFICATION_SETTINGS_ACTION } from "../actions";
import { EVENT_TYPE, FACT_LABEL } from "../constants";
import { EventFacts } from "../facts";
import { asNumber, asText } from "../format";
import type { EventExplainer } from "../types";
import { explainFallback } from "./fallback";

export const explainNotifications: EventExplainer = (event, payload, eventClass) => {
  if (event.type !== EVENT_TYPE.notificationsDeliveryFailed) {
    return explainFallback(event, payload, eventClass);
  }

  const eventId = asNumber(payload.eventId);
  const failedType = asText(payload.type);
  const reason = asText(payload.reason);
  const facts = new EventFacts();
  facts
    .add(FACT_LABEL.event, eventId === null ? null : `#${eventId}`, true)
    .add(FACT_LABEL.type, failedType, true)
    .add(FACT_LABEL.reason, reason);
  return {
    classId: eventClass.id,
    classLabel: eventClass.label,
    subclass: "Notification · delivery failed",
    title: "Webhook delivery failed",
    explanation:
      "The notification webhook refused or could not receive an event. Delivery moved past it so one bad delivery cannot block the rest; check the webhook under Settings → Connections → Notifications.",
    facts: facts.toArray(),
    actions: [NOTIFICATION_SETTINGS_ACTION, EVENTS_ACTION],
    decision: null,
  };
};
