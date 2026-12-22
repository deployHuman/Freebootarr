# The Settings page: scope tabs, task pages and one Save

`/settings` edits the sparse settings store through `GET`/`PATCH /api/settings`.
The store groups leaves by key prefix; the page's grouping is presentation only
(`packages/ui/lib/settingsCategories.ts`) and never owns a default, a bound or a
value. This note describes what the page shows, how its places are named and
how a URL opens one.

## Scopes and pages

Scopes are the four values the server publishes per leaf: `shared`, `music`,
`movie` and `tv`. The scope tabs are the editing context, not a filter on one
list: a disabled media type gets no tab, and an old URL naming a disabled type
says so rather than falling back silently.

Inside a scope the rail lists **pages**, named after the job a person is doing.
Each page draws one or more **sections** (the stored categories), and some have
tabs for peer views.

| Scope | Rail pages | What a page draws |
| --- | --- | --- |
| Shared | **Overview** | Setup checks from `GET /api/setup`, recently changed overrides, a directory of the other pages |
| Shared | **Connections** | Tabs: Indexers, Metadata, Subtitles, Servers, Notifications |
| Shared | **Downloads & import** | Tabs: Clients, Policy (download policy + acquisition), Import, Schedule (generated `jobs.*` leaves) |
| Shared | **Media** | Sections: Metadata & artwork (including the artwork cache), Media server playlists, Discover shelves, Scoring |
| Shared | **Server** | Sections: Instance identity, Access, Logs & metrics, Plugins; collapsed Folder browser limits; Encryption at rest and Backup & transfer cards |
| Music | **Library & quality**, **Metadata & artwork**, **Wanted limits** (with Music scoring), **Taste & radio** | Sections for media, metadata/tags, wanted/scoring, taste/radio |
| Movies | **Library & quality**, **Metadata & artwork**, **Wanted limits** | Sections for media, metadata, wanted caps |
| TV | **Library & quality**, **Metadata & artwork**, **Wanted limits** (with TV Want) | Same as Movies plus TV Want |

Two rail panes sit below a divider on every scope and are not settings rows:
**Recovery** (`__recovery`), **Event log** (`__events`) and **Audit trail**
(`__audit`).

A stored group the layout does not know yet becomes its own page (titled from
the key prefix) instead of disappearing: the layout table is not a gate.

## Defaults

- Shared opens on **Overview**. Media scopes open on the first page that has
  rows in the current payload; with no rows they open on their first page and
  show the honest empty card.
- A tabbed page opens on the tab that owns rows in the current payload, else its
  first tab. The explicit `tab` in a URL wins.
- Overview links and opens pages; it never edits a value, so it cannot be a
  second editor for one setting.

## Search and the Changed filter

`Find a setting` filters within the selected scope and keeps the rail visible;
each rail entry with matches shows a count. A match is a case-insensitive `every`
over the terms against the setting's label, page and section titles, key, help
text and the UI keyword table (`packages/ui/lib/settingsCopy.ts`). `Changed only`
keeps settings that differ from the default: a stored override or an unsaved
draft. Results are grouped by destination page, each card naming the page and
offering **Open**, which clears the filter and opens it. Matches in the other enabled scopes are counted in an "Also in" line whose buttons switch scope with the
filter kept. When nothing matches, the empty state says which filter to relax.

## Save model

The page has one save model: edits are drafts and `PATCH /api/settings` receives
the dirty set as one batch. There is no autosave and no per-row save. The sticky
save bar is always present: it says how many changes are unsaved and how many
pages they touch, offers **Discard** (clears every draft, keeps the page), and
disables **Save** while any draft is invalid. Server validation errors are
listed in full above the content; cross-field errors light both rows; a setting
outside the current view offers **Show** with its label and focus. Resetting one
setting is a separate `DELETE /api/settings/:key` and does not discard other
drafts.

## Deep links and old names

A settings URL carries `scope`, `category` (the page id), optional `tab` and `q`,
and a `#setting-<key>` hash. The page rewrites the query to the canonical keys.
Old `category` values map to the page and tab that now hold the same rows:

| Old value | Opens |
| --- | --- |
| `general`, `auth`, `logs`, `metrics`, `plugins`, `setup` | Server |
| `metadata`, `artwork`, `discover`, `playlists`, `scoring` (shared) | Media |
| `import` | Downloads & import → Import |
| `jobs` | Downloads & import → Schedule |
| `acquisition` | Downloads & import → Policy |
| `indexers`, `search` | Connections → Indexers |
| `tmdb`, `lookups` | Connections → Metadata |
| `subtitles` | Connections → Subtitles |
| `integrations`, `discovery` | Connections → Servers |
| `notifications` | Connections → Notifications |
| `music` (music scope) | Metadata & artwork |
| `radio` | Taste & radio |
| `scoring` (music scope), `tv_want` | Wanted limits |

A URL with no `category` but a `#setting-<key>` hash resolves the page (and
scope, when none was given) from the key. `?q=` is read by the Providers
Indexers test search and is written only on the Connections page.
