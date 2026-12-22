# The first run

## The question

A fresh install opens into setup rather than an empty dashboard. The wizard
guides someone through the same operations that are available through the API and
CLI, so a scripted installation does not need to click through it.

## Derive it, do not store it

`GET /api/setup` answers from state that already exists. There is deliberately
**no settings key** recording "setup complete": a setting the wizard writes about
itself is a second source of truth, and the first writer to land it out of order
leaves an install that says "ready" over an empty registry. The answer is a
function of the rows and the two import roots, so it cannot drift from them.

The response is:

```
{ firstRun, checks: [ { id, ok, detail } ], ready, next,
  search: { enabled, direct, generic, unavailable } }
```

- `firstRun` — the download and library roots are not both set, there are no
  provider rows of either kind, and the library is empty. The dashboard uses
  this on entry; it does not switch views when a wizard action changes it.
  A relative root is configured-but-wrong, not necessarily a fresh install.
- `ready` — every **blocking** check is ok.
- `next` — the first failing blocking check, in the order a wizard would ask
  (`roots`, then `provider`, then `site`), or null when ready.
- `search` — a read-only count of the site rows behind the one search service.
  `enabled` is the number the `site` check counts. `direct` rows are searched by
  an adapter this build owns (a shipped definition carries its own
  implementation id, so it lands here); `generic` rows stand for an external
  Torznab/Newznab endpoint (which may be a Prowlarr or Jackett feed) or a stored
  definition; `unavailable` counts rows this build cannot build, enabled or
  not. It probes nothing and it never blocks `ready`; `site` stays the only
  search check.

## The checks

| Check | `ok` means | Blocks `ready` |
| --- | --- | --- |
| `roots` | The download root and effective library roots are non-blank and absolute | yes |
| `provider` | at least one enabled download-client row; a disabled row does not count | yes |
| `site` | at least one enabled site row; a disabled row does not count | yes |
| `library` | the library has at least one row | **no** — informational |
| `lookups` | TMDb and AcoustID are configured in Settings → Connections → Metadata; MusicBrainz is ready by default | **no** — informational |

`library` does not block on purpose. A fresh install legitimately has no library
rows: a row is evidence that an import placed a file, and asking an operator to
"fix" an empty library before their first grab would be asking them to import
nothing. The check is still reported because the page that shows it is the one
place a person sees that the library is empty *and* that this is expected.

`lookups` does not block for the same reason. A default install has MusicBrainz
from the project's own repository URL and works without TMDb or AcoustID; the two
keys add film/TV metadata and the fingerprint rung. The check reports which of
the two are still unset, and a missing key is operator configuration, not
missing code. It never appears in `next`.

The route does not probe. "A client that answers" is
`POST /api/providers/:id/test`, a live connection; `GET /api/setup` only counts
rows an operator configured. A list endpoint that tested every client would turn
one page load into a fan-out and make a dead client look like a broken
dashboard.

## The wizard

The welcome screen opens at `/` on a fresh install and is always available at
`/setup/`, linked from the Settings overview rather than the primary
navigation so it is not mistaken for a day-to-day destination. **Get started**
opens optional discovery. For an existing setup,
**Continue setup** follows the server’s next failing check. The checklist also
lets someone jump directly to a step; going forward or back does not write
anything or throw away an unsaved draft. The dashboard is always accessible.
**Import settings** on the welcome screen previews an existing Freebootarr
settings export before applying it. A discovered — or manually picked —
Sonarr, Radarr, Lidarr or Prowlarr offers **Import settings from …** instead of
a dead row: the same panel previews the old app's roots, media switches,
download clients and sites, and applies only what the person confirms. Only the
confirmed parts are written.

A first-run welcome also fills the display time zone from the visitor's
browser (the IANA name from `Intl.DateTimeFormat().resolvedOptions()`) when
`general.timezone` still has no override. It writes the zone through
`PATCH /api/settings` with the note "detected from the browser in /setup", names
the applied zone on the welcome screen and links to Settings → Server → Instance identity.
An existing override is never replaced (including one applied by a settings
import), a browser zone already equal to the default is not written, and a
returning install neither reads settings for this nor writes anything.

The five steps are discovery, external lookups, folders, download client, and
sites. The final review uses the server’s blocking checks above, not how many
screens someone has visited. The **Test** action in the client and sites steps
still checks the live connection separately.

