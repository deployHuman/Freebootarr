# Storage: mounted locations, file servers and setup

**Storage → Available to Freebootarr** lists SMB and NFS mounts from the app's
own mount table, including mounts set up outside the wizard. It shows the
network source, the path to use in Freebootarr, the kernel mount mode and any
configured folder on that mount. **Browse** opens the same folder browser as
setup, without choosing or saving a folder. Unconfigured mounts with a suggested
purpose also offer **Use for …** (saving that purpose's root through
`PATCH /api/settings` and rechecking) and **Settings**, a link to the exact
folder row. **Recheck mounts** rereads the
table; it does not scan the network or probe writes. **Check access** on a row
checks read and write permissions as the app user without creating a file.

**File servers & shares** is a discovery snapshot. A NAS export such as
`/mnt/storage/Dump` is a path on the NAS, not an app path. An entry **Listed
without sign-in** says how discovery obtained its name, not whether guest can
mount it or write to it. A match needs a known host/address and the same
protocol and share: SMB names are case-insensitive and `//host/Dump/subdir`
matches the SMB `Dump` share; NFS compares the export path, not its last
segment. A mount can be visible without any matching saved device. A share
not visible in Freebootarr might still be mounted on the Docker host. No host
mount list or Docker socket is required or queried.

**Mount a share** uses the same guide as Setup → Folders → Network storage.
An unconfigured mount can show **Suggested: Music** (for example, for
`musik`), based on the share or app folder name. A suggestion by itself never
assigns a folder or changes **Used by**; the Storage row's **Use for …** button
is the explicit write. Setup uses the same name matching
but ranks one pick per purpose instead of suggesting a role for each mount.

## What `/proc/mounts` gives

| Field | Content | What the join keeps |
| --- | --- | --- |
| source | the server and share, or a device | `source`, and a parsed `share` when the filesystem type is a network one |
| target | where the kernel mounted it | the candidate's `path` and `mountTarget` |
| fstype | `cifs`, `nfs4`, `ext4`, `overlay`, … | `fstype`, and the test for whether a share can exist at all |
| options | the kernel's comma list | `ro`, `rw` or `unknown` in the inventory; raw options aren't published |
| dump, pass | historic bookkeeping | dropped |

A line with fewer than four fields is truncated or foreign, and a target that
does not decode to an absolute path cannot be a path here; both are dropped. The
parser never throws, so one odd line loses that line, not the read.

`/proc/mounts` predates quoting: a source or target containing a space, tab or
backslash arrives as three octal digits (`\040`, `\011`, `\134`). Comparing that
escaped form to a path a person typed can never match, so the decode lives once,
in `storage/mounts.ts`. The root listing and the share join therefore cannot
disagree about the same line. Only a three-digit octal escape is decoded; a
literal backslash followed by anything else is left alone, which is what lets a
Windows-spelled `\\host\share` reach the parser intact.

The filesystem types a share can arrive as are an explicit list: `cifs`, `smb3`,
`nfs`, `nfs3`, `nfs4`. Any other type has no share. A `cifs` source that is not a
UNC path is a malformed entry, not a share.

The listing drops `/proc`, `/sys` and `/dev` by target, not by filesystem type,
because Docker Desktop reports a bind mount as `tmpfs` and a type-keyed rule
would hide the volumes a person mounted on purpose. It also adds one level of
child directories to each candidate. A child is not a mount, but it inherits its
parent's `source`, `fstype` and `share`; that inheritance is what lets a child
directory under an SMB share still be matched by the share it lives on.

## What a share source looks like

| Protocol | Source spelling | The share | Example |
| --- | --- | --- | --- |
| SMB | `//host/share`, or `\\host\share` as Windows spells it | the first non-empty segment after the host | `//192.168.1.71/Filmer` is host `192.168.1.71`, share `Filmer` |
| NFS | `host:/export` | the export path itself | `192.168.1.71:/mnt/storage/Dump` is host `192.168.1.71`, name `/mnt/storage/Dump` |

- A mount of a directory inside an SMB share still names the share:
  `//host/Filmer/sub/dir` yields `Filmer`. A host with no share segment is not a
  share.
