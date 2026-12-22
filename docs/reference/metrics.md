# Metrics — what a scrape sees, and how it is guarded

**Question this answers:** how does an operator watch this service from
Prometheus without a second store, a second credential or a second set of
numbers that can disagree with the pages?

## One source, one endpoint

`GET /metrics` renders counts over the tables the record already writes:

| Family | Type | Read from |
| --- | --- | --- |
| `freebootarr_decisions_total{media_type,outcome}` | counter | `decisions` |
| `freebootarr_events_total` | counter | `events` |
| `freebootarr_grabs{state}` | gauge | `grabs` |
| `freebootarr_imports{state}` | gauge | `imports` |
| `freebootarr_library_files{media_type}` | gauge | `library_entries` |
| `freebootarr_library_bytes{media_type}` | gauge | `library_entries` |
| `freebootarr_schema_version` | gauge | `PRAGMA user_version` |
| `freebootarr_up` | gauge | the process is answering |
| `freebootarr_process_resident_memory_bytes` / `_uptime_seconds` | gauge | the process |

No metric is a stored counter: every scrape is a `COUNT(*)` over the same rows
the dashboard reads, so a series cannot drift from the page that shows it. A
state or outcome that has no rows is absent, not zero — an unwritten fact is
not a fact about a zero.

## The switch

`metrics.enabled` (Settings → Server → Logs & metrics, "Serve Prometheus metrics") is a
boolean, off by default: a scrape surface nobody asked for is a surface nobody
chose to expose. Off answers **404**, not 401, so a disabled endpoint does not
advertise itself.

## Authentication is the API's, not a second credential

With `auth.enabled` off, `/metrics` is as open as every other route — the
container publishes on loopback, and a fresh install must not need a token to
answer a health check. With `auth.enabled` on, the handler asks the same token
authority every `/api` route uses: a token with the blanket `read` grant (or
any token minted before fine scopes) works, `Authorization: Bearer` is the
intended form, and revocation is immediate. There is no metrics secret to
store, leak or rotate, and Prometheus's own `bearer_token_file` is the place
the token lives.

A separate `?token=` query parameter is deliberately not added: the CLI accepts
it for *arr compatibility, but a scrape target is configured once, and a header
keeps the secret out of proxy logs and redirects.

## What a scrape costs

One connection, seven `COUNT`/`GROUP BY` queries over indexed tables, and a
string join. The endpoint is not cached: a cached count is a lie with a TTL.
Under the one-writer rule the scrape is a read on the process's own connection,
so it cannot corrupt or lock the database beyond the busy timeout every other
read already respects.

## Where the pieces live

| Layer | Module |
| --- | --- |
| the snapshot and the exposition format | `packages/core/src/metrics.ts` |
| the route, and the guard it borrows | `packages/server/src/metrics.ts` |
| the switch | `metrics.enabled` in `packages/core/src/config/` |
| the mount, before the blanket guard | `packages/server/src/app.ts` |

## Deliberately left out

- Per-indexer request counters: the indexer row does not carry a durable counter
  yet, and a metric without one would be a guess.
- Histograms and latency: the HTTP client does not time every request into a
  store, and a Prometheus histogram built from nothing is worse than none.
- A second metrics port: one listener is the product.
