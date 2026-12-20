# Plugin specification

**Status:** draft 1 · **Core API:** 1 · **Updated:** 2026-12-04

The contract between Freebootarr and a plugin. A plugin author should be able to
build against this page without reading the core, and a reviewer should be able
to decide whether a plugin is compatible without running it.

Two things are separate and must not be confused:

- **This document** is the target contract.
- **What is enforced today** is the manifest parser
  (`packages/core/src/plugins/manifest.ts`), bundle validation
  (`bundle.ts`), the lifecycle state store (`state.ts`), the activation analysis
  (`analysis.ts`) and the scoped context (`context.ts`), plus the in-process
  registries (`packages/core/src/engine/`, `packages/core/src/clients/`). The
  out-of-process host is not built yet; where this document describes host
  behaviour, it is the required behaviour, not a claim that it exists.

## The line

A plugin may change **what we prefer, where we look, how we score, and which
client fetches**. A plugin may not change **what the system records**.

| A plugin can | A plugin cannot |
| --- | --- |
| Add or replace a rater for one media type | Open the database or write decisions directly |
| Add a scorer with its own component | Suppress another plugin's rejection |
| Add a validator that rejects or defers | Invent a gate or outcome at runtime |
| Implement a download client | Change which client states are terminal |
| Add an indexer or source definition | Execute arbitrary code inside the core process |
| Subscribe to events | Rewrite an event or a stored decision |
| Declare presets for preferences | Bypass dry-run or the guarded import sequence |

The record is the product. Anything that could rewrite or suppress it is a fork,
not a plugin.

## Two plugin shapes

**Adapter** — substitutes an implementation behind a port: download client,
indexer, metadata provider, source. The adapter owns transport and translation;
the core owns policy.

**Policy** — extends a per-media registry: rater, scorer, validator.

A plugin may be both, and may target several kinds in one manifest. Each kind
has its own constraints below.

## Plugin folder

```
<plugins>/
  org.example.edition-scorer/
    plugin.json          the manifest
    main.js              the entry point (program or data definition)
```

The folder name is not trusted. `id` in the manifest is the identity; two
folders claiming one id are a conflict, and the host refuses to load either
until it is resolved.

## Manifest

`plugin.json` is strict JSON. Unknown fields and unknown capability names are
errors: a typo must fail, not silently grant nothing.

```json
{
  "id": "org.example.edition-scorer",
  "name": "Edition scorer",
  "version": "1.0.0",
  "coreApi": 1,
  "entry": "main.js",
  "kinds": ["scorer"],
  "mediaTypes": ["movie", "music"],
  "components": ["preferred_edition"],
  "capabilities": {
    "events": ["decision.recorded"]
  }
}
```

| Field | Required | Rule |
| --- | --- | --- |
| `id` | yes | Namespaced lowercase, at least two segments: `org.example.scorer` |
| `name` | yes | 1–80 characters, human-readable |
| `version` | yes | `1.2.3`, optionally with a pre-release suffix |
| `coreApi` | yes | Positive integer; must equal the host's API version |
| `entry` | yes | Relative path inside the folder; no `..`, no absolute path |
| `kinds` | yes | One or more of `client`, `indexer`, `source`, `metadata`, `rater`, `scorer`, `validator` |
| `mediaTypes` | for policy kinds | One or more of `music`, `movie`, `tv` |
| `components` | for a scorer | Lowercase names; a scorer must declare at least one, nothing else may declare any |
| `protocol` | for a client | `torrent` or `usenet` |
| `capabilities` | no | Default deny; see below |

Everything in a manifest is data. There is no field the parser executes.

## Capabilities

Capabilities are granted explicitly and default to nothing.

| Capability | Values | Meaning |
| --- | --- | --- |
| `network` | `host`, `host:port`, `*.example.com` | Outbound hosts the plugin may reach. No schemes, no paths |
| `readPaths` | `/mnt/library`, `~/downloads` | Absolute paths the plugin may read |
| `writePaths` | `/mnt/library` | Absolute paths the plugin may write; the host applies dry-run first |
| `secrets` | `qbit_password` | Secret **names**; the host resolves values at launch and never passes them in the manifest |
| `events` | `decision.recorded` | Event types the plugin may subscribe to |

Rules:

- A capability list is deduplicated; duplicates are a manifest error.
- A path containing `..` is refused. A relative path is refused.
- A network entry with a scheme is refused. `https://example.com` is a common
  mistake and is rejected rather than silently narrowed to a host.
- A secret value in the manifest is refused; only a name is accepted.

The host resolves grants before starting a plugin. A plugin that asks for a
capability the operator has not approved does not start; it does not start with
a subset.

## Compatibility and versioning

- `coreApi` names the manifest schema and the plugin contract. The host refuses
  a different value before any code runs. Adding a manifest field is a new API
  version, not a silent extension.
- `version` is the plugin's own version. The host reports it; it does not compare
  it to a range.
