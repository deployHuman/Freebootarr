# How a download actually works

One page, end to end: what a person asks for, which parts of the system touch it,
where the bytes are moved, and what is recorded on the way. This file is the map
of the stages and how they connect.

## What Freebootarr replaces, and what it still needs

| The *arr stack today | In Freebootarr | Still external |
| --- | --- | --- |
| Prowlarr — indexer management | [site rows](sites.md), [definitions](indexer-definitions.md), the search engine | the trackers and usenet indexers themselves |
| Sonarr / Radarr / Lidarr — wanted, decide, grab, import | the wanted engine, decision engine, grab manager, importer | — |
| Seerr — requests | the requests surface | — |
| Bazarr — subtitles | the subtitles surface | — |
| qBittorrent / SABnzbd / … | — | **yes**: the client that moves the bytes |
| Jellyfin / Plex / Emby | — | **yes**, and optional |

So the install needs a download client, optionally a media server, and nothing
else. Prowlarr is not a dependency: a site this build knows is searched directly,
and a Torznab/Newznab address is a fallback, not the normal path.

## The path

```mermaid
flowchart LR
  subgraph outside["Outside Freebootarr"]
    SITE["Tracker / usenet site<br/>Torznab · Newznab · definition + login"]
    CLIENT["Download client<br/>qBittorrent · Transmission · Deluge<br/>rTorrent · aria2 · SABnzbd"]
    MEDIA["Media server<br/>Jellyfin · Plex · Emby"]
    META["Metadata<br/>TMDB · MusicBrainz"]
  end

  subgraph inside["Freebootarr — one process, one SQLite writer"]
    WANT["Wanted list or a person's search"]
    SEARCH["searchIndexers<br/>one Indexer per enabled site"]
    REL["Release[]<br/>title · size · seeders · category · guid"]
    DECIDE["assessAll<br/>gates then rank → one decision"]
    GUARD["grab guard<br/>approval · identity · quota"]
    INTENT["send_intent<br/>written before it leaves"]
    POLL["download-poll · 30 s<br/>queued → downloading → finished / failed"]
    PLAN["planImport<br/>path contract · file-set guard"]
    PLACE["placeImport<br/>the displaced copy is held, never deleted"]
    LIB[("Library row + event")]
    LEDGER[("decisions ledger<br/>rejections recorded too")]
  end

  META --> WANT
  WANT --> SEARCH
  SEARCH <-->|search + capabilities| SITE
  SEARCH --> REL --> DECIDE
  DECIDE -.->|every outcome| LEDGER
  DECIDE -->|approved| GUARD --> INTENT --> CLIENT
  SITE -->|resolve: magnet / .torrent / .nzb| CLIENT
  CLIENT <-->|reconcile states| POLL
  POLL -->|finished, with the decision id| PLAN --> PLACE --> LIB
  LIB --> MEDIA
```

## Stage by stage

1. **A subject exists.** A discovered item lands on the wanted list, or a person
   searches from Settings → Connections → Indexers. Metadata (TMDB, MusicBrainz) feeds the subject before
   anything is searched, so a release can be bound to an artist/album or a
   movie/episode rather than to a title string.
2. **Search is a fan-out over sites.** `searchIndexers` builds one `Indexer` per
   enabled site row and asks each for results. A site that cannot be built is
   named in the answer, never fatal to the others. The row is a *site*; the thing
   that searches it is the indexer.
3. **Every result becomes a decision.** `assessAll` parses and binds the release,
   runs the gates cheap-to-expensive (subject, wanted state, profile, time,
   duplicates, upgrade, free space), then ranks what survived. Approvals and
   rejections are both recorded with the gate and the reasons — a system that
   logs only successes cannot be tuned. The latest attempt, its decisions and
   the grab record are summarised on each wanted card as a status (not searched,
   no results, no qualifying release with grouped rejection reasons, search
   failed, downloading, stalled, import blocked, imported), so the reason a
   title is stuck is visible without reading logs. When a later grab attempt
   for the same release was refused as a duplicate, the card shows that older
   live grab — downloading, or a finished copy whose missing approval blocks
   import — instead of reporting only the refusal. A live grab row for the
   candidate's opaque release reference counts as grabbed even when no decision
   approved it (an older manual grab), and the manual search also checks the
   configured download clients by info hash, so an already-grabbed or
   already-downloading release is marked instead of offered again.
