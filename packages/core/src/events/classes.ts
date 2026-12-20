/**
 * The broad classes the Events page groups event types into.
 *
 * A class is a set of event-type areas before the first dot. It lives in core
 * because `GET /api/events?eventClass=` filters on it; the dashboard keeps its
 * labels and descriptions in `packages/ui/lib/events/classes.ts`.
 */

export const SYSTEM_EVENT_CLASS = "system" as const;

export const EVENT_CLASS_IDS = [
  "decisions",
  "wanted",
  "jobs",
  "library",
  "imports",
  "downloads",
  "settings",
  "providers",
  "access",
  "taste",
  "notifications",
  "plugins",
  SYSTEM_EVENT_CLASS,
] as const;

export type EventClassId = (typeof EVENT_CLASS_IDS)[number];

export const EVENT_CLASS_AREAS: Readonly<
  Record<Exclude<EventClassId, typeof SYSTEM_EVENT_CLASS>, readonly string[]>
> = {
  decisions: ["decision", "discover"],
  wanted: ["wanted"],
  jobs: ["job"],
  library: ["library", "media"],
  imports: ["import"],
  downloads: ["grab", "acquisition"],
  settings: ["settings"],
  providers: ["provider"],
  access: ["auth", "compat"],
  taste: ["taste"],
  notifications: ["notifications"],
  plugins: ["plugin", "plugins"],
};

const CLASS_SET: ReadonlySet<string> = new Set(EVENT_CLASS_IDS);

const CLASS_BY_AREA = new Map<string, EventClassId>(
  Object.entries(EVENT_CLASS_AREAS).flatMap(([id, areas]) =>
    areas.map((area) => [area, id as EventClassId] as const),
  ),
);

export function isEventClassId(value: unknown): value is EventClassId {
  return typeof value === "string" && CLASS_SET.has(value);
}

/** The class an event type's area belongs to; an unmapped area is `system`. */
export function eventClassOfType(type: string): EventClassId {
  const area = type.split(".", 1)[0] ?? "";
  return CLASS_BY_AREA.get(area) ?? SYSTEM_EVENT_CLASS;
}
