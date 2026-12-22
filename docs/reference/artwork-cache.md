# The artwork cache: local covers beside the database

A catalog shows a poster per title. The poster is a **reference**, never bytes in
the database: a sidecar file, an embedded image, a TMDb path, a Fanart.tv asset
URL or a Cover Art Archive release id. That kept the library read-only, but it also meant every
page load depended on a third party, and nothing worked offline.

The artwork cache adds the missing copy. It is never inside a media folder, and
it never changes a library file.

## Layout

```
$FREEBOOTARR_ARTWORK_DIR            (default: <state_dir>/artwork)
  meta/<source-key>.json            where the image came from, when, its hash
  blobs/<aa>/<sha256>.<ext>         the bytes, named by their own hash
```

- **Content addressing** is load-bearing. Two titles that share a poster share
  one blob; re-fetching the same image writes nothing; a copied directory is
  self-describing. A serving read checks the file's size and its first twelve
  bytes against the sidecar, so a truncated or replaced blob is a miss rather
  than a broken image.
- **The sidecar** records `source` (provider, path or release id, image size),
  `sha256`, `mime`, `bytes`, `width`, `height` and `fetchedAt`. `fetchedAt` is
  what the settings panel renders as "oldest image" and "newest image".
- **The source key** is a hash of `provider + path + id + size`. A TMDb poster
  at `w342` and the same poster at `w780` are two entries, because they are two
  files.

## Where it lives

`FREEBOOTARR_ARTWORK_DIR`, or `OVERTURE_ARTWORK_DIR`, or `<state_dir>/artwork`.
The image sets it to `/artwork` and declares a volume; `compose.yaml`
binds it to `${FREEBOOTARR_ARTWORK_DIR:-/srv/data/freebootarr-artwork}`.

A directory of its own, not the state directory and never a media root:

- the media roots stay mounted read-only, and posters still work;
- the cache can be backed up, pruned or moved independently of the database;
- when an operator later permits writes into the library, copying art is a
  local file move, not a second download.

## When it fills

Two doors, both bounded by the same numbers:

1. **On view.** The artwork route resolves a provider reference in this order:
   cache → fetch-and-store → provider redirect. A cache miss fetches once, keeps
   the bytes and serves them; a failed fetch is ordinary and leaves the redirect
   exactly as it was. At most `CONFIG.artwork.fetchConcurrency` downloads run at
   once process-wide, and two requests for the same image share one in-flight
   fetch.
2. **On request.** `POST /api/artwork/cache/fetch` walks catalog rows that name
   a provider image and have none cached, up to `artwork.max_per_run` per run.
   It is the **Fetch missing artwork** button in Library → Metadata & artwork
   and the `artwork fetch` command.

The backfill is synchronous and capped. Running it again continues, because
`missingOnly` skips what already exists. A very large library is several clicks,
which is the intended shape: a person's deliberate action, not a crawl.

## Bounds

| Bound | Setting | Notes |
| --- | --- | --- |
| one image | `artwork.max_image_mb` (10) | enforced on the response stream by the shared client's `maxBytes`; a larger body is refused, not truncated |
| the whole cache | `artwork.max_total_mb` (4096) | a soft ceiling; pruning removes the oldest unreferenced images above it |
| retention | `artwork.retention_days` (365) | `0` keeps everything until the ceiling forces a prune |
| one run | `artwork.max_per_run` (200) | the backfill's cap |
| one download | `artwork.fetch_timeout_ms` (30000) | |
| concurrency | `CONFIG.artwork.fetchConcurrency` (2, `key: null`) | structural, not operator-editable |
| the switch | `artwork.enabled` (on) | off keeps the pre-cache behaviour: a provider redirect |

The provider hosts are allowlisted in the shared client:
`image.tmdb.org`, `coverartarchive.org` and `assets.fanart.tv`, plus the
`.archive.org` suffix that Cover Art Archive redirects into. The suffix is a hostname rule, matched on the
label boundary, so `notarchive.org` and `archive.org.evil.test` are refused. No
image URL is built from user text.

## Pruning

`POST /api/artwork/cache/prune` previews by default; only `{"dryRun": false}`
deletes. A prune removes:

- sidecars older than `artwork.retention_days`, and
- the oldest sidecars until the cache fits `artwork.max_total_mb`.

A **referenced** source — one a `subject_metadata` row still names — is never
removed; the point of the cache is that the catalog keeps its art. A blob shared
by a kept source is kept as well. The report counts images removed and bytes
freed from the blobs that actually went away, not the sidecar sizes.

## The Library panel and settings

Library → **Metadata & artwork** renders the local artwork cache facts from
`GET /api/artwork/cache`: directory, image count, used bytes against the
ceiling, free space on the volume, and how old the oldest and newest images are.
When at least one image exists and the directory is writable it explains that
provider images are cached outside the media folders, so pages load posters from
here and a library write copies from the cache instead of downloading them
again. The same panel offers **Fetch missing artwork** and a **Preview prune →
Remove N images** apply.

The cache's enable switch and limits (`artwork.enabled`, `artwork.max_image_mb`,
`artwork.max_total_mb`, `artwork.retention_days`, `artwork.fetch_timeout_ms`
and `artwork.max_per_run`) live under **Settings → Media → Metadata & artwork** in the
**Artwork cache** section. There is no separate Artwork cache
category; old `?category=artwork` links open the Metadata & artwork section of Media.

## What this is not

- **Not a library write.** No media file, sidecar or NFO is created. Applying art
  inside the library stays a separate, opt-in operation with its own preview and
  backup, the same shape as tag repair.
- **Not a second metadata store.** The provider id, title and freshness still
  live in `subject_metadata`; the cache only holds the bytes and their origin.
- **Not encryption.** A cached image is public artwork; there is no secret here.
- **Not a licence change.** TMDb and Cover Art Archive images remain third-party
  content; the attribution the UI already shows travels with them.
