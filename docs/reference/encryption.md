# Encryption at rest: one key, one seam, a fingerprint you can check

Provider and media-server integration credentials, write-only settings and the
complete `send_intents.link` value (which can contain a private download URL)
are sealed by the same module. It uses AES-256-GCM, a random 96-bit nonce per write, and associated data that
binds the ciphertext to its scope and id.

## The key

| Fact | Value |
| --- | --- |
| Source | `FREEBOOTARR_PROVIDER_KEY` when set; otherwise `<state>/provider-secrets.key` |
| Created | On the first sealed write, with `randomBytes(32)`, mode `0600` |
| In the image | Never. It lives beside `app.db`, in the volume |
| Fingerprint | First 16 hex characters of SHA-256 over the key; the only form ever shown |

`GET /api/security/encryption` returns the fingerprint, the source, the file
path, its creation time and how many earlier keys are still on disk. No route
returns the key, under any verb. Key export is a host operation:

```bash
# the service is `api` in compose.yaml; the container defaults to freebootarr
docker compose exec api cat /data/provider-secrets.key
```

A deployment that supplies the key from a secret store keeps doing so; the app
will not write a file key it would only shadow, and rotation is refused with
that reason. **Adopt into a key file** copies the environment key into the
canonical file so a later rotation has something to replace; the variable still
wins until it is removed and the process restarts.

## The envelope

```
freebootarr:v2:<keyId>:<nonce>:<tag>:<ciphertext>
```

Each part is base64 except the magic, the version and the key id. The key id is
the fingerprint above, which is why there is no key table: an envelope names the
key that sealed it and the keyring looks for a file with that name.

Associated data:

| Scope | Id | AAD |
| --- | --- | --- |
| `provider` | row id | `freebootarr/provider/<id>/v2` |
| `integration` | row id | `freebootarr/integration/<id>/v2` |
| `setting` | leaf key | `freebootarr/setting/<key>/v2` |
| `intent` | send intent id | `freebootarr/intent/<id>/v2` |

A ciphertext copied to another row, or from one scope to the other, fails to
authenticate. Legacy `v1:` envelopes name no key and are readable forever; a
rotation upgrades them.

## Rotation

`POST /api/security/encryption/rotate` (CLI: `security encryption rotate`)
orders the work so a crash loses nothing:

1. the previous key is archived at `<state>/keys/<oldFingerprint>.key` and the
   new canonical key is written with a temp file and a rename;
2. settings rows are re-sealed in one transaction;
3. provider rows are re-sealed in one transaction;
4. integration rows are re-sealed in one transaction (`rewrapped.integration`
   when present);
5. send links are re-sealed in one transaction (`rewrapped.intent` when present);
6. archived keys that no remaining envelope names are retired only if no
   re-seal failed.

Both keys are present from step 1, so any row is readable between any two
steps. `{"dryRun": true}` reports the counts without touching the key or a row.
Bodies accept only `dryRun`; an unknown field is a 400, because a typo must not
silently rotate anything.

## Verify, seal, and what is reported

- `POST /api/security/encryption/verify` decrypts every sealed value and reports
  counts plus the ids and reasons that failed. It is a POST because it is the
  expensive pass.
- `POST /api/security/encryption/seal` encrypts write-only settings rows written
  before this feature. It is idempotent, emits no `settings.changed` event (no
  value changed), and runs once at process start.
- `/api/diagnostics` carries `secrets`: the fingerprint, the source, sealed and
  plaintext counts, and the decrypt failures recorded since start. It decrypts
  nothing.

A failure is recorded by scope and id, never by value. A settings row that
cannot be decrypted reads as blank, so the provider that needed it reports
`unavailable` while the Encryption page names the row to re-enter. A provider
row that cannot be decrypted raises `ProviderSecretError` on the read that
needed it; an integration row raises an `invalid` integration error asking for
the credential to be re-entered.

## The page

Settings → Server → Encryption at rest shows three blocks: the key (fingerprint, source, path,
created, archived keys), coverage (sealed, plaintext, unreadable, with **Verify
now** and **Seal plaintext rows**), and rotation (a typed confirmation, a dry
run that says how many secrets will be re-sealed, then the real run; **Adopt
into a key file** when the environment supplies the key).

## What this defends against, honestly

It defends the common accident: a database copied to a laptop, attached to an
issue, restored from a backup volume, or read by a `sqlite3 .dump` or a future
injection path that reaches a `SELECT`. The ciphertext is useless without the
key file.

It does **not** defend against root on the host, anyone who can read the whole
state directory (the key sits beside the database and is `0600` to the same
user), a container inspection that prints the environment when the key comes
from a variable, or a compromised process while the plaintext and the key are
both in memory. It is not end-to-end encryption and not a hardware boundary.

Backing up the state directory is the unit of backup; a database restored
without its key reveals nothing and re-entering the secrets is the only repair.

## Portable backups

The state key above is for one install and is not reused for exported files.
`configuration` and `full` backups re-encrypt with an operator-chosen
passphrase (scrypt + AES-256-GCM; see [backup.md](backup.md)). A full state
archive includes `provider-secrets.key` and `keys/` beside the database, all
inside the passphrase-encrypted archive, so the restored install can open the
sealed rows without re-entering every secret. The legacy overrides JSON export
and the environment-provided `FREEBOOTARR_PROVIDER_KEY` remain unchanged; an
environment key is not included in any archive.
