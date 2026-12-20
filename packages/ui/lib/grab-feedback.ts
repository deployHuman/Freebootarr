/**
 * How a grab's canonical state reads to a person.
 *
 * The Settings search card and a wanted item's inline search both send through
 * the grab manager and show the same outcome, so the wording lives once.
 */

import { DOWNLOAD_STATE } from "./downloadStates";

/** The prefix the server puts before a typed client refusal kind. */
const SEND_REFUSED_PREFIX = "send-refused:";

export interface GrabOutcome {
  id: string;
  state: string;
  clientItemId?: string | null | undefined;
  endReason?: string | null | undefined;
  /** Server-supplied human sentence for endReason, when present. */
  endReasonLabel?: string | null | undefined;
  /** Server-supplied next step for endReason, when present. */
  endReasonHint?: string | null | undefined;
}

export interface SendFeedback {
  label: string;
  tone: "ready" | "deferred" | "rejected" | "neutral";
  message: string | null;
  grabId?: string;
}

function endReasonFallback(code: string): string {
  return code.startsWith(SEND_REFUSED_PREFIX)
    ? `Client refusal: ${code.slice(SEND_REFUSED_PREFIX.length).replaceAll("-", " ")}.`
    : `${code.replaceAll("-", " ")}.`;
}

/**
 * The sentence for a grab's end reason: the server's description when present,
 * otherwise the code made legible, so an older server is still readable.
 */
export function endReasonText(grab: Pick<GrabOutcome, "endReason" | "endReasonLabel">): string | null {
  if (grab.endReason === null || grab.endReason === undefined) return null;
  return grab.endReasonLabel ?? endReasonFallback(grab.endReason);
}

export function sendFeedback(grab: GrabOutcome): SendFeedback {
  const grabId = grab.id;
  const label = endReasonText(grab);
  const reason = label === null
    ? null
    : grab.endReasonHint === null || grab.endReasonHint === undefined
      ? label
      : `${label} ${grab.endReasonHint}`;
  switch (grab.state) {
    case DOWNLOAD_STATE.sent:
      return grab.clientItemId == null
        ? {
            grabId,
            label: "Not confirmed",
            tone: "deferred",
            message: "The send may have reached the client. Check Downloads before retrying.",
          }
        : { grabId, label: "Sent", tone: "ready", message: null };
    case DOWNLOAD_STATE.queued:
      return { grabId, label: "Queued", tone: "deferred", message: "The client has not confirmed receipt." };
    case DOWNLOAD_STATE.failed:
    case DOWNLOAD_STATE.vanished:
      return { grabId, label: "Failed", tone: "rejected", message: reason };
    case DOWNLOAD_STATE.paused:
    case DOWNLOAD_STATE.stalled:
      return { grabId, label: grab.state, tone: "deferred", message: reason };
    default:
      return { grabId, label: grab.state, tone: "neutral", message: reason };
  }
}
