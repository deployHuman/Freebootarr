# @freebootarr/server

A local JSON API over `@freebootarr/core`, for testing the record, the policy
registries and the evaluator with curl.

There is no authentication yet. It binds `127.0.0.1` by default, and the compose
file publishes it on loopback only. Do not expose it beyond this machine.

## Run

Docker:

```bash
docker compose up -d --build
curl http://127.0.0.1:8484/health
```

Node:

```bash
npm run build
FREEBOOTARR_STATE_DIR=./.state npm start
```

State is one SQLite database under `$FREEBOOTARR_STATE_DIR` (`/data` in the
container). Migrations run at startup, once, before the listener accepts.

| Variable | Default | Meaning |
| --- | --- | --- |
| `FREEBOOTARR_STATE_DIR` | `./.state` | where `app.db` lives |
| `FREEBOOTARR_PLUGINS_DIR` | `$FREEBOOTARR_STATE_DIR/plugins` | plugin folders and `state.json` |
| `FREEBOOTARR_HOST` | `127.0.0.1` | bind address; compose sets `0.0.0.0` |
| `PORT` | `8484` | HTTP port |

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | liveness plus the schema version |
| GET | `/api/policies` | raters, scorers and validators per media type |
| GET | `/api/decisions` | query the record |
| POST | `/api/decisions` | record a decision |
| GET | `/api/decisions/:id` | one decision |
| GET | `/api/events` | the append-only event feed |
| GET | `/api/events/cleanup` | event-log retention state, cut-off and per-class counts |
| POST | `/api/events/prune` | preview or apply an event prune; `scope: "all"` apply needs `confirm: "DELETE ALL EVENTS"` |
| POST | `/api/evaluate` | rate and validate a candidate, optionally record it |
| GET | `/api/features` | what is ready, partial or planned, with the blocker |
| GET | `/api/overview` | decision, event and policy totals for the CLI and older screens |
| GET | `/api/dashboard` | Overview: windowed activity, health, mapped folders and the 30-day series |
| GET | `/api/diagnostics` | schema, the shipped migrations and which are applied, the SQLite version, totals and the database path |
| GET | `/api/settings` | every setting with its default and override state |
| PATCH | `/api/settings` | write sparse overrides, validated as a batch |
| DELETE | `/api/settings/:key` | reset one key to its default |
| GET | `/api/settings/history` | the audit trail |
| GET | `/api/radio/sources` | registered radio sources and whether each has a station catalogue and play-history evidence |
| GET | `/api/radio/stations` | station directory search (`source`, optional `country`, `language`, `q`, `limit`) |
| GET | `/api/radio/resolve` | resolve selected source-qualified station refs for display |
| GET | `/api/plugins` | discovered manifests, lifecycle state, risk and declared grants |
| POST | `/api/plugins` | install a `{ files }` bundle; stores it deactivated and returns the analysis |
| POST | `/api/plugins/:id/activate` | run the gate and activate, or 400 with the blocking findings |
| POST | `/api/plugins/:id/deactivate` | deactivate immediately |
| GET | `/api/plugins/:id/analysis` | full findings, evidence and manifest summary |
| DELETE | `/api/plugins/:id` | remove; an active plugin needs `?force=true` |

The built UI is served from the same listener, so there is no CORS and no second
process. `FREEBOOTARR_UI_DIR` points at the export; `none` disables it.

### Evaluate a TV candidate

```bash
curl -s -X POST http://127.0.0.1:8484/api/evaluate \
  -H 'content-type: application/json' \
  -d '{
    "mediaType": "tv",
    "candidate": {
      "title": "Show", "source": "web", "resolution": "1080p",
      "season": 1, "episodes": [1, 2]
    },
    "record": true,
    "subjectKind": "episode",
    "subjectId": "show-s01e01"
  }'
```

The response carries the rating (ordinal rank and label), the validation
(outcome, gate and every reason) and, with `record: true`, the stored decision.
`weights` overrides the default of 1 per component when a score is computed.

### Query the record

