# packages/

The workspace, the package map, and the direction dependencies point.

## The map

| Package | Role | Depends on |
| --- | --- | --- |
| [`core/`](core/README.md) | the shared kernel: decision record, migrations, settings, events, policy and client ports, indexers, metadata, import, logs | nothing in the workspace |
| [`server/`](server/README.md) | the JSON API and static hosting; the only process that opens the database | `core` |
| [`ui/`](ui/README.md) | the Next.js dashboard, built to a static export and served by `server` | the API over HTTP; never `core` |
| `cli/` | the terminal client and the interface automation uses | the API over HTTP; never `core`, never the database |

`packages/cli/` has no README yet. Its command table is `packages/cli/src/registry.ts`.

Each package README covers how to run and extend that package. The conclusions
behind the contracts live in
[`docs/reference/README.md`](../docs/reference/README.md), and the contribution
rules live in [`CONTRIBUTING.md`](../CONTRIBUTING.md).

## The direction

```
cli ──HTTP──┐
            ├──> server ──> core ──> SQLite file
ui  ──HTTP──┘
```

- `server` is the only database writer. `ui`, `cli` and any future worker get an
  HTTP port, never the file.
- `core` does not import `server`, `ui` or `cli`.
- `ui` and `cli` do not import `core`. The CLI keeps a local copy of the wire
  types in `packages/cli/src/api-types.ts` on purpose, so it never pulls the
  database layer into its process.
- The UI is a static export served by the server, so one process serves both and
  there is no CORS and no second container.

## Where to go next

- the plugin contract — `docs/plugin-spec.md`
- the documentation map — `docs/README.md`
- the conclusions behind each contract — `docs/reference/README.md`
