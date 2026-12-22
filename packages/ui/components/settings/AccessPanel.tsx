"use client";

import { useState, type ReactNode } from "react";
import { api, apiJson, errorText } from "../../lib/api";
import { setToken } from "../../lib/auth";
import { invalidateApi, useApi } from "../../lib/useApi";
import type {
  ApiTokenView,
  AuthStatusResponse,
  Feature,
  IssuedTokenResponse,
  SettingsDescription,
  TokenScope,
  TokenScopesResponse,
  TokensResponse,
} from "../../lib/types";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorNote,
  Field,
  Loading,
  Planned,
  StatusBadge,
  Table,
  featureOf,
  formatDate,
  formatRelative,
} from "../ui";

/**
 * The guard's state, read rather than inferred.
 *
 * `GET /api/auth/status` answers above the guard and obeys the same switch, so
 * this panel never has to infer "auth is on" from a 403 the way it used to. The
 * mount lives in `app.ts` on purpose: a status route below the guard would be
 * the one route that cannot report whether the guard is running.
 */
interface GuardView {
  mode: "on" | "off" | "unknown";
  actor: string;
  scopes: readonly string[];
  detail: string;
}

function guardView(
  status: AuthStatusResponse | null,
  error: string | null,
  loading: boolean,
): GuardView {
  if (status !== null) {
    return {
      mode: status.enabled ? "on" : "off",
      actor: status.actor,
      scopes: status.scopes,
      detail: status.enabled
        ? `A token is required. Every request is checked on the server, and this tab is signed in as ${status.actor}${status.scope === null ? "" : ` (${status.scope})`}.`
        : `No token is required. Every request is allowed, and writes are recorded as ${status.actor}.`,
    };
  }
  if (loading) {
    return {
      mode: "unknown",
      actor: "unknown",
      scopes: [],
      detail: "Checking whether a token is required…",
    };
  }
  return {
    mode: "unknown",
    actor: "unknown",
    scopes: [],
    detail: error ?? "Whether a token is required could not be read.",
  };
}

/**
 * Whether this tab may flip the switch, read from the status rather than from
 * a settings fetch: a failed settings read says nothing about the guard.
 *
 * With the guard off every request is allowed. With it on, `auth.enabled` is a
 * settings write, which the server admits for the `settings` grant or the
 * blanket `write` (core `hasScope`, method PATCH). The server still decides;
 * this only keeps a button off a tab it would refuse.
 */
function maySwitch(status: AuthStatusResponse | null): boolean {
  if (status === null) return false;
  if (!status.enabled) return true;
  return (
    status.authenticated &&
    (status.scopes.includes("settings") || status.scopes.includes("write"))
  );
}

// ui-copy: details — rendered only inside the "The open paths" disclosure at the
// bottom of the page, which is where the standard allows a wire fact.
const PUBLIC_SURFACE = [
  { path: "GET /health", rule: "So a monitor can tell the process is alive. Nothing is recorded." },
  { path: "GET /api/tokens/scopes", rule: "The list of scopes a token may carry, readable before any token exists." },
  { path: "POST /api/tokens", rule: "Only while no live token exists, from this machine with no credential. Otherwise a token that can write or that carries the tokens scope." },
  { path: "The dashboard itself", rule: "A page must load before it can ask for a token." },
];

function isExpired(token: ApiTokenView): boolean {
  if (token.expiresAt === null) return false;
  const at = Date.parse(token.expiresAt);
  return Number.isFinite(at) && at <= Date.now();
}

function tokenState(token: ApiTokenView): { tone: string; label: string } {
  if (token.revokedAt !== null) return { tone: "rejected", label: "revoked" };
  if (isExpired(token)) return { tone: "deferred", label: "expired" };
  return { tone: "ready", label: "live" };
}

/**
 * What the picker offers when `/api/tokens/scopes` cannot be read. The server
 * accepts the two blanket grants on every build, so a failed vocabulary read
 * narrows the choice instead of blocking the mint; the fine scopes come back
 * with a successful retry.
 */
const BLANKET_FALLBACK: readonly TokenScope[] = ["read", "write"];

/**
 * Settings → Server → Access: the single home for the token guard and the tokens that
 * satisfy it. The guard switch is the only control for `auth.enabled`; the
 * remaining `auth.*` leaves arrive through `renderSetting` so their drafts
 * still save with the Settings page.
 */