- An NFS export keeps its path, so `/mnt/storage/Dump` stays the name; trailing
  slashes are noise, but the root export really is `/` and keeps that name. An
  empty export is not a share.
- The difference matters for matching. An SMB name is already the last word,
  while an NFS name is a full server path, so the ranker reads a purpose from the
  export's last segment: `/mnt/storage/Musik` is read as `Musik`.
- A local filesystem — `ext4`, `overlay`, a bind mount of a disk — has no share.
  A local disk named `Filmer` can never become a mounted-share suggestion,
  however it is named.

## A name is a suggestion, not a decision

The token table is mixed-language on purpose: a homelab's share names are.

| Purpose | Tokens |
| --- | --- |
| music | `music`, `musik`, `musikk`, `musique`, `audio`, `ljud` |
| movie | `film`, `films`, `filmer`, `filme`, `filmen`, `movie`, `movies`, `cinema`, `kino` |
| tv | `tv`, `serie`, `serier`, `serien`, `series`, `show`, `shows` |
| download | `download`, `downloads`, `dump`, `dumping`, `complete`, `completed`, `incomplete`, `nedladdning`, `temp`, `tmp` |

The name is case-folded, and runs of anything that is not a letter or digit
become a separator, so `TV-Shows` reads as `tv shows`. A whole name that is a
token is decisive on its own. Otherwise every word must be known and the words
must agree:

- **An unknown word blocks the guess.** `Filmer backup` and `music videos`
  suggest nothing. Ignoring the unknown word would turn a mixed folder into a
  music root.
- **Two purposes in one name are ambiguous, not a coin flip.** `Musik Filmer`
  suggests nothing.
- `MovieClips` is one word after normalisation (`movieclips`) and is not a
  token; a name spelled `movie clips` fails on the unknown `clips`.
- The share name is asked before the path's last segment. A share named
  `Shared` suggests nothing by itself, but a child directory named `movies`
  under it can still be suggested by its path name.

Names that are deliberately not media roots include `Photos`, `Backups`,
`install`, `homes` and `video`. A share named after one of them yields no
suggestion; adding a word to the table is a decision, not a fallback.

## The ranking

A candidate must have a parsed share and must not be ephemeral. Among the
remaining candidates, the score is:

| Evidence | Points | Why it counts |
| --- | --- | --- |
| the mount is writable | +2 | it can support workflows that need to write |
| the purpose came from the share name | +1 | the share itself was named after the purpose |
| the candidate is a mount, not a child | +1 | a volume outlives the container; a child lives inside one |

The maximum is four. Equal scores are decided by the shorter path, then by the
path alphabetically; input order never decides the winner. A writable path-name
match with no mount credit therefore ties a read-only share-name mount, and the
shorter path wins. The answer exposes `matchedBy`, `writable` and `mountTarget`,
so the ranking can be read back from the row.

- **One suggestion per purpose.** The folders step asks one question per purpose,
  so two rows of "Movies" would be a puzzle. Suggestions come out in the folders
  step's order — Music, Movies, TV, Downloads — whatever order the mount table
  has.
- **A read-only mount is labelled, not silently dropped.** The row carries
  `readOnly: true`, and the CLI calls its status `read-only`. The wizard lets a
  readable read-only library be chosen for scanning and adopting files; write
  operations are refused.
- **`mountTarget` is the deepest mount at or above the suggested path** in the
  same candidate set. A child under `/mnt/nas` reports `/mnt/nas`, so the
  person sees the volume the child lives on.
- **The reason is part of the answer.** A writable row reads `Filmer on 192.168.1.71 is mounted at /mnt/nas/Filmer and looks like your Movies folder.` A read-only row explains what the mount permits.

`writable` on a folder suggestion is an advisory access check; `rw` in the
inventory is a mount option, not proof of write access. **Save folders** runs
`POST /api/setup/verify` before any setting is saved. For paths that report as
writable, that preflight creates, reads and removes a probe file. It reports a
read-only library with a warning instead of requiring a write probe.

## The three refusals

