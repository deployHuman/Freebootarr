import { describeGrabEndReason, type GrabRecord } from "@freebootarr/core";

export function describedGrabEnd(grab: GrabRecord): {
  endReason: string | null;
  endReasonLabel: string | null;
  endReasonHint: string | null;
} {
  const described = describeGrabEndReason(grab.endReason);
  return {
    endReason: grab.endReason,
    endReasonLabel: described?.label ?? null,
    endReasonHint: described?.hint ?? null,
  };
}

export function grabView(grab: GrabRecord): Record<string, unknown> {
  return {
    id: grab.id,
    releaseId: grab.releaseId,
    title: grab.title ?? null,
    state: grab.state,
    attempts: grab.attempts,
    clientId: grab.clientId.length === 0 ? null : grab.clientId,
    clientItemId: grab.clientItemId,
    intentId: grab.intentId.length === 0 ? null : grab.intentId,
    decisionId: grab.decisionId,
    createdAt: new Date(grab.createdAt).toISOString(),
    lastSeenAt: new Date(grab.lastSeenAt).toISOString(),
    ...describedGrabEnd(grab),
  };
}
