# @freebootarr/core

The shared kernel: one SQLite writer, the decision record, and the seams every
media type builds on. Nothing here makes a network request; adapters do.

## Layout

| Path | Owns |
| --- | --- |
| `src/db.ts` | the only module that opens `node:sqlite` |
| `src/migrations.ts` | loads `migrations/*.sql`, backup-first, `user_version` |
| `migrations/` | immutable numbered SQL |
| `src/decisions.ts` | candidates, reasons, rater placement, pre-weight components |
| `src/settings.ts` | sparse overrides with opaque maps |
| `src/events.ts` | append-only stream |
| `src/event-cleanup.ts` | event retention statistics and the trigger-safe prune |
| `src/clients/` | download-client port, canonical states, conformance checks |
| `src/downloads/` | grab lifecycle, our media-folder layout and folder plan/apply |
| `src/engine/` | per-media raters, scorers, validators, registries |
| `src/plugins/` | strict manifest parsing, capability grants, core API compatibility |

## Adding a download client

1. Implement `DownloadClient` from `src/clients/types.ts`.
2. Map every client state onto `queued | downloading | paused | finished |
   failed`. Put the client's own wording in `detail`, never policy.
3. Return `null` from `get()` for an absent job; throw `ClientError` only when
   the client could not answer.
4. Make `add()` idempotent by link and `remove()` idempotent.
5. Call `checkClient()` from a test and require zero violations. The checks are
   the acceptance test, so the manager never grows a per-client branch.
6. Optional capabilities are separate ports: implement `defaultDownloadPath()`
   when the client can report its default folder, and expose `folderPort` only
   when its categories own a directory (qBittorrent). Path-only clients get
   per-add `<root>/<folder>` routing from `downloads/folders.ts` without a
   branch in the manager.

```ts
import { checkClient, type DownloadClient } from "@freebootarr/core";
import { test } from "node:test";
import assert from "node:assert/strict";

test("my client satisfies the download-client port", async () => {
  assert.deepEqual(await checkClient(new MyClient()), []);
});
```

`MemoryClient` is a complete reference implementation of the whole port, and
`checkClient` reports the mistakes a broken adapter would otherwise ship:
a sixth state, an invented error, an item returned for a missing job, or a
duplicate add that creates a second job.

## Adding a rater, scorer or validator

Each media type has one `MediaPolicy`. Registration is the plugin seam.

- A **rater** returns an ordinal rank. Higher wins; `-1` means unknown and a
  validator must reject it. Only the highest-priority rater is active; the
  others stay listed, so installing a better ladder does not delete the default.
- A **scorer** adds one component in `0..1`. Component names are unique per
  media type, because components are summed and stored pre-weight.
- A **validator** returns reasons. Reasons are only added, and attribution is
  filled in by the registry from the validator id — a rule cannot claim to be
  another rule.

```ts
import { createPolicies, minSeeders, preferredEditionScorer } from "@freebootarr/core";

const { music } = createPolicies();

music.registerScorer(
  preferredEditionScorer({
    id: "my.edition",
    values: ["Deluxe"],
    component: "preferred_edition",
  }),
);
music.registerValidator(minSeeders({ minimum: 3 }));
```

Thresholds are always supplied by the caller. The default policies contain no
invented numbers: a size rule without a runtime, or a seeder floor nobody
chose, is policy by accident.

## Plugin manifests

`parseManifest` is the gate every plugin passes before any code runs. It is
strict: unknown fields and misspelled capabilities are errors, not ignored.

```ts
import { assertCompatible, parseManifestJson } from "@freebootarr/core";
import { readFileSync } from "node:fs";

const manifest = parseManifestJson(readFileSync("plugin.json", "utf8"));
assertCompatible(manifest); // refuses a different core API before loading anything
```

Capabilities are default-deny: `network`, `readPaths`, `writePaths`, `secrets`
and `events` are the only grants, and each is an explicit list. A manifest is
data, so parsing it executes nothing. The host that reads this manifest and
binds it to a registry is not built yet: today the parser is the enforced
contract, and in-process registration is the development path. The full
contract is `docs/plugin-spec.md`.

## Migrations

The pre-release schema is one INIT at `migrations/0001-initial-schema.sql`
(version 1). Add new schema changes as `migrations/0002-name.sql`,
`0003-name.sql`, and so on.
The runner verifies the application id and SHA-256 history, takes a consistent
`app.db.bak-v<N>` snapshot and applies the entire pending chain, ledger and
`user_version` in one transaction. Never edit an applied file. The old
development chain is not upgraded in place.

The SQL keeps its own vocabulary lists because a migration is immutable history.
`tests/migrations.test.ts` inserts every value from `src/domain.ts` into the
migrated database, so the newest schema and the TypeScript constants cannot
drift apart silently.
