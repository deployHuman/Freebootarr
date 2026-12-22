# Online lookups: operator credentials and one precedence rule

Freebootarr identifies and organises a library locally. MusicBrainz, the Cover
Art Archive, TMDb, OMDb, Fanart.tv, Deezer and AcoustID add online metadata, artwork, ratings and
fingerprint matching. None is required for setup to be ready; each one switches
on when its credential exists (Deezer needs none).

## The settings

| Key | Shape | What it enables |
| --- | --- | --- |
| *(no leaf)* | — | MusicBrainz needs a contact, but it identifies the program rather than the operator: the resolver supplies `https://github.com/deployHuman/Freebootarr` and `FREEBOOTARR_CONTACT_URL` is the one override a fork may set |
| `lookups.tmdb_api_key` | text, write-only | TMDb movie/series search, details, and online posters. Either the **v3 API Key** or the **v4 Read Access Token**: the value's shape decides whether it travels as `?api_key=` or as an `Authorization: Bearer` header |
| `lookups.omdb_api_key` | text, write-only | Additional title ratings from OMDb, only on opening a movie/show detail with an IMDb ID; no direct Rotten Tomatoes lookup |
| `lookups.fanarttv_api_key` | text, write-only | Optional Fanart.tv artwork for film and TV metadata writes: banners, clearart, disc art, landscapes and extra logos. Without it TMDB poster, fanart and clearlogo are still written. Run Library → Metadata & artwork to refresh and preview-write; the Fanart.tv row is on Settings → Connections → Metadata. Free key from https://fanart.tv/get-an-api-key/ |
| `lookups.acoustid_api_key` | text, write-only | The fingerprint rung through AcoustID. Free, and needs a MusicBrainz account |
| `lookups.musicbrainz_base_url` | text, readable, optional | A MusicBrainz-compatible web service base URL (a mirror or local proxy). Blank keeps `https://musicbrainz.org/ws/2`; `FREEBOOTARR_MUSICBRAINZ_BASE_URL` is the fallback when the setting is blank. Only an absolute http(s) URL or blank is accepted, and changing it rebuilds the provider |
| `library.fingerprint` | boolean, default on | Whether a scan may use the fingerprint rung at all; it still needs `fpcalc` and the key above |

Cover Art Archive has no credential to add. It answers a MusicBrainz release id
with a front-cover redirect.

Deezer has no credential either. The Taste page asks its public artist search
for portraits after an artist-name search; the answer is decoration only, kept
to an exact folded-name match, and restricted to https URLs on Deezer's image
CDN. An outage answers an empty list, and the lookup never delays MusicBrainz.

The subtitle provider credentials — `lookups.opensubtitles_api_key`,
`lookups.opensubtitles_username` and `lookups.opensubtitles_password` — are the
same pattern and are used by the provider-agnostic subtitle lookup described in
[subtitles.md](subtitles.md). They are edited on Settings → Connections →
Subtitles.

The API keys are declared `writeOnly`. `GET /api/settings` returns `""` for a
blank value and `null` for a stored one, a `settings.changed` event masks before
and after, and an export omits the leaf entirely. The stored text is sealed with
AES-256-GCM under the installation's own key before it reaches SQLite, so a
database copied without that key reveals nothing; [encryption](encryption.md)
names the key, the fingerprint and the rotation rule. There is no third-party
key in this repository: an operator's key is the operator's.

## Why direct, and what it does not claim

The full inventory of external calls — including discovery sources and
configured peers — is in [direct-providers.md](direct-providers.md).

Radarr and Sonarr route metadata through project-owned proxies
(`api.radarr.video`, `skyhook.sonarr.tv`) so their users never need a key. A
proxy necessarily sees every request it forwards — every title looked up, every
refresh — and what it records is the operator's choice, not something an
installer can verify.

Freebootarr calls the configured service itself. There is no project-run
metadata service in the path, so the parties that see a query are exactly the
ones being asked:

