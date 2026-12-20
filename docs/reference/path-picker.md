# The folder picker: one level, filtered, searchable

How the setup wizard answers "where should this library live" without handing
someone a 617-entry list. Use the explorer to browse mounted locations, choose
a suggested share directly, or type a path the browser cannot see.

## Why it changed

Measured on a workstation before the change:

| Fact | Value |
| --- | --- |
| Entries `GET /api/setup/roots` returned | 617, all in one `<select>` |
| Folders on the `Filmer` share | 340, of which the route returned 50 |
| Folders on `Musik` | 503, of which 50 |
| Drill-down available | one level; a child listed nothing |

Two defects, not one: the list was enormous **and** the cap silently hid
folders 51–503. A person could not reach a film beginning with "S" without
typing it.

## The three parts

1. **The browser** — `GET /api/setup/folders` answers **one directory at a
   time**: the origin list when no `path`, that directory's children when there
   is one. Browse with **Back**, **Up**, and the address bar. **Quick access**
   links to mounted locations and the saved folder; on a phone, open it with
   **Places**. The name filter runs before the listing cap is applied, and
   **Folder options** holds the system-folder toggle. The folder list scrolls
   independently of the footer, where **Use this folder** selects the open
   directory. Browsing alone never selects.
2. **Suggested shares** — `GET /api/setup/storage/suggestions` names a mounted
   share that looks like a library (`Filmer` → Movies) in any of 27 languages.
   Accepting a suggestion fills the draft without browsing.
3. **A typed path** — click the current breadcrumb or **Edit folder path**,
   type or paste an absolute server path, then press Enter or **Go** to open
   it. Escape cancels the edit. If the server cannot list that path, the footer
   warns that it was not verified and offers an explicit **Use typed path**
   action. Leaving the field never chooses the typed path.

Choosing a folder fills an unsaved draft, shown separately from the saved path.
**Save folders** applies it only after `POST /api/setup/verify` checks
writability.

## One picker per destination, one tab each

Five copies of the same browser on one page is unreadable, and the first attempt
proved it: the Folders step printed the origin list once per purpose, plus a
grid of quick-path chips that still offered `/boot/efi` and `/run` — the folders
the browser deliberately hides. The step now shows **tabs**, one destination at
a time, each with a single full-width picker:

| Tab | Setting it fills | Suggestion shown |
| --- | --- | --- |
| `Network storage` | nothing — it is not a picker | visible SMB/NFS mounts, discovered file servers and the shared mount guide |
| `Downloads` | `import.download_root` | the `download` rows |
| `Music`, `Movies`, `TV shows` | `media.<type>.library_root` each | that type's rows only |
| `Shared folder` | `import.library_root` | none — a hint says how to get per-type suggestions |

`Network storage` is first when there are visible mounts, discovered devices, a
scan in progress or a storage error to show. It uses the same inventory and
guide as Storage and writes no setting. **Browse** there starts the folder
browser at the mount path without offering **Use this folder**. Assigning a
path remains the job of the destination tabs.

The tabs follow the enabled media types, so a disabled type is not a tab. **Use
one folder for all media** swaps the per-type tabs for the single
`Shared folder` one; it is the only control that changes which settings are in
play, and it carries rather than discards:

- **To shared:** the first per-type path already chosen becomes the shared
  folder, and the per-type settings are cleared, so one path is not stored twice
  with two meanings.
- **To separate:** every enabled type with no folder of its own is seeded from
  the shared folder, so nobody starts on a blank tab.

The layout starts from what is stored — per-type when any type has its own
folder, shared only when the shared key is the one in use — and a fresh install
starts per-type, because that is where a suggestion lands.

The share protocol appears as plain metadata; warnings such as **Read-only**
are distinct. The first breadcrumb reads **All places**, because it is the
origin list and not a directory called Storage.

## The same picker in Settings and Storage

The five folder settings publish `kind: "path"` so the generic Settings page
does not guess from the key: `import.download_root`, `import.library_root` and
`media.<type>.library_root` for each enabled media type. Each starts collapsed
as a compact summary: the saved folder (or **No folder chosen**), the unsaved
draft and root warnings, with a **Choose folder** / **Change folder** button.
Pressing it expands the same `RootPicker` / `PathBrowser` as the wizard, opening
at the saved or selected folder, plus the mounted-share suggestions for that
setting's purpose. `import.library_root` is shared, so it lists every suggestion
and each button reads **Use this share**; a per-purpose root reads **Use for
Music** and friends. Choosing a suggestion or a folder collapses the editor back
to the summary. Choosing either only changes the Settings draft; the page's Save
sends the ordinary `PATCH /api/settings` write.

