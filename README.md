# Freebootarr

> **The \*arr stack, without the middleman — private, local-first, explainable.**

Freebootarr is a self-hosted replacement for Sonarr, Radarr, Lidarr, Prowlarr,
Seerr and Bazarr: the *arr automation for music, movies and TV, minus the
middleman. There is no project-run metadata proxy, telemetry or phone-home;
artwork and metadata are kept locally so browsing needs no repeated lookups, and
online lookups are opt-in with your own keys. Only the service you chose sees the
request.

- **No tracking middleman.** Metadata and lookup requests go straight from your
  instance to the service that answers — never through a project-owned proxy
  with a per-install identity. Every external call is listed in
  [direct providers](docs/reference/direct-providers.md).
- **Local artwork and metadata first.** Sidecars, embedded covers and NFOs win;
  provider artwork is fetched once into a content-addressed
  [cache](docs/reference/artwork-cache.md) and served from disk, so a catalog
  page works offline.
- **Your lookups, your keys.** Online metadata services are optional. Leave
  keys blank for local-first operation, or add your own key for TMDb, Fanart.tv,
  OMDb, AcoustID or OpenSubtitles in Setup → External lookups (see
  [online lookups](docs/reference/online-lookups.md)).
- **Explainable by design.** Every decision records its gate, reasons and
  score components before weighting — a system that logs only successes cannot
  be tuned.

## What it does

- **Discovers** music from twelve release feeds — ListenBrainz fresh releases
  and eleven Deezer album charts — plus MusicBrainz new-release and genre
  searches, sitewide popularity, Sveriges Radio airplay and MusicBrainz artist
  tags, and scores every candidate against a taste model a person edits on the
  Taste page.
- **Acquires** through a download-client port (qBittorrent, Transmission, Deluge,
  rTorrent, aria2, SABnzbd) and an indexer port (Torznab/Newznab, plus declarative
  JSON definitions).
- **Imports** with a file-set guard, a path contract checked before placement, and a
  replacement path that *holds* the copy it displaces instead of deleting it.
- **Records** every decision with the gate that rejected it and the signals that
  scored it. Rejections are recorded too — a system that logs only successes cannot
  be tuned.
- **Serves** it all three ways: the dashboard, `GET /api/*`, and `freebootarr` on a
  terminal. Every dashboard action has a command; every command speaks HTTP.

Four bets, and they are the reason this exists:

| | |
| --- | --- |
| **Privacy** | no project-run metadata proxy or middleman, no telemetry, analytics, crash reporting, update checks or phone-home. MusicBrainz, TMDb and the other providers are called directly by your instance. [Who sees what](docs/reference/direct-providers.md) |
| **Local-first** | local NFOs, sidecars and embedded covers are preferred; provider artwork is cached once and served from disk. An outage degrades freshness, never usability |
| **Explainability** | every candidate is a recorded decision: the gate, the reasons, the score components before weighting |
| **Openness** | the plugin contract is published and unsigned — [docs/plugin-spec.md](docs/plugin-spec.md) |

It does **not** compete on binary size. That race has a winner and it is not us.

## Tech stack

| Layer | Choice | Why |
| --- | --- | --- |
| Runtime | **Node.js ≥ 24**, ESM only | `node:sqlite` is built in, so there is no native module to compile and no prebuilt binary to trust |
| Language | **TypeScript 7**, `strict`, `verbatimModuleSyntax` | one compiler for all four packages; a type import that survives to runtime is a visible error |
| Database | **SQLite** through `node:sqlite`, one writer | the writer is a single process by design; a worker gets an HTTP port, never the file |
| API | `node:http`, hand-rolled router modules | no framework: the routes are the contract, and a router module is about 150 lines of it |
| Dashboard | **Next.js 16** static export, **React 19** | exported as static files and served by the same process, so one container serves the UI and the API |
| CLI | hand-rolled dispatcher, no dependency | `--json` on every command, `--dry-run` on every mutating one, exit codes that separate bad usage (2), refusal (1) and no server (3) |
| Tests | `node:test` through `tsx`, one file per process | `scripts/test-safe.sh` applies a memory cap and timeout |
| Lint | **ESLint 10** + `typescript-eslint`, flat config | type-aware through `projectService`, alongside `tsc --noEmit`; correctness and dead code only |
| Container | Docker Compose, loopback only | `docker compose up -d --build` serves the dashboard at `http://127.0.0.1:8484` |

## Architecture

One Node process, one SQLite database, one writer.

```
discovery → policy → acquisition → import
        └────── decisions · events · history ──────┘
```

One download, end to end. `resolve()` hands the client a pointer; the client
moves the bytes:

```mermaid
flowchart LR
  subgraph outside["Outside Freebootarr"]
    SITE["Tracker / usenet site"]
    CLIENT["Download client<br/>qBittorrent · SABnzbd · …"]
    MEDIA["Media server<br/>Jellyfin · Plex · Emby"]
  end
  subgraph inside["Freebootarr — one process, one SQLite writer"]
    SEARCH["searchIndexers<br/>one Indexer per site"] --> DECIDE["assessAll<br/>gates then rank"]
    DECIDE -->|approved| GUARD["grab guard"] --> INTENT["send_intent"] --> POLL["download-poll<br/>30 s"]
    POLL -->|finished| PLAN["planImport"] --> PLACE["placeImport"] --> LIB[("library")]
  end
  SITE <-->|search| SEARCH
  SITE -->|resolve: magnet / .torrent / .nzb| CLIENT
  INTENT --> CLIENT
  CLIENT <-->|reconcile| POLL
  LIB --> MEDIA
```