The **External lookups** step is step 2 and never blocks setup. It stores the
MusicBrainz contact (always the project's own repository URL, with no field to
edit), the TMDb v3 API key and the AcoustID application key as ordinary
settings, and it holds the
`library.fingerprint` switch. Seeing a stored write-only key is impossible by
design: the row says **Configured**, and the only actions are replace and the
explicit **Remove** that sends a blank. **Skip for now** writes nothing. The
same editor is available later under Settings → Connections → Metadata. The services,
their links and the fallback when each is absent are in
[online-lookups.md](online-lookups.md).

The **Sites** step opens with a **Built-in search service** card before the
form that adds the first search source. The card says that the sites below feed
one service inside Freebootarr and that no Prowlarr or Jackett is required, then
counts the enabled sites, the direct rows, the generic endpoints and the
unavailable rows from `search` above. When a generic endpoint is present it adds
one warning sentence: if that endpoint is a Prowlarr or Jackett feed, stopping
that app stops those rows. It is an explanation, not a setting or a check; the
form follows unchanged, and while the report is still loading the card shows
the copy without inventing zeroes.

The table of configured sites appears only once a row exists, and the form folds
away behind **Add site** so a configured step is not mistaken for a list that
still needs a first entry. A site is a row; the adapter that searches it is
still an *indexer* internally; the split is deliberate. Setup asks for the
site, its name, address and credential
only: protocol and privacy come from the chosen site or its catalogue entry
(`public` for a generic endpoint), and the optional knobs keep their defaults
until they are edited in **Settings → Connections → Indexers**. The list offers the sites this build can
search first and the generic Torznab/Newznab adapters after them. Importing from
an app someone already runs lives on the Discovery step, not here, so there is
one import door rather than two. The step can be skipped; search reports that no
site is configured until one is enabled.

The **Folders** step owns **What do you collect?**, the three
`media.<type>.enabled` switches that used to be their own step. Each checkbox
writes immediately through `PATCH /api/settings` with the note "set from
/setup"; the folder tabs are the enabled types plus **Downloads**, and turning
a type off removes its tab without clearing a stored root. Choosing **Use one
folder for all media** considers enabled types only, so a stale root on a
disabled type cannot decide the layout or be cleared by the switch. When all
three are off the step says that only downloads will be managed and that a type
can be turned back on in Settings → Music / Movies / TV → Library & quality. Setup can still be ready with roots
and a client.

The **Folders** step no longer offers one flat list of every directory. Each
root is chosen in three ways, in this order: a **suggestion row** when a
mounted share looks like the media type, a **browser** that shows one directory
at a time with a breadcrumb, a name filter and *Use this folder* at every level,
and a **typed path** that is validated in context. A folder with hundreds of
children is navigable; when a listing reaches its cap the page says how many it
is showing and how many exist, rather than hiding the rest. The visibility
lists, the vocabulary and the matching rules are in
[path-picker](path-picker.md).

The **Folders** step also offers the shares this server already mounts. A
**From your storage** panel above the pickers names the share behind each
candidate and offers its path for the matching type. Choosing one only fills
the draft in the folder pickers: **Save roots** stays the one writer, so a
suggestion cannot change where the library lives by itself. A readable
read-only library can be chosen for scanning, but cannot be used for writes.
The **Network storage** tab shares the live mount inventory and mount guide
with Storage; it can show mounts even when no folder suggestions remain.
See [storage.md](storage.md) for the distinction.

A discovery scan can be stopped while it runs. The scan button becomes an
enabled **Stop scan** while the sweep is in flight; pressing that same control
aborts the request and the server-side sweep. The server returns no partial
report, but the card keeps the candidates it already received under **Found
before you stopped**, with their actions, so a person can stop the sweep and
still save a service they saw.

