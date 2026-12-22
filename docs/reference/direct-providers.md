# Direct providers: who sees what, and who does not

Freebootarr talks to the metadata services **you** configure, from **your**
instance. There is no project-run service between this app and MusicBrainz,
TMDb, AcoustID or anyone else. The one party that learns what you asked for is
the party that has to answer.

That is a deliberate difference from the \*arr stack, and this page is the
precise version of it — including what it does **not** claim.

## The one-sentence version

> Your instance calls the service you chose. That service sees the request, as
> it must; nobody else does.

## What leaves the instance

| Service | Used for | Needs | What it receives |
| --- | --- | --- | --- |
| MusicBrainz | music identity: artists, releases, recordings, works | a contact in the User-Agent (the project's own URL; `FREEBOOTARR_CONTACT_URL` overrides) | the search terms, the entity ids, and the contact URL in the User-Agent |
| Cover Art Archive | music artwork | a MusicBrainz release id | the release id in the image path |
| ListenBrainz | fresh-release discovery | nothing | the artist/release queries a discovery run makes |
| Deezer | genre charts and album images | nothing | chart requests; image requests for `cdn-images.dzcdn.net` |
| Apple Music RSS | per-artist chart position | nothing | one request per artist/country pair on a discovery run |
| Sveriges Radio | airplay evidence and the station picker | nothing | playlist and station-list lookups against its public API |
| Radio Browser | global station directory for the radio picker (no play history) | nothing; descriptive User-Agent requested | station and country/language search requests against a public mirror |
| TMDb | film and TV metadata and posters | a free key or v4 read token | the search terms, ids, and every metadata request a refresh or CLI lookup makes |
| OMDb | additional ratings in Discover details | the operator's own optional key | the IMDb title ID of the movie or series being opened |
| Fanart.tv | optional banners, clearart, disc art, landscapes and extra logos for film/TV metadata writes | the operator's own optional API key | the TMDb movie id or TVDB series id being refreshed |
| AcoustID | fingerprint matching | a free application key | the Chromaprint fingerprint of tracks being identified |
| OpenSubtitles.com | subtitle lookup and sidecar download | an operator API key and optional account credentials | IMDb/TMDb title ids, season/episode, filename and the OpenSubtitles movie hash of the imported media file; a download fetches the provider's temporary file URL without forwarding the credential |

Nothing else is called on a schedule. There is no telemetry, no analytics, no
crash reporting, no update check and no phone-home: the only URLs this code
knows how to reach are listed above, plus what **you** configure below.

## Called only because you configured it

- **Sites and indexers** — a search goes to the rows you added.
- **Download clients** — qBittorrent, Transmission, Deluge, rTorrent, aria2,
  SABnzbd, at the address you gave.
- **Media servers** — Plex, Jellyfin, Emby, Navidrome, Audiobookshelf, only
  when a connection exists.
- **Lidarr** — only the optional import source, only when its URL and API key
  are set on Scan & import. It is read-only over HTTP, never opens Lidarr's
  database, and exists to migrate *away* from Lidarr.
- **Webhook** — only when `notifications.webhook_url` is set.

A default install contacts **none** of these until you add one. Lidarr, Sonarr,
Radarr and Prowlarr are migration sources, never runtime dependencies.

## The \*arr comparison

Radarr and Sonarr do not call TMDb/TVDB directly; they call project-owned
proxies (`api.radarr.video`, `skyhook.sonarr.tv`). That design exists so their
users need no key. It also means **two** parties see every metadata request:

| | Proxy model (Radarr/Sonarr) | Direct (Freebootarr) |
| --- | --- | --- |
| Parties that see the query | you → project proxy → service | you → service |
| Stable per-install identity at the middleman | yes | does not exist |
| Cross-install aggregation possible | by the proxy operator | not by the project |
| Whose credential is used | the project's shared key | yours, or your instance owner's |
| If the project's service is down | metadata stops | nothing changes |
| Can you audit what the middleman records | no | no middleman to audit |

The middleman is not a lesser copy of the service's view: it receives the same
query stream, plus a stable install identity, and it can correlate that stream
across every installation pointed at it. The proxy model therefore does not
trade "a metadata company knows" for "nobody knows" — it adds a second party,
one the installer did not choose, with its own interests and unverifiable
records.

## What this does not claim

- **TMDb still knows what your instance asks for.** It has to; it is answering.
  A direct call removes a middleman, not the service.
- **IP addresses are visible** to every service called. If the instance fetches
  public data on its own schedule, that is the instance's address, not each
  viewer's.
- **AcoustID receives fingerprints** derived from your audio files during a
  scan, not filenames. That is what fingerprint matching is. Leave the AcoustID
  key absent to keep the fingerprint rung off.
- **A service can change its own terms.** MusicBrainz is open data under its
  licence; TMDb is free for non-commercial use with attribution and requires a
  licence for commercial use. That is between you and TMDb.
- **Artwork** with the cache on (the default) is fetched by the instance once
  and served locally afterwards, so a browser does not contact the image host
  for cached posters. With the cache off, the browser is redirected to
  `image.tmdb.org` / `coverartarchive.org` / `assets.fanart.tv` and that
  provider sees the browser's address instead.

## Credentials

- **Nothing ships in the app.** No TMDb, OMDb or AcoustID key is compiled in, stored
  in a fixture, or baked into an image. A key belongs to the person who applied
  for it.
- **Two ways to supply one:** the instance owner sets
  `FREEBOOTARR_TMDB_API_KEY`, `FREEBOOTARR_OMDB_API_KEY`, `FREEBOOTARR_FANARTTV_API_KEY` or `FREEBOOTARR_ACOUSTID_API_KEY` in the
  deployment environment, or an operator pastes a key in
  Setup → External lookups or Settings → Connections → Metadata. The stored form is encrypted at rest with the rest
  of the secrets, is write-only over the API, and is masked in events and
  exports.
- **Music needs no account at all.** MusicBrainz, Cover Art Archive,
  ListenBrainz and the chart feeds are keyless. Only the optional fingerprint
  rung needs an AcoustID application key.
- **Film and TV without a key** keep local NFOs and sidecar artwork; online
  metadata is simply reported unavailable, with the setting named, and nothing
  else in the app changes.

## Why not a proxy

A proxy is the right answer to a different problem: hiding a shared credential
so end users need no account. Freebootarr treats that convenience as a
trade — one more party in the path, one more service that can go down, and a
credential that is revoked for everyone at once if it leaks. The direct model
instead makes the credential optional and the failure local: music works with
no account, film and TV work when you bring a key, and the app reports which
half is which.

If you need "no signup for every user" on an instance you operate, set the
deployment key. If you self-host and do not want to ask TMDb, leave it unset —
that is a supported configuration, not a broken one.

## Attribution

TMDb's API terms describe attribution requirements and MusicBrainz data is
used under its own licence. The dashboard sidebar no longer shows those notices
as of 2026-12-14, and `ui/tests/nav.test.tsx` keeps the menu footer free of
them.

TMDb also requires that applications not redistribute their key. This project
ships none: an instance supplies its own through Setup or the deployment
environment (see above).