- A rater and a scorer also carry a **registration version**. A decision stores
  the rater id, version, rank and label, so a stored rank stays interpretable
  after a plugin upgrade. The ladder contents are not stored yet; a rater whose
  ladder changes should bump its version.
- History is append-only. Upgrading a plugin must never rewrite past decisions.

## Lifecycle

A plugin moves through four states. All four are tracked today; the last is
the one that would start a process, and that host is still the target.

| State | Meaning | Reached by |
| --- | --- | --- |
| installed | files materialised, manifest parsed, record written | `POST /api/plugins` |
| analysed | static findings and risk computed; true of every installed plugin | install and every read |
| inactive | `enabled: false`; nothing is launched | install, or `deactivate` |
| active | analysis has no blocking finding, `coreApi` matches, the entry exists | `activate` |

Activation is refused, never downgraded, while any blocking finding stands.
Deactivation is immediate. Deleting an active plugin is refused unless the
caller passes `force`.

State is a JSON file at `<plugins>/state.json`, replaced with a temporary file
and a rename so a crash cannot leave half a record. Every transition appends
`plugin.installed`, `plugin.activated`, `plugin.deactivated` or
`plugin.removed` to the event stream with the plugin id, the actor and the
manifest hash. `manifestHash` is the sha256 of `plugin.json`; if the file
changes after activation the plugin is reported as `modified` and must be
activated again before it may run.

### Installing a bundle

A bundle is `{ files: Record<relativePath, text>, folder? }`. The server
refuses absolute paths, `..` segments, backslashes, null bytes, more than 50
files, a file over 256 KiB, a total over 1 MiB, an empty bundle and a bundle
without `plugin.json`. It parses the manifest strictly, refuses to overwrite an
existing folder unless asked, and writes into a staging directory before an
atomic rename. A half-written plugin folder therefore never exists.

### The activation gate

Before activation the entry file is read as text and scanned. The scan is
heuristic — it matches known shapes on lines of source, not a parser and not a
sandbox. It exists to refuse the obvious cases early and to give a reviewer
evidence to look at.

| Finding | Severity | Why it blocks |
| --- | --- | --- |
| `database-access` | blocking | A plugin may never open the store |
| `dynamic-code` | blocking | `eval` / `new Function` turn data into code |
| `process-spawn` | blocking | A child process escapes the granted process |
| `network-ungranted` | blocking | Network use with no `network` grant |
| `network-host-ungranted` | blocking | A literal host the declared grant does not cover |
| `fs-write-ungranted` | blocking | A write call with no `writePaths` grant |
| `core-api-mismatch` | blocking | The manifest targets another contract |

Warnings cover `process.env` access, an undeclared secret name, a declared
grant the source does not appear to use, a read with no `readPaths` grant,
network use whose host cannot be extracted, and an entry file over 64 KiB.
Informational findings record declared and detected use so the review panel can
show why a plugin is plausible, not only why it is refused.

The analysis returns `{ findings, risk, blocking, summary }`. The manifest
summary is rendered as sentences — kinds, media types, components, protocol,
and each declared grant ("writes to /mnt/library").

### The scoped context

`createPluginContext(manifest, env)` is the surface a plugin author codes
against. It is deliberately small:

| Member | Contract |
| --- | --- |
| `net.fetch(url)` | Throws unless the URL's host and port are covered by `network`. Redirects are never followed implicitly (`redirect: "manual"`); the plugin must follow one explicitly, and the next request is checked again. |
| `fs.read(path)` | Confined to `readPaths`. Paths are resolved, `..` is resolved before the containment check, and a realpath check refuses a symlink that leaves the grant. |
| `fs.write(path, data)` | Confined to `writePaths` with the same resolution and symlink checks. |
| `secrets.get(name)` | Throws for a name the manifest does not declare. The value comes from the host's injected resolver, never from `process.env` inside the plugin. |
| `events.emit(type, payload)` | Accepts only event types the manifest subscribes to. |
| `log(level, message)` | `debug`, `info`, `warn` or `error`; the host decides the sink. |

Absent on purpose: the database, raw `process.env`, the server's own tokens,
and `fetch` as a global. The context is the contract; it is not enforcement
until the host exists, because a module loaded in the core process can still
reach globals.

### Target host behaviour

1. Read `plugin.json`.
2. Parse it strictly and reject unknown fields.
3. Check `coreApi`.
4. Resolve capability grants against the operator's approvals.
5. Start the plugin as its own process with only the granted capabilities.
6. Register its rater, scorer, validator or client; reject a component or id
   collision instead of overriding.
7. Poll health; a plugin that fails to answer is disabled with a recorded reason.
8. Stop it on uninstall or crash; a crash must not take the core with it.

A plugin that leaves no valid registration is disabled, not half-loaded. A crash
loop is recorded as a reason, not retried forever.

The development path today is in-process: a module receives the media policy and
calls `registerRater`, `registerScorer` or `registerValidator`. The registration
rules are identical, so a plugin that works in-process should keep working when
the host lands.

