"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ApiError, apiJson, errorText } from "../../lib/api";
import {
  EVENT_CLASSES,
  EVENT_INITIAL_LIMIT,
  EVENT_QUERY,
  MEDIA_OPTIONS,
  OUTCOME_OPTIONS,
  ROUTE,
  eventDetailId,
  eventMatchesFilters,
  explainEvent,
  filterGroupsForClass,
  type EventMatchFilters,
} from "../../lib/events";
import { useApi } from "../../lib/useApi";
import type {
  EventRecord,
  NotificationsStatusResponse,
  NotificationTestResponse,
  FeaturesResponse,
} from "../../lib/types";
import { pageSizes } from "../../lib/page-sizes";
import { Shell } from "../../components/Shell";
import { EventDetailsRow } from "../../components/events/EventDetailsRow";
import { EventRow } from "../../components/events/EventRow";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorNote,
  Field,
  Loading,
  PageIntro,
  Table,
  formatDate,
  formatRelative,
} from "../../components/ui";

const STREAM_PATH = "/api/events/stream";
const TICKET_PATH = "/api/events/ticket";

/** How many live rows the page keeps before the oldest are dropped. */
/** Used until `/api/features` answers; the server's hint replaces it. */
const SERVER_RETRY_FALLBACK_MS = 3_000;
const STREAM_BUFFER = 500;

type StreamState = "off" | "connecting" | "live" | "reconnecting";

/**
 * One stream ticket, or why there is none.
 *
 * A ticket is not a token: the long-lived credential is never put in a URL,
 * because a URL is kept in history, written to proxy logs and copied into chat.
 * `EventSource` cannot send an `Authorization` header, so the page mints a
 * single-use ticket with a normal authenticated POST and puts *that* in the
 * query string. It buys one connection and nothing else.
 *
 * `status: 0` means the request never reached the server. A 404 means this
 * build predates the route; a 401 means this tab has no credential and the gate
 * is about to ask for one. Both fall back to a plain stream URL, which is
 * exactly what the no-auth deployment needs and what the old page did.
 */
type TicketResult =
  | { readonly ok: true; readonly ticket: string }
  | { readonly ok: false; readonly status: number };

async function requestTicket(): Promise<TicketResult> {
  try {
    const issued = await apiJson<{ ticket?: unknown }>(TICKET_PATH, "POST", {});
    if (typeof issued.ticket === "string" && issued.ticket.length > 0) {
      return { ok: true, ticket: issued.ticket };
    }
    return { ok: false, status: 0 };
  } catch (failure: unknown) {
    return { ok: false, status: failure instanceof ApiError ? failure.status : 0 };
  }
}

function streamBadge(state: StreamState): { tone: string; label: string } {
  switch (state) {
    case "live":
      return { tone: "ready", label: "live" };
    case "connecting":
      return { tone: "deferred", label: "connecting" };
    case "reconnecting":
      return { tone: "deferred", label: "reconnecting" };
    case "off":
      return { tone: "planned", label: "not live" };
  }
}

interface EventFilters extends EventMatchFilters {
  readonly limit: number;
}

