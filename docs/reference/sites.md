# Sites — the rows behind search

A **site** is one place Freebootarr searches. It is a row in the provider
registry (`kind: "site"`) with a name, an address or a definition id, and the
credentials that site wants. The adapter built from that row is an **indexer**;
the indexer contract owns that half and keeps its name.

## Four shapes a site can take

| Shape | What a person supplies | Example |
| --- | --- | --- |
| **A site this build knows** (shipped definition) | Its login: username/password, or an API key — the fields the definition declares | TorrentLeech, Blutopia, Anthelion |
| **A catalogue site with a standard API** | The site's Torznab/Newznab address and key | a tracker that publishes its own endpoint |
| **A built-in named adapter** | Nothing; the service is fixed and public | Knaben |
| **Any endpoint** | Any Torznab or Newznab address and key, including the feed a Prowlarr or Jackett instance gives per indexer | a bridge |

The picker lists the definitions, then the catalogue, then the generic
adapters (`listImplementations` orders them; the form is generated from each
implementation's descriptor, so a new site needs no UI change).

Knaben is a named adapter rather than a definition because its API is a JSON
`POST /v1`, not Torznab. It takes no settings and no credential. A hit with a
magnet is grabbed directly; a hit without one is resolved through Knaben's own
download link, and a redirect that leaves Knaben's hosts is refused like any
other foreign origin.

A catalogued site with no definition cannot be added by name. It is listed as
`definition-required`; add it through the generic Torznab/Newznab shape instead.

## The service behind the rows

The rows are the input, not the engine. Every enabled row becomes its adapter,
the fan-out searches them together, merge and dedupe keep one candidate per
release, and one in-process service answers search, capabilities and payload
resolution. `GET /api/search` (the dashboard and the CLI), `GET /api/v3/release`
(the Sonarr-compatible route), `GET /api/sites?capabilities=true` and the
acquisition grab path all read that one composition. There is no second
adapter-building path, and no Prowlarr or Jackett is required to use it.

The setup card and the review step count the rows like this:

- **direct** — an enabled row this build searches itself. A shipped definition
  carries its own site id as the implementation, so it is a direct row.
- **generic** — an enabled row whose implementation is the generic Torznab or
  Newznab adapter, or the stored-definition adapter (`definition`). A feed from
  Prowlarr or Jackett is this shape: stopping that app stops the row.
- **unavailable** — a row this build cannot build, whether it is enabled or not.

`GET /api/setup` reports those counts as `search`; it never probes an endpoint.
No external Torznab endpoint is exposed yet — a later binding of the same
service will serve Sonarr- and Radarr-style clients.

A typed search walks the ordered site tiers configured in
`media.<type>.indexers.tiers` (the media-scope settings). Each tier is
a group of site provider row ids queried together; an empty tier list means
every enabled site in one implicit tier, and otherwise the tiers are also the
allow-list, so sites in no tier are not asked for that type. The top tier is
tried first: a tier that returns no candidates falls through to the next, and
the first tier with a candidate wins without asking lower tiers. All tiers share
one overall search deadline. `GET /api/search?mode=movie|tv|music` and
`GET /api/v3/release` execute the tiers. A text search has no media type and
keeps every enabled site in one implicit tier.

The decision is reported beside the outcomes in `GET /api/search` as `routing`:
per-tier `status` (`answered`, `empty`, `not-reached`, `deadline`), configured
ids that matched no enabled site, and `skipped` sites with the reason
(`not-in-tiers`, `later-tier-not-reached`, `deadline-exceeded`). Each outcome
carries its tier number. Single-site paths such as the acquisition resolve and
`POST /api/providers/:id/test` address the row the caller named and are not
tiered.

The **Search your sites** card asks which type to run (Any, Movie, TV, Music),
so the dashboard test exercises the same categories and tiers as a typed
search. Its response table shows tier numbers, per-tier status badges and
skipped rows. A candidate's **Grab** confirmation posts `approve: true` with the
candidate reference: the server records an approved manual decision for the
release (deriving its media type from the chosen search type or the release's
category family) and links that decision to the grab, so a finished download
imports automatically. The operator is no longer asked for a decision id.

For a wanted title, the same override flow lives on its card: **Find release**
runs `POST /api/wanted/:id/acquire` as a dry run (the same media mode, tiers and
evaluation as the automatic pass), shows matching candidates first and folds
rejected ones behind a review disclosure with a short human verdict (the full
reason stays in the tooltip), and **Grab** posts `POST /api/wanted/:id/grab`. A
candidate the gates rejected needs the explicit **Grab anyway** override; the
server records the wanted item's own subject on the approved decision, so no
manual decision id or retyped query is needed. Candidate rows name the site by
its display name (not its provider id). A release that was already grabbed —
including a manual grab recorded before the approval flow existed, which has a
grab row but no decision — or that is already present in a configured download
client (matched by info hash) is listed as Already downloaded / Already
downloading / Already imported / Already in download client with a Downloads
link instead of a Grab button; `POST /api/wanted/:id/grab` refuses it with 409
`already-grabbed`. The ledger counts a live grab row for the candidate's opaque
release reference as evidence, so the automatic pass will not re-grab it either.
The CLI exposes the same route as `wanted grab`. The candidate table shows the first ten rows and offers **Show
all N candidates** — the merged order is sorted by origin site id, so a second
site's results sit below the first site's rather than being absent.

The media settings editor arranges tiers as numbered cards: sites are dragged
between tiers (or moved with an accessible tier select), tiers are dragged or
moved with up/down buttons, and sites not in any tier appear in a
**Not searched for this media type** pool. Switching from **All enabled sites**
to **Ordered tiers** seeds one tier containing every enabled site so the result
stays the same until the operator splits or reorders them.

## What the page and the wizard ask for

- **Connections → Indexers** (Settings → Shared → Connections): the full generated
  form — address, credential, protocol, privacy and the optional knobs under
  **More options**; the Search your sites card under the same tab runs one real
  query and sends a chosen candidate.
- **Setup, Sites step**: a **Built-in search service** card with the counts above
  comes first, then the type, name, address and credential. Protocol
  and privacy come from the chosen type or its catalogue entry (`public` for a
  generic endpoint); the rest keeps its default until edited in
  Settings → Connections → Indexers.
- The configured table appears only once a row exists, and the add form folds
  away behind **Add site**, so a configured step is not read as a list still
  needing a first entry. Importing from an app someone already runs lives on the
  Discovery step.

## What the route answers

`GET /api/sites` joins each row to its descriptor. The same answer carries
`categories`: the canonical category catalogue derived from core's
`CATEGORY_TREE`, with each row's `id`, `name`, human `label`, `parent` and
`mediaType` (`music`, `movie`, `tv`, or `null` for books, games, software and
other). The Settings category picker and `sites list --json` read that one
catalogue; no client keeps its own copy of the ids or labels. The route never
probes: a live
probe is `POST /api/providers/:id/test`. `?capabilities=true` adds each row's
capability report: for a Torznab/Newznab row the last-known-good snapshot
(`fresh` or `stale`, with its fetch time and last error); for a row whose
adapter declares its capabilities in code or in a definition — Knaben and every
definition-backed site — the declaration itself (`declared`, no fetch and no
fetch time). Only the Torznab path can fetch a caps document, on a cold miss. A
tracker that does not answer becomes `status: "none"` on its own row, never a
failed page.

The probe is live and not stored. `POST /api/providers/:id/test` proves the
endpoint answers now (for a definition, by logging in and parsing one minimal
search), returns the capabilities the adapter declares plus the elapsed time,
and writes nothing to the site row; only a Torznab probe refreshes and keeps the
caps cache in `indexer_caps`.

CLI: `freebootarr sites list [--capabilities]` reads the same route. Writing is
`providers add --kind site`, the same route the page uses.
