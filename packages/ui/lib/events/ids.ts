const EVENT_DETAIL_ID_PREFIX = "event-detail-";

export function eventDetailId(eventId: number): string {
  return `${EVENT_DETAIL_ID_PREFIX}${eventId}`;
}
