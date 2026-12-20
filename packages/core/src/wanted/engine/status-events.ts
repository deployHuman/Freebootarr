/**
 * Status events emitted by a discovery run.
 *
 * The cap event is the one status fact that is not a decision: no candidate
 * was refused by a gate, the wanted list simply held subjects back.
 */

import type { MediaType } from "../../domain.js";
import { appendEvent } from "../../events.js";

export interface HeldCapEvent {
  readonly actor: string;
  readonly at: string;
  readonly mediaType: MediaType;
  readonly runId: string;
  readonly domainId: string;
  readonly held: number;
  readonly byCap: { daily: number; total: number; run?: number };
}

export function recordHeldCap(event: HeldCapEvent): void {
  appendEvent({
    type: "wanted.cap.held",
    actor: event.actor,
    at: event.at,
    mediaType: event.mediaType,
    runId: event.runId,
    payload: {
      domainId: event.domainId,
      held: event.held,
      byCap: event.byCap,
    },
  });
}