| | Proxy model | Direct |
| --- | --- | --- |
| Parties that see the query | you → proxy → service | you → service |
| Who can build a profile of the library | the service **and** the proxy operator | the service alone |
| Whose credential is used | the project's shared key | yours, or your instance owner's |
| Effect of the project's service being down | metadata stops | none |

The middleman is not a lesser copy of the service's view. It receives the same
query stream, plus a stable install identity, and it can correlate that stream
across every installation pointed at it. So the proxy model does not trade
"some metadata company knows" for "nobody knows"; it adds a second party — one
the installer did not choose, whose records cannot be audited, and whose
interests are not the same as the service's.

This is a claim about **one hop to the party you chose**, not about anonymity:
TMDb still sees the requests it answers, and AcoustID still sees the
fingerprints it is asked to match. Anyone who does not want to make that call
should leave the credential absent — music works without any account, and local
artwork and NFOs cover film and TV offline.

## Precedence

For every credential, the first non-blank value wins:

1. the stored setting;
2. the environment variable (`FREEBOOTARR_CONTACT_URL`,
   `FREEBOOTARR_TMDB_API_KEY`, `FREEBOOTARR_OMDB_API_KEY`, `FREEBOOTARR_FANARTTV_API_KEY`, `FREEBOOTARR_ACOUSTID_API_KEY`);
3. the derived default — the repository contact for MusicBrainz; nothing for the
   API keys.

A stored row is an explicit operator choice and outranks the container's
environment. The environment remains the bootstrap fallback, so an existing
deployment that only sets variables keeps working. Removing a stored key with
**Remove** therefore exposes a non-empty environment variable again; the wizard
warns about that before it writes.

`general.base_url` is never used as the MusicBrainz contact. A private LAN
address is not a contact MusicBrainz can act on.

## The payload cache in the database

Every entity answer MusicBrainz gives is kept twice: in memory for the process
and in the `metadata_payload_cache` table for the next one. The cache stores the
provider's verbatim JSON, keyed by provider and the adapter's own cache key
(entity path plus sorted includes, or the search query and limit), so a restart,
a retried job or a rebuilt provider reuses an answer that was already paid for.
It is a cache, not a source of truth: rows are dropped by TTL, evicted
oldest-fetched when the count (500) or byte (32 MiB) budget is reached, and a
store error is ignored rather than failing a lookup.

- **Freshness.** Entities use `CONFIG.provider.cacheTtlMs` (24 h). Search
  rankings reuse their answer for 15 minutes
  (`DEFAULT_MUSICBRAINZ_SEARCH_CACHE_TTL_MS`), which stops a backfill whose
  release lookup was refused from repeating the search on the retry.
- **Stale-if-error.** For 30 days past expiry a cached answer stands in when
  the provider answers a transport refusal (503 or unreachable), keeping its
  original `fetchedAt`; a malformed answer, a wrong credential or a 404 is
  never hidden behind stale data.
- **One request per key.** Concurrent lookups of the same entity share the
  in-flight request instead of each asking the provider.
- **Forget on a bad parse.** A payload that fails to parse is removed from both
  levels so it cannot poison later calls.

`GET /api/diagnostics` reports rows, bytes, expired rows and the oldest/newest
fetch time per provider; Diagnostics shows them as **Metadata cache**.

## Live, not start-time

The metadata provider map is resolved at use, not once at process start. The
resolver reads the lookup settings, signs the tuple, and rebuilds the providers only
when the signature changes. The same signature returns the same provider
instance, so the serial throttle and payload cache that exist to pace
MusicBrainz and TMDb survive across requests. A key saved in Setup → External
lookups is used by the next lookup without a restart, and clearing it removes
the provider the same way.

A credential that is absent does not remove the provider from the API silently:
`GET /api/metadata` lists the providers that exist and names each unavailable one
with a reason that points at the setting first and the environment fallback
second. No reason ever echoes a value.