On `/storage`, an unconfigured mount with a suggested purpose offers the same
choice as a button (**Use for Music**) that writes `media.music.library_root` (or
`import.download_root` for Downloads) through `PATCH /api/settings` and rechecks
the mount inventory, beside a **Settings** link to that exact row. The wizard's
Network storage tab keeps the inventory read-only: it passes no assignment
action, because assigning a path remains the job of its destination tabs.

## The filtering list — `packages/core/src/setup/path-filters.ts`

One file, imported by the listing and the specs, so a rule cannot be added in
one place and forgotten in the other.

| Constant | Holds |
| --- | --- |
| `HIDDEN_ORIGIN_PREFIXES` | `/proc /sys /dev /run /boot /usr /bin /sbin /lib* /etc /var /root /home /Users /opt /snap /tmp /data` |
| `KEPT_ORIGIN_PREFIXES` | `/mnt /media /srv /volume` — kept wins over hidden |
| `NOISE_DIRECTORY_NAMES` | `lost+found`, `@eaDir`, `@Recently-Snapshot`, `@tmp`, `#recycle`, `#snapshot`, `$RECYCLE.BIN`, `System Volume Information` |

Three properties make it safe:

- **Hidden is not forbidden.** A hidden origin is reachable by typing, by
  `showSystem`, and is always shown when it is the configured value.
- **A share wins.** A mount carrying an SMB/NFS source is an origin whatever its
  path — that is the folder this feature exists for.
- **Inside a folder only housekeeping is filtered.** Any dot-name, plus the
  exact names above. `Accountant, The (2016)` is a legitimate folder and no name
  heuristic may hide it; breadth is handled by search, paging and *Use this
  folder*.

`/data` is hidden on purpose: in the published container it holds the state
volume, beside the SQLite database, and the mount-plan generator refuses a
target under it for the same reason.

## The vocabulary — `packages/core/src/storage/vocabulary.ts`

The name guess data, grouped by language because that is how it is reviewed:
**27 languages** (`ar cs da de el en es fi fr he hi hu it ja ko nl no pl pt ro ru
sk sv th tr uk zh`) × 4 purposes (`music`, `movie`, `tv`, `download`), **544
tokens**. `LETTER_FOLD` carries the letters NFKD does not decompose, so `Música`
and `Musik` meet.

Matching is in `hints.ts`, four tiers, first decisive one wins:

| Tier | Rule | Example |
| --- | --- | --- |
| `exact` | the whole normalised name is a token | `Filmer` |
| `all-words` | every word is a token of one purpose | `TV Shows` |
| `one-purpose` | at least one token, and no word names a *different* purpose | `Filmer 2024`, `映画コレクション` |
| `substring` | only Han/Hiragana/Katakana/Hangul/Thai tokens of ≥2 code points | `我的电影收藏` |

An unknown word no longer blocks the guess — an earlier rule did, which made
`Filmer 2024` unrecognisable. A conflicting purpose still blocks, so
`music videos` and `映画とドラマ` stay ambiguous rather than becoming a coin
flip. Latin text never uses the substring tier, so `film` cannot match inside
`filming`.

Normalisation: NFC → NFKD → strip combining marks → `LETTER_FOLD` → lowercase →
every run of non-letter/non-number to one space → trim.

## The route and the commands

`GET /api/setup/folders[?path=][&query=][&showSystem=1]` → `{ listing }`:

```ts
interface FolderListing {
  path: string;              // "/" for the origin list
  parent: string | null;
  origins: boolean;
  entries: PathEntry[];      // name, path, mount, ephemeral, writable, source?, fstype?, share?
  total: number;             // matching entries before the cap
  truncated: boolean;
  unreadable: string | null; // a sentence for ENOENT/EACCES/timeout, never a throw
}
```

The listing is directories only, sorted naturally, capped at **200** with
`truncated` visible. `query` filters before the cap. A readdir that does not
answer within 1 500 ms (cap 5 000) answers `unreadable` rather than hanging a
page on a dead CIFS mount.

The CLI mirrors it: `setup folders --path … --query … --show-system`, with the
truncation line printed rather than swallowed. `setup roots` keeps its old
shape, because scripts depend on it.

## What this is not

- **Not a file browser.** It lists directories, never files, and it has no
  rename, delete or create.
- **Identity, not just a verdict.** `POST /api/setup/verify` describes each
  candidate with `readable`, `writable`, the folder's `ownerUid`/`ownerGid`,
  its `mode` bits, and the `serverUid`/`serverGid` this process runs as. A
  refusal or a read-only warning quotes both identities, because "you are
  other on this folder" is the fact that solves it.
- **Not a permission system.** The filter is a default view; the write probe on
  save is the only authority on writability.
- **Not a mount.** A share that is not mounted is found by the scan and turned
  into a mount bundle — see [storage](storage.md).
