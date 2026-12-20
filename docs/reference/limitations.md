# Feature limitations

`/dashboard` reports what the engine decided. The unfinished parts of the
product are stated here instead of in a card on that page. The machine-readable
source is `packages/server/src/features.ts`; `/api/features` and
`freebootarr features --json` serve the same rows, including the `ready` ones.
This file mirrors the non-ready rows and must be updated in the same commit as
the matrix.

A row is `partial` only when a named dependency is still missing. A refusal by
design (for example an archive format neither the built-in reader nor the
external unpacker can open) is listed as a known limit rather than a bug.

## Known limits

Subtitles are looked up through a provider-agnostic port with OpenSubtitles as
the first adapter. SRT sidecars are written automatically after film/TV imports
when a provider credential is configured; embedded-track extraction, subtitle
translation, OCR/ASR and media-server refresh remain outside this delivery. See
[subtitles.md](subtitles.md).

## Current partial rows

| Area | Feature | What exists | What is still missing |
| --- | --- | --- | --- |
| monitor | [Keep, never and backfill](#keep-never-and-backfill) | Policy route, CLI commands, UI controls, bulk editor, discovery/auto-add enforcement, the bounded movie/music backfill run and the `series-tracking` job for new seasons, missing whole seasons and missing episodes inside owned seasons | `POST /api/library/backfill` still reports `episode-inventory-required` for TV series; tracked TV policies use the scheduled `series-tracking` job instead |

## Keep, never and backfill

A subject policy records `never`/`owned`/`future`/`all`, favourite and
priority without replacing a placement. Policies can exist before a file and are
never flipped by a metadata refresh. Discovery and auto-add consult the policy:
`never` and `owned` reject automatic promotion, `future` and `all` pass, and
priority/favourite break equal-score ties without lifting a candidate over the
score floor.

The `series-tracking` job refreshes tracked TV series and turns their policies
into wanted items. `future` (labelled **Forward** in the catalog) pursues aired
seasons after the latest season already owned or covered by a wanted item as
season packs; when no season is covered it starts at the latest aired season,
and it never fills gaps inside owned seasons. `all` also adds every aired season
with no placed file as a season pack and diffs owned seasons against the
provider's aired episode list to add each missing episode individually; a whole
missing season is never split into episodes. Existing wanted seasons and
episodes are not added again, and wanted caps are reported as refusals.

`POST /api/library/backfill` (and `library backfill`) turns `tracking = all`
policies into missing wanted items in bounded, paged pages, previewed by
default and recorded per applied run. Movie and music release policies backfill
now; a TV series policy still reports `episode-inventory-required` on this
route — tracked TV policies get missing seasons and episodes from the scheduled
`series-tracking` job instead. An owned title, an acquisition-disabled media
type and an item already wanted or ignored are reported as skipped rather than
duplicated.

For a movie or a music title the season language does not apply: `future`
(labelled **Forward**) is a TV-series value, and a policy update with it for a
movie or music title is refused with 400. The non-TV choices are `never`,
`owned` and `all` — labelled **Wanted** in the catalog — where `all` lets
`POST /api/library/backfill` create the missing wanted item (and lets music
discovery promote new releases). Discovery's Want action writes `all` for a
film. No scheduled job reads movie or music policies; only TV series get
automatic tracking runs.
