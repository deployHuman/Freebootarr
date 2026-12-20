import type { EventRecord } from "../types";
import type { EventClass, EventClassId } from "./classes";

export interface EventFact {
  readonly label: string;
  readonly value: string;
  readonly mono: boolean;
}

export interface EventAction {
  readonly href: string;
  readonly label: string;
}

/** One row a grouped event changed, shown as a compact table in the card. */
export interface EventAffectedItem {
  readonly name: string;
  readonly change: string;
  readonly detail: string | null;
}

export interface EventDecisionHint {
  readonly id: number;
  readonly reason: string | null;
  readonly components: Record<string, number> | null;
}

export interface EventExplanation {
  readonly classId: EventClassId;
  readonly classLabel: string;
  readonly subclass: string;
  readonly title: string;
  readonly explanation: string;
  readonly facts: readonly EventFact[];
  readonly affected?: readonly EventAffectedItem[];
  readonly actions: readonly EventAction[];
  readonly decision: EventDecisionHint | null;
}

/**
 * One explainer owns one event family. It receives the event, its payload as a
 * plain record and the resolved class metadata; it never looks up routes or
 * labels itself.
 */
export type EventExplainer = (
  event: EventRecord,
  payload: Record<string, unknown>,
  eventClass: EventClass,
) => EventExplanation;
