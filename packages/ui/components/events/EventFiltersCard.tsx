"use client";

/**
 * The event feed's filter model and filter card: the query-string shape, the
 * active-filter derivation and the controls that edit them.
 */

import {
  EVENT_CLASSES,
  EVENT_INITIAL_LIMIT,
  EVENT_QUERY,
  MEDIA_OPTIONS,
  OUTCOME_OPTIONS,
  filterGroupsForClass,
  type EventMatchFilters,
} from "../../lib/events";
import { Button, Card, Field } from "../ui";


export interface EventFilters extends EventMatchFilters {
  readonly limit: number;
}

export const DEFAULT_FILTERS: EventFilters = {
  eventClass: "",
  type: "",
  mediaType: "",
  outcome: "",
  gate: "",
  reasonCode: "",
  subjectId: "",
  runId: "",
  releaseIdentity: "",
  limit: EVENT_INITIAL_LIMIT,
};

export function readFilters(): EventFilters {
  const params = new URLSearchParams(window.location.search);
  const requestedClass = params.get(EVENT_QUERY.eventClass) ?? "";
  const rawLimit = Number(params.get(EVENT_QUERY.limit) ?? "");
  return {
    eventClass: EVENT_CLASSES.some((entry) => entry.id === requestedClass) ? requestedClass : "",
    type: params.get(EVENT_QUERY.type) ?? "",
    mediaType: params.get(EVENT_QUERY.mediaType) ?? "",
    outcome: params.get(EVENT_QUERY.outcome) ?? "",
    gate: params.get(EVENT_QUERY.gate) ?? "",
    reasonCode: params.get(EVENT_QUERY.reasonCode) ?? "",
    subjectId: params.get(EVENT_QUERY.subjectId) ?? "",
    runId: params.get(EVENT_QUERY.runId) ?? "",
    releaseIdentity: params.get(EVENT_QUERY.releaseIdentity) ?? "",
    limit: Number.isInteger(rawLimit) && rawLimit > 0 ? rawLimit : EVENT_INITIAL_LIMIT,
  };
}


export function activeFiltersOf(filters: EventFilters): EventMatchFilters {
  return {
    eventClass: filters.eventClass,
    type: filters.type,
    mediaType: filters.mediaType,
    outcome: filters.outcome,
    gate: filters.gate.trim(),
    reasonCode: filters.reasonCode.trim(),
    subjectId: filters.subjectId.trim(),
    runId: filters.runId.trim(),
    releaseIdentity: filters.releaseIdentity.trim(),
  };
}

export function hasActiveFilters(filters: EventFilters): boolean {
  const active = activeFiltersOf(filters);
  return (
    active.eventClass !== "" ||
    active.type !== "" ||
    active.mediaType !== "" ||
    active.outcome !== "" ||
    active.gate !== "" ||
    active.reasonCode !== "" ||
    active.subjectId !== "" ||
    active.runId !== "" ||
    active.releaseIdentity !== "" ||
    filters.limit !== EVENT_INITIAL_LIMIT
  );
}

export function eventsQueryOf(filters: EventFilters): URLSearchParams {
  const active = activeFiltersOf(filters);
  const params = new URLSearchParams({ [EVENT_QUERY.limit]: String(filters.limit) });
  if (active.eventClass !== "") params.set(EVENT_QUERY.eventClass, active.eventClass);
  if (active.type !== "") params.set(EVENT_QUERY.type, active.type);
  if (active.mediaType !== "") params.set(EVENT_QUERY.mediaType, active.mediaType);
  if (active.outcome !== "") params.set(EVENT_QUERY.outcome, active.outcome);
  if (active.gate !== "") params.set(EVENT_QUERY.gate, active.gate);
  if (active.reasonCode !== "") params.set(EVENT_QUERY.reasonCode, active.reasonCode);
  if (active.subjectId !== "") params.set(EVENT_QUERY.subjectId, active.subjectId);
  if (active.runId !== "") params.set(EVENT_QUERY.runId, active.runId);
  if (active.releaseIdentity !== "") {
    params.set(EVENT_QUERY.releaseIdentity, active.releaseIdentity);
  }
  return params;
}

