"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ApiError, apiJson } from "../../lib/api";
import {
  ROUTE,
  eventDetailId,
  eventMatchesFilters,
  explainEvent,
  filterGroupsForClass,
} from "../../lib/events";
import { useApi } from "../../lib/useApi";
import type { EventRecord, FeaturesResponse } from "../../lib/types";
import { pageSizes } from "../../lib/page-sizes";
import { Shell } from "../../components/Shell";
import { EventDetailsRow } from "../../components/events/EventDetailsRow";
import { EventRow } from "../../components/events/EventRow";
import {
  DEFAULT_FILTERS,
  EventFiltersCard,
  activeFiltersOf,
  eventsQueryOf,
  hasActiveFilters,
  readFilters,
  type EventFilters,
} from "../../components/events/EventFiltersCard";
import { EventNotificationsCard } from "../../components/events/EventNotificationsCard";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorNote,
  Loading,
  PageIntro,
  Table,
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

  const activeFilters = activeFiltersOf(filters);
  const hasFilters = hasActiveFilters(filters);

  const params = eventsQueryOf(filters);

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


      <EventFiltersCard
        filters={filters}
        hasFilters={hasFilters}
        limitOptions={limitOptions}
        onChooseClass={chooseClass}
        onPatch={patchFilters}
        onClear={clearFilters}
      />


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

      <EventNotificationsCard />
    </Shell>
  );
}