While it runs, the card shows what the sweep is doing, in the sweep's own
stages: **Scanning ports** (the backend's own `done / total` port checks) and
**Identifying** (the ports that accepted a connection, and the services found so
far), with the elapsed time. A port that answered without naming a product is
listed once under **Answered, not identified**, never proposed as each service
that happens to share its port.

Every host is asked on every catalogue port — there is no separate liveness
gate, because a gate that knocks on a couple of ports calls a host with a
firewall silent and never asks the port that serves Jellyfin. A host that never
answers any port is reported as **silent**, not as an empty device, and the card
offers **Check N silent hosts** for the exhaustive pass. That pass asks the
silent hosts again with the longer identification timeout — the fast port
window is 300 ms — and the ports of a live host that stayed unknown in the fast
window are retried with the same longer timeout. A port that came back unknown
on a host that answered something is also asked once more in the fast pass,
because a dropped handshake is not a closed port. `POST /api/setup/scan` takes `thorough: true`
for the same pass, `backend: "connect" | "naabu"` and `scanType: "connect" |
"syn"`; the CLI exposes them as `--thorough`, `--backend` and `--scan-type`. The
default backend is the built-in connect scan; `naabu` is the bundled external
scanner. The
results are one table (service, address, status, details, action) in every state,
and each service shows its own icon: a bundled icon when a compatible one ships
with this app (see `packages/ui/public/icons/services/NOTICE.md`), otherwise the
service's live favicon and then a monogram. A finding is
not a dead row: a confirmed candidate carries a **Verified** status and one
**Add** action (a possible one carries **Add** too). The Add panel stores the
integration first, then, when the adapter supports it, reads the server's
libraries and suggests the roots. There is no read-only Connect path: the
service is saved by the action, and a person who does not want it can enter the
folders manually in the next step. The route streams those lines as NDJSON when the
dashboard asks for `application/x-ndjson`; the plain JSON body is unchanged for
the CLI. The target is expanded and capped before the first byte, so a public or
over-wide range is still a normal 400 rather than an error in the middle of a
stream. The same response contract applies to the JSON and NDJSON forms.

The network field does not assume the browser can be asked which subnet it is
on. When this server is deployed on Proxmox or in a container, the passive
signals can only name the container's own network. One **Scan my network**
button therefore does both jobs in one click, and the sentence above it is the
notice — there is no separate consent checkbox:

1. **The router is asked first** when the field is empty or holds only a
   container range nobody chose. The check connects to the fixed list of
   addresses home routers ship with (`192.168.1.1`, `192.168.0.1`, …). The field
   is filled with the best answer, and the click then sweeps **every network the
   evidence supports**: the one the request came from, every network whose
   router answered, and this server's own LAN when it is not a Docker pool —
   deduped and capped by `discovery.max_targets` (3). The server still requires
   `consent: true`, and the click supplies it.
2. **A range the person typed, or one the page proved, is scanned as it
   stands.** Typing is a decision, so the router is not asked to second-guess
   it.
3. **A common home network picker** offers the same addresses collapsed to `/24`
   ranges when nothing answered. It is a shortlist, not a guess. If the only
   range on offer is the container's own network, the click stops after the
   router check rather than spending minutes sweeping a /24 that contains only
   this server.

The text field remains the authority throughout: it is still the only input
when the other two do not fit. The range is the shared
IPv4 field in its network form: an address input and a fixed
`/24` label. This card asks for the network to sweep, so there is deliberately
no one-device choice; typing `192.168.1.1` composes with the prefix and is shown
as `192.168.1.0/24` after blur. A dotted mask is refused; the prefix is fixed by
the mode.

The manual fallback ("I know what I run") lists the probe catalogue rather than
typing a second one. Entries this build cannot configure — Kodi today — are
disabled and explain themselves in a styled hover tooltip, with the same
sentence exposed to screen readers, instead of looking clickable and doing
nothing. Entries that are configurable open the same setup panels the scan
results use: a download client collects its adapter-declared fields and
credential, a media server stores the connection its descriptor declares or
reads its libraries, and a manager opens the import panel. There is no second
generic credential field whose value goes nowhere.

## What the page writes

The write controls use the existing settings and provider routes:

| Step | Route |
| --- | --- |
| Welcome — display time zone | `GET /api/settings`, then `PATCH /api/settings` with `general.timezone` on a first run when the browser reports a zone and the setting has no override |
| Discover | `GET /api/setup/network`, `POST /api/setup/network/detect`, `GET /api/setup/discoverable`, `POST /api/setup/scan`, `POST /api/setup/libraries` |
| A detected manager | `POST /api/setup/import/arr` with `dryRun: true`, then `false` |
| A discovered media server | `POST /api/integrations`, then `POST /api/integrations/:id/test` |
| External lookups | `PATCH /api/settings` with `lookups.tmdb_api_key`, `lookups.acoustid_api_key` and `library.fingerprint` |
| What to collect | `PATCH /api/settings` with `media.<type>.enabled`, read through `GET /api/media` |
| Folders | `POST /api/setup/verify`, then `PATCH /api/settings` with the changed shared or per-type roots |
| Folders — already-mounted shares | `GET /api/setup/storage/suggestions` — read-only: it names a mounted share and writes nothing; the chosen path is written by **Save roots** through `PATCH /api/settings` |
| Folders — Network storage inventory | `GET /api/storage/mounts/visible` — app-visible SMB/NFS mounts, independently of saved devices or suggestions |
| Folders — browsing | `GET /api/setup/folders` — read-only, one directory at a time, with a search and a reported truncation; the chosen path is written by **Save roots** through `PATCH /api/settings` |
| A client | `POST /api/providers` (`kind: "download-client"`), then `POST /api/providers/:id/test` |
| A site | `POST /api/providers` (`kind: "site"`), then `POST /api/providers/:id/test` |

There is therefore no `setup apply` command either: the headless sequence is
`setup status`, `setup network`, `setup detect`, `setup scan`, `setup libraries`,
`setup import preview`, `setup import`, `media list`, `settings set`,
`setup client-paths`, `providers add`, `providers test`. A second write path
over those routes is exactly what the repository's "one HTTP client, one write
path" rule forbids, and a command that bypassed the API would be a second
implementation.

Checks are read on entry, after configuration changes, and on **Refresh
checks** in the review. Nothing polls.

## What the page builds, and what it deliberately does not

The five steps are all built. **Which media types to run** is step 2: it writes
`media.<type>.enabled` through `PATCH /api/settings`, and `GET /api/media`
reports each type's switch, domains and counts. It shipped with the media-scope
group, so it no longer belongs in the absent list.

The *arr import is the one step that reads another app rather than only writing
here. It has its own route because it composes several writes and needs the
old app's key; it is not a second generic write path. What it leaves behind is
named in the preview, so a quality profile
or a naming template does not silently disappear with the connection.

An absent capability is absent. A greyed-out control with no reason teaches a
reader that the feature exists and is broken, which is worse than a page that
names the gap and its blocker. The manual picker keeps this rule: an entry it
cannot configure stays disabled **and carries the blocker in a hover card on
its own row**, so "Kodi is recognised but has no transport yet" is one hover
away rather than inferred from a checkbox that does not respond.

## Where the page's writes go

Most cards write through routes that already existed — `PATCH /api/settings`
for the roots and the media switches, `POST /api/providers` for a client or a
site. The discovery card is the exception and it is deliberately narrow:
`POST /api/setup/scan` probes the LAN, `POST /api/setup/libraries` asks a
media server for its roots, and `POST /api/setup/client-paths` derives a path
mapping from a client's own save path. Each has a matching command (`setup
scan`, `setup libraries`, `setup client-paths`), so the same sequence runs from
a terminal. The claim that the page had no write path of its own stopped being
true when the discovery card landed.

## Scoped destinations

The root form loads the persisted leaf values. A blank per-media root clears its
override and uses the shared fallback. Preflight checks the supplied scoped
destinations along with the shared candidates; CLI callers can use
`setup verify --media-root movie=/path`. Readiness checks the effective roots of
enabled media, and polling maps the downloader's reported save path before
planning placement into the decision's media destination.

When you verify a download folder together with shared or per-media library
folders, Freebootarr warns about each library folder on a different mount. It
will copy files there instead of hardlinking them, even if the mounts are on the
same disk. To allow hardlinks in Docker, mount one parent folder (for example
`/srv/media:/media`) and pick subfolders such as `/media/downloads` and
`/media/music`.

**Reading is the bar, not writing.** Scanning and adopting a library only read
it, so a read-only library root passes the preflight and is reported as a
warning instead: the sentence names this server's uid/gid, the folder's owner
and its mode bits, and says that organise and tag repair will refuse until the
server's user can write. That is the diagnosis a permission refusal needs, and
it is the same sentence in the dashboard and in `setup verify`.

A root that cannot be read at all is a refusal, with the same two identities:

```text
cannot be read by the server's user: this server runs as 1000:1000; the fold
is 2000:2000 mode 0770. Give that user read access — add uid=/gid= to the mount,
add it to a group the folder grants, or relax the folder's mode
```

The three fixes are the mount's own options, the group the container joins, and
the folder's mode. Freebootarr never picks one for you and never changes a
mount.

The warning does not block Save roots or make an otherwise successful preflight
fail. The CLI shows the same warning; `--json` returns it in `warnings`, separate
from `problems`.

```sh
freebootarr setup verify --download-root /downloads --library-root /music
```
