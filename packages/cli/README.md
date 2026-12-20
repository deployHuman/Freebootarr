# @freebootarr/cli

The terminal client, and the second client of the API. It is a **thin** client:
every command speaks HTTP to the same routes the dashboard calls, with
`--api-url` and `--api-key` (or `FREEBOOTARR_API_KEY`). It never opens the
database — the one-writer rule does not care that the caller is a terminal.

```bash
freebootarr --help
freebootarr commands --json          # every command, its args, and whether it mutates
freebootarr wanted run --domain music.release --limit 100 --json
freebootarr import sweep --library-root /library --dry-run
```

## Why it is a first-class client

Automation and AI agents drive this repository through the CLI, so it has
requirements the dashboard does not:

| Requirement | Why |
| --- | --- |
| `--json` on **every** command, with a stable envelope | an agent parses output; free-form text is unusable |
| `commands --json` lists every command, its arguments and whether it mutates | an agent discovers the surface instead of guessing |
| `--dry-run` on every mutating command | an agent must be able to show intent before acting |
| exit codes that separate "bad usage" (2), "the server said no" (4xx → 1) and "no server" (3) | a retry policy needs to tell these apart |
| `--quiet` printing only ids | pipelines |
| never print a key, a cookie or a query string | the interface is scripted and its output is logged |

A new dashboard action gets an endpoint first, then a command here, then the
control. If the control exists and the command does not, the feature is
half-built.

## Layout

| Path | Owns |
| --- | --- |
| `src/registry.ts` | **the single command table.** A command that is not here cannot be dispatched, cannot appear in `commands --json`, and cannot be discovered |
| `src/command.ts` | the `CommandDefinition` / `CommandContext` contract |
| `src/commands/*.ts` | one module per area; a module exports command definitions and nothing else |
| `src/client.ts` | the HTTP client: `--dry-run` interception, timeouts, the SSE reader |
| `src/api-types.ts` | **a local mirror** of the server's wire shapes. It is deliberately not imported from `core`: the CLI must not pull the database layer into its process |
| `src/errors.ts` | `UsageError` (2), `ApiError` (1), `UnreachableError` (3) |
| `src/output.ts` | the `--json` envelope, tables, `--quiet` |

`packages/ui/lib/types.ts` holds the other mirror. `scripts/check-drift.sh`
asserts there are exactly two copies of each wire type, so a new field on a
response is three edits: the server's shape, this mirror and the UI's.

## Adding a command

1. Write the definition in `src/commands/<area>.ts`:

   ```ts
   export const widgetListCommand: CommandDefinition = {
     name: "widget list",
     summary: "One line an agent can act on.",
     mutates: false,
     endpoint: "GET /api/widgets",
     args: [{ name: "--limit", required: false, type: "number", description: "page size" }],
     example: "freebootarr widget list --limit 5 --json",
     async run({ client }, args) {
       const payload = await client.request<WidgetListResponse>("GET", "/api/widgets", {
         query: { limit: args.number("--limit") },
       });
       return { data: payload, table: { columns: ["id"], rows: payload.widgets.map((w) => [w.id]) }, quiet: payload.widgets.map((w) => w.id) };
     },
   };
   ```

2. Register it in `src/registry.ts` — both the import and the `COMMANDS` array.
3. Add its fixture args to `COMMAND_ARGS` in `tests/cli.test.ts`. That map must
   cover **every** registered command; the suite fails when a command is missing,
   which is what keeps `--dry-run` honest across the whole surface.
4. If it mutates, add a stub branch to the same suite so the dry run is proven to
   send nothing.

## Rules the tests enforce

- every registered command produces a parseable `--json` envelope;
- every mutating command accepts `--dry-run` and sends **no** request;
- an unavailable command (`available: false`) says so in `--help` and names what
  the server must add;
- `plugins validate` is the only command allowed to be unavailable, and that list
  growing means a command was written against a route nobody mounted.

## Testing

```bash
scripts/test-safe.sh packages/cli/tests/cli.test.ts     # from the repo root
npm test                                                # inside this package
```
