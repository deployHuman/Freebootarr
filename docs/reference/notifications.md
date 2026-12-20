# Notifications — one webhook, a durable cursor, no silent drops

**Question this answers:** how does an event that already exists in the
append-only stream reach a person, and what happens when the destination is
down or absent?

## The shape: one endpoint is a leaf

`notifications.webhook_url` is a text leaf and `notifications.events` is a list
leaf. A blank URL means off; the event list is the subscription. Both are read
fresh on every poll, so a saved URL takes effect on the next tick without a
restart.

A **second** endpoint is deliberately not built. One URL is a leaf; several URLs
are a collection with its own storage shape, its own edit UI and its own failure
accounting, and that is a separate group. Nothing here should be extended by
adding a comma-separated list of URLs.

The default subscription is `job.failed`: a scheduled attempt that failed is the
one event a person cannot infer from a page they did not open. Everything else
is opt-in. An empty list subscribes to nothing.

## The cursor is state, not configuration

Delivery progress lives in `notification_cursor`, one row, `singleton = 1`,
seeded at 0. It is not a settings key: a settings row is a sparse operator
override with an audit trail, and "the last event id this process posted" is
neither a preference nor worth an event per tick. It is not a column on
`events` because the stream is immutable by trigger.

Columns:

| Column | Meaning |
| --- | --- |
| `last_event_id` | highest event id delivery has passed; only moves forward |
| `updated_at` | epoch ms of the last advance; 0 means never |
| `delivered_count`, `failed_count` | cumulative since the row was created |
| `last_failure_event_id`, `last_failure_at`, `last_failure_reason` | the most recent undelivered event, together or not at all |

A trigger refuses a backwards `UPDATE`, and the store's own `UPDATE` is guarded
with `WHERE last_event_id < ?`, so a replay of an already-advanced step is a
no-op including its counters. Two cursors would mean two delivery sequences;
the CHECK constraint on `singleton` makes that impossible.

A row whose `last_failure_reason` is stored is already scrubbed: the webhook URL
routinely carries a token in its path *and* its query string.

## What one poll does

1. Read settings. A blank URL or an empty subscription is a no-op that **does
   not advance the cursor** and returns the reason.
2. Read the cursor, then read at most `NOTIFICATION_PAGE_SIZE` (50) events after
   it, ascending by id, filtered to the subscribed types.
3. POST each event's envelope through the shared HTTP client. Success advances
   the cursor.
4. A failure after the client's own retries writes a
   `notifications.delivery_failed` event (the event id, the type and the
   scrubbed reason), advances the cursor past the failed event, and stops the
   page. A poison event never blocks the queue, and a dead endpoint is never
   hammered for every remaining row in the same tick.
