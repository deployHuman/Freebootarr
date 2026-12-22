# Artwork: local first, provider as fallback

The catalog stores an artwork *reference*, never image bytes in the database.
The browser asks `/api/artwork/<catalog-key>/<kind>[/<index>]` with kinds
`poster`, `backdrop`, `logo`, `banner`, `landscape`, `clearart` and `discart`;
the route resolves the stored primary poster/backdrop for index 0, or the
indexed cached metadata reference for that kind, then streams a cached blob or
local file, extracts a cover from the media file, or falls back to the provider
redirect.

## Order

| Source | Example | How it is found |
| --- | --- | --- |
| Sidecar, local | `poster.jpg`, `folder.jpg`, `fanart.jpg`, `cover.jpg` | `local-metadata.ts` reads the first file's directory (and the series directories for TV) |
| Embedded, local | ID3v2 `APIC`, FLAC `PICTURE` | `readEmbeddedArtwork()` reads the container metadata; the artwork route extracts it on request |
| TMDB, online | `poster_path`, `backdrop_path` | Only when a movie/series has a TMDB key and no local poster; the image is cached on first view (see [artwork-cache.md](artwork-cache.md)) |
| Cover Art Archive, online | `release/<mbid>/front-500` (or `front-1200`/`front` when configured) | Only when a music release has a MusicBrainz release id and no local poster |

A local or embedded image always wins. An online answer fills a gap; a failed
or ambiguous online lookup never erases a cached image.

Artist portraits on the Taste page are not catalog artwork. They decorate a
*search* hit, are never stored in the database or the catalog projection, and
are looked up per query from Deezer's public search (see
[online-lookups.md](./online-lookups.md)). The picker asks for them only after
the text hits arrive, and an ambiguous or failed answer shows initials instead.

## Why embedded covers matter

A library copied without sidecars — the common Lidarr/beets shape — still has
covers inside most MP3/FLAC files. The scan's tag reader already opens the
container, but it deliberately does not retain image bytes in a scan row. The
metadata refresh asks for the cover of the first file in the album and records
only the file path and MIME type. The artwork route passes the file through the
same `realpath`/configured-root check as a sidecar before extracting anything.

A music import, a finished `music-enrich` run (job or album route) and a
successful music enrichment revert each refresh that title's catalog metadata
immediately, so the album tile shows its sidecar or embedded cover instead of
initials until the next scheduled sweep. Music enrichment writing `cover.jpg`
does not update the catalog by itself; the refresh that follows it reads the
sidecar just like any other album art.

## Provider references

A TMDB poster is stored as `{ kind: "provider", provider: "tmdb", path }` and a
Cover Art Archive poster as `{ kind: "provider", provider: "cover-art-archive", id }`.
With `artwork.enabled` on (the default), the route checks the local cache,
fetches the image once into it on a miss, and serves the cached blob — so a
cached catalog page does not contact the image host and works offline. When the
cache is off or the fetch fails, the route falls back to a 302 to
`image.tmdb.org/t/p/…` or `coverartarchive.org/release/<id>/front-500`; the byte
budget then belongs to the browser and the provider.

## Configuration

- Sidecar and embedded art need no key.
- TMDB needs `lookups.tmdb_api_key` in Settings → Connections → Metadata, or the
  `FREEBOOTARR_TMDB_API_KEY` bootstrap fallback; without it
  `/api/library/metadata` reports the provider as unavailable and movies/TV
  without local art keep the generated placeholder. A stored key takes effect
  without a restart.
- Cover Art Archive needs a MusicBrainz release id; a folder-derived music
  subject has no id and no online lookup, and the service itself takes no
  credential. The `music-enrich` job fetches the front cover for the resolved
  release and writes a sidecar according to `media.music.artwork.write`,
  `format` (`jpeg`/`png`/`original`), `size` (`500`/`1200`/`original`) and
  `filename` (`cover`/`folder`) when `library.write_metadata` is on; JPEG
  conversion uses the image encoder so `cover.jpg` is always JPEG when
  requested.
- A provider image is copied into the artwork cache on first view and served
  from disk after that, so a page works offline and a later copy into the
  library is a local move. `artwork.enabled` is the switch;
  [artwork-cache.md](artwork-cache.md) has the layout, bounds and pruning.
- A screen metadata write fetches missing TMDB/Fanart.tv artwork into the cache
  and writes names for the selected `media.<type>.metadata.layout`. The default
  `kodi-jellyfin` layout writes Jellyfin/TMM names beside the media: movies get
  `<stem>-poster`, `<stem>-fanart`/`-fanart1`/`-fanart2`, `<stem>-clearlogo`
  and, when Fanart.tv supplies them, `-banner`/`-landscape`/`-clearart`/
  `-discart`; series get `poster`, `fanart`, `clearlogo`, `banner`, `landscape`,
  `clearart` and `seasonNN-poster` in the series folder. The `plex` layout
  writes Plex Local Media Assets names: folder-level `poster`, `fanart`,
  `clearlogo`, `banner` (and `square` for landscape art) for movies and series,
  plus season posters inside each season folder as `SeasonNN` or
  `season-specials-poster`; Plex TV writes also get per-episode NFOs. Local
  sidecar art of the same kind is kept rather than overwritten.
  `media.movie.artwork.write` and `media.tv.artwork.write` control the screen
  kinds, behind `library.write_metadata`. Fanart.tv needs
  `lookups.fanarttv_api_key`; without it TMDB supplies poster, fanart and
  clearlogo. Actor headshots have their own switch,
  `media.<type>.metadata.cast_images` (default `local`): the main cast's `h632`
  portraits are fetched into the artwork cache and written to a shared `.actors`
  folder at the library root, and the NFO's actor `<thumb>` carries the local path
  (mapped through `media.<type>.metadata.cast_images_path` when the media
  server mounts the library elsewhere). `remote` keeps TMDb URLs; `off` writes
  no headshot tag. Run the refresh and preview/apply writer from **Library →
  Metadata & artwork**, reachable from that button in the Library header or
  from the link on **Settings → Media → Metadata & artwork**.
