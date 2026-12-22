/**
 * How a grab's recorded end reason reads to a person.
 *
 * `endReason` is a compact code the manager writes (for example
 * `send-refused:rejected` or `stalled-too-long`). One mapper turns it into a
 * sentence and a next step, so the Downloads page, wanted status and grab
 * feedback never show the raw code alone or invent three different wordings.
 */

import { isClientErrorKind, type ClientErrorKind } from "../clients/types.js";

/** The prefix every client-refusal reason carries before its `ClientErrorKind`. */
export const SEND_REFUSED_PREFIX = "send-refused:";

/** The words the manager and machine write into `grab.endReason`. */
export const GRAB_END_REASON = {
  sendFailed: "send-failed",
  turnedDown: "turned-down",
  retryWait: "retry-wait",
  clientsResting: "clients-resting",
  needsADecision: "needs-a-decision",
  neverArrived: "never-arrived",
  neverSeen: "never-seen",
  removed: "removed",
  clientFailed: "client-failed",
  clientUnreachable: "client-unreachable",
  noProgress: "no-progress",
  progressResumed: "progress-resumed",
  stalledTooLong: "stalled-too-long",
  finished: "finished",
  paused: "paused",
  imported: "imported",
} as const;

export type GrabEndReasonCode = (typeof GRAB_END_REASON)[keyof typeof GRAB_END_REASON];

/** One client refusal reason: `send-refused:<kind>`, where kind is typed. */
export function sendRefusedReason(kind: ClientErrorKind): string {
  return `${SEND_REFUSED_PREFIX}${kind}`;
}

export interface GrabEndReasonDescription {
  /** The recorded code, kept for tooltips and tooling. */
  readonly code: string;
  /** One sentence explaining why the grab ended this way. */
  readonly label: string;
  /** What to check or do next, when there is a clear step. */
  readonly hint: string | null;
}

const CLIENT_SETTINGS = "Settings → Downloads & import → Clients";

const SEND_REFUSALS: Readonly<Record<ClientErrorKind, { label: string; hint: string | null }>> = {
  auth: {
    label: "The download client refused the sign-in.",
    hint: `Check its username and password in ${CLIENT_SETTINGS}.`,
  },
  unavailable: {
    label: "The download client could not be reached.",
    hint: `Check the client is running and its address in ${CLIENT_SETTINGS}.`,
  },
  "rate-limited": {
    label: "The download client is rate-limiting requests.",
    hint: "Wait for the retry window and grab again.",
  },
  rejected: {
    label: "The download client refused the torrent.",
    hint: "Usually because it already holds this release or would not accept the link. Check In client before grabbing again.",
  },
  "no-category": {
    label: "The download client has no folder for this media type.",
    hint: `Create the media folders in ${CLIENT_SETTINGS}.`,
  },
  unsupported: {
    label: "The download client does not support this release type.",
    hint: null,
  },
};

const KNOWN: Readonly<Record<GrabEndReasonCode, { label: string; hint: string | null }>> = {
  [GRAB_END_REASON.sendFailed]: {
    label: "The send failed before the client answered.",
    hint: `Check the client connection in ${CLIENT_SETTINGS}.`,
  },
  [GRAB_END_REASON.turnedDown]: {
    label: "The release was turned down before sending because its link could not be used.",
    hint: "Search again and pick another release.",
  },
  [GRAB_END_REASON.retryWait]: {
    label: "Waiting to retry after an earlier failure for this release.",
    hint: null,
  },
  [GRAB_END_REASON.clientsResting]: {
    label: "Every client that could take this release is resting after recent failures.",
    hint: null,
  },
  [GRAB_END_REASON.needsADecision]: {
    label: "No approved decision was available, so nothing was sent.",
    hint: "Grab the release from Find release to record an approval.",
  },
  [GRAB_END_REASON.neverArrived]: {
    label: "The torrent never reached the download client.",
    hint: null,
  },
  [GRAB_END_REASON.neverSeen]: {
    label: "The client never reported the torrent after it was sent.",
    hint: null,
  },
  [GRAB_END_REASON.removed]: {
    label: "The torrent was removed from the download client before it finished.",
    hint: null,
  },
  [GRAB_END_REASON.clientFailed]: {
    label: "The download client reported the download as failed.",
    hint: null,
  },
  [GRAB_END_REASON.clientUnreachable]: {
    label: "The download client did not answer the last poll.",
    hint: null,
  },
  [GRAB_END_REASON.stalledTooLong]: {
    label: "The download stalled with no progress for too long.",
    hint: null,
  },
  [GRAB_END_REASON.noProgress]: {
    label: "The download is stalled — no progress yet.",
    hint: null,
  },
  [GRAB_END_REASON.progressResumed]: {
    label: "Progress resumed.",
    hint: null,
  },
  [GRAB_END_REASON.finished]: {
    label: "The download finished.",
    hint: null,
  },
  [GRAB_END_REASON.imported]: {
    label: "Imported into the library.",
    hint: null,
  },
  [GRAB_END_REASON.paused]: {
    label: "The download was paused in the client.",
    hint: null,
  },
};

function humanize(code: string): string {
  return code.replaceAll("-", " ");
}

/**
 * Turns an end reason code into a sentence and an optional next step. A null
 * reason has no description; an unrecognised code keeps its humanized form so
 * a newer writer is still legible.
 */
export function describeGrabEndReason(
  code: string | null | undefined,
): GrabEndReasonDescription | null {
  if (code === null || code === undefined || code.trim() === "") return null;
  const trimmed = code.trim();
  if (trimmed.startsWith(SEND_REFUSED_PREFIX)) {
    const kind = trimmed.slice(SEND_REFUSED_PREFIX.length);
    if (!isClientErrorKind(kind)) {
      return { code: trimmed, label: `The client refused the torrent (${humanize(kind)}).`, hint: null };
    }
    return { code: trimmed, ...SEND_REFUSALS[kind] };
  }
  if (!(trimmed in KNOWN)) {
    return { code: trimmed, label: `${humanize(trimmed)}.`, hint: null };
  }
  return { code: trimmed, ...KNOWN[trimmed as GrabEndReasonCode] };
}