## Extension points by kind

| Kind | `entry` is | May register | Constraints |
| --- | --- | --- | --- |
| `client` | Program | A `DownloadClient` | Five canonical states; `checkClient()` must report no violations |
| `indexer` | Data definition | Search capabilities and a category map | No scripting; one interpreter in core |
| `source` | Data definition | A feed/source definition | Declarative selectors and transforms only |
| `metadata` | Program | A metadata provider | Must return a provider-agnostic subject id plus aliases |
| `rater` | Program | A rater for the declared media types | Ordinal rank; `-1` means unknown |
| `scorer` | Program | The declared components | One owner per component; value in `0..1` |
| `validator` | Program | A validator for the declared media types | Reasons are add-only; attribution is the validator id |

A plugin may register several things in one kind. It may not register for a
media type it did not declare. The host checks that against the manifest;
today's in-process development path bypasses the check, which is one of the
reasons the host is the next piece.

## Conformance

**Client.** Implement `DownloadClient` and call `checkClient()` in your test
suite. Zero violations is the bar. The checks cover: a valid id and protocol,
`test()` resolving, canonical states only, `get()` returning `null` for an
absent job, `add()` not creating a second job for a known link, and `remove()`
being idempotent.

**Indexer.** Implement `Indexer` and call `checkIndexer()`. Zero violations is
the bar: a valid protocol, resolvable capabilities, releases with non-empty
unique ids and an absolute download URL.

**Metadata.** Implement `MetadataProvider` and call `checkProvider()`. The
decisive check is that an absent id is reported as a provider error of kind
`missing` — not an exception the caller has to guess at, and not a half-built
entity. A provider that invents an entity for an unknown id fails.

**Policy.** Registration is the test: ids are unique per media type, component
names are unique, versions are positive integers, a rater returns an integer
rank of `-1` or more, and a scorer returns a finite number in `0..1`. A validator
that returns an unknown gate, an unknown severity or an empty message is an
error, not a warning.

**Binding.** A manifest is the authority on identity. `bindAdapter`,
`bindRater`, `bindScorer` and `bindValidator` refuse an implementation whose
declared id differs from the manifest's, a client whose protocol the manifest
did not declare, a scorer producing a component the manifest did not declare,
and a policy plugin registering for a media type it did not cover. This is why a
record can name the plugin that produced a decision.

## Security model

Freebootarr does not sign plugins. That is deliberate: a signing authority is
the thing this project is leaving behind. The trust model is:

1. **The manifest is the grant.** Nothing is ambient.
2. **The activation gate is the check before code runs.** Bundle validation,
   strict parsing, the static analysis and the scoped context refuse the
   obvious violations and make the declared grants visible. They are a gate,
   not a sandbox.
3. **The process will be the boundary.** The target is a plugin in its own
   process, with its own working directory and only its granted paths. Until
   that host exists, an installed plugin is never launched.
4. **The conformance suite is the check.** A client or a policy plugin must pass
   the same checks as a built-in one.
5. **The record is immutable.** A plugin cannot rewrite history, and every
   rejection keeps the id of the rule that made it.

A plugin still ought to be reviewed before installation, but the system does not
depend on the reviewer being right about code it cannot read. It depends on the
grant being visible and the record being auditable.

## Failure modes

| Failure | Result |
| --- | --- |
| Invalid JSON or an unknown field | Refused at install, with the field path |
| Unsafe bundle path or size | Refused at install, naming the file |
| A blocking analysis finding | Activation refused, findings named; the plugin stays installed and inactive |
| `coreApi` mismatch | Refused before any code runs |
| Manifest changed after activation | Reported `modified`; activation required again |
| Delete an active plugin without force | Refused; deactivate or pass `force` |
| Missing capability approval | Not started, with the missing grant named |
| Duplicate plugin id | Both disabled until the conflict is resolved |
| Component already owned | Registration refused, plugin disabled with the reason |
| Crash during a decision | Decision fails with a reason; other plugins and the core continue |
| Crash loop | Disabled after repeated failures; the reason stays in the log |
| Timeout | Treated as unavailable, never as an empty result |

## Not in v1

- A plugin registry or one-click install from a URL.
- Plugin signing.
- Hot reload without a restart.
- A plugin-provided database schema or migration.
- A plugin-provided media type.
- Arbitrary scripts inside an indexer or source definition.
- An in-process sandbox. Static analysis and the scoped context are a gate and
  a contract; real confinement arrives with the out-of-process host.

## Open questions

- Does a rater ship a ladder as data (with a test corpus per step) or as code?
- Do we persist the ladder with each decision, or version ladders separately?
- How does an operator approve a capability — at install, per update, or both?
- Should a plugin be able to declare settings with a schema, or only use
  existing settings keys?
- What is the event delivery guarantee to a slow plugin: at-least-once with an
  id, or a bounded queue that drops with a recorded reason?
