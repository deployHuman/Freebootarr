# Indexer definitions: what a document may say, and what it may not do

The indexer contract states the data/code boundary, and this module is its
implementation rather than a new choice.

## The boundary, restated because it is the whole design

| Data owns | Code owns |
| --- | --- |
| identity, name, protocol, privacy, base URL | the HTTP client: timeouts, redirects, retries, backoff, byte caps |
| the capability declaration (modes, limits, categories) | capability negotiation and dispatch |
| the canonical ↔ site category map | category algebra |
| the request path and its `{variable}` placeholders | the interpreter that fills them, and every number in the request |
| per-field extraction: a path, a transform, a fallback | the closed transform registry |
| the declared request delay | the ceiling it is clamped to |

A definition **cannot** express control flow. There is no loop, no condition, no
method choice, no download indirection — and, even with a login, no sequence
beyond it: one page read, one form post, one search request. That is not a
limitation to be fixed later; it is the property that makes a third-party document
safe to interpret. Anything needing a real algorithm — token auth, signing,
multi-step crypto, a JavaScript challenge — graduates to a named adapter.

## Versions 1 and 2

`version: 1` reads a JSON document. `version: 2` is the same document plus an
HTML response mode: `response: "html"` switches the row walk and every field from
a `path` into JSON to a `selector` into the page. The two shapes cannot mix — a
selector in a version-1 document and a path in an HTML one are both refused —
so the older schema stays exactly as strict as it was.

### A login, in version 2 only

A private tracker has no standard API: reaching it means filling its login form,
keeping the session cookie and reading the search page. `auth` is that step, and
it is deliberately **one form POST**:

```json
"auth": {
  "path": "/user/account/login/",
  "fields": { "username": "username", "password": "password", "alt2FAToken": "twoFactor" },
  "failureSelector": "p.text-danger",
  "successSelector": "a[href=\"/user/account/logout\"]"
}
```

- The **field names are the site's**; the values are a closed set of three
  credentials — `username`, `password`, `twoFactor` — held by the provider row as
  secrets. A definition cannot invent a fourth or read one from anywhere else.
- The page is fetched first (a site often sets its session cookie there), then the
  form is posted. The POST is sent with `redirects: "manual"`, so the hop that
  carries `set-cookie` is observed instead of followed and discarded.
- A 2xx answer that still shows `failureSelector` is a refused credential, which
  is how most PHP logins report a wrong password. `successSelector` is what
  `test()` proves.
- The cookie is reused for every search, and one re-login is allowed when a site
  answers 401 — a session that expired, not a wrong definition.

What neither version may do:

- **One page.** `pagination: "none"` is reported, so a non-zero offset is answered
  with an empty list rather than by guessing where the next page is.

### The download is fetched with the session

`resolve()` is not a second, definition-controlled request. It fetches the same
absolute `downloadUrl` the row already carried, through the shared client, with
the cookie the login established. That is what makes a private tracker's link
work when the download client cannot hold the session. The origin lock, redirect
cap, byte cap and retry policy remain the client's.

A definition that declares no `downloadUrl` refuses with `unsupported`; the grab
path then hands the release's own link to the client. A 404 or 410 is `gone`, a
lost session is `auth`, and an HTML error page is `invalid-response`, never a
silently accepted torrent.

### A link built from two keys

A row that carries `fid` and `filename` in separate keys has no single link field
to read. A field may be a template instead of a path or a selector:

```json
"downloadUrl": { "template": "/download/{fid}/{filename}" }
```

Each `{hole}` is a row path the same reader validates, and each value is
URL-encoded on its own, so a filename cannot inject a segment. A template with no
hole is refused — that is a `text` field — and a template is JSON-only.

### The HTML mode chose a closed subset, not a CSS engine

An HTML site needs a selector engine; choosing one is the decision the old text
deferred. The choice here is a **closed subset** in
`packages/core/src/indexers/definition/html.ts`, in the same spirit as the JSON
path reader:

| Supported | Refused, with a sentence |
| --- | --- |
| `tag`, `.class`, `#id`, `[attr]`, `[attr=v]`, `[attr^=v]`, `[attr$=v]`, `[attr*=v]` | `*` |
| descendant (space) and child (`>`) combinators | `+`, `~`, `,` groups |
| — | pseudo-classes (`:nth-child`, …), `[attr~=…]`, `[attr\|=…]` |

The parser is iterative (a search page is untrusted, so nesting must not become
call-stack depth) and dependency-free. A selector it cannot honour is refused at
load, because a selector that silently matched nothing would read as "this page
has no releases" on every search. A field may also name `attr` to read a link or
a tooltip instead of the cell's text.

Each of the remaining exclusions is a `blockedBy` line on the `sites.native`
feature row, not a silent gap.

## What a definition may do to the process

The validator is the security control, so its rules are worth listing as rules:

