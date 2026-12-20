import type { EventRecord } from "../types";
import { eventClassLabel, eventClassOf, type EventClassId } from "./classes";
import { EVENT_CLASS_ID, EVENT_TYPE } from "./constants";
import { asRecord, asText } from "./format";

export interface EventFilterGroup {
  readonly classId: EventClassId;
  readonly label: string;
  readonly types: readonly string[];
}

const FILTER_TYPES: readonly { classId: EventClassId; types: readonly string[] }[] = [
  {
    classId: EVENT_CLASS_ID.decisions,
    types: [
      EVENT_TYPE.decisionRecorded,
      EVENT_TYPE.discoverWantApplied,
      EVENT_TYPE.discoverDismissed,
    ],
  },
  {
    classId: EVENT_CLASS_ID.wanted,
    types: [
      EVENT_TYPE.wantedAdded,
      EVENT_TYPE.wantedStateChanged,
      EVENT_TYPE.wantedQualityChanged,
      EVENT_TYPE.wantedRemoved,
      EVENT_TYPE.wantedBulkApplied,
      EVENT_TYPE.wantedCapHeld,
    ],
  },
  {
    classId: EVENT_CLASS_ID.jobs,
    types: [EVENT_TYPE.jobFailed, EVENT_TYPE.jobFinished],
  },
  {
    classId: EVENT_CLASS_ID.library,
    types: [
      EVENT_TYPE.libraryAdopted,
      EVENT_TYPE.libraryScanFinished,
      EVENT_TYPE.libraryAutoImportFinished,
      EVENT_TYPE.libraryMetadataRefreshed,
      EVENT_TYPE.libraryPolicyChanged,
    ],
  },
  {
    classId: EVENT_CLASS_ID.imports,
    types: [EVENT_TYPE.importPlaced, EVENT_TYPE.importRefused],
  },
  {
    classId: EVENT_CLASS_ID.downloads,
    types: [
      EVENT_TYPE.grabSent,
      EVENT_TYPE.grabFailed,
      EVENT_TYPE.acquisitionGrabRefused,
      EVENT_TYPE.acquisitionGrabUnapproved,
    ],
  },
  {
    classId: EVENT_CLASS_ID.settings,
    types: [EVENT_TYPE.settingsChanged],
  },
  {
    classId: EVENT_CLASS_ID.providers,
    types: [
      EVENT_TYPE.providerCreated,
      EVENT_TYPE.providerUpdated,
      EVENT_TYPE.providerEnabled,
      EVENT_TYPE.providerDisabled,
      EVENT_TYPE.providerArchived,
    ],
  },
  {
    classId: EVENT_CLASS_ID.access,
    types: [
      EVENT_TYPE.authTokenCreated,
      EVENT_TYPE.authTokenRevoked,
      EVENT_TYPE.authOriginRefused,
    ],
  },
  {
    classId: EVENT_CLASS_ID.taste,
    types: [
      EVENT_TYPE.tasteArtistAdded,
      EVENT_TYPE.tasteArtistRemoved,
      EVENT_TYPE.tasteCandidateAccepted,
      EVENT_TYPE.tasteCandidateRejected,
    ],
  },
  {
    classId: EVENT_CLASS_ID.notifications,
    types: [EVENT_TYPE.notificationsDeliveryFailed],
  },
  {
    classId: EVENT_CLASS_ID.system,
    types: [EVENT_TYPE.setupArrImport, EVENT_TYPE.recoveryPruned],
  },
];

/**
 * The types worth offering directly in the filter. Every other type is still
 * visible under "Any event type" and gets the class fallback card.
 */
export const EVENT_FILTER_GROUPS: readonly EventFilterGroup[] = FILTER_TYPES.map((group) => ({
  ...group,
  label: eventClassLabel(group.classId),
}));

export function filterGroupsForClass(classId: string): readonly EventFilterGroup[] {
  return classId === ""
    ? EVENT_FILTER_GROUPS
    : EVENT_FILTER_GROUPS.filter((group) => group.classId === classId);
}

export interface EventMatchFilters {
  readonly eventClass: string;
  readonly type: string;
  readonly mediaType: string;
  readonly outcome: string;
  readonly gate: string;
  readonly reasonCode: string;
  readonly subjectId: string;
  readonly runId: string;
  readonly releaseIdentity: string;
}

/**
 * The same predicates the server applies, used to keep live rows that arrive
 * over the unfiltered SSE stream consistent with the active filters.
 */
export function eventMatchesFilters(event: EventRecord, filters: EventMatchFilters): boolean {
  if (filters.eventClass !== "" && eventClassOf(event.type) !== filters.eventClass) return false;
  if (filters.type !== "" && event.type !== filters.type) return false;
  if (filters.mediaType !== "" && event.mediaType !== filters.mediaType) return false;
  if (filters.subjectId !== "" && event.subjectId !== filters.subjectId) return false;
  if (filters.runId !== "" && event.runId !== filters.runId) return false;
  const payload = asRecord(event.payload) ?? {};
  if (filters.outcome !== "" && asText(payload.outcome) !== filters.outcome) return false;
  if (filters.gate !== "" && asText(payload.gate) !== filters.gate) return false;
  if (filters.reasonCode !== "" && !reasonHasCode(payload.reasons, filters.reasonCode)) {
    return false;
  }
  if (filters.releaseIdentity !== "") {
    const release = asRecord(payload.release);
    if (asText(release?.identity) !== filters.releaseIdentity) return false;
  }
  return true;
}

function reasonHasCode(value: unknown, code: string): boolean {
  if (!Array.isArray(value)) return false;
  return value.some((entry) => asText(asRecord(entry)?.code) === code);
}