const DEFAULT_FILTERS: EventFilters = {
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

function readFilters(): EventFilters {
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

export default function EventsPage() {
  const [filters, setFilters] = useState<EventFilters>(DEFAULT_FILTERS);
  const [locationReady, setLocationReady] = useState(false);
  const [live, setLive] = useState(false);
  const [streamState, setStreamState] = useState<StreamState>("off");
  const [streamEvents, setStreamEvents] = useState<EventRecord[]>([]);
  const [streamNote, setStreamNote] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const lastId = useRef<number | null>(null);

  useEffect(() => {
    const sync = () => setFilters(readFilters());
    sync();
    setLocationReady(true);
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);

  const activeFilters: EventMatchFilters = {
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
  const hasFilters =
    activeFilters.eventClass !== "" ||
    activeFilters.type !== "" ||
    activeFilters.mediaType !== "" ||
    activeFilters.outcome !== "" ||
    activeFilters.gate !== "" ||
    activeFilters.reasonCode !== "" ||
    activeFilters.subjectId !== "" ||
    activeFilters.runId !== "" ||
    activeFilters.releaseIdentity !== "" ||
    filters.limit !== EVENT_INITIAL_LIMIT;

  const params = new URLSearchParams({ [EVENT_QUERY.limit]: String(filters.limit) });
  if (activeFilters.eventClass !== "") params.set(EVENT_QUERY.eventClass, activeFilters.eventClass);
  if (activeFilters.type !== "") params.set(EVENT_QUERY.type, activeFilters.type);
  if (activeFilters.mediaType !== "") params.set(EVENT_QUERY.mediaType, activeFilters.mediaType);
  if (activeFilters.outcome !== "") params.set(EVENT_QUERY.outcome, activeFilters.outcome);
  if (activeFilters.gate !== "") params.set(EVENT_QUERY.gate, activeFilters.gate);
  if (activeFilters.reasonCode !== "") params.set(EVENT_QUERY.reasonCode, activeFilters.reasonCode);
  if (activeFilters.subjectId !== "") params.set(EVENT_QUERY.subjectId, activeFilters.subjectId);
  if (activeFilters.runId !== "") params.set(EVENT_QUERY.runId, activeFilters.runId);
  if (activeFilters.releaseIdentity !== "") {
    params.set(EVENT_QUERY.releaseIdentity, activeFilters.releaseIdentity);
  }

  const features = useApi<FeaturesResponse>("/api/features");
  const limitOptions = pageSizes(features.data?.limits?.maxLimit);
  /**
   * The server's reconnect hint, which it also sends as the stream's SSE
   * `retry:` directive. A page that invented its own exponential curve was
   * reconnecting at a pace the server never asked for.
   */
  const retryMsRef = useRef(SERVER_RETRY_FALLBACK_MS);
  useEffect(() => {
    const published = features.data?.stream?.retryMs;
    if (published !== undefined) retryMsRef.current = published;
  }, [features.data]);
  const feed = useApi<{ events: EventRecord[] }>(
    locationReady ? `/api/events?${params.toString()}` : null,
  );
  const notifications = useApi<NotificationsStatusResponse>("/api/notifications");
  const [testing, setTesting] = useState(false);
  const [testOutcome, setTestOutcome] = useState<string | null>(null);

  /**
   * The same route the CLI's `notifications test` calls. It sends one synthetic
   * envelope, touches no cursor and records no event: a test that consumed a
   * real event would hide one, and the outcome — accepted or refused — is the
   * whole answer.
   */
  async function sendTestNotification(): Promise<void> {
    setTesting(true);
    setTestOutcome(null);
    try {
      const outcome = await apiJson<NotificationTestResponse>("/api/notifications/test", "POST", {});
      setTestOutcome(
        outcome.ok
          ? "The webhook accepted the test message."
          : `The webhook refused the test message: ${outcome.reason ?? "no reason reported"}`,
      );
    } catch (failure) {
      setTestOutcome(errorText(failure));
    } finally {
      setTesting(false);
      notifications.reload();
    }
  }

  const notificationState = notifications.data?.notifications ?? null;

  useEffect(() => {
    if (!live) return;
    if (typeof EventSource === "undefined") {
      setStreamState("off");
      setStreamNote("Live does not work in this browser; Refresh still lists what has been recorded.");
      return;
    }

    let disposed = false;
    let source: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const receive = (raw: Event): void => {
      const data = (raw as MessageEvent<string>).data;
      if (typeof data !== "string") return;
      let event: EventRecord;
      try {
        event = JSON.parse(data) as EventRecord;
      } catch {
        return;
      }
      if (typeof event.id !== "number" || typeof event.type !== "string") return;
      if (lastId.current === null || event.id > lastId.current) lastId.current = event.id;
      setStreamEvents((current) =>
        current.some((existing) => existing.id === event.id)
          ? current
          : [event, ...current].slice(0, STREAM_BUFFER),
      );
    };

    const open = async (afterId: number | null): Promise<void> => {
      if (disposed) return;
      setStreamState("connecting");

      const minted = await requestTicket();
      if (disposed) return;
      if (!minted.ok && minted.status === 401) {
        // The guard refused the mint, so it would refuse the stream too. The
        // gate is about to replace the page; a retry loop would only add noise.
        setStreamState("off");
        setStreamNote("Live needs a sign-in and this tab has none. Sign in, then turn live on again.");
        return;
      }

      const params = new URLSearchParams();
      if (minted.ok) params.set("ticket", minted.ticket);
      if (afterId !== null) params.set("afterId", String(afterId));
      const query = params.toString();
      // Bound to a local so a late error from a previous generation cannot
      // close the connection that replaced it: the retry timer and an in-flight
      // `open` can overlap now that minting is a request.
      const connection = new EventSource(query === "" ? STREAM_PATH : `${STREAM_PATH}?${query}`);
      source = connection;

      // Every row arrives as an unnamed frame, so `message` is the whole
      // subscription. The type is in the payload (`receive` reads it), which is
      // why this page no longer keeps a list of event types to register: that
      // list could not be derived from anything and silently omitted whatever
      // core appended next. The three named listeners below are the stream's
      // own vocabulary — statements about the stream, not rows.
      connection.addEventListener("message", receive);

      connection.addEventListener("dropped", (raw) => {
        try {
          const dropped = JSON.parse((raw as MessageEvent<string>).data) as { skipped?: number };
          setStreamNote(
            `The live view skipped ${dropped.skipped ?? 0} event(s); ` +
              "Refresh to fill them in.",
          );
        } catch {
          setStreamNote("The live view skipped some events; Refresh to fill them in.");
        }
      });
      connection.addEventListener("gap", (raw) => {
        try {
          const gap = JSON.parse((raw as MessageEvent<string>).data) as { from?: number; to?: number };
          setStreamNote(
            `Events ${gap.from ?? "?"}–${gap.to ?? "?"} are beyond what the live view can show; ` +
              "Refresh to fill them in.",
          );
        } catch {
          setStreamNote("Some events are beyond what the live view can show; Refresh to fill them in.");
        }
      });
      connection.addEventListener("stream-error", () => {
        setStreamNote("The live view lost its connection; Refresh still lists what has been recorded.");
      });

      connection.onopen = () => {
        setStreamState("live");
        setStreamNote(null);
      };

      connection.onerror = () => {
        if (disposed || source !== connection) return;
        // Every reconnect needs a fresh ticket: the one in this URL was spent by
        // the connection that just failed, and `EventSource`'s own retry reuses
        // the URL, so leaving it to the browser would be a guaranteed 401. Close
        // and reopen with a new ticket, keeping the last id as the cursor.
        setStreamState("reconnecting");
        connection.close();
        source = null;
        const delay = retryMsRef.current;
        retryTimer = setTimeout(() => void open(lastId.current), delay);
      };
    };

    // Start just past the newest row the page already shows, so a reconnect
    // after the first failure cannot skip the rows that arrived in between.
    void open(lastId.current);

    return () => {
      disposed = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
      // The leak this effect exists to avoid: a source left open after the
      // toggle went off or the page unmounted keeps the server pumping rows.
      source?.close();
      source = null;
    };
  }, [live]);

  function toggleLive(): void {
    if (live) {
      setLive(false);
      setStreamState("off");
      return;
    }
    const known = feed.data?.events ?? [];
    lastId.current = known.length === 0 ? null : Math.max(...known.map((event) => event.id));
    setStreamEvents([]);
    setStreamNote(null);
    setStreamState("connecting");
    setLive(true);
  }

  function patchFilters(patch: Partial<EventFilters>): void {
    setFilters((current) => ({ ...current, ...patch }));
  }

  function chooseClass(eventClass: string): void {
    setFilters((current) => {
      const typeStillValid =
        eventClass === "" ||
        filterGroupsForClass(eventClass).some((group) => group.types.includes(current.type));
      return {
        ...current,
        eventClass,
        type: typeStillValid ? current.type : "",
      };
    });
  }

  function clearFilters(): void {
    setFilters(DEFAULT_FILTERS);
    setExpandedId(null);
  }

  const typeGroups = filterGroupsForClass(filters.eventClass);
  const fetched = feed.data?.events ?? [];
  const byId = new Map<number, EventRecord>();
  for (const event of streamEvents) byId.set(event.id, event);
  for (const event of fetched) if (!byId.has(event.id)) byId.set(event.id, event);
  const events = [...byId.values()]
    .filter((event) => eventMatchesFilters(event, activeFilters))
    .sort((left, right) => right.id - left.id)
    .slice(0, filters.limit);

  return (
    <Shell
      title="Events"
      subtitle="Everything that happened, newest first"
      actions={
        <div className="chip-row">
          <Badge tone={streamBadge(streamState).tone}>{streamBadge(streamState).label}</Badge>
          <Button small onClick={toggleLive}>
            {live ? "Stop live" : "Go live"}
          </Button>
          <Button small onClick={feed.reload} disabled={feed.loading}>
            {feed.loading ? "Loading…" : "Refresh"}
          </Button>
        </div>
      }
    >
      <PageIntro>
        Every decision, settings change and abnormal job attempt is recorded here
        as it happens. Each row is classified and explains what happened; open one
        for the details and where to change or disable it. Routine successful polls
        stay in Scheduled tasks.
      </PageIntro>
      <div className="small muted" style={{ marginBottom: 16 }}>
        The schedule and every attempt behind the job events are in{" "}
        <Link href={ROUTE.scheduledTasks}>Scheduled tasks</Link>; the diagnostics are in{" "}
        <Link href={ROUTE.logs}>Logs</Link>.
      </div>

      <Card
        title="Filters"
        subtitle="Narrow the feed by class, type or decision detail"
        actions={
          hasFilters ? (
            <Button small variant="ghost" onClick={clearFilters}>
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
              onChange={(event) => chooseClass(event.target.value)}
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
              onChange={(event) => patchFilters({ type: event.target.value })}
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
              onChange={(event) => patchFilters({ mediaType: event.target.value })}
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
              onChange={(event) => patchFilters({ limit: Number(event.target.value) })}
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
              onChange={(event) => patchFilters({ outcome: event.target.value })}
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
              onChange={(event) => patchFilters({ gate: event.target.value })}
            />
          </Field>
          <Field label="Any reason" hint="e.g. language_not_allowed">
            <input
              className="input"
              type="text"
              placeholder="e.g. language_not_allowed"
              value={filters.reasonCode}
              onChange={(event) => patchFilters({ reasonCode: event.target.value })}
            />
          </Field>
          <Field label="Item id" hint="exact subject id">
            <input
              className="input"
              type="text"
              placeholder="exact id"
              value={filters.subjectId}
              onChange={(event) => patchFilters({ subjectId: event.target.value })}
            />
          </Field>
          <Field label="Release key" hint="info hash, or indexerId:guid">
            <input
              className="input"
              type="text"
              placeholder="info hash, or indexerId:guid"
              value={filters.releaseIdentity}
              onChange={(event) => patchFilters({ releaseIdentity: event.target.value })}
            />
          </Field>
          <Field label="Run id" hint="one job or discovery run">
            <input
              className="input"
              type="text"
              placeholder="run id"
              value={filters.runId}
              onChange={(event) => patchFilters({ runId: event.target.value })}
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

      {feed.error !== null && <ErrorNote>{feed.error}</ErrorNote>}
      {streamNote !== null && <ErrorNote>{streamNote}</ErrorNote>}

      <Card
        title="Recorded events"
        subtitle={`${events.length} event${events.length === 1 ? "" : "s"}; newest first`}
        tight
      >
        {(!locationReady || feed.loading) && events.length === 0 ? (
          <Loading />
        ) : events.length === 0 ? (
          feed.error !== null ? (
            <Empty title="The event feed could not be read">
              Reload the page; if it still fails, check that the server is running.
            </Empty>
          ) : (
            <Empty title={hasFilters ? "Nothing matches" : "Nothing recorded yet"}>
              {hasFilters
                ? "Widen or clear a filter. Events are recorded as Freebootarr works."
                : "Decisions, settings changes and job failures appear here as they happen."}
            </Empty>
          )
        ) : (
          <Table label="Recorded events">
            <thead>
              <tr>
                <th>#</th>
                <th>When</th>
                <th>Class / event</th>
                <th>What happened</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {events.map((event) => {
                const explanation = explainEvent(event);
                const open = expandedId === event.id;
                return (
                  <Fragment key={event.id}>
                    <EventRow
                      event={event}
                      explanation={explanation}
                      open={open}
                      onToggle={() => setExpandedId(open ? null : event.id)}
                    />
                    {open ? (
                      <EventDetailsRow
                        id={eventDetailId(event.id)}
                        event={event}
                        explanation={explanation}
                      />
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>

      <Card
        title="Notifications"
        subtitle="Send new events to one webhook"
        actions={
          <Badge tone={notificationState?.configured === true ? "ready" : "planned"}>
            {notificationState === null
              ? notifications.loading
                ? "loading"
                : "unknown"
              : notificationState.configured
                ? "configured"
                : "off"}
          </Badge>
        }
      >
        <details>
          <summary className="small">Webhook status and test</summary>
          {notifications.error !== null && <ErrorNote>{notifications.error}</ErrorNote>}
          {notifications.loading && notificationState === null ? (
            <Loading />
          ) : notificationState === null ? (
            <Empty title="The notification status could not be read">
              Reload the page to try again; the event feed is unaffected.
            </Empty>
          ) : (
            <Table label="Webhook status" style={{ marginTop: 8 }}>
              <tbody>
                <tr>
                  <td className="small muted">Webhook</td>
                  <td className="small">
                    {notificationState.webhook.configured ? (
                      <span className="mono">{notificationState.webhook.host ?? "configured"}</span>
                    ) : (
                      <>
                        No webhook yet — add one under <Link href={ROUTE.settings}>Settings</Link>.
                        Events wait until you do, then the backlog is delivered.
                      </>
                    )}
                  </td>
                </tr>
                <tr>
                  <td className="small muted">Events chosen</td>
                  <td className="small">
                    {notificationState.events.length === 0
                      ? "none chosen, so nothing is sent"
                      : notificationState.events.join(", ")}
                  </td>
                </tr>
                <tr>
                  <td className="small muted">Last delivered</td>
                  <td className="small">
                    {notificationState.cursor.updatedAt === null
                      ? "never"
                      : `event #${notificationState.cursor.lastEventId}, ${formatRelative(
                          notificationState.cursor.updatedAt,
                        )} (${formatDate(notificationState.cursor.updatedAt)})`}
                    {notificationState.pending > 0
                      ? ` — ${notificationState.pending} waiting`
                      : ""}
                  </td>
                </tr>
                <tr>
                  <td className="small muted">Delivered / failed</td>
                  <td className="small">
                    {notificationState.cursor.delivered} delivered,{" "}
                    {notificationState.cursor.failed} failed
                  </td>
                </tr>
                <tr>
                  <td className="small muted">Last failure</td>
                  <td className="small">
                    {notificationState.lastFailure === null
                      ? "none"
                      : `event #${notificationState.lastFailure.eventId} at ${formatDate(
                          notificationState.lastFailure.at,
                        )} — ${notificationState.lastFailure.reason}`}
                  </td>
                </tr>
              </tbody>
            </Table>
          )}
          <div className="chip-row" style={{ marginTop: 8 }}>
            <Button
              small
              onClick={() => void sendTestNotification()}
              disabled={testing || notificationState?.configured !== true}
            >
              {testing ? "Sending…" : "Send test"}
            </Button>
            {testOutcome !== null && <div className="small muted" role="status">{testOutcome}</div>}
          </div>
        </details>
      </Card>
    </Shell>
  );
}