OMDb is a ratings lookup, not an identity provider, so it is not listed in
the identity provider map. A missing OMDb key leaves optional ratings off.

## Read-only on the media, by construction

A lookup identifies; it does not write. `fpcalc` reads bytes, MusicBrainz/TMDb/
AcoustID answer over HTTP, and the result lands in Freebootarr's own store: the
scan preview, the library entry (path, size, quality, the decision that placed
it), the subject-metadata cache with provider ids and artwork references, and the
fingerprint cache keyed by the file's own identity. None of those is a media-file
write.

A file is only touched by a separate, explicit operation:

- importing is `import.mode = dry-run` until the operator switches it to
  `apply`; an upgrade is another opt-in (`import.allow_upgrades`) and holds the
  old copy;
- tag repair is refused while `music.write_tags` is off, and when it is on it
  still needs a preview, an explicit confirm and a byte-for-byte backup under
  `.held/tag-repair`;
- a scan never writes, moves or deletes a file, and the deploy compose mounts
  the media roots read-only by default.

So the information a lookup gathers is durable and reusable: it is there for the
moment the operator says "yes, change my files", and it is already useful
before then for browsing, search, deduplication and the review queue. Losing the
fear is the point — a fresh install can look at 100,000 files without changing
one of them.

## The fingerprint rung

`library.fingerprint` defaults on and is edited on Settings → Connections → Metadata,
not duplicated as a Music → Library row. A scan records
`fingerprint-unavailable: <reason>` when `fpcalc` is missing or the AcoustID key
is blank; it never skips the rung silently. The per-scan request flag and
`library.fingerprint_max_per_group` remain the cost controls, and the image
ships `fpcalc` from Alpine's `chromaprint` package. `library.fingerprint_command`
and the fingerprint tuning bounds are hidden from the generic Settings page and
stay API/CLI overrides. `GET /api/diagnostics` reports the switch, the
configured command, whether it resolved, its path and its version, or the reason
it is absent; the Online lookups row shows the resolved tool or the unavailable
reason beside the toggle and links to the Diagnostics page, which renders the
same report.

## Where the wizard asks

Setup → External lookups is the credential step, and it never blocks `ready`.
MusicBrainz has no credential field: its contact is the program's own address.
The optional **MusicBrainz API address** is on Settings → Connections → Metadata
only; it validates as an absolute http(s) URL (client and server), and its
**Save address** action writes it alone while **Use official host** sends the
blank that removes the override. A stored key
reads **Configured** and never shows its text. Every credential row has its own
**Save** and **Test** actions: **Save** writes only that key, while **Save
lookups** writes every changed value at once. A blank draft is untouched;
**Remove** sends the blank that clears a stored key. The TMDb row folds behind
"Also configure films and TV" when both media switches are off, rather than
disappearing.

Every credential row has a **Test** action, backed by
`POST /api/metadata/providers/:provider/probe` for `tmdb`, `omdb`, `fanarttv`
and `acoustid`. An optional `{"key":"..."}` body tests a typed key without
saving it; an empty body tests the configured key. The route answers
`{ provider, ok, status, reason }`, keeps the provider's status, and never
includes the key in its response or logs. TMDb makes one `/configuration` call;
OMDb checks one fixed public title; Fanart.tv checks `/movies/550` and counts a
404 as proof of the credential (Fanart authenticates before the resource
lookup); AcoustID uses one fixed public track lookup with the
`Acoustid-App-Key` header because it has no key-only endpoint. A probe bypasses
the payload cache so it reports the key being tested now.

MusicBrainz needs no button: the default contact is visible and the provider's
own 503 reason is enough. The same editor is on Settings → Connections → Metadata,
including every probe and the fingerprint switch, and the CLI reaches the
leaves through the settings commands. No dashboard action needs a second route.
The old `/lookup` page was removed with no redirect; Settings → Connections →
Metadata is its only home.
