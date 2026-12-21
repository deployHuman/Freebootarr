# @freebootarr/ui

The dashboard. A static export served by `packages/server`, so one process serves
both the API and the UI: no CORS, no second container, no proxy.

## Routes

The sidebar starts with **Media**, which groups the separate Library, Discover,
and Taste workspaces.

In sidebar order, with secondary routes noted. **State** is the matrix status
(`/api/features`) of the feature the nav item or secondary route declares;
"no row" means neither names one.

| Route | Screen | State |
| --- | --- | --- |
| `/` | Library after setup; first-run setup before that. `?view=dashboard` is the escape hatch | no row |
| `/dashboard` | Read-only Overview: windowed totals for downloads, releases, music discovery, imported size, log issues and library size; a 30-day activity chart; per-media cards; mapped folders with disk space; log and job health; and the latest events. `Today`, `7 days` and `30 days` switch the summary window; the evaluator is gone | ready |
| `/setup` | Secondary, linked from Settings → Settings tools: first-run/restartable wizard with discovered apps, external lookups, server-side folder browsing and selection with the media switches, a download client, and a site | ready |
| `/taste` | Music Profile with a tunable genre gain board (power knobs), a searchable pill catalogue, saved and blocked artists, and a discovery preview that runs a music search now, downloads picks directly, shows each pick's score gains and lists stuck decisions with theirs. Favourites reviews Jellyfin or Emby hearts across artists, movies and series. Artist drawers show MusicBrainz facts and candidate drawers show the source evidence. | ready |
| `/discover` | One workspace: Browse TMDB shelves and title search or the latest music recommendations; switch in place to Wanted for artwork, scoped selection, bulk previews, and manual tools. Both views support Grid/List, and opening a title swaps to a full-size title page (`?detail=`) with hero backdrop/logo, poster, cast photos, seasons, artwork gallery, availability and recommendations. Grid cards reveal Want/View Wanted and the rest of the actions over the artwork on hover or keyboard focus; List keeps the same actions inline. Link directly to Wanted with `?view=wanted` | ready |
| `/downloads` | Every tracked grab — active, finished, imported or failed — merged newest first with its release title, state, client, search and state filter, expandable attempt chain, deep links via `?q=<grabId>`, and a Library link from the approving decision's subject; the **In client** view (`?view=clients&client=…`) lists every torrent each configured or legacy qBittorrent client holds, including finished and seeding, in a transfer list with search and status, category and tag filters | ready |
| `/events` | The append-only feed, filtered by class, type, media and decision outcome/gate/reason/release key, with expandable explanation cards; also the notification webhook with a test send | ready |
| `/library` | The title catalog: posters, filters, bulk policy and card actions on hover or keyboard focus (View Wanted, Track, Fix match, favourite and tracking menu). Opening a title swaps to a full-size title page (`?detail=`) with cached metadata, backdrops, cast, seasons, artwork gallery, policy and inline files over the placement ledger | ready |
| `/library?panel=scan` | Scan and add existing files; browse history, organise and repair tags explicitly | ready |
| `/library?panel=matches` / `?panel=music-enrichment` / `?panel=unmatched` | Needs attention: suggested metadata matches grouped by title, music enrichment review/failed/partial rows with candidates and unmatched files, or unidentified files from a scan | ready |
| `/library?panel=tools` | File ledger, metadata refresh, Music enrichment (queue and revert MP3/FLAC tags and album sidecars), reversible artwork/NFO writes, and previewing missing tracked items before adding them to Wanted | ready |
| `/settings` | Settings by category in each enabled scope, with scope-wide search, a Changed only filter, the audit trail, Access (guard switch, token creation, revocation and scope notes), Providers (Indexers holds site rows with their capabilities, definitions, one real test search where `?q=` fills the box without running it, and the indexer/search policy; Metadata holds the Online lookups credential editor and TMDB pacing; Servers holds Jellyfin, Emby and Plex instances, the network scan and the media-server/network-discovery policy — the form and its actions come from each implementation's descriptor, Kodi is `Planned`, and a native definition is JSON only), Downloads (Clients for adding, editing, testing and removing download clients plus their categories, and Policy for the `downloads.*` bounds), Scheduled tasks (compact expandable job rows with a side enable switch, an interval editor whose helpers reveal while editing, scheduler start/stop, Run now and per-job recent runs inside the expanded row), an Event log pane (retention window, per-class counts and a previewed cleanup dialog), a Recovery pane, an Encryption card (key fingerprint, coverage, verify, seal, rotate, adopt), a source-aware radio station picker with country/language suggestions and evidence-capability badges, and a three-level Export/Import backup panel under Settings tools | ready |
| `/storage` | Saved storage devices, their shares, whether the path they were set up for is visible, and a refresh or archive action | ready |
| `/logs` | Server log entries, filtered by level and module | ready |
| `/plugins` | Plugin contract, upload, lifecycle actions and per-plugin analysis | ready |
| `/diagnostics` | State directory, database path, SQLite version, the schema with every migration's applied state, and totals | ready |

## Plugin admin

`/plugins` is the operator view of the lifecycle:

- **Upload** — a directory picker reads the chosen folder as text, shows every
  file and its size, and posts `{ files }` to `/api/plugins`. The server
  validates the bundle, stores the plugin deactivated and returns the analysis;
  the page renders that analysis before anything can be activated.
- **Lifecycle** — each row has Activate, Deactivate and Delete, with the
  blocking findings shown inline when activation is refused and a Force delete
  offered only after the server reports the plugin active.
- **Analysis** — one panel per plugin with risk, the declared behaviour as
  sentences, every finding with severity and evidence, and the declared grants.

The copy is intentionally blunt: static analysis is a gate, not a sandbox; the
host runs a plugin in its own process with the grants its manifest declared, and
the panel shows the state the host reports — starting, ready, crashed, refused
or disabled. The page does not claim a plugin is running when only its manifest
has been read.

## Placeholders are not decoration

Every unfinished screen renders a `Planned` panel that names the dependency
blocking it and links the design document. The status comes from
`/api/features`, which the server owns, so a placeholder cannot outlive the
feature it describes or claim something that does not exist.

The server also declares the plugin kinds, the canonical client states and the
download lifecycle words, and the UI renders those lists rather than repeating
them. There is exactly one place to change a vocabulary.

## Layout

```
app/            one directory per route, all client components
components/     Shell (nav + topbar), Brand (mark + lockup), ui primitives, dashboard/ (Overview chart and formatting)
components/media-collection/  shared poster grid/list tiles, selection, drawers and the hover action overlay
components/title/  shared full-size title layout, Discover and music title pages and their styles
lib/api.ts      the only place that knows where the API lives
lib/types.ts    the wire contract, written by hand
lib/useApi.ts   fetch on mount, reload on demand
app/brand.ts    the wordmark, tagline and palette for TypeScript
app/icon.svg    the favicon tile; favicon.ico and apple-icon.png sit beside it
app/manifest.ts the web manifest and its 192/512 icons
public/icons/   the PWA sizes, rendered from the same mark
app/globals.css shared tokens, shell and UI primitives; tokens first
*.module.css    feature styles imported by the pages/components that use them
```

All pages fetch `/api`, so the build is static and the server is authoritative.
`NEXT_PUBLIC_API_BASE` exists for a split dev setup and defaults to same-origin.

Use non-interactive headings for navigation groups and a distinct active link
for the current destination. Use buttons for actions, tabs for peer views, and
badges for read-only statuses. Keep amber for the current destination, primary
actions, and warnings that need attention rather than for routine metadata.

Use the shared `Table` for data grids so wide content scrolls in a named,
keyboard-focusable region. Use `ViewSwitcher` with pressed buttons for
in-place view choices. Lead with the page's main task; keep reference material
and raw payloads under disclosures that expand below their label.

Use [`MediaSwitcher`](components/media-switcher/MediaSwitcher.tsx) for
in-place media filters such as Discover and Library. Reuse its `MediaLabel`
in mixed tab rows such as Settings scopes. Icons supplement the text; regular
form selects stay unchanged.

Keep feature-specific selectors in a colocated CSS Module, as in Discover and
Settings (including Recovery).
Reuse shared components for controls and statuses rather than copying their
styles. Verify stylesheet splits in the static export: the feature's HTML
should link its CSS, while unrelated routes should not. Next.js emits hashed
asset names; the server keeps those assets immutable and does not cache HTML.

For server-side directory selection, reuse
[`PathBrowser`](components/controls/PathBrowser.tsx). It owns browsing, filtering,
history and explicit confirmation; `value` and `onChange` leave selection and
persistence with the caller. Use `savedPath` for a Quick access shortcut and
`selectionStatus` for caller-specific status or warnings in the footer.
[`RootPicker`](components/controls/RootPicker.tsx) wraps it for configuration
fields with a saved value and mount warnings. Browsing or typing alone never
changes the selection.

## Brand

The mark is a mast and two pennants that read as the letter F. The sidebar
lockup and every icon come from it; the palette, the lockup metrics and the icon
set are fixed in `app/brand.ts`.

`components/Brand.tsx` renders the mark with the same three paths as
`app/icon.svg` and `public/safari-pinned-tab.svg`; `tests/brand.test.tsx` fails
if they drift. The bitmaps are checked in on purpose: `next build` must not
depend on Chrome or Pillow. Do not add a second lockup, an `F` tile, or an amber
brand — amber is the attention colour.

## Development

```bash
npm run build                  # static export into out/
npm run dev                    # next dev on :3000, API expected on the same origin
npm run typecheck
```

The supported path is the container, or `npm run build` followed by
`npm start` at the repo root: both serve the UI and the API from `:8484`.

## Adding a screen

1. Add the route under `app/`.
2. Fetch through `useApi`; do not read `fetch` directly.
3. If the feature is not implemented, render `Planned` with its blocker — and add
   the feature to `packages/core/../server/src/features.ts` so the status has one
   source.
4. Keep navigation in `components/Shell.tsx`, and give the item its feature id.
   The "soon" marker appears only when that feature's status is `planned`; the
   Shell never declares it.