What that leaves outside: **one download client** (required — it is the only
thing that moves bytes) and **optionally a media server**. Trackers, usenet
indexers, Prowlarr, Sonarr, Radarr, Lidarr, Seerr and Bazarr are not
dependencies. The stage contracts are in
[how-a-download-works.md](docs/reference/how-a-download-works.md).

Every external system sits behind a **port**: a download client, an indexer
protocol, a metadata provider, a media server, a notification webhook. Raters,
scorers and validators are per-media registries, not one shared quality model —
music, film and TV do not agree about what "better" means.

Persistence has one home. `packages/core/src/persist/` holds every statement against
the database; the modules that own a rule keep the rule and call it. The one
permanent exception is `logs/sink-db.ts`, which *is* the database log sink, and
`scripts/check-drift.sh` fails if a second door appears.

```
packages/core/       the kernel: record, migrations, clients, engine, plugins, persist
packages/server/     JSON API, router modules, static hosting, feature matrix
packages/cli/        the terminal client: one command per dashboard action
packages/ui/         the dashboard, a static export served by the server
```

## Run it

```bash
docker compose up -d --build
open http://127.0.0.1:8484
```

Or from a checkout:

```bash
npm install
npm run build
FREEBOOTARR_STATE_DIR=./.state npm start
```

[`compose.yaml`](compose.yaml) is the only stack file and Docker Compose's
default. It bind-mounts the library and the download folder, keeps the state in
`/srv/data/freebootarr`, joins the group that owns the library, and takes every
path from an environment variable. Create the state directory owned by `1000:1000`
first — see the comments at the top of the file — then adjust
`FREEBOOTARR_STATE_DIR` or the media paths there if they live elsewhere. The
image includes the pinned naabu scanner for the optional SYN port sweep. The
stack still binds loopback and mounts libraries read-only by default. To enable
writes for one managed library, set `FREEBOOTARR_MOVIES_MODE=rw`,
`FREEBOOTARR_MUSIC_MODE=rw`, or `FREEBOOTARR_TV_MODE=rw` in the Compose
deployment environment and recreate the container. See
[Storage access](docs/reference/storage.md#check-access-after-mounting) for
Git-managed and manual Compose deployments. Publishing on a LAN is a decision
for a reverse proxy, not a default.

The first run answers for itself: `/setup` derives every check from existing state
rather than storing a "setup complete" flag, and `freebootarr setup status --json`
answers the same question from a terminal.

It binds loopback, and the token guard is off by default so a fresh install
cannot lock you out of the only screen that mints a token. Before exposing the
dashboard past loopback, turn the guard on in Settings → Access and mint a
token there; the dashboard stores it for the tab and sends it on its own
requests.

## Develop it

```bash
npm install
```

Run a single test file through the memory cap rather than bare `tsx`:

```bash
scripts/test-safe.sh packages/core/tests/import.test.ts
scripts/test-safe.sh --pkg ui tests/settings.test.tsx
```

See the [PR checklist](CONTRIBUTING.md#opening-a-pull-request) for the full
test, typecheck, build and disposable container checks. For lint or a
whole-worktree drift scan:

```bash
npm run lint               # eslint; its warning baseline may only fall
scripts/check-drift.sh      # links, reference index, schema, SOLID, docs, security, ops
```

CI is the strict gate: typecheck, the drift scan (including release version
consistency), lint, the production build and the workspace test suite. Run the
checks relevant to your change locally too and report them in the PR.

## Where to look next

| You want | Read |
| --- | --- |
| **the map of all documentation** | [docs/README.md](docs/README.md) |
| **who sees what (privacy)** | [direct providers](docs/reference/direct-providers.md) |
| the rules a change must not break | [CONTRIBUTING.md](CONTRIBUTING.md) |
| the conclusions behind each contract | [docs/reference/README.md](docs/reference/README.md) |
| the plugin contract | [docs/plugin-spec.md](docs/plugin-spec.md) |
| how to run one package | [packages/README.md](packages/README.md) |
| the people behind the project | [CONTRIBUTORS.md](CONTRIBUTORS.md) |


## Licence

**AGPL-3.0-only.** Deliberately: the project this replaces makes openness the
product, and a permissive licence would let a future fork re-introduce exactly
the gatekeeping we are leaving behind. If you build on Freebootarr, your users
keep the same guarantee.

The full licence text is in [LICENSE](LICENSE), with the project copyright and
SPDX notice in [NOTICE](NOTICE). Copyright (C) 2026 deployHuman
<deployhuman@proton.me>. A licence is a permission, not a transfer:
the copyright stays with its author, and forks must keep the notices. Every
contribution is signed off under the
[Developer Certificate of Origin](CONTRIBUTING.md), so inbound and outbound
stay the same licence. The name is not part of the licence — a modified
distribution carries a different name, per [TRADEMARK.md](TRADEMARK.md). If you
write about the project, [CITATION.cff](CITATION.cff) has the citation.
