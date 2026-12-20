/**
 * The event feed is append-only and shared by the record, settings and future
 * plugins, so the CLI exposes the same filters the UI does.
 */

import type { CommandDefinition } from "../command.js";
import type {
  EventPruneResponse,
  EventPruneScope,
  EventRecord,
  EventsResponse,
} from "../api-types.js";
import { ApiError, UsageError } from "../errors.js";
import { isRecord } from "./helpers.js";

const STREAM_PATH = "/api/events/stream";
const PRUNE_PATH = "/api/events/prune";
const MS_PER_DAY = 86_400_000;

const EVENT_PRUNE_SCOPE = {
  retention: "retention",
  before: "before",
  all: "all",
} as const satisfies Record<string, EventPruneScope>;

/** The server's confirmation phrase for applying an all-events prune. */
const DELETE_ALL_EVENTS_CONFIRMATION = "DELETE ALL EVENTS";

function eventCount(count: number): string {
  return `${count} event${count === 1 ? "" : "s"}`;
}

/** The data of a `stream-error` frame, which the server sends before it ends. */
function streamErrorMessage(data: string): string {
  try {
    const parsed = JSON.parse(data) as unknown;
    if (isRecord(parsed)) {
      const message = parsed.message;
      if (typeof message === "string" && message.length > 0) return message;
    }
  } catch {
    // Fall through to the fixed wording below.
  }
  return "the server could not read the event log";
}

/** A real event frame carries a numeric id and a string type; a warning does not. */
function eventOf(data: string): EventRecord | null {
  try {
    const parsed = JSON.parse(data) as unknown;
    if (!isRecord(parsed)) return null;
    const record = parsed;
    if (typeof record.id !== "number" || typeof record.type !== "string") return null;
    return record as unknown as EventRecord;
  } catch {
    return null;
  }
}

export const eventsStreamCommand: CommandDefinition = {
  name: "events stream",
  summary:
    "Stream the event feed until interrupted (Ctrl-C); --json prints one JSON object per line.",
  mutates: false,
  endpoint: `GET ${STREAM_PATH}`,
  args: [
    {
      name: "--after-id",
      required: false,
      type: "number",
      target: "afterId",
      description: "first id not yet seen; omitted, the stream starts at the live tail",
    },
  ],
  example: "freebootarr events stream --json",
  async run({ client, json, quiet, emit }, args) {
    let streamed = 0;
    let lastId: number | null = null;

    for await (const frame of client.stream(STREAM_PATH, { afterId: args.number("--after-id") })) {
      // The server writes this frame and then ends the response: the stream
      // lost its source, which is a failure the caller must not read as "no
      // more events".
      if (frame.event === "stream-error") {
        throw new ApiError(502, streamErrorMessage(frame.data));
      }

      // `gap` and `dropped` describe the stream, not the record. They carry no
      // id, so `--quiet` has nothing to print for them; the other modes say so.
      if (frame.event === "gap" || frame.event === "dropped") {
        if (json) emit(JSON.stringify({ ok: true, data: { event: frame.event, data: frame.data } }));
        else if (!quiet) emit(`! ${frame.event} ${frame.data}`);
        continue;
      }

      const event = eventOf(frame.data);
      if (event === null) {
        // An unparsable frame is still delivered: dropping it would make the
        // stream quieter than the log it mirrors.
        emit(
          json
            ? JSON.stringify({ ok: true, data: { event: frame.event, data: frame.data } })
            : frame.data,
        );
        continue;
      }

      streamed += 1;
      lastId = event.id;
      if (json) emit(JSON.stringify({ ok: true, data: event }));
      else if (quiet) emit(String(event.id));
      else emit(`${event.id}  ${event.at}  ${event.type}  ${event.actor}`);
    }

    return { data: { streamed, lastId }, silent: true };
  },
};

