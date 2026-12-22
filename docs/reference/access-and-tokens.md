# Access and tokens

The dashboard has no user accounts. A request either presents an API token or it
does not, and every guarded route re-checks it on the server; hiding a control in a
browser changes nothing.

## What is open

The liveness check, the scope vocabulary (needed before a first token exists) and
the dashboard's static files answer without a token. A loopback request with no
credential may also mint the first token, but only while no live token exists.
Everything else needs a read token for `GET`/`HEAD` and a write token for the other
methods.

## The same-origin guard, which runs before the token check

There are no cookies, so a cross-site request cannot carry a token: with the
switch on, a foreign page asking for `Authorization` pays a CORS preflight this
server never grants. The window the origin guard closes is the one where auth is
off — a loopback port is still reachable from a page the operator has open, and
the JSON parser accepts any body, so a `text/plain` form whose text happens to
be valid JSON is a real cross-site write.

Every mutating `/api` request is checked before the credential:

| Check | Refusal | Why it is there |
| --- | --- | --- |
| `Sec-Fetch-Site: cross-site` | 403 `cross-site` | set by browsers, not forgeable by a page; absent on curl and older browsers, so it is not the only check |
| `Origin`, when present, must name the request's `Host` or `general.base_url` | 403 `foreign-origin` | the second answer covers a reverse proxy that rewrites `Host` |
| a **POST** with a body must declare `application/json` | 403 `not-json` | a form cannot set that media type, so all three form encodings die here; only POST needs it, because a form can issue no other method and the two checks above answer a page's `fetch` |

Reads are not checked: a cross-site read cannot be read back (same-origin
policy), and no GET route changes state. The event stream is the one GET with an
effect, and its credential is a single-use ticket. A refusal is recorded as
`auth.origin_refused` with the code, method, path and origin, so a blocked
attempt is visible in the feed rather than only in the attacker's console.

A client with no browser headers — the CLI, a script — sends neither `Origin`
nor `Sec-Fetch-Site` and is unaffected, which is deliberate: the guard targets
browser shapes.

## How a token is presented

A token may arrive as a bearer header, an `X-Api-Key` header or an `apikey` query
parameter, because some *arr clients only know the query form. When more than one
arrives the header wins; a header that is present but unparsable is a refusal,
never a fallback. The access log keeps the path and drops the query string.

## Scopes

`read` and `write` are blanket grants, and `write` implies `read`. `logs`,
`settings`, `plugins` and `tokens` are independent area grants: each admits its own
area for reads and writes alike, and does not narrow the blanket grants. An
unrecognised required scope is a refusal, and an unrecognised scope stored on a
token grants nothing.

## Attribution

A token-authenticated write records `token:<id>`; with the guard off it records
`api:auth-disabled`; the first token minted from loopback records
`bootstrap:loopback`. The caller never names itself: the actor is derived from the
credential, never read from the request body.

## Storage and display

The server keeps only a sha256 fingerprint of a secret and can never print it
again; the list shows the prefix, never the secret or the hash. A fresh secret is
displayed once, at creation. The dashboard holds it in that tab's `sessionStorage`,
sends it as an `Authorization` header, never in a URL, and clears it on sign-out. A
token's last-used time is written at most once per coalesce window
(`auth.last_used_coalesce_ms`), so the list can lag behind the newest request. An
expiry may be omitted; a timestamp in the past is refused.

## Deliberate limits

- **No user accounts or password login — by decision.** Access is token-only:
  the dashboard has no accounts and no password, the token is pasted, and
  `AuthGate` mints the first one from loopback while none exists. User accounts
  and password sign-in are not a missing screen; they are outside this
  product's surface.
- **Off by default.** `auth.enabled` is off so a fresh install cannot lock the
  operator out of the only surface that mints a token. An install exposed past
  loopback must turn it on in Settings → Server → Access; the setup wizard does not ask
  about it.
- **Object-level rules for every area.** Tokens have scopes and the token
  collection filters its own rows. Write handlers record the caller's actor
  (`token:<prefix>`, or `ui:local` with the guard off) rather than a fixed
  local actor.

## The page is not a second source of truth

Settings → Server → Access reads the auth status, the token list and the token scope
vocabulary; its writes are the settings `PATCH` for `auth.enabled` and the token
creation and revocation routes. Nothing publishes the public-surface table: it
is the guard's contract in `packages/server/src/app.ts` and
`packages/server/src/tokens.ts`. The guard card reloads `/api/auth/status` after
a switch change, the switch button is gated by the status rather than a
settings read, and the token list says when the response is restricted to the
caller's own tokens. The category still opens when `/api/settings` is refused
for a token holding only the `tokens` grant.