export function AccessPanel({
  settings,
  renderSetting,
}: {
  settings: readonly SettingsDescription[];
  renderSetting: (setting: SettingsDescription) => ReactNode;
}) {
  const status = useApi<AuthStatusResponse>("/api/auth/status");
  const tokens = useApi<TokensResponse>("/api/tokens");
  const scopes = useApi<TokenScopesResponse>("/api/tokens/scopes");
  const features = useApi<{ counts: unknown; features: Feature[] }>("/api/features");
  const auth = featureOf(features.data?.features, "auth");
  const tokensFeature = featureOf(features.data?.features, "tokens");

  const guard = guardView(status.data, status.error, status.loading);

  const [guardBusy, setGuardBusy] = useState(false);
  const [guardError, setGuardError] = useState<string | null>(null);
  const [guardNotice, setGuardNotice] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [chosenScopes, setChosenScopes] = useState<TokenScope[]>(["read"]);
  const [expiresAt, setExpiresAt] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The only copy of the plaintext this panel will ever hold. It is cleared by
  // the dismiss button and by navigation; nothing persists or re-fetches it.
  const [issued, setIssued] = useState<IssuedTokenResponse | null>(null);
  const [copyNote, setCopyNote] = useState<string | null>(null);

  const vocabulary = scopes.data?.scopes ?? (scopes.error !== null ? BLANKET_FALLBACK : []);

  async function setGuard(next: boolean): Promise<void> {
    const mint = `curl -X POST http://127.0.0.1:8484/api/tokens -H 'content-type: application/json' -d '{"name":"recovery","scopes":["read","write"]}'`;
    const warning = next
      ? `Require a token on every request?\n\nEvery client must then present one, and a tab without a stored token is sent to the sign-in screen. That screen can mint the first token while none exists; the same thing from a terminal is:\n\n${mint}\n\nKeep that token — it is one way back in after the switch takes effect.`
      : "Stop requiring a token? Every request is allowed again, and writes are recorded as api:auth-disabled.";
    if (!window.confirm(warning)) return;

    setGuardBusy(true);
    setGuardError(null);
    setGuardNotice(null);
    try {
      await apiJson("/api/settings", "PATCH", {
        updates: [
          {
            key: "auth.enabled",
            value: next,
            note: `set from Settings → Server → Access (${next ? "requiring" : "releasing"} a token)`,
          },
        ],
      });
      setGuardNotice(next ? "The guard is on." : "The guard is off.");
      invalidateApi("/api/auth/status", "/api/settings", "/api/tokens");
    } catch (failure) {
      setGuardError(errorText(failure));
    } finally {
      setGuardBusy(false);
    }
  }

  function toggleScope(scope: TokenScope): void {
    setChosenScopes((current) =>
      current.includes(scope) ? current.filter((value) => value !== scope) : [...current, scope],
    );
  }

  async function createToken(): Promise<void> {
    setBusy("create");
    setError(null);
    setNotice(null);
    try {
      const body: Record<string, unknown> = { name: name.trim(), scopes: chosenScopes };
      if (expiresAt !== "") body.expiresAt = new Date(expiresAt).toISOString();
      const response = await apiJson<IssuedTokenResponse>("/api/tokens", "POST", body);
      setIssued(response);
      setCopyNote(null);
      setName("");
      setExpiresAt("");
      tokens.reload();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }

  async function revokeToken(token: ApiTokenView): Promise<void> {
    const confirmed = window.confirm(
      `Revoke ${token.name} (${token.prefix})? Every request presenting it is refused immediately; this cannot be undone.`,
    );
    if (!confirmed) return;

    setBusy(`revoke:${token.id}`);
    setError(null);
    setNotice(null);
    try {
      await api(`/api/tokens/${encodeURIComponent(token.id)}`, { method: "DELETE" });
      if (issued !== null && issued.token.id === token.id) setIssued(null);
      setNotice(`Revoked ${token.name} (${token.prefix})`);
      tokens.reload();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }

  async function copySecret(): Promise<void> {
    if (issued === null) return;
    try {
      await navigator.clipboard.writeText(issued.secret);
      setCopyNote("Copied to the clipboard.");
    } catch {
      setCopyNote("The clipboard is unavailable here; select the secret and copy it manually.");
    }
  }

  const rows = tokens.data?.tokens ?? [];
  const ownOnly = tokens.data?.scope === "own";
  const canCreate =
    name.trim() !== "" && chosenScopes.length > 0 && vocabulary.length > 0 && busy === null;

  return (
    <div className="stack">
      <div className="small muted" style={{ lineHeight: 1.8 }}>
        There are no user accounts: a request either presents a token or it does not. Turn the
        guard on before this server is reachable from anywhere but your own machine — turning it
        off again needs a token that can write.
      </div>

      <Card
        title="Access guard"
        subtitle="Whether this server asks for a token"
        actions={
          <Badge
            tone={guard.mode === "on" ? "ready" : guard.mode === "off" ? "partial" : "planned"}
          >
            {guard.mode === "on"
              ? "token required"
              : guard.mode === "off"
                ? "guard off"
                : "unknown"}
          </Badge>
        }
      >
        {status.loading && status.data === null ? (
          <Loading label="Checking whether a token is required…" />
        ) : null}
        <div className="small muted" style={{ lineHeight: 1.8 }}>
          {guard.detail}
        </div>

        {status.data === null ? null : (
          <div className="small faint" style={{ marginTop: 6 }}>
            your requests are recorded as <span className="mono">{status.data.actor}</span>
            {status.data.scopes.length === 0 ? null : (
              <> · can <span className="mono">{status.data.scopes.join(", ")}</span></>
            )}
            {status.data.tokens === null ? null : (
              <> · tokens: {status.data.tokens.active} active, {status.data.tokens.expired} expired, {status.data.tokens.revoked} revoked</>
            )}
          </div>
        )}

        <div className="divider" />

        {guardError !== null ? <ErrorNote>{guardError}</ErrorNote> : null}
        {guardNotice !== null ? (
          <div className="small" style={{ color: "var(--green)" }}>{guardNotice}</div>
        ) : null}

        {guard.mode !== "unknown" && maySwitch(status.data) ? (
          <div className="toolbar">
            {guard.mode === "off" ? (
              <Button variant="primary" disabled={guardBusy || status.loading} onClick={() => void setGuard(true)}>
                {guardBusy ? "Saving…" : "Require a token"}
              </Button>
            ) : (
              <Button variant="danger" disabled={guardBusy || status.loading} onClick={() => void setGuard(false)}>
                {guardBusy ? "Saving…" : "Stop requiring a token"}
              </Button>
            )}
            <span className="small faint">
              Takes effect on the next request, and is recorded in the settings history
            </span>
          </div>
        ) : guard.mode === "on" ? (
          <div className="small muted" style={{ lineHeight: 1.8 }}>
            This tab&apos;s token cannot change settings, so the switch is not offered: it needs{" "}
            <span className="mono">write</span> or <span className="mono">settings</span>. Sign out
            from the badge in the corner and paste a token that has one, or change the guard from
            the server machine itself:
            <details style={{ marginTop: 8 }}>
              <summary className="small">
                Commands that work on the server machine
              </summary>
              <pre
                className="code"
                style={{ marginTop: 8, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
              >{`curl -X POST http://127.0.0.1:8484/api/tokens -H 'content-type: application/json' -d '{"name":"recovery","scopes":["read","write"]}'`}</pre>
              <div className="small muted" style={{ marginTop: 6 }}>
                then <span className="mono">freebootarr settings set auth.enabled false --api-key …</span>.
              </div>
            </details>
          </div>
        ) : (
          <div className="small muted">
            The switch could not be read, so no button is shown. Check that the server is
            reachable, then reload this page.
          </div>
        )}
      </Card>

      {error !== null && <ErrorNote>{error}</ErrorNote>}
      {notice !== null && (
        <div className="small" style={{ color: "var(--green)" }}>
          {notice}
        </div>
      )}

      {issued !== null && (
        <Card
          title="Copy this secret now — it is not shown again"
          subtitle="This is the only time it is displayed"
          actions={<Badge tone="deferred">one-shot</Badge>}
        >
          <div className="small muted" style={{ marginBottom: 10 }}>
            Only the start of the token stays visible in the list, so you can tell it apart from
            the others.
            <details style={{ marginTop: 6 }}>
              <summary className="small">
                Why it cannot be shown again
              </summary>
              <div className="small muted" style={{ marginTop: 6 }}>
                The server keeps a fingerprint of the secret, never the secret itself, so it has
                nothing to print a second time. A lost token is revoked and replaced.
              </div>
            </details>
          </div>
          <pre className="code" style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {issued.secret}
          </pre>
          <div className="toolbar" style={{ marginTop: 12 }}>
            <Button variant="primary" onClick={() => void copySecret()}>
              Copy secret
            </Button>
            <Button
              onClick={() => {
                // The one moment a plaintext token exists in this panel. Handing
                // it to the tab store is the same act as pasting it into the
                // gate, without the paste; the value is not shown a second time.
                if (setToken(issued.secret) === "memory") {
                  setCopyNote("In use until reload. Copy this secret before leaving the page.");
                  return;
                }
                setNotice("This tab is signed in with the new token.");
                setIssued(null);
                setCopyNote(null);
              }}
              title="Use this token for the dashboard in this tab"
            >
              Use in this tab
            </Button>
            <Button
              onClick={() => {
                setIssued(null);
                setCopyNote(null);
              }}
            >
              I have stored it — dismiss
            </Button>
            {copyNote !== null && <span className="small muted">{copyNote}</span>}
          </div>
        </Card>
      )}

      <Card
        title="Create a token"
        subtitle="What it may do"
      >
        <div className="toolbar">
          <Field label="Name" hint="a label for you, such as laptop">
            <input
              className="input"
              type="text"
              value={name}
              placeholder="laptop"
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Field label="Scopes" hint="read looks, write changes, and write includes read">
            {vocabulary.length === 0 ? (
              <Loading label="loading scopes" />
            ) : (
              <span className="chip-row">
                {vocabulary.map((scope) => (
                  <label key={scope} className="row small" style={{ gap: 6 }}>
                    <input
                      type="checkbox"
                      checked={chosenScopes.includes(scope)}
                      onChange={() => toggleScope(scope)}
                    />
                    <span className="mono">{scope}</span>
                  </label>
                ))}
              </span>
            )}
            {scopes.data === null && scopes.error !== null ? (
              <span className="row small" style={{ gap: 6, marginTop: 4 }}>
                <span style={{ color: "var(--red)" }}>
                  The full list could not be read ({scopes.error}); only read and write are offered.
                </span>
                <Button small onClick={scopes.reload} disabled={scopes.loading}>
                  {scopes.loading ? "Retrying…" : "Retry"}
                </Button>
              </span>
            ) : null}
          </Field>
          <Field label="Expires" hint="optional; leave it blank to keep the token until you revoke it">
            <input
              className="input"
              type="datetime-local"
              value={expiresAt}
              onChange={(event) => setExpiresAt(event.target.value)}
            />
          </Field>
          <Button variant="primary" disabled={!canCreate} onClick={() => void createToken()}>
            {busy === "create" ? "Minting…" : "Create token"}
          </Button>
        </div>
        <div className="divider" />
        <div className="small muted">
          With the guard off, tokens are not checked yet. They start working the moment the guard
          is turned on above.
        </div>
        <details style={{ marginTop: 8 }}>
          <summary className="small">
            Where this tab keeps its token
          </summary>
          <div className="small muted" style={{ marginTop: 6 }}>
            The dashboard holds a token in this tab only (<span className="mono">sessionStorage</span>),
            sends it as an <span className="mono">Authorization</span> header and never as part of a
            URL, and clears it when you sign out. On a fresh install with the guard on and no live
            token, the sign-in screen can mint the first one from the machine itself.
            &quot;Use in this tab&quot; above is the short path from a fresh secret to a working
            dashboard.
          </div>
        </details>
      </Card>

      {tokens.error !== null && <ErrorNote>{tokens.error}</ErrorNote>}

      <Card
        title={ownOnly ? `This tab's token (${rows.length})` : `Tokens (${rows.length})`}
        subtitle={
          ownOnly
            ? "Only the token this tab signed in with; listing every token needs the tokens scope"
            : "What each one may do"
        }
        actions={
          <div className="row" style={{ gap: 8 }}>
            {tokensFeature === undefined ? null : <StatusBadge status={tokensFeature.status} />}
            <Button small onClick={tokens.reload} disabled={tokens.loading}>
              {tokens.loading ? "Loading…" : "Refresh"}
            </Button>
          </div>
        }
        tight
      >
        {tokens.data === null ? (
          tokens.loading ? (
            <Loading />
          ) : (
            <Empty title="No tokens could be read">
              Listing tokens needs a token with read access. The sign-in screen asks for one; a
              stored token may have been revoked or expired.
            </Empty>
          )
        ) : rows.length === 0 ? (
          <Empty title="No tokens yet">
            Create one above. Nothing checks tokens until the guard is on, so make the first one
            before this server is reachable from anywhere else.
          </Empty>
        ) : (
          <Table label="API tokens">
            <thead>
              <tr>
                <th>Name</th>
                <th>Prefix</th>
                <th>Scopes</th>
                <th>Created</th>
                <th>Last used</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((token) => {
                const state = tokenState(token);
                return (
                  <tr key={token.id}>
                    <td>
                      <strong>{token.name}</strong>
                      <div className="mono small faint">{token.id}</div>
                    </td>
                    <td className="mono">{token.prefix}</td>
                    <td>
                      <span className="chip-row">
                        {token.scopes.map((scope) => (
                          <span className="chip" key={scope}>{scope}</span>
                        ))}
                      </span>
                    </td>
                    <td className="small nowrap">{formatDate(token.createdAt)}</td>
                    <td className="small nowrap" title={token.lastUsedAt ?? undefined}>
                      {formatRelative(token.lastUsedAt)}
                    </td>
                    <td>
                      <Badge tone={state.tone}>{state.label}</Badge>
                      {token.expiresAt !== null && (
                        <div className="small faint">expires {formatDate(token.expiresAt)}</div>
                      )}
                      {token.revokedAt !== null && (
                        <div className="small faint">revoked {formatDate(token.revokedAt)}</div>
                      )}
                    </td>
                    <td>
                      <Button
                        small
                        variant="danger"
                        disabled={busy !== null || token.revokedAt !== null}
                        onClick={() => void revokeToken(token)}
                      >
                        {busy === `revoke:${token.id}` ? "Revoking…" : "Revoke"}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>

      {settings.length > 0 && (
        <Card title="Token usage" subtitle="How often a token's last-used time is recorded">
          {settings.map((setting) => renderSetting(setting))}
        </Card>
      )}

      <div className="grid grid-2">
        <Card title="What the guard protects" subtitle="What still works without a token">
          <div className="small muted" style={{ lineHeight: 1.8 }}>
            With the guard on, every request needs a token except the entry points below. They are
            open on purpose, so a client can connect before it has one.
          </div>
          <details style={{ marginTop: 10 }}>
            <summary className="small">
              The open paths
            </summary>
            <Table label="Access rules for open paths">
              <thead>
                <tr><th>Surface</th><th>Rule</th></tr>
              </thead>
              <tbody>
                {PUBLIC_SURFACE.map((entry) => (
                  <tr key={entry.path}>
                    <td className="mono small">{entry.path}</td>
                    <td className="small muted">{entry.rule}</td>
                  </tr>
                ))}
                <tr>
                  <td className="mono small">GET / HEAD /api/**</td>
                  <td className="small muted">
                    Needs a <span className="mono">read</span> token when the guard is on.
                  </td>
                </tr>
                <tr>
                  <td className="mono small">Other methods /api/**</td>
                  <td className="small muted">
                    Needs a <span className="mono">write</span> token when the guard is on.
                  </td>
                </tr>
              </tbody>
            </Table>
            <div className="small muted" style={{ marginTop: 8, lineHeight: 1.8 }}>
              A token may arrive as a bearer header, an <span className="mono">X-Api-Key</span>{" "}
              header or an <span className="mono">?apikey=</span> query, because some *arr clients
              only know the last form. If more than one arrives the header wins, and a malformed
              header is refused rather than ignored. The access log keeps the path and drops the
              query string, so a token in a URL is never written down.
            </div>
          </details>
        </Card>

        <Card
          title="How tokens are scoped"
          subtitle="What read and write allow"
        >
          <ul className="small muted" style={{ margin: 0, paddingLeft: 18, lineHeight: 2 }}>
            <li>
              <strong>Scopes.</strong> A token may carry{" "}
              {scopes.data === null ? (
                scopes.error !== null ? (
                  <span className="mono">{scopes.error}</span>
                ) : (
                  <span className="faint">loading</span>
                )
              ) : (
                scopes.data.scopes.map((scope) => (
                  <span className="chip" key={scope} style={{ marginRight: 4 }}>{scope}</span>
                ))
              )}
              and <span className="mono">write</span> also allows <span className="mono">read</span>.
              Each of the others opens one area on its own.
            </li>
            <li>
              <strong>Checked on the server.</strong> Hiding a control on this page changes nothing:
              every request is answered by a rule the server holds, not by what the page shows.
            </li>
            <li>
              <strong>Every write names its token.</strong> The record shows{" "}
              <span className="mono">token:&lt;id&gt;</span>; with the guard off it shows{" "}
              <span className="mono">api:auth-disabled</span>; the first token minted from this
              machine shows <span className="mono">bootstrap:loopback</span>.
            </li>
          </ul>
          <details style={{ marginTop: 10 }}>
            <summary className="small">
              What attribution does not cover yet
            </summary>
            <div className="small muted" style={{ marginTop: 6 }}>
              Settings, plugins, tags, integrations and library writes record the caller&apos;s
              actor. Changes to a token&apos;s last-used time are batched, so the list can lag
              behind the newest request.
            </div>
          </details>
        </Card>
      </div>

      <Planned
        title="Users and permissions"
        doc={auth?.doc}
      >
        A token is the whole identity today: it can read, or read and write, and nothing knows
        who is behind it. User accounts and per-object permissions come later.
      </Planned>
    </div>
  );
}