export const eventsListCommand: CommandDefinition = {
  name: "events list",
  summary: "List the append-only event feed, newest first.",
  mutates: false,
  endpoint: "GET /api/events",
  args: [
    { name: "--type", required: false, type: "string", description: "exact event type" },
    {
      name: "--class",
      required: false,
      type: "string",
      target: "eventClass",
      description: "event class, such as decisions, wanted or jobs",
    },
    { name: "--after-id", required: false, type: "number", target: "afterId" },
    { name: "--media-type", required: false, type: "string", target: "mediaType" },
    { name: "--subject", required: false, type: "string", target: "subjectId" },
    { name: "--run", required: false, type: "string", target: "runId" },
    { name: "--outcome", required: false, type: "string", description: "decision outcome" },
    { name: "--gate", required: false, type: "string", description: "the indexed primary gate" },
    {
      name: "--reason",
      required: false,
      type: "string",
      target: "reasonCode",
      description: "any reason code on a decision",
    },
    {
      name: "--release-identity",
      required: false,
      type: "string",
      target: "releaseIdentity",
      description: "the release ledger key a decision judged",
    },
    { name: "--limit", required: false, type: "number" },
  ],
  example:
    "freebootarr events list --class decisions --outcome rejected --limit 20 --json",
  async run({ client }, args) {
    const payload = await client.get<EventsResponse>("/api/events", {
      type: args.string("--type"),
      eventClass: args.string("--class"),
      afterId: args.number("--after-id"),
      mediaType: args.string("--media-type"),
      subjectId: args.string("--subject"),
      runId: args.string("--run"),
      outcome: args.string("--outcome"),
      gate: args.string("--gate"),
      reasonCode: args.string("--reason"),
      releaseIdentity: args.string("--release-identity"),
      limit: args.number("--limit"),
    });

    return {
      data: payload,
      table: {
        columns: ["id", "at", "type", "actor", "media", "subject", "run"],
        rows: payload.events.map((event) => [
          event.id,
          event.at,
          event.type,
          event.actor,
          event.mediaType ?? "",
          event.subjectId ?? "",
          event.runId ?? "",
        ]),
      },
      quiet: payload.events.map((event) => String(event.id)),
    };
  },
};

export const eventsPruneCommand: CommandDefinition = {
  name: "events prune",
  summary:
    "Delete events by retention window, cut-off, class or the whole log; dry run by default, and decisions are never pruned.",
  mutates: true,
  endpoint: `POST ${PRUNE_PATH}`,
  args: [
    { name: "--apply", required: false, type: "boolean", description: "perform the prune" },
    { name: "--dry-run", required: false, type: "boolean", description: "preview only; the default" },
    {
      name: "--older-than-days",
      required: false,
      type: "number",
      description: "cut at this many days ago instead of events.retention_days",
    },
    {
      name: "--before",
      required: false,
      type: "string",
      description: "delete events older than this ISO 8601 instant",
    },
    {
      name: "--class",
      required: false,
      type: "string",
      target: "eventClass",
      description: "limit the prune to one event class",
    },
    {
      name: "--all",
      required: false,
      type: "boolean",
      description: "delete every event in scope; with --apply needs --confirm-delete-all",
    },
    {
      name: "--confirm-delete-all",
      required: false,
      type: "boolean",
      description: "required to apply --all",
    },
  ],
  example: "freebootarr events prune --apply --json",
  async run({ client }, args) {
    const apply = args.boolean("--apply") === true;
    const all = args.boolean("--all") === true;
    const before = args.string("--before");
    const olderThanDays = args.number("--older-than-days");

    if (all && (before !== undefined || olderThanDays !== undefined)) {
      throw new UsageError("--all cannot be combined with --before or --older-than-days");
    }
    if (before !== undefined && olderThanDays !== undefined) {
      throw new UsageError("--before and --older-than-days are mutually exclusive");
    }
    if (
      olderThanDays !== undefined &&
      (!Number.isFinite(olderThanDays) || olderThanDays <= 0)
    ) {
      throw new UsageError("--older-than-days must be a positive number");
    }
    if (all && apply && args.boolean("--confirm-delete-all") !== true) {
      throw new UsageError("--all --apply requires --confirm-delete-all");
    }

    let scope: EventPruneScope = EVENT_PRUNE_SCOPE.retention;
    let cutoff: string | undefined;
    if (all) {
      scope = EVENT_PRUNE_SCOPE.all;
    } else if (olderThanDays !== undefined) {
      scope = EVENT_PRUNE_SCOPE.before;
      cutoff = new Date(Date.now() - olderThanDays * MS_PER_DAY).toISOString();
    } else if (before !== undefined) {
      scope = EVENT_PRUNE_SCOPE.before;
      cutoff = before;
    }
    const eventClass = args.string("--class");

    const payload = await client.request<EventPruneResponse>("POST", PRUNE_PATH, {
      body: {
        scope,
        dryRun: !apply,
        ...(cutoff === undefined ? {} : { before: cutoff }),
        ...(eventClass === undefined ? {} : { eventClass }),
        ...(all && apply ? { confirm: DELETE_ALL_EVENTS_CONFIRMATION } : {}),
      },
    });

    return {
      data: payload,
      text: payload.dryRun
        ? `dry run (${payload.scope}): would delete ${eventCount(payload.matched)}; ${payload.remaining} would remain`
        : `pruned ${eventCount(payload.deleted)}; ${payload.remaining} remain`,
      table: {
        columns: ["class", "count"],
        rows: payload.byClass.map((entry) => [entry.eventClass, entry.count]),
      },
      quiet: [String(payload.dryRun ? payload.matched : payload.deleted)],
    };
  },
};