5. A caller abort (the job's timeout) is **not** a delivery failure: the cursor
   stays put and the abort is rethrown, because the POST may still have landed.

The page size is a constant, not a setting. It is a bound on work per tick, like
the retry ceiling, not an operator preference: a backlog drains one page per
poll and every page moves the cursor, so progress is visible instead of one poll
holding the scheduler for an unbounded time.

### Off means "not yet", not "skip"

With no URL there is nothing to deliver and no record worth growing, but the
cursor stays where it is. Skipping ahead would silently discard history: an
operator who enables notifications tomorrow would begin *after* everything they
were not told. The stream is permanent and delivery catches up one page per
tick; the status route reports how many subscribed events are waiting, so the
backlog is visible rather than inferred.

### The envelope

```json
{
  "source": "freebootarr",
  "version": 1,
  "deliveredAt": "2026-12-05T10:00:00.000Z",
  "event": { "id": 42, "at": "…", "type": "job.failed", "actor": "core:jobs", "payload": {} }
}
```

`source` and `version` let a receiver tell this product and this shape apart;
`deliveredAt` is when the attempt happened, not when the row was recorded, because
a replay is a different delivery. The event id is in every envelope so a receiver
can dedupe: the POST is marked retryable, which makes delivery at-least-once. A
duplicate is better than an outage nobody hears about.

## The read shape never echoes the URL

`GET /api/notifications` publishes `configured`, the webhook **host** (no path,
no query), the subscription, the cursor and its age, the counters, the last
failure's scrubbed reason and the pending count. A webhook URL is a secret —
Discord and Slack both put the token in the path — so nothing that reads
notifications ever returns the full string.

The general settings descriptor marks the URL write-only. It indicates a
configured value without returning it and omits it from exports. Audit history,
SSE and outbound events also mask it, including rows written before this change.
Existing SQLite backups and documents already exported are not rewritten.

## The test route proves a URL without consuming an event

`POST /api/notifications/test` builds the same envelope with a synthetic event
(id 0, type `notifications.test`), posts it with the same sender, and returns
`{ ok, at, status }` or `{ ok: false, at, reason }`. It sends nothing to the
cursor and records no event: a test that advanced the cursor would swallow a
real notification, and a test that appended a delivery failure would make the
stream look broken when the operator only pressed a button. A webhook that
answers 500 is our HTTP 200 with `ok: false` — the test succeeded by learning the
answer. The CLI marks the command mutating, so `--dry-run` shows the request and
sends nothing.

## The event catalogue, and the explanation block

The stream carries more than decisions. These are the types a subscription can
name today; the ones marked **explained** carry a decision identity, and the
envelope turns that into one block a consumer can read without knowing each
payload by heart.

| Event | Written by | Carries |
| --- | --- | --- |
| `decision.recorded` | the decision writer, in its transaction | **explained**: decision id, outcome, gate, every reason, score, score components, free-text reason, quality provenance, release incl. indexer |
| `grab.sent` | the SQL grab store, on the transition to sent | **explained**: decision id, client, attempts, grab id (the indexer is on the decision) |
| `grab.failed` | the SQL grab store, on the transition to failed or vanished | **explained**: decision id, client, attempts, the reason code |
| `import.placed` | the one import recording path, after commit | **explained**: decision id, import id, target root, file count |
| `import.refused` | the same path, for a refused or failed row | **explained**: decision id, import id, the refusal code |
| `wanted.*`, `job.*`, `settings.*`, registry, tags, auth, plugins | their stores | no decision identity; no explanation block |
| `notifications.delivery_failed` | the dispatcher | no decision identity; the reason is scrubbed |

The envelope keeps `event.payload` exactly as the stream stores it and adds one
optional key:

```
"explanation": {
  "decisionId": 123,
  "outcome": "approved",
  "gate": null,
  "reasons": [{ "code": "...", "severity": "reject", "message": "...", "source": "..." }],
  "score": 0.87,
  "quality": { "raterId": "...", "raterVersion": 3, "rank": 1, "label": "..." },
  "indexerId": "torznab-a"
}
```

**Additive, and the version stays 1.** `NOTIFICATION_ENVELOPE_VERSION` is
reserved for a shape that can break an existing consumer; a new optional key and
new event types do not. A consumer that ignores unknown keys keeps working, and
one that validates the known ones does too. The full record is one call away:
`GET /api/decisions/:id`.

The lifecycle events are written by the same transaction as the row they
describe (the grab transition) or immediately after the row is committed (the
import). The row is the record; the event is the projection. A projection that
cannot be written is logged and never rolls back a send or a placement that
already happened.

## Where the pieces live

| Layer | Module |
| --- | --- |
| dispatcher, envelope, explanation, sender, scrubbing | `packages/core/src/notifications/dispatch.ts` |
| settings → config, the job handler | `packages/core/src/notifications/defaults.ts` |
| cursor + ascending event read | `packages/core/src/persist/notifications.ts` |
| `grab.sent` / `grab.failed` projection | `packages/core/src/persist/grabs.ts` |
| `import.placed` / `import.refused` projection | `packages/core/src/persist/imports.ts` |
| schema | `packages/core/migrations/0001-initial-schema.sql` |
| routes | `packages/server/src/notifications.ts` |
| job | `notifications-poll` in `packages/core/src/jobs/defaults.ts` |
| CLI | `notifications status`, `notifications test` |
| dashboard | the Notifications card on `/events` |

## Deliberately left out

- A second endpoint, per-event formatting, extra headers, signing and a custom
  retry budget: all need the collection shape or a policy this group does not
  have.
- Filtering by media type or subject: the subscription is by event type only.
- A user or role model: there is one operator.
- Using `general.base_url` and `general.timezone` in the payload: they exist and
  are waiting, but nothing in this group needs them yet.
- Re-delivering an event after its failure is recorded: the failure is on the
  stream once, and a person can act on it; an automatic retry loop across polls
  would be a second retry policy next to the client's.