| Refusal | What it means | What remains |
| --- | --- | --- |
| no share | the mount is local, or a network type whose source is not a share — a `cifs` source that is not UNC, an NFS source with no export | nothing; the path is still a candidate in the root picker, but it is not offered as a *share* |
| ephemeral | the path is in the container's writable layer, which survives a restart but not a recreate | nothing; the root picker still marks it container-only, with its warning |
| an explicit per-purpose root | `media.<type>.library_root` or `import.download_root` is already set | the purpose is not asked about again; that setting is the decision |

Two details keep the third refusal honest:

- A blank value is absent, not a path that happens to dislike spaces.
- `import.library_root` is a default for every type, not a decision. A value
  equal to it does not suppress a suggestion; offering a better per-type path is
  the point. Only a per-type root that is set and differs from the shared root
  counts as explicit.

A name with no known token is not one of these refusals; it is simply not a
guess.

## What it looks like on a real network

Read-only and unauthenticated, a TrueNAS at `192.168.1.71` and a Synology at
`192.168.1.126` named their shares without a credential; the join does not ask
for one either. The rows below are acceptance examples.

| The mount line says | The join suggests | Why |
| --- | --- | --- |
| `//192.168.1.71/Filmer` at `/mnt/nas/Filmer` | Movies, by share name | `Filmer` is a movie token |
| `//192.168.1.71/Musik` at `/mnt/nas/Musik` | Music, by share name | `Musik` is a music token |
| `//192.168.1.71/Serier` at `/mnt/nas/Serier` | TV, by share name | `Serier` is a TV token |
| `//192.168.1.71/Dump` at `/mnt/nas/Dump` | Downloads, by share name | `Dump` is a download token |
| `192.168.1.71:/mnt/storage/Dump` | Downloads, by share name | the export keeps `/mnt/storage/Dump`; its last segment is `Dump` |
| `//192.168.1.71/Photos` | nothing | unknown words block the guess |
| `//192.168.1.126/music` | Music, by share name | the Synology share name is a token |
| `//192.168.1.126/video` | nothing | not a token; a child named after a purpose can still speak |
| `192.168.1.126:/volumeN/Archive` | nothing | the export keeps `/volumeN/Archive`; `Archive` is unknown |

`/volumeN/` is the Synology volume shape. A real volume number produces a
host-specific path that the repository's drift check refuses in a tracked file,
so the placeholder is deliberate.

A real host mounts four CIFS shares from the TrueNAS in exactly the form the
parser reads: `Musik`, `Filmer`, `Serier` and `Dump` under `/mnt/nas`.
Docker Desktop on that host refuses a bind mount of `/mnt/nas`, so a container
may not see a mount the host has. The suggestion is only as good as the mount
the server can see; the wizard does not pretend it can mount a share.

## The storage pass inside a scan

`POST /api/setup/scan` with `includeStorage` runs two independent questions per
host: the app probes and the storage probes. They run **concurrently**, and each
answer is streamed the moment it exists:

| Tick | Carries | When |
| --- | --- | --- |
| app | `candidates`, `answers` | as soon as that host's app probes finish |
| storage | `storage` | when that host's storage probes finish, as a second tick for the same host |

The split is a contract, not an optimisation. A device is a device row, not a
port row, so neither half may hold the other's answer: a NAS is named while the
services are already on screen, and a host whose app ports were silent is still
looked at. The route never coalesces a tick that names a device — only an empty
one. The report at the end carries both lists, so a client that ignores the
stream still gets the whole answer.

### The scan records what it confirmed

The scan is read-only unless the caller asks it to record:

| Request field | Effect |
| --- | --- |
| `includeStorage` omitted | no storage pass, nothing named |
| `includeStorage: true` | the pass runs; the answer names devices and writes nothing |
| `includeStorage: true, persist: true` | every `confirmed` device is upserted into `storage_devices` |
| `persist` without `includeStorage` | 400 — recording has nothing to record, and a silent no-op would read as "found nothing" |

Why it writes at all: a row is an inventory fact — host, vendor, share names,
evidence — with no secret and no behaviour. Asking for a click to keep it made
the wizard's Discovery card explain a distinction nobody needed, and the row was
never read by anything the wizard did. What keeps the default honest:

- **only `confirmed` candidates are written.** A `possible` is one signal; a row
  should mean "this is a device", not "something answered".
- **identity is the SMB `ServerGuid`**, so a rescan updates the row at a new
  address instead of adding a second one. A device with no observed GUID falls
  back to the row id the store slugs from vendor, name and host.
- **a refusal is counted, not fatal.** An archived row or an invalid field is
  that candidate's problem; the scan still answers, and `recorded.refusals` names
  the first three.
- **the consent sentence says so.** The setup scan form reads *a file server it
  confirms is recorded, so the Folders step can offer it; nothing is mounted*,
  and the Storage page's own scan says the confirmed device is recorded below.
  Neither mounts anything.
- **it can be undone without a database.** `DELETE /api/storage/:id` archives the
  row; the next scan that finds the device records it again.

The answer gains `recorded: { saved, names[], refusals? }` — `saved` counts the
rows the store accepted, which is the only number worth printing. The CLI asks
for the same thing with `setup scan --storage --save`, and because it can write,
`commands --json` now lists `setup scan` as mutating; the global `--dry-run`
still sends no request at all.

## The route and the CLI

`GET /api/setup/storage/suggestions` answers `{ suggestions: [...] }`, one row per
purpose it could guess.

| Field | Meaning |
| --- | --- |
| `purpose` | `music`, `movie`, `tv` or `download`; the setting the row would fill |
| `path` | the container path a person would choose |
| `source` | the kernel's source spelling, `//host/share` or `host:/export` |
| `share` | `{ protocol: "smb" \| "nfs", host, name }` — the identity the mount line carried |
| `mountTarget` | the deepest mount at or above `path` |
| `writable`, `readOnly` | the write check and its inverse, so a row can say which it is |
| `matchedBy` | `share-name` or `path-name` |
| `reason` | the server's own sentence; the CLI prints it rather than a second opinion |

```json
{
  "suggestions": [
    {
      "purpose": "movie",
      "path": "/mnt/nas/Filmer",
      "source": "//192.168.1.71/Filmer",
      "share": { "protocol": "smb", "host": "192.168.1.71", "name": "Filmer" },
      "mountTarget": "/mnt/nas/Filmer",
      "writable": true,
      "readOnly": false,
      "matchedBy": "share-name",
      "reason": "Filmer on 192.168.1.71 is mounted at /mnt/nas/Filmer and looks like your Movies folder."
    }
  ]
}
```

The route's contract is the read contract of `/api/setup/roots`: no scan, no
network, no mount, no write. It reads `/proc/mounts` and the configured roots,
and two reads return the same body while writing no setting. `GET` is the only
method; another method is a 405 with `Allow: GET`. The share identity comes from
the mount line, not from a saved device — there is no device record to look up
yet — and the configured roots are only used to suppress a purpose.

The CLI is the same route with a table and the stable JSON envelope:

| Command | Endpoint | Mutates | Human output | `--quiet` | Empty answer |
| --- | --- | --- | --- | --- | --- |
| `freebootarr setup storage [--json]` | `GET /api/setup/storage/suggestions` | no | table `purpose path source status`, where status is `writable` or `read-only` | `purpose=path` per row | "nothing mounted looks like a library; a NAS that is not mounted yet is what `setup scan` finds." |

`--json` prints `{ "ok": true, "data": { "suggestions": [...] } }`, the envelope
every command uses. `commands --json` lists `setup storage` as a non-mutating
command with no arguments. The CLI never opens the database: it calls the API
with `--api-url` and `--api-key` (or `FREEBOOTARR_API_KEY`).

The wizard's **From your storage** panel reads the same route. **Use for …**
fills the matching folder draft; it writes nothing. **Save folders** is still the
one writer, through `PATCH /api/settings`, so a stray click cannot change where
the library lives. Each folder tab shows only its own purpose's rows
(`purpose`), because four rows in five places is the same list printed five
times. The Settings page renders the same panel below every folder setting,
filtered by that setting's purpose; `import.library_root` is shared and labels
the action **Use this share**. Choosing there fills the Settings draft, and the
page's Save is still the one writer.