```bash
curl -s 'http://127.0.0.1:8484/api/decisions?mediaType=tv&limit=20'
curl -s 'http://127.0.0.1:8484/api/decisions?reasonCode=quality_unknown'
curl -s 'http://127.0.0.1:8484/api/events?eventClass=decisions&outcome=rejected'
```

Decision filters: `mediaType`, `subjectKind`, `subjectId`, `action`, `outcome`,
`gate`, `reasonCode`, `runId`, `since`, `until`, `limit`, `offset`.

Event filters: `eventClass`, `type`, `mediaType`, `subjectId`, `runId`,
`outcome`, `gate`, `reasonCode`, `releaseIdentity`, `afterId`, `limit`.
The decision payload filters apply to `decision.recorded` rows (`eventClass=decisions`).

Event retention: `GET /api/events/cleanup` returns `events.retention_days` (default
120, `0` keeps every event), the cut-off and per-class counts. `POST
/api/events/prune` previews by default (`dryRun: true`) and accepts `scope:
"retention" | "before" | "all"`, optional `before` (ISO 8601, not in the future),
optional `eventClass`, and `confirm: "DELETE ALL EVENTS"` to apply `scope: "all"`.
Decisions are never pruned; every applied prune that deleted rows leaves one
`events.pruned` event. The weekly `events-retention` job applies the retention
window on Sunday 04:00 UTC.

### Settings

```bash
curl -s -X PATCH http://127.0.0.1:8484/api/settings \
  -H 'content-type: application/json' \
  -d '{"updates":[{"key":"min_score","value":0.2}]}'
curl -s -X DELETE http://127.0.0.1:8484/api/settings/min_score
curl -s 'http://127.0.0.1:8484/api/settings/history?key=min_score'
```

A batch is validated as a whole: if any key or value is refused, nothing is
written and the response lists every error with its path. Writes are attributed
to `ui:local`, derived from the transport until tokens exist.

### Plugin admin

Plugins are folders under `FREEBOOTARR_PLUGINS_DIR`. Lifecycle state is
`<plugins>/state.json` — files, not SQLite, because the database has one writer.
Every transition appends `plugin.installed`, `plugin.activated`,
`plugin.deactivated` or `plugin.removed` to `/api/events`, with the id, the actor
and the manifest hash. Mutations are attributed to `ui:local`.

```bash
curl -s -X POST http://127.0.0.1:8484/api/plugins \
  -H 'content-type: application/json' \
  -d '{"files":{"plugin.json":"{\"id\":\"org.example.x\",...}","main.js":"export const x = 1;"}}'
```

A bundle is `{ files: Record<relativePath, text> }`: at most 50 files, 256 KiB
per file, 1 MiB total, no absolute paths, `..`, backslashes or null bytes, and a
root `plugin.json`. It is staged and renamed into place. The response is
`{ plugin, analysis }`; the plugin is installed **deactivated**.

```bash
curl -s -X POST http://127.0.0.1:8484/api/plugins/org.example.x/activate
curl -s http://127.0.0.1:8484/api/plugins/org.example.x/analysis
curl -s -X POST http://127.0.0.1:8484/api/plugins/org.example.x/deactivate
curl -s -X DELETE 'http://127.0.0.1:8484/api/plugins/org.example.x?force=true'
```

Activation re-reads the manifest, requires `coreApi` to match, requires the
entry file to exist, and refuses while the static analysis has a blocking
finding; a refusal is a 400 whose `error.details.findings` names them. The
analysis is a gate, not a sandbox: it scans source text heuristically, and the
scoped context in `@freebootarr/core` is the runtime contract the out-of-process
host will enforce. A plugin whose `plugin.json` changes after activation is
reported as `modified` and must be activated again.

## Errors

Every error is `{ "error": { "message": "..." } }`.

| Status | When |
| --- | --- |
| 400 | invalid JSON, an unknown enum value, or a decision the core refuses |
| 404 | unknown route or decision |
| 405 | wrong method; the response carries `Allow` |
| 413 | body larger than the route's cap: 1 MiB generally, 4 MiB for a plugin bundle, whose own limit is 1 MiB |
| 500 | unexpected failure, logged with its stack; the response stays generic |