| Rule | Why | Refusal |
| --- | --- | --- |
| `https` only, no credentials, no query or fragment in `baseUrl` | a definition is untrusted; plaintext or a hidden host in a userinfo segment is a request the operator did not authorise | `bad-base-url` |
| request path relative, no `..` segment | a definition may not walk out of its own base | `bad-path` |
| placeholders from a closed list of six | an unknown variable is a request the author meant and the interpreter cannot honour | `bad-variable` |
| header names bounded, values single-line, and `host` / `content-length` / `connection` / `transfer-encoding` refused | the client owns its own request | `bad-header` |
| transforms from a closed list of six | a transform is code; a definition names one, never writes one | `bad-transform` |
| a `date` format from a closed list | a format string is a parser, and a parser in data is a language | `bad-date-format` |
| `regex` compiled at validation, and only to **read one field** | the pattern can never build a request or choose a branch | `bad-regex` |
| field paths: dotted names and `[n]`, ≤ 8 names, no `$`, no empty segment | `$.a` is how a JSONPath query announces itself, and a definition is not a query language | `field-path-too-deep` |
| HTML selectors from the closed subset only, checked at load | a selector the reader cannot honour would return "no releases" forever | `bad-selector` |
| `response` only on version 2, and only `json` or `html` | a version-1 document keeps its exact meaning | `bad-response` |
| `rows.at` and every field resolve through the same restricted reader | one reader, one set of rules | `bad-rows-path` |
| the row walk is capped by the definition's own `maxLimit`, and the caller's limit wins below that | a definition cannot ask the interpreter to walk a million rows | — |
| `requestDelayMs` bounded by `config.indexer.requestDelayMs` | the operator's setting is the authority on how fast this install may hit a site | `bad-delay` |
| the whole document ≤ 64 KiB | a 64 MiB "definition" is not a definition | `bad-field` |

`regex` deserves its own note because it is the one place a definition supplies a
pattern. It is applied to **one field of one row**, after the response byte cap and
the row cap have already bounded the input, and never to build a request. Catastrophic
backtracking is therefore bounded by the size of a single field, not by the process.

## Rejections are recorded

A row that cannot become a `Release` is skipped — one bad row must not lose a page —
but the adapter keeps a bounded record of why, and `lastSearch()` exposes it:
`{ rows, skipped: [{ index, reason }], truncated }`. A search that returns three of
fifty rows and says nothing is impossible to debug, and this repository's rule is
that a system logging only successes cannot be tuned.

At the route level the same rule applies to stored files: a definition that no
longer validates is reported by `GET /api/definitions` as `broken`, with its
refusals, and `GET /api/definitions/:id` answers **422** rather than 404 — the file
exists, and "not found" would send an operator looking for the wrong problem.

## Storage

One JSON document per definition under `<stateDir>/definitions/<id>.json`, written
temp-then-rename, the same compromise and discipline as the wanted store.
A definition is a shape still moving; a migration per field would be churn. The
store validates on the way **in and out**, because the file can be edited while the
server runs, and it persists the *validated* object — a property the schema does not
name does not survive a round trip, which a test pins.

## The routes

| Method | Path | Answer |
| --- | --- | --- |
| `GET` | `/api/definitions` | summaries, a count, and `broken` |
| `POST` | `/api/definitions` | body is the document; `201`, or `400` with one refusal per rule |
| `GET` | `/api/definitions/:id` | the full document; `404` missing, `422` stored-but-invalid |
| `DELETE` | `/api/definitions/:id` | `200 { removed }`, `404` |
| `POST` | `/api/definitions/:id/test` | `200 { ok: true }` or `200 { ok: false, kind, reason }` |

The probe is a 200 with a reason even when the site refuses, because the definition
is stored and the operator asked a question about it; a 5xx would read as "the
server is broken".

## What is not done

- **Breadth beyond the shipped definitions.** 86 validated definitions live in
  `packages/core/src/indexers/definitions/` and ship as provider choices. An
  operator can still store a definition with `definitions add` (or override a
  shipped id); the corpus is deliberately facts-only and does not claim every
  tracker. Private-site link resolution produces bytes and every shipped download
  client accepts that payload through its own upload path, so `sites.native` is
  ready.

## A definition is a declaration, not a running indexer

A definition declares a site's request path, row shape and category map; the
interpreter owns every invariant. Nothing is read until the operator asks, because
a stored file is not a running indexer. A file that no longer validates stays on
disk and is refused by the read route; the listing reports it instead of hiding it,
and it is withdrawn by the id its file name carries. Its capabilities are the
document's `capabilities` block rather than a fetched caps document, so
`GET /api/sites?capabilities=true` reports them as `declared`, and a probe proves
the site answers now without persisting the probe result.

## Why native sites are definitions, never scripts

Sites that do not speak Torznab need their own login flow and HTML parsing. They
enter as declarative definitions with provenance and a required test per
definition — never as scripts, because a definition corpus is untrusted third-party
content.


## A shipped definition is a choice, not a document to install

A file under `packages/core/src/indexers/definitions/` becomes a
`ProviderImplementation` at load (`definitions/shipped.ts`), so it appears in the
same list as every adapter and is chosen the same way:

- `adapter: "definition"`, `protocol`/`privacy` from the document, and
  `defaults: { definitionId: "<id>" }` — the form never asks for the id;
- `secrets` derived from what the document actually uses: `apiKey` when the path
  or a header carries `{apiKey}`, `username`/`password` (and `twoFactor` only if
  a form field maps to it) when it declares a login;
- the catalogue's placeholder for the same id is replaced, not duplicated, so
  "known by name, needs a definition" becomes an available choice.

`getDefinition()` falls back to the shipped set when no file exists, so a row
created from the picker resolves without anything being copied into the state
directory. A file the operator stores under the same id wins — that is how a
site's facts are corrected locally without rebuilding.