4. **The grab is guarded and durable.** `POST /api/acquisition/grab` (or the CLI)
   checks approval, release identity and the send quota before anything leaves.
   A manual override does not ask for a decision id: **Find release** on a
   wanted card runs the scoped search inline, and `POST /api/wanted/:id/grab`
   (or `POST /api/acquisition/grab` with `approve: true` / `downloads grab
   --approve`) records the approved decision — with `manual override` as its
   reason when a gate rejected the candidate — before sending, so the importer
   accepts the finished download. Ledger refusals (`already_imported`,
   `blocklisted`) cannot be overridden.
   A `send_intent` row is written *before* the client is contacted, so a timeout
   is reconciled by looking the job up, never by firing a second copy. The
   correlation tag planted on the add is removed once the client names the job;
   a pending send keeps it until reconciled, and the queue hides it either way.
5. **The site hands over a pointer, not bytes.** `Indexer.resolve()` turns a
   result link into a magnet, `.torrent` or `.nzb`. The **download client** moves
   the data; Freebootarr never joins a swarm, holds a session cookie for the
   transfer, or writes the payload it is downloading.
6. **A poll reads the client.** `download-poll` runs every 30 seconds and
   reconciles each grab against the client's own states, collapsed to
   `queued / downloading / paused / finished / failed`. Client wording is kept as
   a detail line; the policy (retry, remove, seed) lives above the adapter.
   Activity → Downloads shows every tracked grab with its release title, state,
   client and expandable attempt chain, matched to the client's live torrent when
   one exists. A failed grab says why in plain words (a client refusal because
   the release is already held, a refused sign-in, a stall that lasted too
   long), and the recorded code stays in the details. **In client** lists every
   torrent the client holds — including finished and seeding items — with search
   and status, category and tag filtering, so a completed or manually added torrent is not hidden
   by an empty active queue. An existing torrent is moved to a category with
   `freebootarr qbit set-category <client> <hash> --category movies` (the route
   is `POST /api/qbit/:id/torrents/:hash/category`); a missing category is
   created with its media sub-folder first.
7. **A finished download is planned, then placed.** `import-poll` runs every
   minute, and only a `finished` job with a known decision enters `planImport`:
   the file set is checked as a whole, every destination is proven inside the
   library root, and the plan is what a dry run shows. `placeImport` then
   performs it — a displaced file is moved to `.held`, not deleted.
8. **The library row is the outcome.** A successful placement writes a library
   row and an event. The media server is told, if one is configured; nothing in
   the acquisition path depends on it.
9. **Downloads outside the grab path are still noticed, and adopted.** Each
   import tick also scans the configured clients for finished downloads that no
   approved grab accounts for and matches them to active wanted items: by the
   release info hash a decision recorded when there is one, otherwise with the
   same parsed release-name matchers acquisition uses (title and year for
   movies; series plus season/episode for TV; artist and album for music). A
   match is stored as an outside match and logged once as
   `import.outside_match`; it is then approved automatically — an approved grab
   decision is recorded, the existing unapproved grab is linked (or one is
   created when the download was added directly to the client) and the wanted
   item moves to grabbed — so the same tick's import loop unpacks and places it
   like any other approved download. If approval fails the outside match stays
   and the card says it needs manual import. `import.match_outside_downloads`
   (on by default) turns the scan off.

## What is deliberately not in the path

- **No cancel or retry route for a grab.** The client owns the transfer; the
  durable states and the two polls own the bookkeeping.
- **No unpacking.** Archives are the riskiest file operation and get their own
  design, not a step in this flow.
- **No UI-only step.** Every stage above has an HTTP route and a CLI command that
  calls the same route; the dashboard is a client of both.

## Where to read next

| Question | File |
| --- | --- |
| What is a site row, and what does the form ask for? | [sites.md](sites.md) |
| What can a site definition contain? | [indexer-definitions.md](indexer-definitions.md) |
| Which providers can be asked without an external service? | [direct-providers.md](direct-providers.md) |
| How are artwork and metadata kept locally? | [artwork.md](artwork.md) |
