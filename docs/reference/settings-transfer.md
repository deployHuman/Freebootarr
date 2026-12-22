# Settings as a document — export, preview, apply

**Question this answers:** how does an operator move a tuned install to a new
machine (or into the wizard) without retyping sixty overrides, and how does the
import stay honest when the document came from somewhere else?

## The document is the overrides, not the defaults

`GET /api/settings/export` returns:

```
{
  "format": "freebootarr.settings",
  "version": 1,
  "exportedAt": "2026-12-05T18:00:00.000Z",
  "settings": { "import.allow_upgrades": true, ... }
}
```

`settings` holds the **exportable stored overrides** in key order — the operator's
choices. Defaults are not exported: an export from build 15 must not freeze
build 15's defaults into build 20. A key that is absent means "the default",
which is also what the settings store means by an absent row.

## Applying is a merge, and it is atomic

`POST /api/settings/apply` takes the document (or the object without the
wrapper keys) and:

1. validates `format` and `version` — a document from a newer build is refused
   by name rather than half-understood;
2. validates every key and value through the same `planSettings` the PATCH
   route uses;
3. writes all changes in one settings transaction, or nothing.

Keys the document does not mention are left alone. Applying twice is
idempotent: the second run reports everything as unchanged and writes no
`settings.changed` event.

`?dryRun=true` returns the same classification — `added`, `changed`,
`unchanged` — without writing. The preview and the write share one planner, so
a preview cannot describe a different batch than the apply it previews.

Errors are the PATCH route's `{path, message}` list, with the setting key as the
path; an unknown key refuses the whole document rather than silently skipping
it.

## The three doors

| Door | Command / control | Route |
| --- | --- | --- |
| Terminal, out | `settings export [--out file]` | `GET /api/settings/export` |
| Terminal, in | `settings apply <file>` (`--dry-run` prints the request) | `POST /api/settings/apply` |
| Terminal, preview | `settings preview <file>` | `POST /api/settings/apply?dryRun=true` |
| Dashboard, out | "Export settings" on `/settings` | `GET /api/settings/export` |
| Wizard, in | "Already have a settings export?" on `/setup` | `POST /api/settings/apply?dryRun=true` then the same without it |

The CLI's `--dry-run` sends nothing, because that is the CLI's contract for
every mutating command. `settings preview` and the wizard ask the server to
validate. The wizard applies the exact document it previewed and ignores a
late response if the document was edited.

## Higher backup levels

This document is the `overrides` level. For moving credentials too, the
dashboard under Settings → Server → Backup & transfer and the CLI `backup` commands offer
two additional levels: an encrypted `configuration` backup (all overrides
including write-only keys, providers, integrations, definitions and tags) and
an encrypted `full` state archive (database plus state files, staged for the
next server start). See [backup.md](backup.md). The legacy routes above remain
compatible.

## What it deliberately does not do

- **Replace**: a document never deletes overrides it does not mention. "Start
  from this document and nothing else" would be a second, destructive mode.
- **Carry secrets**: the write-only webhook destination is omitted from exports.
  Replace or clear it explicitly on the receiving install. Provider credentials
  remain in the encrypted provider registry and are not part of this document;
  use the `configuration` or `full` backup level when credentials should move.
- **Auto-apply on boot**: a file watched at startup is a third source of truth;
  the database stays authoritative.
- **Import a provider row**: providers are a separate registry with their own
  export shape; this document is settings only.
