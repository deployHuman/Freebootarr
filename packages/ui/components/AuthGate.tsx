"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { api, apiJson, errorText } from "../lib/api";
import {
  clearToken,
  getToken,
  onTokenChange,
  onUnauthorized,
  setToken,
  tokenPersistence,
  type TokenPersistence,
} from "../lib/auth";
import type { AuthStatusResponse, IssuedTokenResponse } from "../lib/types";
import { Button, Card, ErrorNote, Field, PageIntro } from "./ui";

const initialPersistence = (): TokenPersistence => "none";

/**
 * The sign-in gate around the dashboard shell.
 *
 * Local installs with auth disabled never need a login screen. A 401 opens
 * the prompt; a pasted token is checked before it replaces the tab credential.
 * The gate never renders a secret, even when offering to copy a one-shot
 * bootstrap token that the browser could not store.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<"ready" | "sign-in" | "recover">("ready");
  const persistence = useSyncExternalStore(onTokenChange, tokenPersistence, initialPersistence);
  const field = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [copyNote, setCopyNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<"sign-in" | "mint" | null>(null);

  useEffect(() => onUnauthorized(() => setPhase("sign-in")), []);

  async function signIn(): Promise<void> {
    const token = field.current?.value.trim() ?? "";
    if (token.length === 0) {
      setError("Paste a token first.");
      return;
    }
    setBusy("sign-in");
    setError(null);
    try {
      const status = await api<AuthStatusResponse>(
        "/api/auth/status",
        undefined,
        { candidateToken: token, announceUnauthorized: false },
      );
      if (status.enabled === false) clearToken();
      else if (status.authenticated === true) setToken(token);
      else {
        setError("That token was not accepted. Check it or paste another one.");
        return;
      }
      if (field.current !== null) field.current.value = "";
      setPhase("ready");
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(null);
    }
  }

  /**
   * The fresh-install path the server already allows: a loopback request with
   * no credential, while no live token exists, may mint the first one. Doing it
   * from here is what keeps `auth.enabled` recoverable from a browser — the
   * tokens page itself is behind this gate, so without it the only way in is a
   * terminal on the server machine.
   */
  async function mintFirstToken(): Promise<void> {
    setBusy("mint");
    setError(null);
    try {
      const issued = await apiJson<IssuedTokenResponse>(
        "/api/tokens",
        "POST",
        { name: "dashboard", scopes: ["read", "write"] },
        { announceUnauthorized: false },
      );
      if (typeof issued.secret !== "string" || issued.secret.trim() === "") {
        throw new Error("The server did not return a token.");
      }
      setPhase(setToken(issued.secret) === "tab" ? "ready" : "recover");
    } catch (failure) {
      setError(
        `${errorText(failure)} — the window closes once any live token exists; ` +
          "mint one with `freebootarr tokens create --name dashboard --scope write` on the server machine.",
      );
    } finally {
      setBusy(null);
    }
  }

  async function copyFirstToken(): Promise<void> {
    const token = getToken();
    if (token === null) return;
    try {
      await navigator.clipboard.writeText(token);
      setCopyNote("Token copied. Save it somewhere private before reloading.");
    } catch {
      setCopyNote("Clipboard unavailable. Continue and create a token from Settings → Server → Access before reloading.");
    }
  }

  function signOut(): void {
    setPhase("sign-in");
    if (clearToken()) {
      // Reload to drop page-local results as well as reads under the old token.
      window.location.reload();
    } else {
      setError("Signed out of this page. Close the tab to discard any saved browser session.");
    }
  }

  if (phase === "recover") {
    return (
      <main style={{ maxWidth: 560, margin: "64px auto", padding: "0 18px" }}>
        <Card title="Save your first token">
          <PageIntro>
            This browser could not save the token. It will work on this page until you reload.
            Copy it now, or create another token from Settings → Server → Access before leaving this page.
          </PageIntro>
          <div className="toolbar" style={{ marginTop: 12 }}>
            <Button variant="primary" onClick={() => void copyFirstToken()}>
              Copy recovery token
            </Button>
            <Button onClick={() => setPhase("ready")}>Continue on this page</Button>
          </div>
          {copyNote !== null && <p role="status">{copyNote}</p>}
        </Card>
      </main>
    );
  }

  if (phase === "sign-in") {
    return (
      <main style={{ maxWidth: 560, margin: "64px auto", padding: "0 18px" }}>
        <Card title="Signed out" subtitle="This server requires an API token">
          <PageIntro>
            Sign in with a token for this server. Closing this tab signs you out.
          </PageIntro>

          {persistence !== "none" && (
            <ErrorNote>
              The server refused this tab’s token. It may be mistyped, revoked or expired.
            </ErrorNote>
          )}
          {error !== null && <ErrorNote>{error}</ErrorNote>}

          <form
            onSubmit={(event) => {
              event.preventDefault();
              void signIn();
            }}
          >
            <div className="toolbar">
              <Field
                label="API token"
                hint="stays in this tab; the server stores only its hash"
              >
                <input
                  className="input"
                  type="password"
                  ref={field}
                  disabled={busy !== null}
                  autoComplete="off"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="fbk_…"
                />
              </Field>
              <Button type="submit" variant="primary" disabled={busy !== null}>
                {busy === "sign-in" ? "Checking…" : "Sign in"}
              </Button>
            </div>
          </form>

          <div className="divider" />
          <div className="small muted" style={{ lineHeight: 1.7 }}>
            Mint a token with <span className="mono">freebootarr tokens create --name dashboard
            --scope write</span>. On a fresh install with no live token, you can mint the first one
            from a browser on the server machine.
          </div>
          <div className="toolbar" style={{ marginTop: 12 }}>
            <Button onClick={() => void mintFirstToken()} disabled={busy !== null || persistence !== "none"}>
              {busy === "mint" ? "Minting…" : "Mint the first token from this machine"}
            </Button>
            {persistence !== "none" && (
              <Button variant="danger" onClick={signOut} disabled={busy !== null}>
                Forget this tab’s token
              </Button>
            )}
          </div>
        </Card>
      </main>
    );
  }

  return (
    <>
      {persistence !== "none" && (
        <div
          style={{
            position: "fixed",
            right: 14,
            bottom: 14,
            zIndex: 40,
            display: "flex",
            flexWrap: "wrap",
            maxWidth: "calc(100% - 28px)",
            alignItems: "center",
            gap: 10,
            padding: "6px 10px",
            borderRadius: 8,
            border: "1px solid var(--border-strong)",
            background: "var(--surface-2)",
            boxShadow: "0 6px 20px rgba(0, 0, 0, 0.35)",
          }}
        >
          <span className="small muted" role="status">
            {persistence === "memory" ? "Signed in until reload" : "Signed in for this tab"}
          </span>
          <Button small onClick={signOut} title="Forget the token stored in this tab">
            Sign out
          </Button>
        </div>
      )}
      {children}
    </>
  );
}