The Folders step shows **Network storage** when there are visible mounts or
discovered devices, during a scan, or when storage couldn't be checked.
It uses the same inventory and mount guide as `/storage`, even when every share
is mounted or no folder suggestion remains. Discovery links to it.

## How a device is shown

Two screens list a device — the Folders step's **Network storage** tab and
`/storage` — and both read their presentation from
[`ui/lib/storage-view.ts`](../../packages/ui/lib/storage-view.ts), because two
copies of a label is how `Synology · Synology DSM` happened.

| Part | Rule |
| --- | --- |
| mark | `public/icons/storage/<vendor>.svg` when the vendor's own asset has a licence this project can combine with; a two-letter chip otherwise |
| brand line | the product when it repeats the brand (`Synology DSM`), else both (`TrueNAS · SCALE`) |
| shares | a protocol breakdown before anything is opened: `9 SMB · 4 NFS`, biggest first then SMB → NFS → WebDAV |
| details | a disclosure: every share with its protocol and how it admits a reader, the evidence that named the device, its addresses and its `ServerGuid` |

The icons follow the same rule as the [service icons](../../packages/ui/public/icons/services/NOTICE.md):
the vendor's own mark, used to identify the box the scan found, with its source
and licence recorded in
[the storage notice](../../packages/ui/public/icons/storage/NOTICE.md).
**Synology ships no bundled mark** — no repository or distribution carries the
DSM logo under a verifiable licence — so its row draws a `SY` chip beside the
vendor name in text. `file-server.svg` is this project's own drawing. When a
mark exists the row shows the image; when the file 404s, the chip is the
fallback, so a broken asset never leaves an empty square.

## The device, once it is found

A scan is a snapshot; a recorded device is a row. `storage_devices` (baseline schema) holds one row per device, the share list as JSON, the evidence that named
it, the confidence, `last_seen_at` and, once a person set it up, `mount_json` —
the environment, style, host and container paths, the auth **kind** and the share
it was planned for. There is no credential column; an anonymous session is a
public session and a browse sends a secret it never stores.

Identity, not address: a live SMB `ServerGuid` updates the row at its new host
instead of inserting a second device. A forgotten device is archived and never
clears a root.

### Routes

| Route | Answers |
| --- | --- |
| `GET /api/storage[?includeArchived=1]` | the saved devices, each with its planned path's `mountState` (`mounted`, `missing`, `unknown`); `unknown` means no plan |
| `GET /api/storage/mounts/visible` | `{ mounts }`, each with `path`, `source`, `share`, `mode`, `usedBy` and any discovered share `matches`. `suggestedPurpose` is optional and present only for unconfigured mounts with a name match. Returns 503 if the mount table can't be read. |
| `GET /api/storage/mounts/check?path=…` | the exact mount's mode, app UID/GID, read/write access, and copyable Docker diagnostics; `mode` and `access` are `null` if there is no mount at that path. `deployEnv` is the optional mode setting for the supplied deploy file's three library binds |
| `GET /api/storage/:id` | one device |
| `POST /api/storage` | save a discovered device; a bad field is a 400 naming it |
| `POST /api/storage/:id/refresh` | re-probe the saved host and update the snapshot |
| `DELETE /api/storage/:id` | archive; idempotent; no root is touched |
| `GET /api/storage/:id/mount-plan` | the generated bundle, or one file as an attachment |
| `POST /api/storage/:id/browse` | one-shot authenticated list (Synology account, TrueNAS API key) |

The CLI mirrors the routes (`storage mounts|check|list|show|add|refresh|forget|browse|mount-plan`).
`storage mounts --json` returns the inventory in the standard envelope; `--quiet`
prints only app paths. `storage list` still lists device snapshots. **Forget**
archives a device without changing mounts; a scan can list it again. A device
that did not list shares can still be used with a manually entered share name.

An unconfigured mount with a suggested purpose is actionable in Storage: **Use
for Music** (or Movies, TV shows, Downloads) saves the mount path as
`media.<type>.library_root` or `import.download_root` through
`PATCH /api/settings` and rechecks the inventory, and **Settings** links to the
exact row. The wizard's Network storage tab shows the same inventory without the
assignment button.