export function EventFiltersCard({
  filters,
  hasFilters,
  limitOptions,
  onChooseClass,
  onPatch,
  onClear,
}: {
  filters: EventFilters;
  hasFilters: boolean;
  limitOptions: readonly number[];
  onChooseClass: (eventClass: string) => void;
  onPatch: (patch: Partial<EventFilters>) => void;
  onClear: () => void;
}) {
  const typeGroups = filterGroupsForClass(filters.eventClass);
  return (
        <Card
          title="Filters"
          subtitle="Narrow the feed by class, type or decision detail"
          actions={
            hasFilters ? (
              <Button small variant="ghost" onClick={onClear}>
                Clear filters
              </Button>
            ) : undefined
          }
        >
          <div className="toolbar">
            <Field label="Class" hint="broad event family">
              <select
                className="select"
                value={filters.eventClass}
                onChange={(event) => onChooseClass(event.target.value)}
              >
                <option value="">Any class</option>
                {EVENT_CLASSES.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field
              label="Event type"
              hint={filters.eventClass === "" ? "grouped by class" : "within the chosen class"}
            >
              <select
                className="select"
                value={filters.type}
                onChange={(event) => onPatch({ type: event.target.value })}
              >
                <option value="">Any type</option>
                {typeGroups.map((group) => (
                  <optgroup key={group.classId} label={group.label}>
                    {group.types.map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </Field>
            <Field label="Media" hint="music, movie or tv">
              <select
                className="select"
                value={filters.mediaType}
                onChange={(event) => onPatch({ mediaType: event.target.value })}
              >
                <option value="">Any media</option>
                {MEDIA_OPTIONS.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Limit" hint="how many events to show">
              <select
                className="select"
                value={filters.limit}
                onChange={(event) => onPatch({ limit: Number(event.target.value) })}
              >
                {limitOptions.map((value) => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
            </Field>
          </div>
          <div className="divider" />
          <div className="toolbar">
            <Field label="Decision outcome" hint="narrows to matching decision events">
              <select
                className="select"
                value={filters.outcome}
                onChange={(event) => onPatch({ outcome: event.target.value })}
              >
                <option value="">Any outcome</option>
                {OUTCOME_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Primary gate" hint="e.g. quality_unknown">
              <input
                className="input"
                type="text"
                placeholder="e.g. quality_unknown"
                value={filters.gate}
                onChange={(event) => onPatch({ gate: event.target.value })}
              />
            </Field>
            <Field label="Any reason" hint="e.g. language_not_allowed">
              <input
                className="input"
                type="text"
                placeholder="e.g. language_not_allowed"
                value={filters.reasonCode}
                onChange={(event) => onPatch({ reasonCode: event.target.value })}
              />
            </Field>
            <Field label="Item id" hint="exact subject id">
              <input
                className="input"
                type="text"
                placeholder="exact id"
                value={filters.subjectId}
                onChange={(event) => onPatch({ subjectId: event.target.value })}
              />
            </Field>
            <Field label="Release key" hint="info hash, or indexerId:guid">
              <input
                className="input"
                type="text"
                placeholder="info hash, or indexerId:guid"
                value={filters.releaseIdentity}
                onChange={(event) => onPatch({ releaseIdentity: event.target.value })}
              />
            </Field>
            <Field label="Run id" hint="one job or discovery run">
              <input
                className="input"
                type="text"
                placeholder="run id"
                value={filters.runId}
                onChange={(event) => onPatch({ runId: event.target.value })}
              />
            </Field>
          </div>
          <div className="small muted" style={{ marginTop: 10 }}>
            Outcome, gate, reason and release-key filters match decision events. Clear a filter to
            widen the list.
          </div>
          <div className="divider" />
          <details>
            <summary className="small">What a topic name means</summary>
            <div className="small faint" style={{ marginTop: 6, lineHeight: 1.7 }}>
              Every event type is <span className="mono">area.action</span>: the part before
              the dot names the area (<span className="mono">decision</span>,{" "}
              <span className="mono">settings</span>, <span className="mono">job</span>) and the
              part after names what happened. The Class filter groups those areas into the
              kind of thing a person is looking for; open a row for the explanation and the
              place that controls it.
            </div>
            <div className="small faint" style={{ marginTop: 6, lineHeight: 1.7 }}>
              Live uses the same sign-in as the rest of the app. If it cannot connect,
              Refresh still lists what has been recorded.
            </div>
          </details>
        </Card>
  );
}
