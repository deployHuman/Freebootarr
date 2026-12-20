# Contributing to Freebootarr

Freebootarr is AGPL-3.0-only, and it stays that way for everyone:
contributions come in under the same licence they go out under.

## Before you start

- Read the project rules below and the [PR checklist](#opening-a-pull-request).
- Anything adapted from another project follows
  [the licence and provenance rules](#licence-and-provenance). If you cannot
  record file → upstream URL → licence, do not send it.
- Run the smallest meaningful checks and say what you ran.

## Branches and releases

- `main` is the release line and stays deployable. Never push to `main`
  directly; changes arrive by pull request.
- `dev` is the integration and testing line. Do day-to-day work there, or on
  short-lived `feat/...` / `fix/...` branches that merge back into `dev`.
  External contributions may target `main` from a branch cut from `main`.
- When `dev` is ready to ship: bump the version, open a pull request from `dev`
  into `main`, and merge it. Rebase-and-merge keeps the DCO sign-offs and linear
  history; a squash merge must carry the `Signed-off-by` trailer. Then tag the
  merged commit on `main` (`vX.Y.Z`), push the tag, and merge `main` back into
  `dev` before the next cycle. Do not tag commits that only exist on `dev`, move
  published tags, or rewrite `main`.

## Opening a pull request

Keep one pull request focused on one change. Branch from `dev` for integration
work or from `main` for an external contribution, commit with `git commit -s`
(see [Sign your work](#sign-your-work-dco)), and fill in the
[PR template](.github/pull_request_template.md).

CI is the strict gate: after `npm ci` it runs `npm run typecheck`,
`scripts/check-drift.sh` (including the release version consistency check),
`npm run lint`, `npm run build` and `npm test`. Lint, the test suite, the
production build and the container smoke still run on your machine before each
commit, so the commands and results in the PR description remain the evidence a
reviewer reads. A green CI is a backstop, not a substitute for local checks.

### 1. Install

```sh
npm ci
```

Node.js 24 or newer is required.

### 2. Run the checks that match your change

| Change | Run before opening the PR |
| --- | --- |
| Any change | `npm run typecheck` and `scripts/check-drift.sh` |
| Version bump or release | every manifest, internal pin, `package-lock.json` and `CITATION.cff` agree; `scripts/check-drift.sh` checks this and any `vX.Y.Z` tag on `HEAD` |
| TypeScript or JavaScript | `npm run lint`. If ESLint exhausts the default heap on a small machine: `NODE_OPTIONS=--max-old-space-size=4096 npm run lint` |
| Behaviour | Run the relevant test files with [`scripts/test-safe.sh`](scripts/test-safe.sh); its header shows `--pkg`, timeout and debug options. For broad or shared changes run the whole suite with `npm test` |
| UI, package or build config | `npm run build` |
| Compose, startup or a new/changed public route | `scripts/docker-gate.sh --route /api/<route>` or rebuild the image and smoke the changed route |
| Schema | A contiguous `packages/core/migrations/NNNN-name.sql`; never edit an applied migration. See [migrations](packages/core/README.md#migrations) |
| Docs | Check the changed links; `scripts/check-drift.sh` checks the reference index and relative links |

Tests are easiest through [`scripts/test-safe.sh`](scripts/test-safe.sh); its header
lists the supported forms and debugging options.

If you could not run one of the checks, say so and explain what is missing.
Do not report an unrun check as passing.

### Before every commit

Every commit passes its relevant local checks before it is written: at minimum
`npm run typecheck` and `scripts/check-drift.sh`, plus the affected test files
through `scripts/test-safe.sh` (and `npm run lint` when TypeScript or
JavaScript changed). Do not commit while one of them is failing; fix it first
or leave the change uncommitted. Docs-only commits need the drift/link check,
not tests. Include the commands and their results in the commit message so the
history shows what was verified.

### 3. What a reviewer expects

- The PR says what changed, why, what was verified (with exact commands and
  results) and what was deliberately left out.
- A public capability is wired through the layers that apply — core, HTTP
  route, CLI, dashboard, docs and the feature matrix — or the omitted layer is
  named in the description. New HTTP-level behaviour has an end-to-end spec in
  `packages/server/tests/e2e-*.test.ts`.
- New settings carry their metadata, new schema changes carry a migration and
  the `migrations.test.ts` vocabulary check, and new defaults live in
  `packages/core/src/config/`.
- No secrets, tokens, cookies, private host paths, local state or private
  research notes are committed. Screenshots and logs are redacted before they are
  attached.
- Any adapted third-party code keeps its notice and records its provenance
  (file → upstream URL → licence). Site definitions are authored in our schema;
  a definition corpus or copied prose is not accepted.
- Every commit is DCO signed-off and the PR uses the same identity throughout.
- If you want to be credited, add yourself to
  [CONTRIBUTORS.md](CONTRIBUTORS.md) in the same PR, exactly as you want to be
  documented. No legal name or email is required; you can change or remove the
  entry later.

## Code rules

### Strict vocabularies are constants, not inline strings

A value that is a closed set — download, client, wanted or import state, wanted
status phase, grab end reason, send-intent state, outcome, action, protocol,
provider kind, event type, mode or setting key — has **one exported constant
home**. Assign and compare through it (`grab.state === DOWNLOAD_STATE.finished`,
`state: CLIENT_STATE.finished`), never by spelling the literal again.

- Declare the map with `as const satisfies Record<Union, Union>` so a new union
  member breaks the build until it is added.
- Core homes include `DOWNLOAD_STATE`, `SEND_INTENT_STATE`, `CLIENT_STATE`,
  `WANTED_STATE`, `WANTED_STATUS_PHASE`, `GRAB_END_REASON`, `OUTCOME`, `ACTION`,
  `GATE`, `DOWNLOAD_PROTOCOL`, `IMPORT_STATE`, `IMPORT_FILE_STATE`,
  `TASTE_CANDIDATE_STATUS`, `TASTE_CANDIDATE_RELATION`, `PLAYLIST_ACTION`,
  `PLAYLIST_STATUS`, `EVENT_TYPE` and `SEND_REFUSED_PREFIX`.
- The dashboard and CLI may not import core, so they keep their own mirrors
  (`packages/ui/lib/downloadStates.ts`,
  `packages/ui/components/downloads/clientQueueModel.ts`,
  `packages/ui/lib/text.ts`, `packages/ui/lib/events/constants.ts`).
  When a value changes, change the home and every mirror in the same commit.
  `scripts/check-drift.sh` compares the event vocabulary mirrors.
- One literal home per vocabulary. The SQL migrations keep literals because a
  migration is immutable history; tests may spell a literal only to prove the
  wire or database spelling.
- Error text goes through the one safe formatter per package boundary:
  `messageOf` in `packages/core/src/errors.ts`, the CLI mirror in
  `packages/cli/src/errors.ts`, and `errorText` in `packages/ui/lib/api.ts`.
  Never inline `error instanceof Error ? ... : String(error)`: a failed
  formatter must not hide the failure.
- Persisted JSON columns go through `tryParseJson` / `tryParseJsonObject` in
  `packages/core/src/json.ts`; the reader chooses skip, fallback or a clear
  row/column refusal. Do not let a raw `JSON.parse` `SyntaxError` escape a
  persisted row read.

A reviewer should be able to reject an inline strict string in a comparison or
assignment as the same kind of mistake as a second default or a second timeout.
The strict-vocabulary check has no remaining budget: once a value has a map
home, an inline literal fails `scripts/check-drift.sh` immediately.

`scripts/check-drift.sh` is a thin wrapper over `scripts/check-drift/main.mjs`;
each section lives in its own module under `scripts/check-drift/checks/`, and
`scripts/check-drift/context.mjs` holds the shared read-only context (file
lists, feature rows, settings surface) so a value is parsed once. Add a new
check beside its section module rather than growing the shell entry point.

### DRY and SOLID shape the code, not just the strings

"One home per constant" is only the smallest case. The same rule applies to
behaviour, validation, query builders, defaults, labels and UI components.

- **Single source of truth (DRY).** If a rule must change in two places it is a
  bug waiting to happen: extract the shared function, port, config entry or
  component. Deduplicate *knowledge* — a validation, a query, a default, a
  vocabulary — not similar-looking lines in unrelated concepts.
- **Single responsibility.** One module owns one concern. Routers parse and
  compose, core services decide, adapters speak one provider, and UI components
  render and call the API. Split a unit when its description needs "and".
- **Open for extension through ports (OCP).** A new provider, download client,
  media type or rule joins through the existing port/registry/config seam, not a
  new `if (provider === …)` branch in core. A special case for one adapter belongs
  in that adapter.
- **Narrow interfaces and injected dependencies (ISP, DIP).** Depend on the
  smallest interface a function needs and inject fetch, clock, store, search
  transport and logger so tests use fakes. Core stays pure; server composition
  passes the one shared store, registry and HTTP client down.
- **Honest adapters (LSP).** Every implementation of a port obeys the same
  contract and passes `checkClient()` / `checkIndexer()` / `checkProvider()`;
  unsupported capabilities are reported, never silently ignored.
- **Composition over inheritance.** Assemble behaviour from small pure
  functions, explicit option objects and discriminated unions instead of class
  hierarchies or boolean parameter sprawl.
- **No god objects.** A source module stays at or below **700 lines**, and a
  class at or below **500 lines and 20 methods** (getters and setters count;
  constructors do not). These are ratchets enforced by
  `scripts/check-drift.sh`: split by responsibility instead of growing a file,
  and never raise a ceiling to make room. The limits leave a deliberate safe
  margin below the old 800/600/25 boundary. A legacy ceiling may only fall, and
  a module that drops below the limit must delete its allowlist entry.

A reviewer should be able to ask: *where is the one home for this rule, which
module owns it, could a new media type or provider be added without touching
unrelated code, and can it be tested with a fake port?* The
[conventions skill](docs/agents/skills/freebootarr-conventions/SKILL.md#dry-and-solid)
maps the package seams these rules protect.

## Licence and provenance

Freebootarr is **AGPL-3.0-only**. It does not ship other projects' code or
definition corpora without a compatible licence and a recorded provenance.

| Source | May it be adapted? | What it requires |
| --- | --- | --- |
| AGPL-3.0, GPL-3.0, Apache-2.0, MIT, BSD, ISC | yes | keep the upstream copyright and licence notice; record the provenance; Apache-2.0 also needs its `NOTICE` |
| CC0 or public domain | yes | none |
| GPL-2.0-only, unlicensed or "all rights reserved" material | **no** | implement from observed behaviour instead |
| Another project's definition corpus or tracker list as a vendored asset | **no** | author a definition in our schema from the site's facts |

**Facts are not expression.** A site's domain, login and search paths, form
field names, query parameters, response shape, selectors and category ids may be
learned from any reference and reimplemented as our own definition or adapter.
Do not copy their prose, comments, YAML or definition files, and do not vendor
a corpus. Record where each definition's facts came from in
`packages/core/src/indexers/definitions/README.md` or the commit message.

For adapted code: keep the upstream notice in the file, add the provenance note
(file → upstream URL → licence), adapt it to this codebase's names and
config surface, and add our own tests. Third-party icons and notices live in
`packages/ui/public/icons/*/NOTICE.md` and `third_party/naabu/`.

Reference clones and raw reading notes stay out of the repository and are never
committed. Record your conclusions in `docs/reference/` in your own words.

## Sign your work (DCO)

Every commit must certify the Developer Certificate of Origin 1.1 below. Sign
off with:

```sh
git commit -s
```

which appends:

```text
Signed-off-by: Your Name <you@example.com>
```

A GitHub handle is a perfectly good identity here — no legal name required.
GitHub's noreply address keeps your real email out of public history too:

```sh
git config user.name "octocat"
git config user.email "12345+octocat@users.noreply.github.com"
```

Use the same identity for every commit in a pull request; the DCO needs a
consistent party behind the certification, not a birth certificate.

**You keep your copyright.** The sign-off is not a copyright assignment; it
states that you have the right to submit the code under this project's licence.
Inbound equals outbound: AGPL-3.0-only.

## Developer Certificate of Origin 1.1

```text
By making a contribution to this project, I certify that:

(a) The contribution was created in whole or in part by me and I have the right
    to submit it under the open source license indicated in the file; or

(b) The contribution is based upon previous work that, to the best of my
    knowledge, is covered under an appropriate open source license and I have
    the right under that license to submit that work with modifications,
    whether created in whole or in part by me, under the same open source
    license (unless I am permitted to submit under a different license), as
    indicated in the file; or

(c) The contribution was provided directly to me by some other person who
    certified (a), (b) or (c) and I have not modified it.

(d) I understand and agree that this project and the contribution are public
    and that a record of the contribution (including all personal information I
    submit with it, including my sign-off) is maintained indefinitely and may be
    redistributed consistent with this project or the open source license(s)
    involved.
```

## What to expect

- A contribution is not done because it compiles; it is done when the HTTP
  route, the CLI, the dashboard and the docs agree.
- Refusals are part of the record. If you deliberately leave a layer out, say
  so in the pull request and open the follow-up.

## The name

The code is yours to fork under the AGPL. The name "Freebootarr" is not part of
the licence; see [TRADEMARK.md](TRADEMARK.md).