The page also runs the storage scan itself (**Find file servers**): the same
consented sweep with `includeStorage` and `persist`, the service findings
hidden, every storage device it named listed with its confidence and share
count, and the saved device list reloading as each confirmed row is recorded.
Possible devices are shown but stay unsaved, and the empty-state result says
that no file server answered.

## The mount bundle

Freebootarr does not mount shares. Instead the guide generates the
operator's half: a Compose override, an `fstab` line (Linux only), a
`docker run` script, a Proxmox `pct set … -mpX` line for an LXC, a credentials
file template, `check-mount.sh` for every bind style, and a `README.md` with the
environment's own steps. The script checks the host path, the Linux mount table
and fstab where they apply, then performs the decisive test: a throwaway
`docker compose run --rm --no-deps -v <host>:/probe:ro <service> test -d /probe`.
It separates “the host mounted it” from “the daemon can see it”, which is the
Docker Desktop and remote-daemon failure the generated files alone cannot detect.
A plan generated inside Docker Desktop also warns that it is a trial, not a
long-running library server, and that its File-sharing list exposes every added
host folder to containers that can mount it. Grant write access only to folders
Freebootarr manages, and move to a Linux host or NAS for permanent use. `uid=101000`
is written where an unprivileged LXC maps container `1000` to host `101000`.

Open **Mount a share** in Storage or **Set up mounting…** in the wizard.
Choose a listed SMB or NFS share, or enter its name/export manually if it
wasn't listed. Select where Docker runs, whether the host already mounted the
share, and the access mode. **Read/write** is the default for a managed
library: importing downloads, organising media, and writing NFOs or artwork
beside files require it. **Read-only** is for scanning, browsing, and adopting
existing files. The dashboard artwork cache is separate and does not need
writable media mounts. Writing metadata beside files is
opt-in. A read/write request
cannot grant NAS access or make an existing host mount writable. A known
read-only export refuses a read/write plan.

For a new SMB mount with an account on Linux or Proxmox, enter the NAS username
and optionally its domain. The host's `mount.cifs` reads a per-mount credentials
file. Fill in the real password in that file **on the host** and restrict it to
mode `0600`; Freebootarr never receives it. Docker's local volume driver does
not read `mount.cifs` credentials files, so account plans use a host mount
plus a bind. For a folder already mounted, the guide only creates the bind
instructions, and credentials remain managed by the host. Docker Desktop
and NAS hosts use this existing-folder workflow.

Use **Advanced paths and permissions** to override the suggested paths and
container IDs. The guide refuses invalid paths, a bind under `/data` or
overlapping a configured root, and an existing-folder bind without a host path.
**Generate instructions** shows host steps, then previews/downloads. Apply
them on the named machine. A plain restart does not apply changed Compose
configuration; run `docker compose up -d` with the override, then **Recheck mounts**.
The CLI accepts the same options, for example:

```sh
freebootarr storage mount-plan nas-1 --share Movies --protocol smb --manual \
  --environment linux --style host-mount --container-path /media/movies \
  --mode rw --username media
```

`--manual` allows an SMB name or NFS export the saved host did not list.
`--existing --host-path …` generates a bind without editing fstab. The HTTP
equivalents are `protocol`, `manual=1`, `existing=1`, `hostPath`, `mode=ro|rw`,
`username` and optional `domain`. Omitting `mode` preserves the API default
(read/write unless the share is known read-only). Plans and rechecks write no
settings or device records.

## Check access after mounting

Select **Check access** beside an existing mount, or **Check access after
applying** at the end of the guide. It reads the app's mount table before
checking permissions for that exact mount target. If a bind disappeared but
left an ordinary directory behind, that directory is not checked. An exact
local bind can also be checked from the guide even when its filesystem does
not identify the NAS protocol.

The check uses the same `setup.folder_timeout_ms` bound as the folder
browser. It distinguishes a read-only mount from a read/write mount whose NAS
or folder permissions deny access. A timeout is not a permission denial, and
**Allowed** for write permission is not proof that a real write will succeed.
The check neither creates a test file nor changes any mount. Leave libraries
read-only when Freebootarr only needs to scan them.

