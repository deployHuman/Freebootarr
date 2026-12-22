/**
 * What the system can actually do, declared once.
 *
 * The UI renders every unfinished area from this list rather than from
 * hardcoded copy, so a placeholder cannot claim a feature that does not exist
 * and cannot keep saying "planned" after it ships. `blockedBy` names the
 * dependency, which is what makes a placeholder useful instead of decorative.
 */

export type FeatureStatus = "ready" | "partial" | "planned";

export interface Feature {
  id: string;
  area: "monitor" | "acquire" | "configure" | "system";
  label: string;
  status: FeatureStatus;
  summary: string;
  /** The thing that must exist before this can be built. */
  blockedBy?: string;
  /** Route in the UI that surfaces this. */
  route?: string;
  /** Tracked document, relative to the repo root. */
  doc?: string;
}

export const FEATURES: readonly Feature[] = [
  {
    id: "overview",
    area: "monitor",
    label: "Overview",
    status: "ready",
    summary:
      "Read-only activity and health for the chosen window: grabs, imports, releases, wanted discoveries, log issues and mapped folders, with a 30-day series.",
    route: "/dashboard",
  },
  {
    id: "decisions.list",
    area: "monitor",
    label: "Decision record",
    status: "ready",
    summary:
      "Every candidate, including rejections, appears on Events in the Decisions class, filterable by media type, outcome, gate, reason and release key.",
    route: "/events",
  },
  {
    id: "decisions.quality",
    area: "monitor",
    label: "Quality provenance",
    status: "ready",
    summary: "Each decision stores the rater id, version, ordinal rank and label that placed it; the Events card shows it.",
    route: "/events",
  },
  {
    id: "decisions.reasons",
    area: "monitor",
    label: "Multiple reasons",
    status: "ready",
    summary: "All reasons from the failing tier are kept with the rule that produced each one, shown in the Events decision card.",
    route: "/events",
  },
  {
    id: "events.feed",
    area: "monitor",
    label: "Event feed",
    status: "ready",
    summary:
      "Append-only stream shared by the record, settings changes and future plugins; ordinary writes cannot update or delete rows. Retention keeps 120 days by default while decisions are never pruned.",
    route: "/events",
  },
  {
    id: "events.retention",
    area: "configure",
    label: "Event log retention",
    status: "ready",
    summary:
      "Settings → Event log edits events.retention_days (default 120, 0 keeps forever), previews and applies a prune by retention window, explicit cut-off, class or the whole log (typed confirmation), and shows per-class counts. The weekly events-retention job also clears eligible operational history older than 120 days, independently of the event window. Decisions are permanent.",
    route: "/settings",
  },
  {
    id: "events.stream",
    area: "monitor",
    label: "Live event stream",
    status: "ready",
    summary:
      "Server-sent events with resumable cursors, gap and drop frames, a bounded per-client buffer, an idle heartbeat and no-buffering headers, streamed by GET /api/events/stream and shown live on /events. The reverse proxy must forward streaming responses without buffering.",
    route: "/events",
  },
  {
    id: "discover",
    area: "monitor",
    label: "Discover",
    status: "ready",
    summary:
      "One Discover workspace with Browse and Wanted views, artwork, Grid/List and contextual selection. Open a movie or show for a full-size title page with hero backdrop and logo, large poster, synopsis, tagline, genres, typed metadata facts, cast photo cards, TV seasons, an artwork gallery and recommendations; ratings include an IMDb link, and OMDb needs the operator's own optional key. Music recommendations open a full-size title page showing recorded scoring evidence. Details, Want and Dismiss use the same routes as the CLI. A wanted Browse card and item drawer show the latest acquisition status behind the badge (not searched, no results, no qualifying release, downloading, stalled, import blocked). A TV card's Want button requests the latest aired season and future tracking by default; its action menu adds Want everything (all aired seasons), Want — best quality and Want everything — best quality, and the title page exposes the season mode and best-quality checkbox. Browse shelves page through TMDB: GET /api/discover/shelf returns one shelf page with page/totalPages/hasMore for the infinite scroll (auto-load observed on the Load more control, which stays a keyboard button; cards deduplicated across pages), trending is described as most viewed and searched on TMDB worldwide this week, and a selected genre switches browsing to TMDB's discover filter (popularity order, full pages) shown as a removable genre chip that search also honours. Search is paged too (GET /api/discover/search?page=). A title page offers a manual Check availability button (POST /api/discover/availability): it runs the same indexer search and evaluation as Wanted against a transient wanted item without writing a decision, attempt or wanted item, names which sites answered, reports not-released (with the provider release date and a secondary Search sites anyway), available, below-quality with grouped rejection reasons, or none, and POST /api/discover/fetch adds the title to Wanted (the same metadata, alias, policy and wanted writes as Want) and grabs the chosen candidate with an override decision when it was rejected; nothing on Discover searches indexers until a person presses check or fetch. The Language on media titles setting defaults to English (en-US), controls only the language TMDB returns titles, overviews and genres in (not the dashboard interface, and never the indexer query, which always uses the title's original name), and a Display original titles toggle shows the original title in Discover while keeping overviews in the selected language. TV availability follows the title page's latest/all season selector. Discover settings are grouped by consumer — Settings → Connections → Metadata for TMDB (language and request spacing), Settings → Media for Discover shelves (region, shelf size, cache and new-series window) and TV → Wanted limits for TV Want — and the region and language fields are validated pickers fed by GET /api/discover/options (TMDB configuration cached with a built-in vocabulary fallback; the browser's own locale is pinned as a suggestion).",
    route: "/discover",
  },
  {
    id: "wanted",
    area: "monitor",
    label: "Wanted list",
    status: "ready",
    summary:
      "Subjects and episodes that are missing or below cutoff, and the discovery run that proposes them. Music runs on the deployed pipeline: ListenBrainz fresh releases, Deezer album charts, popularity, airplay and chart signals, and MusicBrainz artist tags, with the taste applied as gates and relevance. A scheduled music-discovery job runs that Taste-aware pipeline; film and TV wanted items come only from a person adding or wanting them. The scheduled wanted-acquire pass searches indexers for music, movie and TV wanted items — TV season packs by series and season, single episodes by season and episode — and grabs the best approved release. Per-media wanted caps (media.<type>.wanted.max_per_run, max_per_day and max_total) hold excess admissions and report the held count; the per-run cap limits new items per discovery run without letting existing wanted items consume the allowance. A subject may be added by the provider URL a person copied; the route resolves it through the metadata port and stores the id discovery would have produced. The Wanted view shows work in progress by default — scope active: wanted, found and grabbed — with History (imported and paused) and All states in the State filter, and the Wanted tab count and GET /api/media wanted count report only active items; GET /api/wanted?scope=active|history|all and bulk filter.scope expose the same split to the CLI (wanted list --scope, wanted bulk --filter-scope). Bulk pause/restore/delete and select-all-matching are available on the page, CLI and API, with previews by default. A disabled media type refuses discovery runs and new wanted items while keeping existing rows readable. A wanted item can be marked best quality (quality: best) to ignore the media type's quality floor and ceiling and take the highest-ranked release; it is set on POST /api/wanted, POST /api/discover/want, POST /api/wanted/:id/quality, the CLI, the Discover card action menu and the Wanted drawer. Each wanted item carries a status derived from its latest attempt, decisions and grab (not searched, not released yet, no results, no qualifying release with the grouped rejection reasons, search failed, downloading, stalled, import blocked, imported); a wanted movie's stored provider release date pauses the scheduled acquisition pass while it is in the future (explicit single-item search and grab still run) and the status says Not released yet with the expected date; when a later grab attempt was refused as a duplicate, the status shows the older live grab for that release (downloading, or a finished copy whose lack of an approved decision blocks import) instead of only the refusal; the import poll also scans finished client downloads with no approved grab, matches them to active wanted items by recorded release hash or parsed release name (import.match_outside_downloads, on by default), records them as outside matches, logs import.outside_match once per match, approves each match (an approved decision linked to the existing unapproved grab or a newly created finished grab, moving the wanted item to grabbed) so the same tick imports it, and shows an outside match phase only when approval did not run; Find release on the drawer runs the same scoped media search and evaluation inline and POST /api/wanted/:id/grab grabs a chosen candidate, recording an approved manual decision (reason manual override when a gate rejected it) and linking it so the import happens automatically; releases already grabbed (even a pre-approval grab with no decision) or already present in a download client are shown as such with a Downloads link and refused with 409 already-grabbed. wanted grab exposes the same route. Each drawer entry offers Pause/Resume (ignored/wanted) and Remove instead of a manual status/note editor; POST /api/wanted/:id/state and the bulk pause/restore actions remain for scripts and selection workflows.",
    route: "/discover",
  },
  {
    id: "library",
    area: "monitor",
    label: "Library",
    status: "ready",
    summary:
      "Owned files, their quality, and where the row came from — an import's decision, an adoption from a scan, or the organiser. /api/library is the file ledger; /api/library/catalog is the title projection over it. TV placements expand into a first-class episode inventory (GET /api/library/episodes and library episodes): explicit multi-episode ranges, whole-season packs, absolute numbering and deterministic per-episode ids, with policy-level and per-episode monitor state shared with the compat surface.",
    route: "/library",
  },
  {
    id: "library.catalog",
    area: "monitor",
    label: "Title catalog",
    status: "ready",
    summary:
      "Library Collection defaults to titles with local files, in the same Grid/List controls as Discover. Opening a title swaps to a full-size title page with hero backdrop and logo, poster, cached metadata facts, cast photo cards, TV seasons, an artwork gallery, policy and tracking controls, and inline file/season details; Discover titles open the equivalent page from the Discover route. Placements, wanted items, policies and cached metadata remain one projection. Filters can include titles without files for tracking; Discover owns the Wanted queue. The file ledger is in Library tools.",
    route: "/library",
  },
  {
    id: "library.metadata",
    area: "monitor",
    label: "Local-first metadata",
    status: "ready",
    summary:
      "A local reader for movie and TV NFOs, sidecar artwork and music embedded covers, a TMDB screen service for films, series, seasons and episodes, optional Fanart.tv artwork, Cover Art Archive for a music release id, and a durable metadata cache with provider ids as aliases. Local facts win; online fills gaps; ambiguity is recorded rather than guessed. The refresh route fetches rich screen details (cast, crew, genres, studios, certification, ratings, collection, seasons, provider images) and always saves the catalog cache and review matches; there is no discard-only preview that burns provider calls. The library title page reads that cache offline, including hero backdrops, logos, cast photos, seasons and extra artwork kinds served from /api/artwork/<key>/<kind>[/<index>]. When library.write_metadata is on (off by default), the same refresh run follows with the NFO/artwork writer; the standalone write route also previews, applies and undoes a run. The writer emits full Kodi/TMM-style NFO files and TMM/Jellyfin-named poster, fanart, clearlogo and optional banner/landscape/clearart/discart/season-poster artwork, fetching missing images into the artwork cache first; actor headshots follow media.<type>.metadata.cast_images (local, the default, downloads the billing-order main cast into a shared .actors folder at the library root and writes local NFO thumb paths mapped by media.<type>.metadata.cast_images_path; remote keeps TMDb URLs; off omits them), journaled as actor writes so an undo removes them; it backs up existing targets under .held/metadata-write, journals every write and undoes a run only while the written bytes still match. After a movie or TV import commits, import-poll refreshes and writes that title automatically under the write and per-media artwork switches. The Library → Metadata & artwork Music enrichment card shows the MusicBrainz queue, previews/queues untracked albums (with an explicit requeue option), and previews/applies a per-album revert of MP3/FLAC tag backups and album sidecars (POST /api/library/music/enrich/revert, library enrich --revert). Library → Needs attention → Music enrichment lists review/failed rows and partial writes with candidates and unmatched files, with a Queue again action; music catalog title pages show the album's enrichment status.",
    route: "/library",
  },
  {
    id: "library.review",
    area: "monitor",
    label: "Metadata review queue",
    status: "ready",
    summary:
      "Library → Needs attention groups pending metadata matches by title and music enrichment review/failed/partial rows by album. The drawer shows the title and each suggestion with its poster, overview and original title; accepting writes the metadata cache, alias and decision in one transaction and fills the title's missing overview and poster, while rejecting or blocking a suggestion acts on that match only. Re-searching movies and series uses the same HTTP route as the CLI.",
    route: "/library",
  },
  {
    id: "library.policy",
    area: "monitor",
    label: "Keep, never and backfill",
    status: "partial",
    summary:
      "A subject policy records never/owned/future/all, favourite and priority without replacing a placement; future (Forward) is TV-only and refused for movies and music, which use never/owned/all (All labelled Wanted). A policy can exist before a file; a refresh never flips it. The policy route, CLI commands, UI controls and bulk editor exist; discovery and auto-add enforce never/owned/future/all and use priority/favourite to break equal-score ties. The series-tracking job refreshes tracked TV series and adds wanted items: future pursues aired seasons after the latest season already owned or wanted (starting at the latest aired season when none is covered) as season packs, while all also adds missing whole seasons as season packs and scans owned seasons against provider episode listings to add missing aired episodes individually; a whole missing season is never split into episodes. POST /api/library/backfill, the CLI and the catalog preview/apply bounded pages of tracking=all policies into missing movie or release wanted items, with a duplicate pre-check and a recorded run on apply.",
    blockedBy: "POST /api/library/backfill still skips TV series (episode-inventory-required); tracked TV policies use the scheduled series-tracking job for missing seasons and episodes, while movies and music releases backfill now",
    route: "/library",
  },
  {
    id: "library.scan",
    area: "monitor",
    label: "Scan and import an existing library",
    status: "ready",
    summary:
      "Library → Scan folders reads configured roots using tags, names, folder shape, MusicBrainz, optional fingerprinting and the optional Lidarr API. The dashboard requests automatic import of matched files into library rows without moving or rewriting anything. Unidentified files can be reviewed from the selected scan in Needs attention. History remains paged, and the dashboard and CLI share scan and import routes.",
    route: "/library",
  },
  {
    id: "library.organise",
    area: "monitor",
    label: "Organise and undo",
    status: "ready",
    summary:
      "Confirmed scan items move into the per-media naming template (folder plus file, with optional [disc] parts) after a dry run a person has seen. Music, movies and TV each carry their own template; a conflicting target is renamed into .held, every move is journaled, and an undo run restores the paths in reverse. The bulk guard applies; a move never deletes a file.",
    route: "/library",
  },
  {
    id: "library.tag-repair",
    area: "monitor",
    label: "Repair music tags",
    status: "ready",
    summary:
      "A preview lists the TITLE, ALBUM, ALBUMARTIST, TRACKNUMBER, DISCNUMBER and MusicBrainz release id that a confirmed music item disagrees with. Writing is off unless music.write_tags is on, needs an explicit confirm, and first copies the file byte-for-byte under .held/tag-repair; every outcome is journaled. FLAC and MP3 are rewritten, other containers are refused. Backups are listed in Settings → Recovery for previewed restore and retention pruning.",
    route: "/library",
  },
  {
    id: "recovery",
    area: "configure",
    label: "Recovery and pruning",
    status: "ready",
    summary:
      "Tag-repair backups and upgrade holds are listed with their target, age and expiry under Settings → Recovery. A restore previews first and swaps the copy into place, holding whatever it replaced; a prune removes only expired copies whose library target still exists, never a last copy. Cleanup runs the same prune on its schedule, and every applied restore or prune is written to the recovery action log and event stream.",
    route: "/settings",
  },
  {
    id: "downloads.queue",
    area: "monitor",
    label: "Download queue",
    status: "ready",
    summary:
      "Downloads lists every tracked grab — active, finished, imported or failed — newest first with its release title (backfilled from the approving decision or matched from the client when an older row has none), state, client, search and state filter, and a deep link from search/grab results; a title or Library action opens the approving decision's library subject when one exists. Grab state is what the poll recorded; live progress comes only from a matching item in the client. The In client view lists every torrent a configured or legacy qBittorrent client holds, including finished and seeding items, in a torrent-client transfer list with search and status, category and tag filters.",
    route: "/downloads",
  },
  {
    id: "downloads.history",
    area: "monitor",
    label: "Grab history and attempts",
    status: "ready",
    summary:
      "Every send attempt, its outcome and why a retry moved to a different client, merged into the Downloads list and shown per grab in expandable details, read from the persisted grab store with each grab's attempt chain. Titles are searchable alongside grab IDs, clients and states; the download poll records the state transitions.",
    route: "/downloads",
  },
  {
    id: "downloads.grab",
    area: "acquire",
    label: "Send a release to a client",
    status: "ready",
    summary:
      "The manager durably links the grab, decision and send intent before contacting a client. Required approvals match a hash or a server-resolved indexer reference. A candidate grab with approve: true records an approved manual decision for the parsed release itself, so a dashboard Grab or downloads grab --approve needs no decision id copied from Events and imports automatically. A persisted quota governs new sends, and the dashboard uses an opaque reference and shows whether delivery was confirmed.",
    route: "/downloads",
  },
  {
    id: "clients.qbittorrent",
    area: "acquire",
    label: "qBittorrent client",
    status: "ready",
    summary:
      "Configure and test a provider once in Settings → Downloads & import → Clients, then inspect its categories and live torrents in Activity → Downloads → In client, or send through the manager. The In client list searches by name, category, tag or hash and filters by state, category and tag, and an existing torrent can be filed under another category through POST /api/qbit/:id/torrents/:hash/category or qbit set-category (the category is created when missing). Existing legacy integrations remain inspectable there.",
    route: "/settings",
  },
  {
    id: "clients.sabnzbd",
    area: "acquire",
    label: "SABnzbd client",
    status: "ready",
    summary:
      "Usenet jobs through the same port, with its own state translation and a provider instance the Downloads settings Clients tab and the CLI both configure.",
    route: "/settings",
  },
  {
    id: "clients.other",
    area: "acquire",
    label: "Transmission, Deluge, rTorrent, aria2",
    status: "ready",
    summary:
      "All four adapters pass the client conformance run, translate into the same five states, and are addable as provider instances through the Downloads settings Clients tab and the CLI.",
    route: "/settings",
  },
  {
    id: "sites.torznab",
    area: "acquire",
    label: "Torznab sites",
    status: "ready",
    summary:
      "Capability dialect first: one adapter covers any Torznab/Newznab endpoint, with capped XML and payload validation. Configured in Settings → Connections → Indexers.",
    route: "/settings",
    doc: "docs/reference/sites.md",
  },
  {
    id: "search.service",
    area: "acquire",
    label: "Built-in search service",
    status: "ready",
    summary:
      "Provider rows → adapters → fan-out/merge → search, capabilities and payload resolution, composed once inside Freebootarr and reachable through GET /api/search, GET /api/v3/release, GET /api/sites and the acquisition grab path. Per-media search tiers (media.<type>.indexers.tiers) order typed searches into fallback tiers and report skipped or not-reached sites instead of hiding them. No Prowlarr or Jackett is required; an external Torznab feed for another app is a later binding, not this service.",
    route: "/settings",
    doc: "docs/reference/sites.md",
  },
  {
    id: "providers",
    area: "configure",
    label: "Provider registry",
    status: "ready",
    summary: "Stored client and site instances with encrypted secrets, a test action and one form generated from each implementation's own field list.",
    route: "/settings",
  },
  {
    id: "integrations.media-server",
    area: "configure",
    label: "Media servers",
    status: "ready",
    summary:
      "Jellyfin, Emby and Plex connections are stored as integration instances in Settings → Connections → Servers, tested through one descriptor-driven route, and read for libraries, search and a library refresh. Jellyfin and Emby also list their users and read one user's favourites; Kodi is recognised and deliberately unavailable.",
    route: "/settings",
  },
  {
    id: "media.playlists",
    area: "configure",
    label: "Media server playlists",
    status: "ready",
    summary:
      "Freebootarr keeps playlists in connected media servers in step with its own music imports: one rolling New this month playlist of every track it imported this calendar month and a monthly Discovery playlist of releases automatic discovery found and imported. The sync is on by default (playlists.enabled) and can be switched off; names and retention are settings, and a playlist belongs to the integration's configured playlist user or, when unset, the server's administrator. The engine lives behind the media-server port, so a later adapter joins without core changes; Jellyfin and Emby implement it today. GET /api/integrations/:id/playlists reports tracked playlists, POST /api/integrations/:id/playlists/sync previews by default and applies with confirm: true, the CLI uses the same routes, and a scheduled media-playlists job applies the same sync.",
    route: "/settings",
  },
  {
    id: "setup",
    area: "configure",
    label: "First-run setup",
    status: "ready",
    summary:
      "GET /api/setup derives five checks from existing state (three blocking, the library and the online lookups informational); /setup composes the existing settings and provider routes for roots, a client and an indexer, and setup status is the same route from the CLI. Folder preflight warns when separate mounts force imports to copy, both in the wizard and in setup verify. Its first card asks a person what they already run (a consented LAN scan: the catalogue's 16 ports on every host, identification only where a port answered, with a thorough pass that asks silent hosts again with the longer window; one click may cover several networks — where the request came from and every network whose router answered, capped by discovery.max_targets), and when the server is deployed where it cannot see the browser's address it can ask the router instead (POST /api/setup/network/detect, the usual home gateway addresses over TCP) or offer a shortlist of common home ranges. Then it asks a media server where its media lives (POST /api/setup/libraries) so the roots come from the media server rather than from typing, and asks a download client where it writes (POST /api/setup/client-paths) so the pathMappings entry the importer needs is derived rather than guessed. A settings export from another install can be pasted in, previewed and applied, which fills the steps, and a detected Sonarr/Radarr/Lidarr/Prowlarr can be imported in place (POST /api/setup/import/arr, preview then apply) with the same route behind setup import preview and setup import. The Folders step suggests per-purpose roots and labels read-only library paths. Its Network storage tab reuses the mount inventory and guide from Storage when the app sees network mounts or discovered file servers.",
    route: "/setup",
    doc: "docs/reference/first-run.md",
  },
  {
    id: "setup.arr-import",
    area: "configure",
    label: "Import from a running *arr",
    status: "ready",
    summary:
      "A detected Sonarr, Radarr, Lidarr or Prowlarr is read in place: preview its roots, media switches, clients and indexers, collect a masked required secret inline, then apply through the settings writer and provider registry. Prowlarr's indexers become proxy rows at its own feed; a preview writes nothing and a second run is idempotent.",
    route: "/setup",
  },
  {
    id: "media.scope",
    area: "configure",
    label: "Media types",
    status: "ready",
    summary:
      "GET /api/media reports one row per media type with its switch, registered domains, library and wanted counts and settings leaves. media.<type>.enabled switches a type off entirely (hiding its settings scope, refusing new runs, wanted adds, grabs and decision-backed imports while keeping every row), media.<type>.acquire switches automatic downloading off (leaving wanted items saved for later, refusing grabs and pausing series tracking and backfill), and media.music.discover switches the scheduled music discovery job's automatic additions off while manual discovery stays available; all three are written through PATCH /api/settings. Per-media indexer categories are chosen from the canonical category catalogue published by GET /api/sites (media.<type>.indexers.categories still stores the ids), and the settings page hides a disabled tab without touching a row.",
    route: "/setup",
  },
  {
    id: "storage",
    area: "configure",
    label: "Storage and network mounts",
    status: "ready",
    summary:
      "Storage shows live SMB/NFS mounts visible to Freebootarr, their read-only or read/write mount modes and configured folder usage, independently of discovery and mount plans (GET /api/storage/mounts/visible, storage mounts). Unconfigured mounts show a name-based suggested purpose; Storage offers one click to save that mount as the purpose's root through PATCH /api/settings (the same write the CLI settings commands use) and links straight to its folder setting, while the wizard's Network storage tab stays read-only. Check access in the inventory or guide checks one exact mount as the app user without writing (GET /api/storage/mounts/check, storage check), and offers Docker host diagnostics. Paste the report into the access guide to distinguish host and Docker restrictions and get instructions for the chosen deployment, including per-library environment overrides for the supplied deploy file. Discovered shares are matched by host, protocol and name without probing permissions. The consented scan records confirmed devices by SMB server GUID when asked (setup scan --storage --save); Refresh share list updates one snapshot, and Forget archives it. The same guide in Storage and the wizard handles listed or manually named shares, read-only/read/write mode and an existing host bind or a new mount. SMB account plans use a host credentials template, never a password in Freebootarr or Compose. The UI and storage mount-plan generate instructions only; they never mount anything.",
    route: "/storage",
    doc: "docs/reference/storage.md",
  },
  {
    id: "sites.native",
    area: "acquire",
    label: "Native site definitions",
    status: "ready",
    summary:
      "A JSON definition is validated field by field, stored one document per definition, interpreted into an adapter and probed over HTTP: request template, canonical↔site categories, row extraction from JSON or the closed HTML selector subset, and a form login whose cookie is reused with one re-login. A private site's link is resolved with its login session into bytes, and every shipped download client accepts a payload through its own upload path: qBittorrent multipart, SABnzbd addfile, Transmission metainfo, Deluge core.add_torrent_file, rTorrent load.raw_start and aria2.addTorrent. 86 site definitions ship with the build; breadth beyond them is ongoing data, not a missing capability.",
    route: "/settings",
    doc: "docs/reference/indexer-definitions.md",
  },
  {
    id: "decide.ranking",
    area: "acquire",
    label: "Ranking and upgrades",
    status: "ready",
    // No `blockedBy`: the comparator runs inside a wanted run, and the wanted list
    // has existed since `wanted` shipped. What is still absent is a rank/explain
    // *route*, which is a different capability and is recorded in the CLI contract.
    summary: "A fixed comparator with a named deciding step, and upgrades that are strictly monotonic.",
    route: "/discover",
  },
  {
    id: "artwork.cache",
    area: "monitor",
    label: "Artwork cache",
    status: "ready",
    summary:
      "A provider poster or cover is fetched once and kept under a content-addressed name in its own directory outside media folders, beside a sidecar recording where it came from and when. A read-only media root still shows art, a catalog page works offline, and a library write copies the cached images instead of downloading them again. Library → Metadata & artwork reports the size, the volume's free space and the age of the oldest image, and offers a bounded backfill and a previewed prune that never removes a referenced image. The cache's enable switch and limits live under Settings → Media → Metadata & artwork.",
    route: "/settings",
    doc: "docs/reference/artwork-cache.md",
  },
  {
    id: "metadata.musicbrainz",
    area: "acquire",
    label: "MusicBrainz provider",
    status: "ready",
    summary:
      "Direct provider, no proxy: 2 s throttle, aliases, and a missing id recorded as missing. The contact MusicBrainz requires is the project's own address, supplied by the resolver, so a fresh install works without any input.",
    route: "/library",
  },
  {
    id: "metadata.tmdb",
    area: "acquire",
    label: "TMDb provider",
    status: "ready",
    summary:
      "Movie and series search and lookup behind the metadata port, with its own throttle, a bounded cache and 404 recorded as missing. Screen metadata refresh requests credits, images, external ids, keywords and certification/ratings so NFO and artwork writes have full TMM/Jellyfin facts. Configured by `lookups.tmdb_api_key` in Setup → External lookups (or `FREEBOOTARR_TMDB_API_KEY`); without it the provider reports unavailable rather than vanishing.",
    route: "/library",
  },
  {
    id: "subtitles.lookup",
    area: "configure",
    label: "Subtitle lookup and sidecar fetching",
    status: "ready",
    summary:
      "Provider-agnostic subtitle lookup through a normalized search/download port, with OpenSubtitles.com as the first adapter. Settings → Connections → Subtitles holds the write-only API key (or FREEBOOTARR_OPENSUBTITLES_API_KEY), optional account credentials, ordered providers and subtitle languages; empty languages follow the language on media titles without its region. Lookup, preview, apply and undo share /api/subtitles routes and the subtitles CLI commands. The feature is on by default: after a movie or TV import the same service looks up the configured language and writes a media-server sidecar under subtitles.write, and a default-enabled subtitles-fetch job backfills missing sidecars. Only video files are targets; existing sidecars are skipped before the per-run limit, counted as skipped and never emitted as refusals, writes are backed up under .held/subtitles and journaled for hash-checked undo, and real refusals are recorded.",
    route: "/settings",
    doc: "docs/reference/subtitles.md",
  },
  {
    id: "parse",
    area: "acquire",
    label: "Release-name parsing",
    status: "ready",
    // The grammar ladder is ongoing improvement, not a blocker: `blockedBy` names
    // what must exist before a feature can be built, and the parser exists.
    summary: "Staged parsing that returns candidates or a recorded failure, never a silent guess.",
    route: "/settings",
  },
  {
    id: "import",
    area: "acquire",
    label: "Import and import safety",
    status: "ready",
    summary:
      "Prepare, place, commit, and refuse with a reason: a file-set guard for a sample, an unprovable set and a mismatched subject, the one path-component rule on every name, and a per-client remote-path mapping checked before placement. Automatic imports resolve each file through the per-media naming template (with a safe reported-name fallback when a required value is absent) and move sidecars with their media file; a TV season pack places its episodes under the series and season folders, takes the series year from the cached metadata when present, and its files must match the decision's season and episode coordinates. A packed release is unpacked into a temporary folder beside the download before anything is planned — classic ZIP in-process, and 7z, compressed or solid RAR, bzip2 and xz through an optional external unpacker whose technical listing is judged before a byte is written, with entry-name, size and bomb guards — and the placed set is reconciled against the plan before the commit, so a step that placed nothing cannot become a row. A replacement holds the old copy under .held; holds are readable, recoverable, sweepable and dry-runnable over HTTP, the CLI and Settings → Recovery under the shared recovery.retention_days window. A committed import ends the grab with cleaned; downloads.delete_files_after_import asks the client to delete its copy only when every placed path is outside the download root and a torrent has reached downloads.seed_goal_ratio, and a client that cannot delete records import.cleanup_refused. Archive formats neither the built-in reader nor the external unpacker can open are refused by name. Each tick also scans configured clients for finished downloads that no approved grab accounts for and matches them to active wanted items — exact info hash when a decision recorded one, otherwise the same parsed release-name matchers acquisition uses — storing the matches as outside matches and emitting import.outside_match once per new match. With import.match_outside_downloads (on by default) each match is approved automatically: an approved grab decision is recorded, the existing unapproved grab is linked or a finished grab is created, the wanted item moves to grabbed and the normal import loop unpacks and places it with the usual file-set, naming and upgrade guards. There is no manual import page; manual placement is CLI/HTTP only.",
  },
  {
    id: "settings.scoring",
    area: "configure",
    label: "Scoring settings",
    status: "ready",
    summary: "Weights, floor, lookback and genre multipliers as sparse overrides with an audit trail.",
    route: "/settings",
  },
  {
    id: "settings.radio",
    area: "configure",
    label: "Radio evidence settings",
    status: "ready",
    summary:
      "Settings → Music → Taste & radio → Radio evidence picks source-qualified stations from registered radio directories (Sveriges Radio with play history, Radio Browser as a global directory), suggests the country/language from radio or Discover settings, marks directory-only stations that cannot contribute evidence yet, and applies radio.min_plays to discovery airplay evidence.",
    route: "/settings",
  },
  {
    id: "taste",
    area: "configure",
    label: "Taste — what I want",
    status: "ready",
    summary:
      "A music Profile with searchable genres, advanced weights, saved and blocked artists, and the last run's cover art and decision reasons. Open an artist to see MusicBrainz genres, origin and dates without modifying the profile. Saved artists are reference only; blocked artists are rejected, and genre weights guide discovery.",
    route: "/taste",
  },
  {
    id: "taste.inbox",
    area: "configure",
    label: "Taste — favourites review",
    status: "ready",
    summary:
      "The Favourites inbox imports Jellyfin or Emby hearts without changing the profile, groups them by artist, movie or series, and shows the original evidence in a drawer. Saving an artist writes the existing seed list; accepting a film or series records the like. A repeated import is idempotent and a dismissal survives it. Playback skips are not read.",
    route: "/taste",
  },
  {
    id: "settings.general",
    area: "configure",
    label: "General settings",
    status: "ready",
    summary:
      "Instance name, external base URL and display timezone as sparse settings, on the General tab and through the settings commands.",
    route: "/settings",
  },
  {
    id: "settings.transfer",
    area: "configure",
    label: "Settings export and import",
    status: "ready",
    summary:
      "Every override as a portable JSON document over GET /api/settings/export; a document applies through POST /api/settings/apply with a dry-run preview, using the same planner the PATCH route writes with. The settings page exports it; the wizard offers a paste-in import that fills the steps.",
    route: "/settings",
    doc: "docs/reference/settings-transfer.md",
  },
  {
    id: "settings.backup",
    area: "configure",
    label: "Encrypted backup and state restore",
    status: "ready",
    summary:
      "Settings → Server → Backup & transfer and the CLI backup commands export three levels: sparse overrides (existing JSON), an encrypted configuration backup with every stored setting and credential, provider, integration, definition and tag, and an encrypted full state archive (consistent SQLite snapshot, encryption keys, logs and local state). Configuration import validates everything before writing and previews by default; full state import validates and stages a restore that the next server start applies before migrations. Passphrases never appear in URLs, logs or responses.",
    route: "/settings",
    doc: "docs/reference/backup.md",
  },
  {
    id: "security.encryption",
    area: "configure",
    label: "Encryption at rest",
    status: "ready",
    summary:
      "Provider and integration credentials, write-only settings and send links are sealed with AES-256-GCM under a per-install key, with a key id in every envelope. The key is random on first write and lives in the state volume, never in the image. GET /api/security/encryption shows a fingerprint and coverage; verify, seal, rotate (dry-run first) and adopt run over the same routes the settings page and the CLI use. No route returns key material.",
    route: "/settings",
    doc: "docs/reference/encryption.md",
  },
  {
    id: "metrics",
    area: "system",
    label: "Prometheus metrics",
    status: "ready",
    summary:
      "GET /metrics serves counts from the record (decisions, events, grabs, imports, library bytes, process gauges) in Prometheus text when metrics.enabled is on; with authentication on it asks the same API token every route does.",
    route: "/settings",
    doc: "docs/reference/metrics.md",
  },
  {
    id: "settings.downloads",
    area: "configure",
    label: "Download settings",
    status: "ready",
    summary: "Failover attempts, the stall and fail windows, and the seeding ratio a torrent must reach.",
    route: "/settings",
  },
  {
    id: "downloads.folders",
    area: "acquire",
    label: "Download media folders",
    status: "ready",
    summary:
      "One folder per media type (movies, tv, music) under each client's download root. GET/POST /api/providers/:id/folders plans and provisions: qBittorrent categories are created with their save paths, path-only torrent clients receive <root>/<folder> on every decided grab, local folders are created inside import.download_root through pathMappings, and an existing custom path is never overwritten. SABnzbd categories stay a manual step because its API cannot create them.",
    route: "/settings",
  },
  {
    id: "settings.import",
    area: "configure",
    label: "Naming and import settings",
    status: "ready",
    summary: "Dry-run by default, move and symlink permissions, and whether the download's files go after import.",
    route: "/settings",
  },
  {
    id: "settings.notifications",
    area: "configure",
    label: "Notifications",
    status: "ready",
    summary:
      "One webhook receives the subscribed events as a versioned JSON envelope; a durable cursor survives a restart, a refused delivery is recorded as an event, and a test send proves the URL. A decision-shaped event (decision, grab, import) carries one stable explanation block — decision id, outcome, gate, every reason and the indexer — so a consumer can answer why without a second call.",
    route: "/events",
    doc: "docs/reference/notifications.md",
  },
  {
    id: "logs.viewer",
    area: "system",
    label: "Logs",
    status: "ready",
    summary: "Every record carries the module, method, file and line; retention is bounded by age and rows.",
    route: "/logs",
  },
  {
    id: "logs.file-sink",
    area: "system",
    label: "JSONL file sink",
    status: "ready",
    summary:
      "A rotated JSONL copy beside the database, switched on by logs.file_enabled at startup; the database stays the record.",
    route: "/settings",
  },
  {
    id: "plugins.manifest",
    area: "configure",
    label: "Plugin manifest validation",
    status: "ready",
    summary: "Strict parsing, capability grants and core API compatibility, enforced before any code runs.",
    route: "/plugins",
    doc: "docs/plugin-spec.md",
  },
  {
    id: "plugins.host",
    area: "configure",
    label: "Plugin host",
    status: "ready",
    summary:
      "Start a plugin in its own process, stop it, and read its state from the API, the plugins commands and the dashboard panel. A crash disables the plugin with a code and a reason.",
    route: "/plugins",
  },
  {
    id: "tokens",
    area: "configure",
    label: "API tokens",
    status: "ready",
    summary:
      "Per-client tokens stored as sha256 and shown once, with scopes, expiry and revocation over HTTP, the dashboard (Settings → Server → Access) and the CLI. Every write records the caller's actor (`token:<prefix>`, or `ui:local` with the switch off).",
    route: "/settings",
  },
  {
    id: "auth",
    area: "configure",
    label: "Access and tokens",
    status: "ready",
    summary:
      "Scoped tokens checked server-side on every /api route: fine grants per area (logs, settings, plugins, tokens) with a blanket read/write fallback for older tokens, object rules on token rows, and GET /api/auth/status. The switch is the auth.enabled setting. Access is deliberately token-only; there are no user accounts or password sign-in, and the Access category in Settings plus the CLI mint, scope and revoke tokens.",
    route: "/settings",
  },
  {
    id: "jobs",
    area: "system",
    label: "Scheduler",
    status: "ready",
    summary:
      "Timed jobs with a run history, a timeout per job and no self-overlap. Each shipped job has a generated enable switch and interval setting; adding a job is one manifest plus its handler. The scheduler, job settings and history live in Settings → Downloads & import → Schedule.",
    route: "/settings",
  },
  {
    id: "jobs.music-discovery",
    area: "acquire",
    label: "Music discovery",
    status: "ready",
    summary:
      "A scheduled pass over the Taste-aware music sources (ListenBrainz fresh releases, Deezer album charts and MusicBrainz when enabled) with the Taste gates, scoring and wanted caps. Approved survivors promote to Wanted up to the per-run cap (default 5 new music items), then the rolling daily and active-total caps; the per-run cap counts only new items, a full daily/total cap skips the fetch, and excess survivors are reported as held.",
    route: "/settings",
  },
  {
    id: "compat.v3",
    area: "system",
    label: "Sonarr/Radarr v3 API",
    status: "ready",
    summary:
      "System status reporting a 4.x version, health, quality profiles, the import root, tag as a list, library rows grouped by external identity with seasons, queue, history and read-only release search. POST /series and POST /movie persist a monitored compat row with policy and metadata (movies compose tmdb:/imdb: subjects and add a wanted item); GET /episode expands the episode inventory and PUT /episode/monitor persists overrides; MoviesSearch and MissingEpisodeSearch narrow discovery to the named movie ids or series. Seerr's Add-Server handshake answers as written.",
    route: "/diagnostics",
  },
  {
    id: "diagnostics",
    area: "system",
    label: "Diagnostics",
    status: "ready",
    summary: "Schema version, applied migrations, record and event totals.",
    route: "/diagnostics",
  },
  {
    id: "backup",
    area: "system",
    label: "Pre-migration backup",
    status: "ready",
    summary: "The database is copied to app.db.bak-v<N> before the first pending migration.",
    route: "/diagnostics",
  },
] as const;

export function featureSummary(): Record<FeatureStatus, number> {
  const summary: Record<FeatureStatus, number> = { ready: 0, partial: 0, planned: 0 };
  for (const feature of FEATURES) summary[feature.status] += 1;
  return summary;
}
