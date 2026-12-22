# Subtitles: one provider port, sidecars written on import

Freebootarr looks up subtitles through a provider-agnostic port and writes a
media-server sidecar beside an imported film or TV episode. OpenSubtitles.com is
the first adapter; another provider implements the same `search`, `download`
and `probe` calls and is selected by `subtitles.providers`. No project-run
subtitle service sits in between: the configured provider sees the query.

## The provider port

`packages/core/src/subtitles/types.ts` owns the normalized request, candidate
and download shapes. An adapter owns transport, authentication, provider
language codes, quota and archive handling; core owns ranking, naming, sidecar
writing and the journal.

A provider search returns candidates carrying the provider's opaque file handle.
Ranking is deterministic: movie-hash match, language/region match, HI and
forced preferences, trusted source, download count and release-name similarity.
Machine and AI translated subtitles are excluded unless the corresponding
setting is on. A candidate below `subtitles.min_score` is refused rather than
written.

The first adapter is `opensubtitles` (`OpenSubtitlesProvider`). It searches with
the API key header, logs in only when an optional account username/password is
configured, respects the one-request-per-second throttle, calls `/download` for a
temporary URL and fetches that URL through a separate client that carries no
credential header. Temporary links are never cached and quota is never spent by
a preview.

## Settings and credentials

The provider settings are owned by `config/` and the settings store:

- `subtitles.enabled` — default `true`.
- `subtitles.auto_fetch` — default `true`; looks up and writes after a movie or
  TV import commits.
- `subtitles.write` — default `true` for automatic after-import writing; manual
  fetch routes still require an explicit apply.
- `subtitles.providers` — ordered provider ids; unconfigured providers are
  skipped. Empty uses the built-in order.
- `subtitles.languages` — ordered BCP-47 tags. Empty follows the language on media
  titles without its region.
- `subtitles.hearing_impaired` / `subtitles.forced` — `avoid`, `allow` or
  `prefer`; both default to `avoid`.
- `subtitles.include_machine_translated` / `subtitles.include_ai_translated` —
  default `false`.

Credentials follow the lookup convention: the stored setting wins over the
environment variable, the API key and password are write-only and sealed at rest,
and a probe never echoes a value.

| Setting | Environment fallback |
| --- | --- |
| `lookups.opensubtitles_api_key` | `FREEBOOTARR_OPENSUBTITLES_API_KEY` |
| `lookups.opensubtitles_username` | `FREEBOOTARR_OPENSUBTITLES_USERNAME` |
| `lookups.opensubtitles_password` | `FREEBOOTARR_OPENSUBTITLES_PASSWORD` |

The feature is on by default but does nothing until a provider credential is
configured: the provider reports unavailable with the setting name, an import
continues normally, and the skip is visible through the provider listing.

## After import and the scheduled job

`import-poll` runs subtitle lookup after screen metadata enrichment for each
placed movie/TV file. Only video files are targets: NFOs, images and other
side files that travelled with the import are ignored. External ids come from
the subject metadata cache, episode coordinates come from the placed filename,
and the OpenSubtitles movie hash reads only the file's size plus the first and
last 64 KiB. A provider failure, quota exhaustion or missing key is a warning
on the tick, never an import failure.

The default-enabled `subtitles-fetch` job runs every 30 minutes and backfills
missing sidecars for imported films and episodes through the same service. An
existing sidecar for the requested language is skipped, counted in `skipped`
and emits no refusal event; idempotency never spends the same download twice.
Satisfied targets are skipped before the per-run target limit applies, so a page
of files that already have sidecars cannot block the backfill from reaching the
rest of the library.

## Sidecar naming and writes

Both Plex and Jellyfin read `<video stem>.<language>.<flags>.srt`:

- `<video>.en.srt`
- `<video>.en.forced.srt`
- `<video>.en.sdh.srt` (`.sdh` is preferred over Jellyfin's `.hi`, which alone
  reads as Hindi)

The provider's filename is never used as a path. The target is derived from the
media file and checked against the library root. A preview never downloads and
never touches disk. An apply backs up an existing target under
`.held/subtitles/`, writes atomically, journals the target, hash and outcome in
`subtitle_writes`, and records the run in `subtitle_runs`. Refusals carry a
stable code: `no-candidates`, `below-threshold`,
`provider-error`, `write-disabled`, `download-limit`, `unsafe-path`,
`unsupported-format`, `invalid-payload`, `backup-failed`. A run left `running`
by a stopped process is closed as failed at the next start, and planned writes
from it are failed with `interrupted`.

Undo is preview-first and restores the backup or removes the sidecar only while
the file still matches the hash the run wrote.

## Routes, CLI and UI

The HTTP surface is `/api/subtitles/providers`,
`/api/subtitles/providers/:provider/probe`, `/api/subtitles/lookup`,
`/api/subtitles/fetch`, `/api/subtitles/runs`, `/api/subtitles/runs/:id` and
`/api/subtitles/runs/:id/undo`. Every mutating call defaults to a dry run,
requires `confirm: true` to apply and uses the same route from the CLI
(`subtitles providers`, `subtitles lookup`, `subtitles fetch`, `subtitles runs`,
`subtitles undo`) and the dashboard tab Providers → Subtitles.