The inventory shows a green **Read/write** badge for a read/write mount,
not for a successful write test. **Check access** automatically checks
Freebootarr's read and write permissions and keeps that result visible in
the modal. A passing permission check stops there; a read-only result marks
**App access** checked and offers **Host check** as the next step.
**Copy host diagnostic command** runs the same check as the downloaded
`check-storage-access.sh`: Docker's bind settings, host mount mode when
`findmnt` and the container's mount table can verify the same filesystem
device on the host and in the container, then access as the app user. If
it reports a read/write host mount (`rw`) and a read-only Docker bind, the
bind is the restriction. Host mount mode alone does not prove that the NAS account
or the app can write to the folder.

Select **I already ran it** and paste the full diagnostic output or just
the JSON from the `Guide report` line. Freebootarr reads that report in the
browser, checks that the folder and mount mode match the web check, then
shows the relevant next step. It does not execute pasted text or send it to
the server. The downloaded check captures the app's configured filesystem
timeout when generated. Run a fresh diagnostic after changing that setting.
Older reports did not verify the backing mount and cannot recommend a fix;
regenerate the command to get a current report.
Paste the output, not a command, Compose file, or `.env`. A Docker socket
or missing Compose file error is a failed diagnostic, not a mount result.

For a host mount that reports `rw` and a Docker bind that reports `ro`,
choose the deployment and, if offered, the Compose file you use. With the supplied
[`compose.yaml`](../../compose.yaml), set the matching
`FREEBOOTARR_MOVIES_MODE`, `FREEBOOTARR_MUSIC_MODE`, or `FREEBOOTARR_TV_MODE`
to `rw`. Each defaults to `ro`; `/downloads` is unchanged.

- **Dockhand or Git auto-deploy:** copy the mode setting into the stack's
  environment overrides. Do not edit the checkout or commit private paths
  or credentials.
- **Manual Compose:** copy or download `storage.env`. Merge the line into the
  deployment environment file outside the checkout and pass that file using
  `docker compose --env-file … up -d`. Keep existing
  settings; this file is a snippet, not a full replacement.
- **Custom Compose or Docker run:** edit the existing bind in the active
  deployment rather than using these template-specific variables.

These are inputs to Compose interpolation, not variables to set inside the
container. Redeploy the stack to recreate the container, then **Check again**.
There is no need to remount the NAS solely to change the Docker bind.

Run either diagnostic from any directory on the machine running Docker
(the guest if Docker is inside a Proxmox VM or container). A remote Docker
client or Desktop VM may not see the same filesystem. The check verifies
locality using the kernel boot ID or the full Docker container ID in the
running process's host cgroup. The cgroup check handles LXC guests that
virtualize their boot ID. If locality or the backing device can't be verified,
the host mode stays unknown.
No Compose file is needed. Unlike the guide's preflight
`check-mount.sh`, this diagnostic doesn't start a test container.

The host commands need permission to access the Docker daemon. If Docker
reports `permission denied` for `/var/run/docker.sock`, users who already
have sudo access can select **Copy host diagnostic with sudo** under
**Troubleshooting details**, or run the
downloaded script with `sudo sh ./check-storage-access.sh CONTAINER_NAME`.
Otherwise ask the Docker host administrator. The web **Check access** button
does not need Docker socket permission and still reports the app's access.

```sh
freebootarr storage check /movies --json
freebootarr storage check /movies --script > check-storage-access.sh
sh ./check-storage-access.sh freebootarr
```

If Freebootarr can identify its Docker short ID, the copyable command and
script use it by default. If you see `CONTAINER_NAME` or the container has
been recreated, use `docker ps` to find the current name or ID. Substitute
it on the first line of the copied command, or pass it as the script's first
argument. To correct a read-only bind, change just that mapping in the
active deployment configuration, recreate the container, then choose
**Check again**.

## What this does not do yet

- **Join a media server's library paths to a share.** `POST /api/setup/libraries`
  still reports what the media server says; matching those paths to a saved
  share's export is the remaining item of plan §2.
- **Mount anything.** A generated plan is text and a download; the operator
  applies it.

The mount join's acceptance evidence and refusals are recorded above.
