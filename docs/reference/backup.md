# Backup and restore — three levels, one screen

**Question this answers:** how does an operator move a full install, keep
credentials safe in transit, and restore everything without swapping a live
database?

## The three levels

| Level | Format | Carries | Passphrase |
| --- | --- | --- | --- |
| `overrides` | `freebootarr.settings` JSON | Sparse settings overrides only; no write-only secrets | none |
| `configuration` | `freebootarr.backup` encrypted JSON | Every stored override (including write-only secrets), active providers with secrets, stored integrations with their key, stored site definitions | required, at least 12 characters |
| `full` | `freebootarr.state` encrypted stream | A consistent SQLite snapshot plus state files: provider encryption keys, definitions, plugins, jobs, wanted and logs (including the `integrations` table in the snapshot) | required, at least 12 characters |

The overrides level is the original portable document and remains compatible
with `GET /api/settings/export` and `POST /api/settings/apply`. The other two
levels are new and go through `POST /api/backup/export` and
`POST /api/backup/import` (or `POST /api/backup/state/import` for a state
archive).

## Passphrases and envelopes

- `configuration` uses the envelope in `backup/crypto.ts`: scrypt (N=32768,
  r=8, p=1) stretches the passphrase into a 32-byte key with a fresh 16-byte
  salt; AES-256-GCM encrypts the JSON payload with a fresh 12-byte IV and a
  16-byte tag. The format name is bound as AAD.
- `full` uses the same KDF/cipher streamed: the first line is a JSON header
  carrying the KDF and IV; the header bytes without the newline are the GCM
  AAD; gzip(manifest line + raw file bytes) is encrypted; the 16-byte tag is
  the last 16 bytes of the response.
- The state key in `provider-secrets.key` is never reused as the backup key.
  A full state archive includes that key file, protected by the backup
  passphrase, so a restored install can open its sealed rows.
- Wrong passphrases and damaged ciphertext have one refusal: the GCM tag cannot
  distinguish them. The passphrase never appears in a URL, log, event, error or
  response. The HTTP state-import route takes it base64-encoded in
  `x-freebootarr-backup-passphrase`; the CLI reads `--passphrase-file`,
  `--passphrase-stdin` or `FREEBOOTARR_BACKUP_PASSPHRASE` and never accepts it
  as an argument. A `--dry-run` preview shows `[redacted]` and sends nothing.

## Configuration backup payload and merge

`freebootarr.configuration` version 1 carries:

- `settings`: all stored overrides, sorted, including write-only leaves;
- `providers`: active rows with decrypted secrets (archived tombstones are not
  exported and cannot be resurrected by an import);
- `integrations`: stored integration instances including their key; the
  environment Jellyfin fallback (`JELLYFIN_URL` / `JELLYFIN_API_KEY`) is not
  exported;
- `definitions`: stored site definitions that validate; broken files are
  skipped with a warning;
- `warnings`: skipped/inapplicable items.

Import is a merge by key or id and leaves absent rows alone. The server
validates **everything first** — settings with the same planner as PATCH,
providers with their implementation descriptors (a provider may name a
definition arriving in the same backup), integrations with their parser,
definitions with the schema validator — then writes in a fixed order:
definitions, settings, providers, integrations.
A preview (`dryRun: true`, the default on `POST /api/backup/import`) performs
the same validation and writes nothing. A validation refusal returns
`{path, message}` entries before the first write, and writes nothing.

## Full state archive and staged restore

Export:

- SQLite is snapshotted with `VACUUM INTO` into a temp path, never copied live
  with its WAL/SHM files.
- The state directory is walked without following symlinks. `.freebootarr-*`
  internal directories, the live database, SQLite sidecars, old `app.db.bak-*`
  migration backups and the artwork cache are omitted (the cache is reported in
  `omitted`). Library media lives outside the state directory and is never
  included.
- Files are copied into a temp staging directory before the manifest is built,
  so every declared file size matches what is streamed even if logs grow during
  the export.
- Environment variables whose values cannot travel in the archive are listed by
  name in `environmentNotes` (never by value).

Import:

1. Parse the header line, derive the key, decrypt and gunzip while extracting
   into `<state>/.freebootarr-restore-upload-*` under structural caps.
2. Validate the manifest (safe relative paths, no `..`, no internal names, no
   sidecars, file count/bytes bounds), verify exact file sizes and the GCM tag,
   and check the staged `app.db` read-only: application id, `user_version`,
   migration names and checksums, `PRAGMA quick_check` and `foreign_key_check`.
   A newer schema, a development-era database or a different history is
   refused.
3. Preview (`?dryRun=true` or omitted) returns a summary and deletes staging.
4. Apply renames the staging directory to `.freebootarr-restore-pending` and
   returns `staged: true, restartRequired: true`. The live database and files
   are not touched.
5. On the next server start, `applyPendingStateRestoreSync()` runs before
   `migrate()`. It moves the current state into `.freebootarr-restore-previous`
   and writes a marker before moving restored entries in, so a crash mid-swap is
   resumable. Migrations then upgrade an older restored schema. The old state
   is deleted after the move.

The server refuses a second staged restore with 409 until it restarts.

## Automatic migration snapshots

Before applying pending SQL the writer uses `VACUUM INTO` and an atomic rename
to create `app.db.bak-v<N>` from a consistent database, including committed
WAL changes. The three most recent version snapshots are retained after a
successful migration. Database, sidecars and snapshots are owner-only (`0600`).
These snapshots are **not** encrypted archives and do not include the key
files or state outside SQLite. Keep an independent full backup.

## Routes and commands

| Action | Route | CLI |
| --- | --- | --- |
| Export overrides, configuration or full | `POST /api/backup/export` `{level, passphrase?}` | `backup export --level … [--out …]` |
| Preview a JSON backup | `POST /api/backup/import` `{document, passphrase?, dryRun:true}` | `backup preview <file>` |
| Apply a JSON backup | `POST /api/backup/import` `{document, passphrase?, dryRun:false}` | `backup import <file>` |
| Preview/apply a state archive | `POST /api/backup/state/import?dryRun=true\|false` with the passphrase header | `backup preview <state-file>`, `backup import <file>` |

The overrides-level legacy routes (`GET /api/settings/export`,
`POST /api/settings/apply`) and the wizard paste-in flow remain unchanged.
The dashboard exposes all three levels under Settings → Server → Backup & transfer with
separate preview and apply steps.

## What this does not do

- It is not incremental, encrypted at rest on the host before export, or a
  scheduled backup job; run the route or CLI on your own schedule.
- It does not export library media, NFO/artwork sidecars, recovery holds that
  live beside the library, or external mounts.
- It does not restore environment variables or custom paths
  (`FREEBOOTARR_DB`, `FREEBOOTARR_PLUGINS_DIR`, `FREEBOOTARR_ARTWORK_DIR`,
  `FREEBOOTARR_LOG_FILE`); the archive restores the state directory the process
  uses by default, and environment notes say which variables were set.
- It does not provide key escrow: losing the passphrase loses the backup.
